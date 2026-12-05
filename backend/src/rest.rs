//! The bridge to the data API.
//!
//! While screens still query tables directly, those queries are served by PostgREST (an open-source server that
//! turns HTTP requests into SQL under the caller's database role). It is never exposed on its own: every request
//! comes through here, so it gets the same token and live-session checks as the rest of the API. As endpoints
//! move into this service, traffic through the bridge shrinks, and it is removed when none is left.

use crate::{AppState, auth::Caller, error::ApiError};
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::{HeaderMap, HeaderName, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::any;

/// Request headers the data API understands. Nothing else from the caller is passed on.
const FORWARDED_REQUEST_HEADERS: [&str; 8] = [
    "accept",
    "content-type",
    "prefer",
    "range",
    "range-unit",
    "accept-profile",
    "content-profile",
    "x-client-info",
];
/// Response headers the browser client reads.
const FORWARDED_RESPONSE_HEADERS: [&str; 6] = [
    "content-type",
    "content-range",
    "content-location",
    "location",
    "preference-applied",
    "range-unit",
];

pub fn router() -> Router<AppState> {
    Router::new().route("/", any(root)).route("/{*path}", any(forward))
}

async fn root(
    state: State<AppState>,
    method: Method,
    query: RawQuery,
    headers: HeaderMap,
    caller: Caller,
    body: Bytes,
) -> Result<Response, ApiError> {
    forward(state, Path(String::new()), method, query, headers, caller, body).await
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

    let mut url = format!("{}/{}", base.trim_end_matches('/'), path);
    if let Some(query) = query.filter(|q| !q.is_empty()) {
        url.push('?');
        url.push_str(&query);
    }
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

    let upstream = request.send().await.map_err(|e| {
        tracing::error!(error = %e, "data API unreachable");
        ApiError::refused(
            StatusCode::BAD_GATEWAY,
            "upstream_unavailable",
            "The data service is unavailable",
        )
    })?;
    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut response_headers = HeaderMap::new();
    for name in FORWARDED_RESPONSE_HEADERS {
        if let Some(value) = upstream.headers().get(name)
            && let Ok(value) = axum::http::HeaderValue::from_bytes(value.as_bytes())
        {
            response_headers.insert(HeaderName::from_static(name), value);
        }
    }
    let body = upstream.bytes().await.map_err(|e| {
        tracing::error!(error = %e, "data API response failed");
        ApiError::refused(
            StatusCode::BAD_GATEWAY,
            "upstream_unavailable",
            "The data service is unavailable",
        )
    })?;
    Ok((status, response_headers, body).into_response())
}
