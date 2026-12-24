//! `fetch-ndis-price-guide`: importing the NDIS Support Catalogue CSV into an organisation's price guide.

use crate::common;
use crate::forms_world;
use crate::memory;

use axum::body::{Body, Bytes};
use axum::http::{Request, StatusCode};
use common::*;
use forms_world::{Arg, World};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tower::ServiceExt;
use uuid::Uuid;

const URI: &str = "/functions/v1/fetch-ndis-price-guide";
const HEADER: &str =
    "Support Item Number,Support Item Name,Registration Group Name,Unit,National Price,Remote Price,Very Remote Price";

async fn world() -> World {
    World::new(state(6).await, admin().await).await
}

async fn import(w: &World, token: Option<&str>, csv: &str) -> (StatusCode, Value) {
    call(&w.state, "POST", URI, token, Some(json!({ "csv_data": csv }))).await
}

/// A request that says it carries `length` bytes and never sends them.
fn never_arriving(token: &str, length: usize) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(URI)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .header("content-length", length.to_string())
        .body(Body::from_stream(futures_util::stream::pending::<
            Result<Bytes, std::io::Error>,
        >()))
        .unwrap()
}

async fn answer(res: axum::response::Response) -> (StatusCode, Value) {
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

/// A request of this JSON text, its length stated.
fn sent(token: &str, json: String) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(URI)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .header("content-length", json.len().to_string())
        .body(Body::from(json))
        .unwrap()
}

/// `key` with its first character written as a JSON unicode escape (backslash, `u`, four hex digits): the same key.
fn escaped(key: &str) -> String {
    let mut chars = key.chars();
    let first = chars.next().unwrap();
    format!("{}u{:04x}{}", char::from(92u8), u32::from(first), chars.as_str())
}

/// A JSON list of `n` zeros.
fn zeros(n: usize) -> String {
    let mut list = String::with_capacity(2 * n + 1);
    list.push('[');
    for i in 0..n {
        list.push_str(if i == 0 { "0" } else { ",0" });
    }
    list.push(']');
    list
}

/// An item as stored: number, name, group, unit, the three prices, effective from, source.
type Row = (
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

async fn guide(w: &World, tenant: Uuid) -> Vec<Row> {
    sqlx::query_as(
        "select support_item_number, support_item_name, registration_group, unit, price_national::text, \
                price_remote::text, price_very_remote::text, effective_from::text, source \
           from public.ndis_price_guide where tenant_id = $1 order by support_item_number",
    )
    .bind(tenant)
    .fetch_all(&w.admin)
    .await
    .unwrap()
}

async fn today(w: &World) -> String {
    sqlx::query_scalar("select ((now() at time zone 'UTC')::date)::text")
        .fetch_one(&w.admin)
        .await
        .unwrap()
}

#[allow(clippy::too_many_arguments)]
fn row(
    number: &str,
    name: &str,
    group: Option<&str>,
    unit: &str,
    prices: [&str; 3],
    from: Option<&str>,
    source: &str,
) -> Row {
    (
        number.into(),
        name.into(),
        group.map(Into::into),
        Some(unit.into()),
        Some(prices[0].into()),
        Some(prices[1].into()),
        Some(prices[2].into()),
        from.map(Into::into),
        Some(source.into()),
    )
}

/// An item already in the guide.
async fn existing(w: &World, tenant: Uuid, number: &str, unit: &str, price: &str, from: Option<&str>, source: &str) {
    w.raw(
        "insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, \
            price_national, price_remote, price_very_remote, effective_from, effective_to, source) \
         values ($1, $2, 'Existing ' || $2, $3, $4::numeric, $4::numeric, $4::numeric, $5::date, \
                 case when $5 is null then null else '2027-06-30'::date end, $6)",
        vec![
            Arg::Id(tenant),
            Arg::Text(number.into()),
            Arg::Text(unit.into()),
            Arg::Text(price.into()),
            Arg::MaybeText(from.map(Into::into)),
            Arg::Text(source.into()),
        ],
    )
    .await;
}

#[tokio::test]
async fn a_manager_imports_the_catalogue() {
    let w = world().await;
    let tenant = w.tenant().await;
    let manager = w.person(Some(tenant), &["manager"]).await;
    // a quoted name holding a comma and a line break, a blank unit, money written with $ and commas, and an
    // item listed twice (its last row wins)
    let csv = format!(
        "{HEADER}\r\n\
         01_011_0107_1_1,\"Assistance With Self-Care Activities, Standard\",Daily Personal Activities,H,$70.23,98.32,105.35\r\n\
         01_013_0107_1_1,\"Overnight\nSupport\",,,\"$1,234.50\",,\r\n\
         04_104_0125_6_1,Access Community - Old,Participation,H,1,1,1\r\n\
         04_104_0125_6_1,Access Community Social and Rec Activ - Standard,Participation,H,70.23,98.32,105.35\r\n"
    );
    let (status, out) = import(&w, Some(&manager.token), &csv).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({ "success": true, "total_items": 3,
                "message": "Successfully imported 3 NDIS price guide items (3 new, 0 updated)",
                "inserted": 3, "updated": 0, "unchanged": 0, "skipped": 0, "skipped_rows": [] })
    );
    let day = today(&w).await;
    let from = Some(day.as_str());
    assert_eq!(
        guide(&w, tenant).await,
        vec![
            row(
                "01_011_0107_1_1",
                "Assistance With Self-Care Activities, Standard",
                Some("Daily Personal Activities"),
                "H",
                ["70.23", "98.32", "105.35"],
                from,
                "csv_import"
            ),
            row(
                "01_013_0107_1_1",
                "Overnight\nSupport",
                None,
                "Hour",
                ["1234.50", "0", "0"],
                from,
                "csv_import"
            ),
            row(
                "04_104_0125_6_1",
                "Access Community Social and Rec Activ - Standard",
                Some("Participation"),
                "H",
                ["70.23", "98.32", "105.35"],
                from,
                "csv_import"
            ),
        ]
    );
    // what the bulk claim file reads (loadCurrentPriceGuide): items effective today
    let (current,): (i64,) = sqlx::query_as(
        "select count(*) from public.ndis_price_guide where tenant_id = $1 \
            and effective_from <= (now() at time zone 'UTC')::date \
            and (effective_to is null or effective_to >= (now() at time zone 'UTC')::date)",
    )
    .bind(tenant)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(current, 3);

    // the same file again writes nothing
    let (status, out) = import(&w, Some(&manager.token), &csv).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (&out["total_items"], &out["unchanged"], &out["message"]),
        (
            &json!(0),
            &json!(3),
            &json!("The NDIS price guide is already up to date: all 3 items match the file")
        )
    );
    // an administrator may import too
    let admin = w.person(Some(tenant), &["company_admin"]).await;
    let (status, _) = import(&w, Some(&admin.token), &csv).await;
    assert_eq!(status, StatusCode::OK);
    w.done().await;
}

#[tokio::test]
async fn an_item_already_in_the_guide_keeps_its_unit_and_dates() {
    let w = world().await;
    let tenant = w.tenant().await;
    let manager = w.person(Some(tenant), &["manager"]).await;
    existing(&w, tenant, "01_A", "Each", "10", Some("2026-07-01"), "papl_catalogue").await;
    existing(&w, tenant, "01_B", "Hour", "20", None, "manual").await;
    existing(&w, tenant, "01_C", "Day", "30", Some("2026-07-01"), "papl_catalogue").await;
    let csv = format!(
        "{HEADER}\n\
         01_A,Existing 01_A,,,12,12,12\n\
         01_B,Existing 01_B,,Day,20,20,20\n\
         01_C,Existing 01_C,,Day,30,30,30\n"
    );
    let (status, out) = import(&w, Some(&manager.token), &csv).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        (
            &out["inserted"],
            &out["updated"],
            &out["unchanged"],
            &out["total_items"]
        ),
        (&json!(0), &json!(2), &json!(1), &json!(2))
    );
    let day = today(&w).await;
    assert_eq!(
        guide(&w, tenant).await,
        vec![
            // a blank unit leaves Each as it was (writing Hour would reset the item's staged claim legs); new
            // prices; its dates stand; no longer an untouched catalogue copy
            row(
                "01_A",
                "Existing 01_A",
                None,
                "Each",
                ["12", "12", "12"],
                Some("2026-07-01"),
                "csv_import"
            ),
            // an item with no date is given today's, so claims can find it
            row(
                "01_B",
                "Existing 01_B",
                None,
                "Day",
                ["20", "20", "20"],
                Some(day.as_str()),
                "csv_import"
            ),
            // nothing changed: not rewritten
            row(
                "01_C",
                "Existing 01_C",
                None,
                "Day",
                ["30", "30", "30"],
                Some("2026-07-01"),
                "papl_catalogue"
            ),
        ]
    );
    w.done().await;
}

#[tokio::test]
async fn a_price_that_is_not_a_number_skips_its_row_and_formulas_are_not_stored() {
    let w = world().await;
    let tenant = w.tenant().await;
    let manager = w.person(Some(tenant), &["manager"]).await;
    existing(
        &w,
        tenant,
        "02_KEEP",
        "Hour",
        "55",
        Some("2026-07-01"),
        "papl_catalogue",
    )
    .await;
    let csv = format!(
        "{HEADER}\n\
         02_GOOD,\"=HYPERLINK(\"\"http://x\"\",\"\"y\"\")\",@Group,+Hour,5,6,7\n\
         02_KEEP,Kept,,,N/A,1,1\n\
         02_NEG,Negative,,,5,-5,1\n\
         02_DEFANGED,Defanged,,,'-,1,1\n\
         =1+1,Formula number,,,1,1,1\n\
         02_LAST,Last,,,1,1,12abc\n"
    );
    let (status, out) = import(&w, Some(&manager.token), &csv).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({ "success": true, "total_items": 1,
                "message": "Successfully imported 1 NDIS price guide items (1 new, 0 updated); 5 rows skipped (a price \
                            that is not a number, or an item number starting with =, +, - or @)",
                "inserted": 1, "updated": 0, "unchanged": 0, "skipped": 5,
                "skipped_rows": [
                    { "row": 3, "reason": "price_not_a_number", "column": "price_national" },
                    { "row": 4, "reason": "price_not_a_number", "column": "price_remote" },
                    { "row": 5, "reason": "price_not_a_number", "column": "price_national" },
                    { "row": 6, "reason": "formula_in_item_number" },
                    { "row": 7, "reason": "price_not_a_number", "column": "price_very_remote" },
                ] })
    );
    let stored = guide(&w, tenant).await;
    // the row with an unreadable price left the item as it was, never at 0
    assert_eq!(
        stored
            .iter()
            .map(|r| (r.0.as_str(), r.4.as_deref()))
            .collect::<Vec<_>>(),
        vec![("02_GOOD", Some("5")), ("02_KEEP", Some("55"))]
    );
    // no apostrophe, and nothing a spreadsheet would read as a formula
    let good = &stored[0];
    assert_eq!(
        (good.1.as_str(), good.2.as_deref(), good.3.as_deref()),
        ("HYPERLINK(\"http://x\",\"y\")", Some("Group"), Some("Hour"))
    );

    // every row skipped: nothing written, and the caller is told why
    let csv = format!("{HEADER}\n03_A,A,,,N/A,1,1\n");
    let (status, out) = import(&w, Some(&manager.token), &csv).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::BAD_REQUEST,
            json!({ "error": "No valid rows found in the CSV", "skipped": 1,
                    "skipped_rows": [{ "row": 2, "reason": "price_not_a_number", "column": "price_national" }] })
        )
    );
    w.done().await;
}

#[tokio::test]
async fn only_managers_and_administrators_who_are_not_auditors() {
    let w = world().await;
    let tenant = w.tenant().await;
    let worker = w.person(Some(tenant), &["employee"]).await;
    let nobody = w.person(Some(tenant), &[]).await;
    let auditor = w.person(Some(tenant), &["auditor"]).await;
    let auditing_admin = w.person(Some(tenant), &["company_admin", "auditor"]).await;
    let homeless = w.person(None, &["manager"]).await;
    let ended = w.person(Some(tenant), &["manager"]).await;
    w.sign_out(&ended).await;
    let csv = format!("{HEADER}\n05_A,A,,,1,1,1\n");
    let read_only = json!({ "error": "auditor_read_only",
                            "message": "Tier 1 auditor access is read-only — this action cannot be performed." });
    let not_staff =
        json!({ "error": "forbidden", "detail": "Only managers and administrators can import the NDIS price guide." });
    for (token, status, answer) in [
        (None, StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" })),
        (
            Some(ANON_KEY),
            StatusCode::UNAUTHORIZED,
            json!({ "error": "Unauthorized" }),
        ),
        (
            Some("not-a-token"),
            StatusCode::UNAUTHORIZED,
            json!({ "error": "Unauthorized" }),
        ),
        (
            Some(ended.token.as_str()),
            StatusCode::UNAUTHORIZED,
            json!({ "error": "Unauthorized" }),
        ),
        (
            Some(homeless.token.as_str()),
            StatusCode::BAD_REQUEST,
            json!({ "error": "No tenant found" }),
        ),
        (Some(auditor.token.as_str()), StatusCode::FORBIDDEN, read_only.clone()),
        (Some(auditing_admin.token.as_str()), StatusCode::FORBIDDEN, read_only),
        // the edge function let these overwrite the guide
        (Some(worker.token.as_str()), StatusCode::FORBIDDEN, not_staff.clone()),
        (Some(nobody.token.as_str()), StatusCode::FORBIDDEN, not_staff),
    ] {
        let (got, out) = import(&w, token, &csv).await;
        assert_eq!((got, out), (status, answer), "{token:?}");
    }
    assert!(guide(&w, tenant).await.is_empty());
    w.done().await;
}

#[tokio::test]
async fn sync_from_ndia_fetches_nothing_and_says_where_to_download() {
    let w = world().await;
    let tenant = w.tenant().await;
    let manager = w.person(Some(tenant), &["manager"]).await;
    let fallback = json!({
        "error": "The NDIA does not provide a public API. Please download the NDIS Support Catalogue CSV from \
                  ndis.gov.au/providers/pricing-arrangements and use the 'Upload CSV' button to import it.",
        "fallback": true,
        "download_url": "https://www.ndis.gov.au/providers/pricing-arrangements",
    });
    for body in [
        json!({}),
        Value::Null,
        json!({ "csv_data": "" }),
        json!({ "csv_data": null }),
        json!([]),
    ] {
        let (status, out) = call(&w.state, "POST", URI, Some(&manager.token), Some(body.clone())).await;
        assert_eq!((status, out), (StatusCode::OK, fallback.clone()), "{body}");
    }
    // a body that is not JSON at all, as before
    let (status, out) = call(&w.state, "POST", URI, Some(&manager.token), None).await;
    assert_eq!((status, out), (StatusCode::OK, fallback));
    w.done().await;
}

#[tokio::test]
async fn files_that_are_refused() {
    let w = world().await;
    let tenant = w.tenant().await;
    let manager = w.person(Some(tenant), &["manager"]).await;
    let t = Some(manager.token.as_str());

    let (status, out) = call(&w.state, "POST", URI, t, Some(json!({ "csv_data": 123 }))).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "Invalid csv_data" }))
    );
    for csv in [HEADER.to_string(), format!("{HEADER}\n\n , ,\n")] {
        let (status, out) = import(&w, t, &csv).await;
        assert_eq!(
            (status, out),
            (
                StatusCode::BAD_REQUEST,
                json!({ "error": "CSV file appears empty or invalid" })
            )
        );
    }
    let (status, out) = import(&w, t, "Code,Description,Cost\nA,B,1\n").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(out["headers_found"], json!(["code", "description", "cost"]));
    assert_eq!(out["mapped"]["item_number"], json!(-1));
    assert!(
        out["error"]
            .as_str()
            .unwrap()
            .starts_with("Could not identify required columns")
    );
    let (status, out) = import(&w, t, &format!("{HEADER}\n06_A,\"never closed,1,1,1\n06_B,B,,,1,1,1\n")).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::BAD_REQUEST,
            json!({ "error": "The CSV has a quoted field that is never closed (it starts on line 2)." })
        )
    );
    // a row with something in a column past the 256th
    let wide_row = format!("{HEADER}\n06_A,A,,,1,1,1{}x\n", ",".repeat(300));
    let (status, out) = import(&w, t, &wide_row).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::BAD_REQUEST,
            json!({ "error": "The CSV has more than 256 columns (on line 2)." })
        )
    );
    let (status, out) = import(&w, t, &format!("{HEADER}\n06_A,A\0,,,1,1,1\n")).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::BAD_REQUEST,
            json!({ "error": "The file is not a CSV text file." })
        )
    );

    // too many rows
    let mut many = String::from(HEADER);
    for i in 0..50_000 {
        many.push_str(&format!("\n07_{i},Item,,,1,1,1"));
    }
    let (status, out) = import(&w, t, &many).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "error": "csv_too_many_rows", "max_rows": 50000 })
        )
    );
    // the limit is in bytes: 2.7 million two-byte characters are 5.4 MB, though JavaScript counted 2.7 million
    let wide = format!("{HEADER}\n08_A,{},,,1,1,1\n", "é".repeat(2_700_000));
    let (status, out) = import(&w, t, &wide).await;
    let too_large = json!({ "error": "csv_too_large", "max_bytes": 5 * 1024 * 1024 });
    assert_eq!((status, &out), (StatusCode::PAYLOAD_TOO_LARGE, &too_large));
    // a request larger than any allowed CSV can be is refused before it is read
    let request = Request::builder()
        .method("POST")
        .uri(URI)
        .header("authorization", format!("Bearer {}", manager.token))
        .header("content-type", "application/json")
        .header("content-length", (11 * 1024 * 1024).to_string())
        .body(Body::from(vec![b' '; 11 * 1024 * 1024]))
        .unwrap();
    let res = protectorcare_api::app(w.state.clone()).oneshot(request).await.unwrap();
    assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let body: Value = serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body, too_large);
    assert!(guide(&w, tenant).await.is_empty());
    w.done().await;
}

#[tokio::test]
async fn a_whole_catalogue_goes_in_together_or_not_at_all() {
    let w = world().await;
    let tenant = w.tenant().await;
    let manager = w.person(Some(tenant), &["manager"]).await;
    let mut csv = String::from(HEADER);
    for i in 0..1200 {
        csv.push_str(&format!("\n09_{i:04},Item {i},Group,H,{i}.50,1,1"));
    }
    // another session holds an item in the last batch: the import waits, gives up, and keeps nothing
    existing(&w, tenant, "09_1100", "H", "1", Some("2026-07-01"), "papl_catalogue").await;
    let mut holder = w.admin.begin().await.unwrap();
    sqlx::query(
        "select 1 from public.ndis_price_guide where tenant_id = $1 and support_item_number = '09_1100' for update",
    )
    .bind(tenant)
    .execute(&mut *holder)
    .await
    .unwrap();
    let (status, out) = import(&w, Some(&manager.token), &csv).await;
    assert_eq!(
        (status, out),
        (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "internal_error" }))
    );
    holder.rollback().await.unwrap();
    assert_eq!(guide(&w, tenant).await.len(), 1);

    // one import at a time for an organisation
    let mut other = w.admin.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('ndis-price-import:' || $1::text, 0))")
        .bind(tenant)
        .execute(&mut *other)
        .await
        .unwrap();
    let (status, out) = import(&w, Some(&manager.token), &csv).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::CONFLICT,
            json!({ "error": "import_in_progress",
                    "detail": "A price guide import for this organisation is already under way." })
        )
    );
    other.rollback().await.unwrap();

    // and then the whole of it
    let started = std::time::Instant::now();
    let (status, out) = import(&w, Some(&manager.token), &csv).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        (&out["inserted"], &out["updated"], &out["total_items"]),
        (&json!(1199), &json!(1), &json!(1200))
    );
    assert!(started.elapsed() < std::time::Duration::from_secs(20));
    assert_eq!(guide(&w, tenant).await.len(), 1200);
    w.done().await;
}

#[tokio::test]
async fn what_a_file_may_hold() {
    let w = world().await;
    let tenant = w.tenant().await;
    let manager = w.person(Some(tenant), &["manager"]).await;
    existing(
        &w,
        tenant,
        "10_GROUP",
        "Hour",
        "5",
        Some("2026-07-01"),
        "papl_catalogue",
    )
    .await;
    w.raw(
        "update public.ndis_price_guide set registration_group = 'Old Group' where tenant_id = $1",
        vec![Arg::Id(tenant)],
    )
    .await;
    // the repository's own template: its comment lines; a blank group; a dash for 0 (a spreadsheet's accounting
    // format); a row with many empty columns after its last
    let csv = format!(
        "{HEADER}\n\
         # NDIS loader - how to use:\n\
         #   Optional: Registration Group Name, Unit, Price National (or ACT/NSW),\n\
         #             Price Remote, Price Very Remote.\n\
         10_GROUP,Existing 10_GROUP,,,5,5,5\n\
         10_DASH,Dashed,Group,Hour,12.50, $ -   ,-{}\n",
        ",".repeat(1000)
    );
    let (status, out) = import(&w, Some(&manager.token), &csv).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        (&out["inserted"], &out["updated"], &out["skipped"]),
        (&json!(1), &json!(1), &json!(0))
    );
    let day = today(&w).await;
    assert_eq!(
        guide(&w, tenant).await,
        vec![
            row(
                "10_DASH",
                "Dashed",
                Some("Group"),
                "Hour",
                ["12.50", "0", "0"],
                Some(day.as_str()),
                "csv_import"
            ),
            // a blank group clears the item's group, as before
            row(
                "10_GROUP",
                "Existing 10_GROUP",
                None,
                "Hour",
                ["5", "5", "5"],
                Some("2026-07-01"),
                "csv_import"
            ),
        ]
    );

    // the first 50 skipped rows are listed, and all are counted
    let mut many = format!("{HEADER}\n11_OK,Fine,,,1,1,1");
    for i in 0..60 {
        many.push_str(&format!("\n11_{i:02},Bad,,,N/A,1,1"));
    }
    let (status, out) = import(&w, Some(&manager.token), &many).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let listed = out["skipped_rows"].as_array().unwrap();
    assert_eq!((&out["skipped"], listed.len()), (&json!(60), 50));
    assert_eq!(
        (&listed[0], &listed[49]),
        (
            &json!({ "row": 3, "reason": "price_not_a_number", "column": "price_national" }),
            &json!({ "row": 52, "reason": "price_not_a_number", "column": "price_national" })
        )
    );
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn large_requests_take_a_share_and_a_place_and_the_caller_is_checked_first() {
    const LARGE: usize = 1024 * 1024;
    let w = world().await;
    let tenant = w.tenant().await;
    let worker = w.person(Some(tenant), &["employee"]).await;
    let auditor = w.person(Some(tenant), &["company_admin", "auditor"]).await;
    let first = w.person(Some(tenant), &["manager"]).await;
    let quickly = |request: Request<Body>| {
        let app = protectorcare_api::app(w.state.clone());
        async move {
            let res = tokio::time::timeout(Duration::from_secs(3), app.oneshot(request))
                .await
                .expect("answered without waiting for the request")
                .unwrap();
            answer(res).await
        }
    };

    // the caller is refused before the request is read
    assert_eq!(
        quickly(never_arriving(&worker.token, LARGE)).await,
        (
            StatusCode::FORBIDDEN,
            json!({ "error": "forbidden", "detail": "Only managers and administrators can import the NDIS price guide." })
        )
    );
    assert_eq!(
        quickly(never_arriving(&auditor.token, LARGE)).await.0,
        StatusCode::FORBIDDEN
    );
    // a request that says it is larger than any allowed file is refused before it is read
    assert_eq!(
        quickly(never_arriving(&first.token, 10 * 1024 * 1024 + 64 * 1024 + 1)).await,
        (
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "error": "csv_too_large", "max_bytes": 5 * 1024 * 1024 })
        )
    );

    // four managers each send two large requests that never finish arriving: every place is held
    let mut holding = Vec::new();
    let mut managers = vec![first];
    for _ in 0..3 {
        managers.push(w.person(Some(tenant), &["manager"]).await);
    }
    for manager in &managers {
        for _ in 0..2 {
            holding.push(tokio::spawn(
                protectorcare_api::app(w.state.clone()).oneshot(never_arriving(&manager.token, LARGE)),
            ));
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        // a third from the same manager is refused at once
        assert_eq!(
            quickly(never_arriving(&manager.token, LARGE)).await,
            (
                StatusCode::TOO_MANY_REQUESTS,
                json!({ "error": "too_many_uploads",
                        "detail": "You have too many uploads in progress, try again shortly." })
            )
        );
    }
    assert!(holding.iter().all(|h| !h.is_finished()), "all eight are held");
    // anyone else's large request waits a few seconds for a place, and is then asked to try again
    let fifth = w.person(Some(tenant), &["manager"]).await;
    let started = Instant::now();
    let (status, out) = import(&w, Some(&fifth.token), &format!("{HEADER}\n12_A,A,,,1,1,1\n")).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::SERVICE_UNAVAILABLE,
            json!({ "error": "busy", "detail": "Too many uploads in progress, try again shortly." })
        )
    );
    assert!(started.elapsed() >= Duration::from_secs(4));
    // a request that says it is small needs no place: "Sync from NDIA"
    let small = Request::builder()
        .method("POST")
        .uri(URI)
        .header("authorization", format!("Bearer {}", fifth.token))
        .header("content-type", "application/json")
        .header("content-length", "2")
        .body(Body::from("{}"))
        .unwrap();
    let (status, out) = quickly(small).await;
    assert_eq!((status, &out["fallback"]), (StatusCode::OK, &json!(true)));

    // An import gives its share and place back once its file is read, before it writes. One holder goes (seven
    // places held); an import then waits on an item another session holds; and another import still finds a place
    // (and is told an import is under way), where it would otherwise wait and be told the service is busy.
    holding.pop().unwrap().abort();
    existing(&w, tenant, "12_A", "Hour", "1", Some("2026-07-01"), "papl_catalogue").await;
    let mut holder = w.admin.begin().await.unwrap();
    sqlx::query(
        "select 1 from public.ndis_price_guide where tenant_id = $1 and support_item_number = '12_A' for update",
    )
    .bind(tenant)
    .execute(&mut *holder)
    .await
    .unwrap();
    let waiting = {
        let (state, token) = (w.state.clone(), fifth.token.clone());
        let body = json!({ "csv_data": format!("{HEADER}\n12_A,A,,,2,2,2\n") });
        tokio::spawn(async move { call(&state, "POST", URI, Some(&token), Some(body)).await })
    };
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert!(!waiting.is_finished(), "the import waits for the item");
    let started = Instant::now();
    let (status, out) = import(&w, Some(&managers[3].token), &format!("{HEADER}\n12_B,B,,,1,1,1\n")).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::CONFLICT,
            json!({ "error": "import_in_progress",
                    "detail": "A price guide import for this organisation is already under way." })
        )
    );
    assert!(started.elapsed() < Duration::from_secs(3));
    holder.rollback().await.unwrap();
    let (status, out) = waiting.await.unwrap();
    assert_eq!((status, &out["updated"]), (StatusCode::OK, &json!(1)), "{out}");
    for h in holding {
        h.abort();
    }
    w.done().await;
}

#[tokio::test]
async fn csv_data_is_judged_as_before_whatever_else_the_request_holds() {
    let w = world().await;
    let tenant = w.tenant().await;
    let manager = w.person(Some(tenant), &["manager"]).await;
    let file = serde_json::to_string(&format!("{HEADER}\n13_A,A,,,1,1,1\n")).unwrap();
    // JavaScript's falsy is no file ("Sync from NDIA"); any other value that is not text is refused; the last
    // csv_data written is the one read (as JSON.parse reads it); other fields are ignored, whatever they hold
    for (body, expected) in [
        (r#"{"csv_data":false}"#.to_string(), "fallback"),
        (r#"{"csv_data":0}"#.into(), "fallback"),
        (r#"{"csv_data":-0.0}"#.into(), "fallback"),
        (r#"{"csv_data":0e5}"#.into(), "fallback"),
        (format!(r#"{{"csv_data":{file},"csv_data":""}}"#), "fallback"),
        (r#"{"other":{"csv_data":"x"}}"#.into(), "fallback"),
        (r#""csv_data""#.into(), "fallback"),
        (format!(r#"[{file}]"#), "fallback"),
        (format!(r#"{{"csv_data":{file}}} trailing"#), "fallback"),
        (r#"{"csv_data":true}"#.into(), "invalid"),
        (r#"{"csv_data":0.5}"#.into(), "invalid"),
        (r#"{"csv_data":[]}"#.into(), "invalid"),
        (r#"{"csv_data":{}}"#.into(), "invalid"),
        (r#"{"csv_data":["a,b\n1,2"]}"#.into(), "invalid"),
        (format!(r#"{{"csv_data":"","csv_data":{file}}}"#), "imported"),
        (
            format!(r#"{{"before":[1,{{"a":[null]}}],"csv_data":{file},"after":"x"}}"#),
            "imported",
        ),
        // a key written with an escape is the same key
        (format!(r#"{{"{}":{file}}}"#, escaped("csv_data")), "imported"),
    ] {
        let (status, out) = answer(
            protectorcare_api::app(w.state.clone())
                .oneshot(sent(&manager.token, body.clone()))
                .await
                .unwrap(),
        )
        .await;
        match expected {
            "fallback" => assert_eq!((status, &out["fallback"]), (StatusCode::OK, &json!(true)), "{body}"),
            "invalid" => assert_eq!(
                (status, out),
                (StatusCode::BAD_REQUEST, json!({ "error": "Invalid csv_data" })),
                "{body}"
            ),
            _ => assert_eq!(
                (status, &out["success"]),
                (StatusCode::OK, &json!(true)),
                "{body}: {out}"
            ),
        }
    }
    assert_eq!(guide(&w, tenant).await.len(), 1);
    w.done().await;
}

#[tokio::test]
async fn what_the_request_holds_besides_the_file_is_never_built_in_memory() {
    let w = world().await;
    let tenant = w.tenant().await;
    let manager = w.person(Some(tenant), &["manager"]).await;
    let file = serde_json::to_string(&format!("{HEADER}\n14_A,A,,,1,1,1\n")).unwrap();
    // About 10 MB, the most a request may be: five million numbers in a field nobody reads, or as the file. As
    // JSON values they would take about 270 MB (32 bytes each, in a list grown by doubling).
    let many = zeros(5_200_000);
    for (body, expected) in [
        (
            format!(r#"{{"csv_data":{file},"p":{many}}}"#),
            (StatusCode::OK, json!(1)),
        ),
        (
            format!(r#"{{"csv_data":{many}}}"#),
            (StatusCode::BAD_REQUEST, Value::Null),
        ),
    ] {
        assert!(body.len() > 10_000_000 && body.len() <= 10 * 1024 * 1024 + 64 * 1024);
        let request = sent(&manager.token, body);
        let ((status, out), most) = memory::peak(async {
            answer(protectorcare_api::app(w.state.clone()).oneshot(request).await.unwrap()).await
        })
        .await;
        assert_eq!((status, &out["inserted"]), (expected.0, &expected.1), "{out}");
        assert!(most < 16 * 1024 * 1024, "{most} bytes held at once");
    }
    assert_eq!(guide(&w, tenant).await.len(), 1);
    w.done().await;
}

// ---- ndis-price-catalogue: the public price list ------------------------------------------------------------------

const CATALOGUE_URI: &str = "/functions/v1/ndis-price-catalogue";
const CATALOGUE_COLUMNS: [&str; 11] = [
    "item_number",
    "item_name",
    "registration_group",
    "category",
    "unit",
    "quotable",
    "national",
    "remote",
    "very_remote",
    "effective_from",
    "version",
];

/// GET the public price list, with or without a token: status, content type, cache header, document.
async fn price_list(state: &protectorcare_api::AppState, bearer: Option<&str>) -> (StatusCode, String, String, Value) {
    let mut req = Request::builder().method("GET").uri(CATALOGUE_URI);
    if let Some(token) = bearer {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    let res = protectorcare_api::app(state.clone())
        .oneshot(req.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let header = |name: &str| {
        res.headers()
            .get(name)
            .map(|v| v.to_str().unwrap().to_string())
            .unwrap_or_default()
    };
    let (content_type, cache) = (header("content-type"), header("cache-control"));
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        content_type,
        cache,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

async fn sydney_today(admin: &sqlx::PgPool) -> String {
    sqlx::query_scalar("select (now() at time zone 'Australia/Sydney')::date::text")
        .fetch_one(admin)
        .await
        .unwrap()
}

/// The document's row for `number`, as a list in `CATALOGUE_COLUMNS` order.
fn price_row<'a>(doc: &'a Value, number: &str) -> Option<&'a Value> {
    doc["items"].as_array().unwrap().iter().find(|r| r[0] == number)
}

#[tokio::test]
async fn the_public_price_list_is_today_s_national_catalogue_for_anyone() {
    // one connection, so the check at the end sees the connection the list was read on
    let (state, admin) = (state(1).await, admin().await);
    let today = sydney_today(&admin).await;
    let (status, content_type, cache, doc) = price_list(&state, None).await;
    assert_eq!(status, StatusCode::OK, "{doc}");
    assert_eq!(content_type, "application/json");
    assert_eq!(cache, "public, max-age=600");

    // only these fields, and the items only as the listed columns: nothing from any organisation
    let mut keys: Vec<&str> = doc.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["as_of", "categories", "columns", "items", "price_lists"]);
    assert_eq!(doc["columns"], json!(CATALOGUE_COLUMNS));
    assert_eq!(doc["as_of"], today);
    for list in doc["price_lists"].as_array().unwrap() {
        let mut keys: Vec<&str> = list.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["effective_from", "items", "source", "version"]);
    }
    // the other test here adds items numbered ZZ_... (versions zz-...) while this one runs: leave them out
    let real = |number: &str| !number.starts_with("ZZ_");

    // one row per item number in effect today, in item-number order
    let in_effect: i64 = sqlx::query_scalar(
        "select count(distinct item_number) from ndis.papl_catalogue where left(item_number, 3) <> 'ZZ_' \
            and effective_from <= $1::date and (effective_to is null or effective_to >= $1::date)",
    )
    .bind(&today)
    .fetch_one(&admin)
    .await
    .unwrap();
    let items: Vec<&Value> = doc["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| real(r[0].as_str().unwrap()))
        .collect();
    assert!(
        in_effect > 900,
        "the 2026-27 catalogue is loaded by the migrations ({in_effect} items)"
    );
    assert_eq!(items.len() as i64, in_effect);
    let numbers: Vec<&str> = items.iter().map(|r| r[0].as_str().unwrap()).collect();
    assert!(numbers.windows(2).all(|w| w[0] < w[1]), "sorted and unique");
    assert!(
        items
            .iter()
            .all(|r| r.as_array().unwrap().len() == CATALOGUE_COLUMNS.len())
    );
    let listed: u64 = doc["price_lists"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|l| !l["version"].as_str().unwrap().starts_with("zz-"))
        .map(|l| l["items"].as_u64().unwrap())
        .sum();
    assert_eq!(listed as i64, in_effect);
    assert!(
        doc["price_lists"]
            .as_array()
            .unwrap()
            .iter()
            .all(|l| !l["source"].as_str().unwrap().is_empty())
    );

    // each price is the cap claims are checked against (`ndis_price_cap`), region by region
    let sample: Vec<(String,)> = sqlx::query_as(
        "select item_number from (select distinct item_number from ndis.papl_catalogue \
          where price_national is not null and left(item_number, 3) <> 'ZZ_' and effective_from <= $1::date \
            and (effective_to is null or effective_to >= $1::date)) s order by md5(item_number) limit 25",
    )
    .bind(&today)
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(sample.len(), 25);
    for (number,) in &sample {
        let caps: (Option<f64>, Option<f64>, Option<f64>) = sqlx::query_as(
            "select ndis_price_cap($1, 'national', $2::date)::float8, ndis_price_cap($1, 'remote', $2::date)::float8, \
                    ndis_price_cap($1, 'very_remote', $2::date)::float8",
        )
        .bind(number)
        .bind(&today)
        .fetch_one(&admin)
        .await
        .unwrap();
        let row = price_row(&doc, number).unwrap();
        assert_eq!((row[6].as_f64(), row[7].as_f64(), row[8].as_f64()), caps, "{number}");
    }

    // a quotable item is listed with no prices
    let quotable: Option<String> = sqlx::query_scalar(
        "select item_number from ndis.papl_catalogue where quotable and price_national is null \
          and left(item_number, 3) <> 'ZZ_' and effective_from <= $1::date and (effective_to is null or effective_to >= $1::date) order by 1 limit 1",
    )
    .bind(&today)
    .fetch_optional(&admin)
    .await
    .unwrap();
    if let Some(number) = quotable {
        let row = price_row(&doc, &number).unwrap();
        assert_eq!(
            (row[5].clone(), row[6].clone(), row[8].clone()),
            (json!(true), Value::Null, Value::Null)
        );
    }

    // a token, even a forged one, changes nothing: the list is public and the same for everyone
    let (status, _, _, again) = price_list(&state, Some("not-a-token")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again, doc);
    let (status, _) = call(&state, "POST", CATALOGUE_URI, None, Some(json!({}))).await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);

    // the service's role and time limits ended with the read: the next request on that connection is not the service
    let (user, role, timeout): (String, String, String) =
        sqlx::query_as("select current_user::text, current_setting('role'), current_setting('statement_timeout')")
            .fetch_one(&state.pool)
            .await
            .unwrap();
    assert_eq!((user.as_str(), role.as_str()), ("authenticator", "none"));
    assert_ne!(timeout, "5s");
}

#[tokio::test]
async fn the_public_price_list_follows_the_dates_and_is_built_once_in_a_while() {
    let admin = admin().await;
    let today = sydney_today(&admin).await;
    // items an earlier run left behind when it failed before its clean-up
    sqlx::query("delete from ndis.papl_catalogue where left(item_number, 3) = 'ZZ_' and loaded_at < now() - interval '10 minutes'")
        .execute(&admin)
        .await
        .unwrap();
    let tag = format!("ZZ_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let (changed, future, expired, quoted, late) = (
        format!("{tag}_A"),
        format!("{tag}_B"),
        format!("{tag}_C"),
        format!("{tag}_D"),
        format!("{tag}_E"),
    );
    // dates are SQL relative to today in Sydney ($7)
    let add = |number: String,
               from: &'static str,
               to: Option<&'static str>,
               prices: Option<[f64; 3]>,
               version: &'static str| {
        let (admin, today) = (admin.clone(), today.clone());
        async move {
            let sql = format!(
                "insert into ndis.papl_catalogue (item_number, item_name, unit, quotable, price_national, price_remote, \
                     price_very_remote, effective_from, effective_to, catalogue_version, source) \
                 values ($1, 'Test support - Weekday Daytime', 'H', $2, $3, $4, $5, {from}, {}, $6, 'Test catalogue ' || $6)",
                to.unwrap_or("null"),
            );
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(&number)
                .bind(prices.is_none())
                .bind(prices.map(|p| p[0]))
                .bind(prices.map(|p| p[1]))
                .bind(prices.map(|p| p[2]))
                .bind(version)
                .bind(&today)
                .execute(&admin)
                .await
                .unwrap();
        }
    };
    let (long_ago, yesterday, today_, tomorrow) = ("'2020-01-01'::date", "$7::date - 1", "$7::date", "$7::date + 1");
    add(changed.clone(), long_ago, None, Some([10.0, 14.0, 15.0]), "zz-old").await;
    add(changed.clone(), today_, None, Some([11.0, 15.4, 16.5]), "zz-new").await;
    add(future.clone(), tomorrow, None, Some([1.0, 1.0, 1.0]), "zz-new").await;
    add(
        expired.clone(),
        long_ago,
        Some(yesterday),
        Some([2.0, 2.0, 2.0]),
        "zz-old",
    )
    .await;
    add(quoted.clone(), yesterday, None, None, "zz-new").await;

    let service = state(2).await; // a service of its own, so nothing has built its list yet
    let (status, _, _, doc) = price_list(&service, None).await;
    assert_eq!(status, StatusCode::OK, "{doc}");
    // the newest version in effect, once
    assert_eq!(
        price_row(&doc, &changed).unwrap(),
        &json!([
            changed,
            "Test support - Weekday Daytime",
            null,
            null,
            "H",
            false,
            11.0,
            15.4,
            16.5,
            today,
            "zz-new"
        ])
    );
    assert_eq!(
        doc["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r[0] == changed.as_str())
            .count(),
        1
    );
    // not yet in effect, and no longer in effect
    assert!(price_row(&doc, &future).is_none());
    assert!(price_row(&doc, &expired).is_none());
    // quotable, no prices
    let q = price_row(&doc, &quoted).unwrap();
    assert_eq!(
        (q[5].clone(), q[6].clone(), q[7].clone(), q[8].clone()),
        (json!(true), Value::Null, Value::Null, Value::Null)
    );
    // the version's source document, the date it took effect, and its items
    let list = doc["price_lists"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["version"] == "zz-new")
        .unwrap();
    assert_eq!(list["source"], "Test catalogue zz-new");
    assert_eq!(list["items"], 2);
    assert!(list["effective_from"].as_str().unwrap() < today.as_str());
    assert!(
        !doc["price_lists"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["version"] == "zz-old")
    );

    // built once: an item added now is served by a service started afterwards, not this one
    add(late.clone(), today_, None, Some([3.0, 3.0, 3.0]), "zz-new").await;
    let (_, _, _, cached) = price_list(&service, None).await;
    assert_eq!(cached, doc);
    let (_, _, _, rebuilt) = price_list(&state(2).await, None).await;
    assert!(price_row(&rebuilt, &late).is_some());

    sqlx::query("delete from ndis.papl_catalogue where item_number like $1")
        .bind(format!("{tag}%"))
        .execute(&admin)
        .await
        .unwrap();
}
