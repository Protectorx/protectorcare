//! `ndis-price-catalogue`: the NDIS Support Catalogue's price limits as they stand today, for the public price search
//! and plan budget calculator pages (`/ndis/price-search`, `/ndis/plan-budget-calculator`). No sign-in.
//!
//! New on this service (there is no edge function of this name). It reads one table only, the national catalogue
//! `ndis.papl_catalogue` (the same for every organisation, loaded from the NDIA's published file), and only the
//! columns listed in `COLUMNS`. Nothing an organisation keeps is read: not its own price guide (`ndis_price_guide`),
//! nor anything else, so whoever calls this learns nothing about any organisation.
//!
//! - The items are those in effect on today's date in Sydney, one per item number (the newest version in effect, as
//!   `ndis_price_cap` picks it), ordered by item number character by character (whatever the database's
//!   collation). Each says which catalogue version it comes from, and `price_lists` gives each version's source
//!   document, the date it took effect and how many items it gives.
//! - Rows are lists in the order `columns` names, so the document stays small (about 120 KB for the 2026-27
//!   catalogue's 976 items). A price is a number, or `null` where the catalogue sets none (quotable items, and items
//!   with no price limit).
//! - Anonymous visitors cannot make it read the database more than once in a while: the document is built at most
//!   once every ten minutes, by one build at a time, and every other request is served the last one built, also
//!   while a newer one is being built and after a build fails (tried again after half a minute, not on every
//!   request). Only before anything has been built does a request wait for the build, and a failure then answers
//!   503. A build runs in a task of its own, so a visitor who leaves does not cancel it. The read is a read-only
//!   transaction with short time limits.

use crate::AppState;
use crate::error::ApiError;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use chrono::NaiveDate;
use serde_json::{Map, Value, json};
use std::time::{Duration, Instant};

/// How long a document that was built is served before it is built again.
const FRESH: Duration = Duration::from_secs(600);
/// After a failed build, how long the last document (or 503, before there is one) is served before it is tried again.
const RETRY: Duration = Duration::from_secs(30);
/// How long browsers and shared caches may keep it.
const CACHE_CONTROL: &str = "public, max-age=600";
/// More items than the catalogue has ever had (976 in 2026-27): a bound on the rows one build returns.
const MAX_ITEMS: i64 = 10_000;
/// The order of each item's fields in `items`.
const COLUMNS: [&str; 11] = [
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

/// The last document built, if any, and until when it is served before a new one is built.
#[derive(Default)]
pub(crate) struct Cache {
    last: std::sync::Mutex<Option<(Instant, Option<Bytes>)>>,
    /// Held by the one request building a new document.
    building: tokio::sync::Mutex<()>,
}

impl Cache {
    fn read(&self) -> Option<(Instant, Option<Bytes>)> {
        self.last.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    fn write(&self, until: Instant, body: Option<Bytes>) {
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = Some((until, body));
    }
}

type Row = (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<bool>,
    Option<f64>,
    Option<f64>,
    Option<f64>,
    NaiveDate,
    String,
    String,
    Option<String>,
);

/// `GET /functions/v1/ndis-price-catalogue`.
pub(crate) async fn handle(State(state): State<AppState>) -> Response {
    // In a task of its own: a build a visitor starts is finished and kept even if they leave before it ends.
    let body = tokio::spawn(current(state)).await.unwrap_or_else(|e| {
        tracing::error!(error = %e, "ndis-price-catalogue: build task failed");
        None
    });
    let Some(body) = body else {
        return ApiError::refused(
            StatusCode::SERVICE_UNAVAILABLE,
            "price_list_unavailable",
            "The price list is not available right now",
        )
        .into_response();
    };
    let mut response = body.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(CACHE_CONTROL));
    response
}

/// The document to serve: the last one built while it is fresh; otherwise one request builds a new one while the
/// others are served the last (or, before there is one, wait for the build).
async fn current(state: AppState) -> Option<Bytes> {
    let cache = &state.price_catalogue;
    let stale = match cache.read() {
        Some((until, body)) if Instant::now() < until => return body,
        Some((_, body)) => body,
        None => None,
    };
    let _building = match cache.building.try_lock() {
        Ok(guard) => guard,
        // someone else is building: serve the last document, or wait for the first one
        Err(_) if stale.is_some() => return stale,
        Err(_) => {
            let _wait = cache.building.lock().await;
            return cache.read().and_then(|(_, body)| body);
        }
    };
    // another request may have finished a build between the read and the lock
    if let Some((until, body)) = cache.read()
        && Instant::now() < until
    {
        return body;
    }
    match build(&state).await {
        Ok(document) => {
            let body = Some(Bytes::from(document.to_string()));
            cache.write(Instant::now() + FRESH, body.clone());
            body
        }
        Err(e) => {
            tracing::error!(error = %e, "ndis-price-catalogue: catalogue not read");
            cache.write(Instant::now() + RETRY, stale.clone());
            stale
        }
    }
}

/// Read the catalogue and make the document. As the service, since the table is the service's alone (no policy
/// lets anyone else read it), in a read-only transaction that is never committed.
async fn build(state: &AppState) -> Result<Value, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query("set transaction read only").execute(&mut *tx).await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '5s', true), \
                set_config('lock_timeout', '1s', true), set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    let (as_of,): (NaiveDate,) = sqlx::query_as("select (now() at time zone 'Australia/Sydney')::date")
        .fetch_one(&mut *tx)
        .await?;
    let rows: Vec<Row> = sqlx::query_as(
        "select item_number, item_name, registration_group, category_number, unit, quotable, \
                price_national::float8, price_remote::float8, price_very_remote::float8, effective_from, \
                catalogue_version, source, category_name \
           from (select distinct on (c.item_number) c.* from ndis.papl_catalogue c \
                  where c.effective_from <= $1 and (c.effective_to is null or c.effective_to >= $1) \
                  order by c.item_number, c.effective_from desc) current \
          order by item_number collate \"C\" \
          limit $2",
    )
    .bind(as_of)
    .bind(MAX_ITEMS)
    .fetch_all(&mut *tx)
    .await?;
    tx.rollback().await?;
    Ok(document(as_of, &rows))
}

/// The document for these rows (already one per item number, in order).
fn document(as_of: NaiveDate, rows: &[Row]) -> Value {
    // Each version once, with its source, earliest date and item count, newest first.
    let mut lists: Vec<(String, String, NaiveDate, u64)> = Vec::new();
    // Each category's name, as the newest item that names it gives it.
    let mut categories: std::collections::BTreeMap<String, (NaiveDate, String)> = Default::default();
    let mut items = Vec::with_capacity(rows.len());
    for (
        number,
        name,
        group,
        category,
        unit,
        quotable,
        national,
        remote,
        very_remote,
        from,
        version,
        source,
        category_name,
    ) in rows
    {
        match lists.iter_mut().find(|(v, s, _, _)| v == version && s == source) {
            Some(list) => {
                list.2 = list.2.min(*from);
                list.3 += 1;
            }
            None => lists.push((version.clone(), source.clone(), *from, 1)),
        }
        if let (Some(category), Some(category_name)) = (category, category_name) {
            let newer = categories.get(category).is_none_or(|(at, _)| *from > *at);
            if newer {
                categories.insert(category.clone(), (*from, category_name.clone()));
            }
        }
        items.push(json!([
            number,
            name,
            group,
            category,
            unit,
            quotable.unwrap_or(false),
            national,
            remote,
            very_remote,
            from.to_string(),
            version,
        ]));
    }
    lists.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    let price_lists: Vec<Value> = lists
        .into_iter()
        .map(|(version, source, from, count)| {
            json!({ "version": version, "source": source, "effective_from": from.to_string(), "items": count })
        })
        .collect();
    let categories: Map<String, Value> = categories
        .into_iter()
        .map(|(number, (_, name))| (number, Value::String(name)))
        .collect();
    json!({
        "as_of": as_of.to_string(),
        "price_lists": price_lists,
        "categories": categories,
        "columns": COLUMNS,
        "items": items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }

    fn row(number: &str, from: &str, version: &str, category: Option<(&str, &str)>, prices: [Option<f64>; 3]) -> Row {
        (
            number.into(),
            Some(format!("Item {number}")),
            Some("0107".into()),
            category.map(|c| c.0.into()),
            Some("H".into()),
            None,
            prices[0],
            prices[1],
            prices[2],
            day(from),
            version.into(),
            format!("Catalogue {version}"),
            category.map(|c| c.1.into()),
        )
    }

    #[test]
    fn the_document_lists_items_in_columns_and_groups_versions_and_categories() {
        let rows = vec![
            row(
                "01_011_0107_1_1",
                "2026-07-01",
                "2026-27",
                Some(("1", "Daily Life")),
                [Some(73.58), Some(103.01), Some(110.37)],
            ),
            row(
                "01_012_0107_1_1",
                "2026-07-03",
                "2026-27",
                Some(("1", "Daily Life, renamed")),
                [None, None, None],
            ),
            row(
                "07_002_0106_8_3",
                "2026-12-01",
                "2026-27b",
                Some(("7", "Support Coordination")),
                [Some(100.14), Some(140.2), Some(150.21)],
            ),
            row(
                "99_999_0000_0_0",
                "2026-07-01",
                "2026-27",
                None,
                [Some(1.0), Some(1.0), Some(1.0)],
            ),
        ];
        let d = document(day("2026-12-20"), &rows);
        assert_eq!(d["as_of"], "2026-12-20");
        assert_eq!(d["columns"], json!(COLUMNS));
        assert_eq!(
            d["price_lists"],
            json!([
                { "version": "2026-27b", "source": "Catalogue 2026-27b", "effective_from": "2026-12-01", "items": 1 },
                { "version": "2026-27", "source": "Catalogue 2026-27", "effective_from": "2026-07-01", "items": 3 },
            ])
        );
        // the newest item naming a category gives its name; an item with no category adds none
        assert_eq!(
            d["categories"],
            json!({ "1": "Daily Life, renamed", "7": "Support Coordination" })
        );
        assert_eq!(
            d["items"][0],
            json!([
                "01_011_0107_1_1",
                "Item 01_011_0107_1_1",
                "0107",
                "1",
                "H",
                false,
                73.58,
                103.01,
                110.37,
                "2026-07-01",
                "2026-27"
            ])
        );
        assert_eq!(d["items"][1][6], Value::Null);
        assert_eq!(d["items"][3][3], Value::Null);
        assert_eq!(d["items"].as_array().unwrap().len(), 4);
        // compact: no spaces after separators
        assert!(d.to_string().contains("\"0107\",\"1\",\"H\",false,73.58"));
    }

    #[test]
    fn an_empty_catalogue_is_an_empty_document() {
        let d = document(day("2026-12-20"), &[]);
        assert_eq!(d["items"], json!([]));
        assert_eq!(d["price_lists"], json!([]));
        assert_eq!(d["categories"], json!({}));
    }
}
