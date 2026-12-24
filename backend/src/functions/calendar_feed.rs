//! `calendar-feed`: a private calendar (ICS) at `/functions/v1/calendar-feed/<token>.ics` (P11).
//!
//! Calendar apps subscribe to the URL and fetch it without signing in, so the token in the path is the only key (the
//! request trace redacts it: `crate::loggable_path`). All the work is in the database (`calendar_feed_ics`, service role
//! only): it checks the token's hash, the feed's maker and calendar, and the rate limits (per feed, and misses per
//! network), and builds the ICS. This route passes the token and the caller's network, and answers 200 `text/calendar`,
//! 404 for any token that does not open a feed (unknown, revoked or malformed, never which), 429 when rate-limited, or
//! 503 when the database fails. It is the same as the `calendar-feed` edge function it replaces.

use crate::AppState;
use crate::net::ClientIp;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::Value;

/// The token from the last path segment, with or without `.ics`.
pub(crate) fn feed_token(segment: &str) -> &str {
    segment.strip_suffix(".ics").unwrap_or(segment)
}

/// What the database said, as the response the calendar app gets.
pub(crate) fn answer(result: Option<Value>) -> Response {
    let status = result
        .as_ref()
        .and_then(|v| v.get("status"))
        .and_then(Value::as_str)
        .unwrap_or("");
    match status {
        "ok" => {
            // no body is a failure, never an empty calendar (which would wipe the subscriber's events)
            let Some(body) = result.as_ref().and_then(|v| v.get("body")).and_then(Value::as_str) else {
                return unavailable();
            };
            let mut response = body.to_owned().into_response();
            let headers = response.headers_mut();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/calendar; charset=utf-8"),
            );
            headers.insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("inline; filename=\"protectorcare.ics\""),
            );
            // a private feed: never kept by a shared cache
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=300"));
            headers.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
            response
        }
        "rate_limited" => {
            let mut response = (StatusCode::TOO_MANY_REQUESTS, "Too many requests\n").into_response();
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("3600"));
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response
        }
        _ => not_found(),
    }
}

fn unavailable() -> Response {
    let mut response = (
        StatusCode::SERVICE_UNAVAILABLE,
        "Calendar unavailable, try again later\n",
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::RETRY_AFTER, HeaderValue::from_static("300"));
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn not_found() -> Response {
    let mut response = (StatusCode::NOT_FOUND, "Not found\n").into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub(crate) async fn handle(State(state): State<AppState>, ip: ClientIp, Path(segment): Path<String>) -> Response {
    let token = feed_token(&segment);
    let result: Result<Option<Value>, sqlx::Error> = async {
        let mut tx = state.pool.begin().await?;
        super::as_service(&mut tx).await?;
        let value: Option<Value> = sqlx::query_scalar("select public.calendar_feed_ics($1, $2)")
            .bind(token)
            .bind(&ip.bucket)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(value)
    }
    .await;
    match result {
        Ok(value) => answer(value),
        Err(e) => {
            tracing::error!(error = %e, "calendar-feed: lookup failed");
            unavailable()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_token_is_the_last_segment_with_or_without_ics() {
        assert_eq!(feed_token("pcf_abc.ics"), "pcf_abc");
        assert_eq!(feed_token("pcf_abc"), "pcf_abc");
    }

    #[test]
    fn a_feed_is_served_as_a_private_calendar() {
        let r = answer(Some(
            json!({ "status": "ok", "body": "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" }),
        ));
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()[header::CONTENT_TYPE], "text/calendar; charset=utf-8");
        assert_eq!(r.headers()[header::CACHE_CONTROL], "private, max-age=300");
    }

    #[test]
    fn anything_but_a_feed_is_the_same_not_found() {
        for v in [
            Some(json!({ "status": "not_found" })),
            Some(json!({ "status": "weird" })),
            Some(json!({})),
            None,
        ] {
            let r = answer(v);
            assert_eq!(r.status(), StatusCode::NOT_FOUND);
            assert_eq!(r.headers()[header::CACHE_CONTROL], "no-store");
        }
    }

    #[test]
    fn a_rate_limit_says_when_to_come_back() {
        let r = answer(Some(json!({ "status": "rate_limited" })));
        assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(r.headers()[header::RETRY_AFTER], "3600");
        assert_eq!(r.headers()[header::CACHE_CONTROL], "no-store");
    }

    #[test]
    fn a_feed_without_a_body_is_unavailable_not_empty() {
        for v in [
            json!({ "status": "ok" }),
            json!({ "status": "ok", "body": null }),
            json!({ "status": "ok", "body": 7 }),
        ] {
            let r = answer(Some(v));
            assert_eq!(r.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(r.headers()[header::CACHE_CONTROL], "no-store");
        }
    }
}
