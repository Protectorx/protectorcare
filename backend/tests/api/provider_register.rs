//! `refresh-provider-register` (the Admin page's button and the quarterly job) against the development database,
//! with the register files served by a stand-in in this process and host names resolving as each test says.
//!
//! Every source these tests make is an aged-care source labelled `jobs-...`: the register is one table for every
//! organisation, and the leftover declarations in the development database are all NDIS ones, which an aged-care
//! load leaves as they are. A refresh runs every active source, so the tests that switch one on take turns.

use crate::{common, jobs_world};

use common::*;
use jobs_world::{Site, World, serve};
use protectorcare_api::jobs::{PortedFunctions, posted_function};
use protectorcare_api::scheduled::Scheduled;
use protectorcare_api::webhooks::TestNetwork;
use serde_json::{Value, json};
use std::io::Write;
use std::net::IpAddr;
use std::sync::Arc;
use tokio::sync::Mutex;
use uuid::Uuid;

const URI: &str = "/functions/v1/refresh-provider-register";

/// One test at a time may have a source switched on.
static TURN: Mutex<()> = Mutex::const_new(());

struct Registers {
    w: World,
    site: Arc<Site>,
    /// The host the files are served from, and one that resolves to a private address.
    host: String,
    inside: String,
    labels: std::sync::Mutex<Vec<String>>,
}

impl std::ops::Deref for Registers {
    type Target = World;
    fn deref(&self) -> &World {
        &self.w
    }
}

async fn registers() -> Registers {
    let site = Arc::new(Site::default());
    let address = serve(site.clone()).await;
    let tag = Uuid::new_v4().simple().to_string()[..12].to_string();
    let host = format!("files-{tag}.example.com");
    let inside = format!("inside-{tag}.example.com");
    // sources a stopped run of these tests left behind: switched off whatever their age (each test takes its
    // turn, so none of this run's is on now; a failed test's would make every refresh fail), removed after 15
    // minutes
    let admin = admin().await;
    for sql in [
        "update public.provider_register_sources set is_active = false where source_label like 'jobs-%' and is_active",
        "delete from public.provider_register where source like 'jobs-%' and imported_at < now() - interval '15 minutes'",
        "delete from public.provider_register_sources where source_label like 'jobs-%' and created_at < now() - interval '15 minutes'",
    ] {
        sqlx::query(sql).execute(&admin).await.unwrap();
    }
    let network = TestNetwork {
        stand_in: Some((host.clone(), address)),
        resolves: vec![(inside.clone(), vec!["10.1.2.3".parse::<IpAddr>().unwrap()])],
    };
    Registers {
        w: World::new(network).await,
        site,
        host,
        inside,
        labels: std::sync::Mutex::default(),
    }
}

/// (registration number, legal name, status, start, end) as the database holds them.
type Row = (String, Option<String>, String, Option<String>, Option<String>);

impl Registers {
    fn url(&self, path: &str) -> String {
        format!("https://{}{path}", self.host)
    }

    /// An aged-care source (saved as `csv`, as the screen saves every source), switched on or not.
    async fn source(&self, url: &str, active: bool) -> (Uuid, String) {
        let label = format!("jobs-{}", Uuid::new_v4().simple());
        self.labels.lock().unwrap().push(label.clone());
        let id: Uuid = sqlx::query_scalar(
            "insert into public.provider_register_sources (program, source_label, url, format, is_active) \
             values ('aged_care', $1, $2, 'csv', $3) returning id",
        )
        .bind(&label)
        .bind(url)
        .bind(active)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        (id, label)
    }

    async fn switch(&self, source: Uuid, active: bool) {
        sqlx::query("update public.provider_register_sources set is_active = $2 where id = $1")
            .bind(source)
            .bind(active)
            .execute(&self.admin)
            .await
            .unwrap();
    }

    async fn rows(&self, label: &str) -> Vec<Row> {
        sqlx::query_as(
            "select registration_number, legal_name, status, effective_from::text, effective_to::text \
               from public.provider_register where source = $1 order by registration_number",
        )
        .bind(label)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// The source's last run: status, error, rows.
    async fn last(&self, source: Uuid) -> (Option<String>, Option<String>, Option<i32>) {
        sqlx::query_as("select last_status, last_error, last_rows from public.provider_register_sources where id = $1")
            .bind(source)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    async fn refresh(&self, token: Option<&str>, body: Value) -> (axum::http::StatusCode, Value) {
        call(&self.state, "POST", URI, token, Some(body)).await
    }

    async fn done(self) {
        let labels = self.labels.lock().unwrap().clone();
        for sql in [
            "delete from public.provider_register where source = any($1)",
            "delete from public.provider_register_staging where source = any($1)",
            "delete from public.provider_register_sources where source_label = any($1)",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(&labels)
                .execute(&self.admin)
                .await
                .unwrap();
        }
        self.w.done().await;
    }
}

/// A workbook as Excel writes one: a first sheet of the given rows (text as inline strings, numbers as they
/// are, `Styled` numbers with a date format), and a second sheet that is not read.
enum C<'a> {
    T(&'a str),
    N(f64),
    Styled(f64),
    Blank,
}

fn xlsx(rows: &[Vec<C>]) -> Vec<u8> {
    let column = |i: usize| ((b'A' + i as u8) as char).to_string();
    let mut sheet = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:XFD1048576"/><sheetData>"#,
    );
    for (r, row) in rows.iter().enumerate() {
        sheet.push_str(&format!(r#"<row r="{}">"#, r + 1));
        for (c, cell) in row.iter().enumerate() {
            let at = format!("{}{}", column(c), r + 1);
            match cell {
                C::T(t) => sheet.push_str(&format!(r#"<c r="{at}" t="inlineStr"><is><t>{t}</t></is></c>"#)),
                C::N(n) => sheet.push_str(&format!(r#"<c r="{at}"><v>{n}</v></c>"#)),
                C::Styled(n) => sheet.push_str(&format!(r#"<c r="{at}" s="1"><v>{n}</v></c>"#)),
                C::Blank => {}
            }
        }
        sheet.push_str("</row>");
    }
    sheet.push_str("</sheetData></worksheet>");
    let parts = [
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#.to_string(),
        ),
        (
            "_rels/.rels",
            r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#.to_string(),
        ),
        (
            "xl/workbook.xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Register" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>"#.to_string(),
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#.to_string(),
        ),
        (
            "xl/styles.xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs></styleSheet>"#.to_string(),
        ),
        ("xl/worksheets/sheet1.xml", sheet),
        (
            "xl/worksheets/sheet2.xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Registration Number</t></is></c></row></sheetData></worksheet>"#.to_string(),
        ),
    ];
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, content) in parts {
        zip.start_file(name, options).unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

/// The register as a workbook: a title above the header, numbers and dates as Excel keeps them.
fn workbook(tag: &str) -> Vec<u8> {
    use C::*;
    let n = |i: u32| format!("JOBS{tag}{i}");
    let (a, b, c, d, e, f, g) = (n(1), n(2), n(3), n(4), n(5), n(6), n(7));
    xlsx(&[
        vec![T("Aged care provider register as at 1 July 2026")],
        vec![],
        vec![
            T("Approved Provider Number"),
            T("Provider Name"),
            T("ABN"),
            T("Approval Status"),
            T("Approval Start Date"),
            T("Approval End Date"),
        ],
        // dates as serial numbers, styled as dates and not
        vec![
            T(&a),
            T("Approved Care"),
            N(11111111111.0),
            T("Approved"),
            Styled(45474.0),
            N(46568.0),
        ],
        vec![
            T(&b),
            T("Lapsed Care"),
            Blank,
            T("Approved"),
            N(45474.0),
            Styled(45838.0),
        ],
        vec![T(&c), T("Revoked Care"), Blank, T("Revoked"), Blank, Blank],
        // never registered: blank and unknown statuses, and an end that cannot be read
        vec![T(&d), T("Blank Status Care"), Blank, Blank, Blank, Blank],
        vec![
            T(&e),
            T("Unknown Status Care"),
            Blank,
            T("Under assessment"),
            Blank,
            Blank,
        ],
        vec![
            T(&f),
            T("Unreadable End Care"),
            Blank,
            T("Approved"),
            Blank,
            T("end of term"),
        ],
        // text dates, as a sheet typed by hand has them
        vec![
            T(&g),
            T("Typed Care"),
            Blank,
            T("Active"),
            T("1 July 2024"),
            T("30/06/2027"),
        ],
    ])
}

fn csv(tag: &str) -> String {
    format!(
        "Registration Number,Legal Name,Registration Status,State,Registration Start Date,Registration End Date\r\n\
         JOBS{tag}C1,\"Care, With Comma\",Registered,NSW,2024-07-01,1-Jul-2027\r\n\
         JOBS{tag}C2,Suspended Care,Suspended,VIC,01/07/2024,\r\n\
         JOBS{tag}C3,Deregistered Care,Deregistered,QLD,,\r\n\
         JOBS{tag}C4,Blank Care,,WA,,\r\n\
         JOBS{tag}C5,Bad Date Care,Registered,SA,,31/02/2027\r\n"
    )
}

#[tokio::test]
async fn a_platform_administrator_refreshes_the_registers_as_the_screen_asks() {
    let _turn = TURN.lock().await;
    let r = registers().await;
    let tenant = r.tenant("Jobs Platform Ops").await;
    let admin = r.person(Some(tenant), &["platform_admin"]).await;
    // a workbook behind an address saved as `csv`: what it is comes from its bytes
    r.site.answer("/register.bin", 200, workbook(&r.tag));
    let (source, label) = r.source(&r.url("/register.bin"), true).await;

    let (status, answer) = r.refresh(Some(&admin.token), json!({})).await;
    assert_eq!(status, 200, "{answer}");
    assert_eq!(
        answer,
        json!({
            "ran": 1,
            "results": [{
                "program": "aged_care", "source": label, "ok": true, "rows": 4,
                "skipped": { "unknown_status": 2, "unreadable_date": 1, "duplicate": 0 },
            }],
            "revalidated": true,
            "revalidate_error": null,
            "status": "ran",
        })
    );
    let n = |i: u32| format!("JOBS{}{i}", r.tag);
    let row = |num: String, name: &str, status: &str, from: Option<&str>, to: Option<&str>| -> Row {
        (
            num,
            Some(name.into()),
            status.into(),
            from.map(Into::into),
            to.map(Into::into),
        )
    };
    assert_eq!(
        r.rows(&label).await,
        [
            row(
                n(1),
                "Approved Care",
                "registered",
                Some("2024-07-01"),
                Some("2027-06-30")
            ),
            row(
                n(2),
                "Lapsed Care",
                "registered",
                Some("2024-07-01"),
                Some("2025-06-30")
            ),
            row(n(3), "Revoked Care", "revoked", None, None),
            row(n(7), "Typed Care", "registered", Some("2024-07-01"), Some("2027-06-30")),
        ]
    );
    // the blank and unknown statuses, and the end that could not be read, are nowhere in the register
    let (left_out,): (i64,) =
        sqlx::query_as("select count(*) from public.provider_register where registration_number = any($1)")
            .bind(vec![n(4), n(5), n(6)])
            .fetch_one(&r.admin)
            .await
            .unwrap();
    assert_eq!(left_out, 0);
    // the business number as the sheet shows it
    let (abn,): (Option<String>,) =
        sqlx::query_as("select abn from public.provider_register where registration_number = $1")
            .bind(n(1))
            .fetch_one(&r.admin)
            .await
            .unwrap();
    assert_eq!(abn.as_deref(), Some("11111111111"));
    assert_eq!(r.last(source).await, (Some("ok".into()), None, Some(4)));
    // fetched as a browser, as the register sites require
    let asked = r.site.requests();
    assert_eq!(asked.len(), 1);
    assert!(asked[0].2["user-agent"].to_str().unwrap().starts_with("Mozilla/5.0"));

    // The same source now serves a CSV: read as CSV, and it replaces what that source loaded.
    r.site.answer("/register.bin", 200, csv(&r.tag));
    let (status, answer) = r.refresh(Some(&admin.token), json!({})).await;
    assert_eq!(status, 200, "{answer}");
    assert_eq!(answer["results"][0]["rows"], 3);
    assert_eq!(
        answer["results"][0]["skipped"],
        json!({ "unknown_status": 1, "unreadable_date": 1, "duplicate": 0 })
    );
    let rows = r.rows(&label).await;
    let statuses: Vec<(&str, &str, Option<&str>)> = rows
        .iter()
        .map(|(num, _, status, _, to)| (num.as_str(), status.as_str(), to.as_deref()))
        .collect();
    let c = |i: u32| format!("JOBS{}C{i}", r.tag);
    assert_eq!(
        statuses,
        [
            (c(1).as_str(), "registered", Some("2027-07-01")),
            (c(2).as_str(), "suspended", None),
            (c(3).as_str(), "revoked", None),
        ]
    );
    assert_eq!(rows[0].1.as_deref(), Some("Care, With Comma"));
    r.switch(source, false).await;
    r.done().await;
}

#[tokio::test]
async fn only_a_platform_administrator_with_a_live_session_may_refresh_and_only_with_an_empty_request() {
    let _turn = TURN.lock().await;
    let r = registers().await;
    let tenant = r.tenant("Jobs Refusals").await;
    let platform = r.person(Some(tenant), &["platform_admin"]).await;
    let company = r.person(Some(tenant), &["company_admin"]).await;
    let ended = r.person(Some(tenant), &["platform_admin"]).await;
    r.sign_out(&ended).await;

    let (status, answer) = r.refresh(None, json!({})).await;
    assert_eq!((status.as_u16(), answer), (401, json!({ "error": "Unauthorized" })));
    assert_eq!(
        r.refresh(Some(ANON_KEY), json!({})).await.0,
        axum::http::StatusCode::UNAUTHORIZED
    );
    let (status, answer) = r.refresh(Some(&company.token), json!({})).await;
    assert_eq!((status.as_u16(), answer), (403, json!({ "error": "forbidden" })));
    assert_eq!(r.refresh(Some(&ended.token), json!({})).await.0, 401);

    // The API-only modes are gone: a file at an address the caller chose, and a source by id, are refused
    // before anything is fetched.
    let ad_hoc = json!({ "program": "aged_care", "url": r.url("/ad-hoc.csv"), "source_label": "official" });
    let (status, answer) = r.refresh(Some(&platform.token), ad_hoc).await;
    assert_eq!(
        (status.as_u16(), answer["error"].as_str()),
        (400, Some("unsupported_request"))
    );
    assert!(answer["detail"].as_str().unwrap().contains("takes no options"));
    let by_id = json!({ "source_id": Uuid::new_v4() });
    assert_eq!(r.refresh(Some(&platform.token), by_id).await.0, 400);
    for body in [json!(null), json!([]), json!("x"), json!({ "dry_run": true })] {
        assert_eq!(r.refresh(Some(&platform.token), body.clone()).await.0, 400, "{body}");
    }
    let huge = json!({ "x": "y".repeat(10_000) });
    assert_eq!(r.refresh(Some(&platform.token), huge).await.0, 413);
    assert!(r.site.requests().is_empty(), "nothing was fetched");
    r.done().await;
}

#[tokio::test]
async fn addresses_that_are_not_public_and_files_that_cannot_be_used_change_nothing_and_repeat_nothing() {
    let _turn = TURN.lock().await;
    let r = registers().await;
    let tenant = r.tenant("Jobs Platform").await;
    let admin = r.person(Some(tenant), &["platform_admin"]).await;
    let secret = format!("SECRET-{}", r.tag);
    // a good load first: a failure must leave it as it is
    r.site.answer("/good.csv", 200, csv(&r.tag));
    let (source, label) = r.source(&r.url("/good.csv"), true).await;
    assert_eq!(r.refresh(Some(&admin.token), json!({})).await.0, 200);
    let loaded = r.rows(&label).await;
    assert_eq!(loaded.len(), 3);

    r.site
        .redirect("/to-inside", 302, &format!("https://{}/register.csv", r.inside));
    r.site
        .redirect("/to-plain", 301, &format!("http://{}/good.csv", r.host));
    r.site.redirect("/moved", 302, "/good.csv");
    r.site.answer("/huge.csv", 200, vec![b'x'; 33 * 1024 * 1024]);
    r.site.answer(
        "/secret.csv",
        200,
        format!("{secret} Number,{secret} Name\n{secret}1,{secret} Care\n"),
    );
    r.site.answer(
        "/no-status.xlsx",
        200,
        xlsx(&[
            vec![C::T("Registration Number"), C::T(&secret)],
            vec![C::T("JOBSX1"), C::T(&secret)],
        ]),
    );
    r.site.answer(
        "/page",
        200,
        format!("<!DOCTYPE html><html><title>{secret}</title></html>"),
    );
    r.site.answer("/gone.csv", 404, secret.clone());

    let not_allowed = "the address is not allowed: only public https:// addresses are fetched";
    let cases = [
        ("https://10.0.0.1/register.csv".to_string(), not_allowed.to_string()),
        (
            "https://169.254.169.254/latest/meta-data".to_string(),
            not_allowed.to_string(),
        ),
        (format!("https://{}/register.csv", r.inside), not_allowed.to_string()),
        (r.url("/to-inside"), not_allowed.to_string()),
        (r.url("/to-plain"), not_allowed.to_string()),
        (format!("http://{}/good.csv", r.host), not_allowed.to_string()),
        (
            r.url("/huge.csv"),
            "fetch failed: the file is larger than 32 MB".to_string(),
        ),
        (r.url("/gone.csv"), "fetch failed: HTTP 404".to_string()),
        (
            r.url("/secret.csv"),
            "no registration-number column was found".to_string(),
        ),
        (
            r.url("/no-status.xlsx"),
            "no registration-status column was found, so no row's status could be known".to_string(),
        ),
        (
            r.url("/page"),
            "the address gave a web page, not a CSV or XLSX file".to_string(),
        ),
    ];
    {
        let _platform = r.platform(tenant).await;
        for (url, why) in &cases {
            sqlx::query("update public.provider_register_sources set url = $2 where id = $1")
                .bind(source)
                .bind(url)
                .execute(&r.admin)
                .await
                .unwrap();
            let (status, answer) = r.refresh(Some(&admin.token), json!({})).await;
            assert_eq!(status, 207, "{url}: {answer}");
            assert_eq!(
                answer,
                json!({
                    "ran": 1,
                    "results": [{ "program": "aged_care", "source": label, "ok": false, "error": why }],
                    "revalidated": false,
                    "revalidate_error": null,
                    "status": "failed",
                }),
                "{url}"
            );
            assert_eq!(
                r.last(source).await,
                (Some("error".into()), Some(why.clone()), Some(3)),
                "{url}"
            );
            assert_eq!(r.rows(&label).await, loaded, "{url}: the register is as it was");
        }
    }
    // the platform's administrators were told each time, in the service's own words
    let told = r.notifications(admin.id).await;
    assert_eq!(told.len(), cases.len());
    for ((title, message, link), (_, why)) in told.iter().zip(&cases) {
        assert_eq!(title, "Provider register refresh failed (aged_care)");
        assert_eq!(
            message.as_deref(),
            Some(format!("Could not refresh the aged_care register from {label}: {why}. The previous register data is unchanged.").as_str())
        );
        assert_eq!(link.as_deref(), Some("/admin/ndis-providers"));
    }
    // nothing of a file anywhere
    let stored: Vec<(String,)> = sqlx::query_as(
        "select coalesce(last_error, '') from public.provider_register_sources where id = $1 \
         union all select coalesce(message, '') from public.notifications where user_id = $2",
    )
    .bind(source)
    .bind(admin.id)
    .fetch_all(&r.admin)
    .await
    .unwrap();
    assert!(stored.iter().all(|(text,)| !text.contains("SECRET")));
    // the private address was never asked, and a redirect to one not followed
    assert_eq!(r.site.asked("/register.csv"), 0);

    // a redirect to a public address is followed, checked like the first
    sqlx::query("update public.provider_register_sources set url = $2 where id = $1")
        .bind(source)
        .bind(r.url("/moved"))
        .execute(&r.admin)
        .await
        .unwrap();
    let (status, answer) = r.refresh(Some(&admin.token), json!({})).await;
    assert_eq!(
        (status.as_u16(), &answer["results"][0]["ok"]),
        (200, &json!(true)),
        "{answer}"
    );
    assert_eq!(r.last(source).await, (Some("ok".into()), None, Some(3)));
    r.switch(source, false).await;
    r.done().await;
}

#[tokio::test]
async fn the_quarterly_job_runs_it_here() {
    let _turn = TURN.lock().await;
    let r = registers().await;
    let scheduled = Scheduled::new(r.state.clone());
    assert!(scheduled.has("refresh-provider-register"));
    // the schema's job is a post to it, read as one
    let (command,): (String,) =
        sqlx::query_as("select command from cron.job where jobname = 'refresh-provider-register-quarterly'")
            .fetch_one(&r.admin)
            .await
            .unwrap();
    assert_eq!(posted_function(&command), Some("refresh-provider-register"));

    // with no source switched on, a run does nothing and is not a failure
    let active: i64 = sqlx::query_scalar("select count(*) from public.provider_register_sources where is_active")
        .fetch_one(&r.admin)
        .await
        .unwrap();
    if active == 0 {
        assert_eq!(scheduled.call("refresh-provider-register").await, Ok(()));
    }
    r.site.answer("/quarterly.csv", 200, csv(&r.tag));
    let (source, label) = r.source(&r.url("/quarterly.csv"), true).await;
    assert_eq!(scheduled.call("refresh-provider-register").await, Ok(()));
    assert_eq!(r.rows(&label).await.len(), 3);
    // a source that fails makes the run a failure, said in the service's own words
    r.site.answer("/quarterly.csv", 500, "upstream error");
    assert_eq!(
        scheduled.call("refresh-provider-register").await,
        Err("aged_care: fetch failed: HTTP 500".to_string())
    );
    r.switch(source, false).await;
    r.done().await;
}

#[tokio::test]
async fn one_refresh_runs_at_a_time_and_a_dropped_request_does_not_stop_it() {
    let _turn = TURN.lock().await;
    let r = registers().await;
    let tenant = r.tenant("Jobs Platform Lock").await;
    let admin = r.person(Some(tenant), &["platform_admin"]).await;
    r.site.answer("/locked.csv", 200, csv(&r.tag));
    let (source, label) = r.source(&r.url("/locked.csv"), true).await;
    let lock = "hashtextextended('provider-register:refresh', 0)";

    // another refresh (the quarterly job's, say) holds the lock: the button is told so, and nothing is fetched
    let mut holder = r.admin.acquire().await.unwrap();
    sqlx::query(sqlx::AssertSqlSafe(format!("select pg_advisory_lock({lock})")))
        .execute(&mut *holder)
        .await
        .unwrap();
    let (status, answer) = r.refresh(Some(&admin.token), json!({})).await;
    sqlx::query(sqlx::AssertSqlSafe(format!("select pg_advisory_unlock({lock})")))
        .execute(&mut *holder)
        .await
        .unwrap();
    drop(holder);
    assert_eq!(
        (status.as_u16(), answer["error"].as_str()),
        (409, Some("refresh_running")),
        "{answer}"
    );
    assert_eq!(r.site.asked("/locked.csv"), 0);
    assert!(r.rows(&label).await.is_empty());

    // The request is dropped while the file is still arriving (a closed tab, a proxy's time-out): the refresh
    // still loads, records its outcome and lets the lock go.
    r.site
        .slow
        .lock()
        .unwrap()
        .insert("/locked.csv".into(), std::time::Duration::from_secs(2));
    let dropped = tokio::time::timeout(
        std::time::Duration::from_millis(300),
        r.refresh(Some(&admin.token), json!({})),
    )
    .await;
    assert!(dropped.is_err(), "the request was still waiting when it was dropped");
    for _ in 0..100 {
        if r.last(source).await.0.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert_eq!(r.last(source).await.0.as_deref(), Some("ok"));
    assert_eq!(r.rows(&label).await.len(), 3);
    r.site.slow.lock().unwrap().clear();
    for _ in 0..50 {
        let (status, _) = r.refresh(Some(&admin.token), json!({})).await;
        if status != 409 {
            assert_eq!(status, 200);
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    r.done().await;
}
