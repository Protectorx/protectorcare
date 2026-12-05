//! The bridge to the data API.
//!
//! While screens still query tables directly, those queries are served by PostgREST (an open-source server that
//! turns HTTP requests into SQL under the caller's database role). It is never exposed on its own: every request
//! comes through here, so it gets the same token and live-session checks as the rest of the API. As endpoints
//! move into this service, traffic through the bridge shrinks, and it is removed when none is left.
//!
//! What the bridge guarantees:
//! - Only a token this service accepts is passed on, and such a token always names the `authenticated` role
//!   (`auth::Caller`). The data API's own database login cannot become any stronger role, and it re-checks the
//!   session itself (`auth.rest_pre_request`), so neither side relies on the other alone.
//! - The upstream address is fixed by configuration. A request path is passed on segment by segment, encoded, so
//!   no character in it can change the host, cut off the query, or climb out of the configured base path.
//! - Only headers the data API understands are forwarded, in either direction, and a redirect from upstream is
//!   never passed back.
//! - Every upstream call has a time limit. Signed-out and signed-in callers have separate allowances of
//!   requests in flight, so anonymous traffic cannot use up what signed-in users need. A response is streamed
//!   through, not held in memory, and cut off past a size limit.

use crate::{AppState, auth::Caller, error::ApiError};
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{Path, RawQuery, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use futures_util::StreamExt;

/// Request headers the data API understands. Nothing else from the caller is passed on.
pub const FORWARDED_REQUEST_HEADERS: [&str; 8] = [
    "accept",
    "content-type",
    "prefer",
    "range",
    "range-unit",
    "accept-profile",
    "content-profile",
    "x-client-info",
];
/// Response headers the browser client reads. `Location` is not among them: nothing here redirects.
pub const FORWARDED_RESPONSE_HEADERS: [&str; 5] = [
    "content-type",
    "content-range",
    "content-location",
    "preference-applied",
    "range-unit",
];
/// The most the bridge passes through of one response before cutting it off.
pub const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
/// Requests to the data API in flight at once, for signed-in callers and for signed-out callers separately.
pub const MAX_IN_FLIGHT_SIGNED_IN: usize = 96;
pub const MAX_IN_FLIGHT_ANON: usize = 16;
/// How long a request waits for a place before the caller is asked to retry.
pub const SLOT_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

pub fn router() -> Router<AppState> {
    // No route for the bare root: that is the data API's description of every table and function.
    Router::new().route("/{*path}", any(forward))
}

fn unavailable() -> ApiError {
    ApiError::refused(
        StatusCode::BAD_GATEWAY,
        "upstream_unavailable",
        "The data service is unavailable",
    )
}

/// The upstream URL for a request path: the configured base plus each path segment, percent-encoded.
fn upstream_url(base: &str, path: &str, query: Option<&str>) -> Result<reqwest::Url, ApiError> {
    let not_found = || ApiError::refused(StatusCode::NOT_FOUND, "not_found", "Not found");
    let mut url = reqwest::Url::parse(base).map_err(|_| ApiError::Internal)?;
    let segments: Vec<&str> = path.split('/').collect();
    if segments
        .iter()
        .any(|s| s.is_empty() || *s == "." || *s == ".." || s.chars().any(char::is_control))
    {
        return Err(not_found());
    }
    url.path_segments_mut()
        .map_err(|_| ApiError::Internal)?
        .pop_if_empty()
        .extend(segments);
    url.set_query(query.filter(|q| !q.is_empty()));
    url.set_fragment(None);
    Ok(url)
}

async fn forward(
    State(state): State<AppState>,
    Path(path): Path<String>,
    method: Method,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
    caller: Caller,
    body: Bytes,
) -> Result<Response, ApiError> {
    let Some(base) = state.config.postgrest_url.as_deref() else {
        return Err(ApiError::refused(StatusCode::NOT_FOUND, "not_found", "Not found"));
    };
    let url = upstream_url(base, &path, query.as_deref())?;

    let mut request = state.http.request(method, url).body(body);
    for name in FORWARDED_REQUEST_HEADERS {
        if let Some(value) = headers.get(name) {
            request = request.header(name, value);
        }
    }
    // A signed-in caller's token goes on unchanged, once its session is known to be alive. An anonymous caller is
    // sent with no token at all (the public key the browser sends is not one the data API should see).
    if let Some(signed_in) = caller.signed_in {
        let (active,): (bool,) = sqlx::query_as("select auth.session_active($1, $2)")
            .bind(signed_in.session_id)
            .bind(signed_in.user_id)
            .fetch_one(&state.pool)
            .await?;
        if !active {
            return Err(ApiError::session_ended());
        }
        if let Some(authorization) = headers.get(header::AUTHORIZATION) {
            request = request.header(header::AUTHORIZATION, authorization);
        }
    }

    // A place in the queue for this kind of caller, taken only now that nothing else can delay the request, and
    // held until the last byte of the response has gone (it travels inside the response stream below).
    let slots = if caller.signed_in.is_some() {
        &state.rest_slots
    } else {
        &state.rest_slots_anon
    };
    let Ok(Ok(slot)) = tokio::time::timeout(SLOT_WAIT, slots.clone().acquire_owned()).await else {
        return Err(ApiError::refused(
            StatusCode::SERVICE_UNAVAILABLE,
            "over_request_rate_limit",
            "Busy. Try again shortly.",
        ));
    };

    let upstream = request.send().await.map_err(|e| {
        tracing::error!(error = %e, "data API unreachable");
        unavailable()
    })?;
    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if status.is_redirection() {
        tracing::error!(%status, "data API answered with a redirect");
        return Err(unavailable());
    }
    let mut response_headers = HeaderMap::new();
    for name in FORWARDED_RESPONSE_HEADERS {
        if let Some(value) = upstream.headers().get(name)
            && let Ok(value) = HeaderValue::from_bytes(value.as_bytes())
        {
            response_headers.insert(HeaderName::from_static(name), value);
        }
    }
    // the caller chooses the response type (Accept), so the browser must not guess a different one
    response_headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));

    let mut passed = 0usize;
    let stream = upstream.bytes_stream().map(move |chunk| {
        let _held = &slot;
        let chunk = chunk.map_err(|e| std::io::Error::other(e.to_string()))?;
        passed += chunk.len();
        if passed > MAX_RESPONSE_BYTES {
            tracing::warn!("data API response over the size limit: cut off");
            return Err(std::io::Error::other("response over the size limit"));
        }
        Ok::<_, std::io::Error>(chunk)
    });
    Ok((status, response_headers, Body::from_stream(stream)).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(path: &str, query: Option<&str>) -> Result<String, StatusCode> {
        upstream_url("http://127.0.0.1:3000/base", path, query)
            .map(String::from)
            .map_err(|e| match e {
                ApiError::Refused { status, .. } => status,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            })
    }

    #[test]
    fn a_path_is_passed_on_segment_by_segment() {
        assert_eq!(
            url("profiles", Some("select=id&id=eq.1")).unwrap(),
            "http://127.0.0.1:3000/base/profiles?select=id&id=eq.1"
        );
        assert_eq!(
            url("rpc/my_mfa_status", None).unwrap(),
            "http://127.0.0.1:3000/base/rpc/my_mfa_status"
        );
        assert_eq!(
            url("profiles", Some("")).unwrap(),
            "http://127.0.0.1:3000/base/profiles"
        );
    }

    #[test]
    fn no_character_in_a_path_can_cut_the_query_change_the_host_or_climb_out() {
        // what axum hands over after decoding %23, %3F, %2F and friends
        assert_eq!(
            url("profiles#", Some("id=eq.1")).unwrap(),
            "http://127.0.0.1:3000/base/profiles%23?id=eq.1"
        );
        assert_eq!(
            url("profiles?select=*", Some("id=eq.1")).unwrap(),
            "http://127.0.0.1:3000/base/profiles%3Fselect=*?id=eq.1"
        );
        assert_eq!(
            url("@evil.example.test", None).unwrap(),
            "http://127.0.0.1:3000/base/@evil.example.test"
        );
        assert_eq!(url("a b", None).unwrap(), "http://127.0.0.1:3000/base/a%20b");
        for bad in [
            "a\r\nb",
            "a\tb",
            "a\0b",
            "..",
            "../admin",
            "profiles/..",
            "a/../../b",
            ".",
            "a//b",
            "/profiles",
            "profiles/",
            "",
        ] {
            assert_eq!(url(bad, None), Err(StatusCode::NOT_FOUND), "{bad:?}");
        }
        // a base with no path works the same way
        let u = upstream_url("http://127.0.0.1:3000", "profiles", None).map(String::from);
        assert_eq!(u.ok().as_deref(), Some("http://127.0.0.1:3000/profiles"));
    }
}
