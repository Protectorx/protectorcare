//! Who is on the other end of a public request: the visitor's network address, and Cloudflare Turnstile (the spam
//! check on public forms).

use crate::AppState;
use crate::functions::FnError;
use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::StatusCode;
use axum::http::request::Parts;
use serde_json::{Value, json};
use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};

/// The visitor's address, for rate limits. `unknown` when it cannot be told, so such requests share one allowance
/// instead of escaping the limit.
pub(crate) struct ClientIp(pub String);

pub(crate) const UNKNOWN_IP: &str = "unknown";

/// The address the hosting layer reported in `value`: the last entry of a comma-separated list, which is the one
/// written by the layer nearest to this service. Earlier entries are whatever the sender typed.
fn reported_address(value: &str) -> Option<IpAddr> {
    value.rsplit(',').next()?.trim().parse().ok()
}

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let ip = match &state.config.client_ip_header {
            // The header is trusted only because the operator said every request passes through the layer that
            // sets it. If it is missing or unreadable the address is unknown, never the connection's own (that
            // would be the hosting layer's address, the same for everyone).
            Some(name) => parts
                .headers
                .get_all(name.as_str())
                .iter()
                .next_back()
                .and_then(|v| v.to_str().ok())
                .and_then(reported_address),
            None => parts
                .extensions
                .get::<ConnectInfo<SocketAddr>>()
                .map(|ConnectInfo(addr)| addr.ip()),
        };
        Ok(Self(ip.map_or_else(|| UNKNOWN_IP.into(), |ip| ip.to_string())))
    }
}

fn refused(status: StatusCode, error: &str, message: &str) -> FnError {
    FnError::with_body(status, json!({ "error": error, "message": message }))
}

const TRY_AGAIN: &str = "The verification check failed. Please complete it again and resubmit.";

/// Check a Turnstile answer with Cloudflare. With no secret configured the check is skipped (the form stays open
/// and its rate limits still apply). With one, it fails closed: no token, Cloudflare unreachable, or a token
/// Cloudflare does not accept for this form, and the request is refused with a message the visitor can act on.
pub(crate) async fn verify_turnstile(
    state: &AppState,
    token: Option<&Value>,
    ip: &str,
    expected_action: &str,
) -> Result<(), FnError> {
    let Some(secret) = state.config.turnstile_secret.as_deref() else {
        tracing::warn!("turnstile not configured: check skipped");
        return Ok(());
    };
    let token = token.and_then(Value::as_str).map(str::trim).unwrap_or_default();
    // Cloudflare tokens are at most 2048 characters.
    if token.is_empty() || token.len() > 2048 {
        return Err(refused(
            StatusCode::BAD_REQUEST,
            "captcha_required",
            "Please complete the verification check and try again.",
        ));
    }
    let mut form = vec![("secret", secret), ("response", token)];
    if ip != UNKNOWN_IP {
        form.push(("remoteip", ip));
    }
    let unavailable = || {
        refused(
            StatusCode::SERVICE_UNAVAILABLE,
            "captcha_unavailable",
            "We couldn't verify the spam check just now. Please try again in a minute. \
             Please email hello@prtcas.com.au and we'll help directly.",
        )
    };
    let answer = state
        .outbound
        .post(&state.config.turnstile_verify_url)
        .form(&form)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status);
    let body: Value = match answer {
        Ok(response) => response.json().await.map_err(|e| {
            tracing::error!(error = %e, "turnstile: unreadable answer");
            unavailable()
        })?,
        Err(e) => {
            // without_url: the address is configuration, but never log more of a request than its failure
            tracing::error!(error = %e.without_url(), "turnstile: verification unavailable");
            return Err(unavailable());
        }
    };
    if body.get("success").and_then(Value::as_bool) != Some(true) {
        let expired = body
            .get("error-codes")
            .and_then(Value::as_array)
            .is_some_and(|codes| codes.iter().any(|c| c == "timeout-or-duplicate"));
        return Err(refused(
            StatusCode::FORBIDDEN,
            "captcha_failed",
            if expired {
                "The verification check expired. Please complete it again and resubmit."
            } else {
                TRY_AGAIN
            },
        ));
    }
    // a token solved on another form is not an answer for this one
    if body
        .get("action")
        .and_then(Value::as_str)
        .is_some_and(|action| !action.is_empty() && action != expected_action)
    {
        return Err(refused(StatusCode::FORBIDDEN, "captcha_failed", TRY_AGAIN));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_is_the_last_one_reported() {
        let ip = |v| reported_address(v).map(|ip| ip.to_string());
        assert_eq!(ip("203.0.113.9").as_deref(), Some("203.0.113.9"));
        // what the sender typed comes first; the hosting layer appends what it saw
        assert_eq!(ip("10.0.0.1, 203.0.113.9").as_deref(), Some("203.0.113.9"));
        assert_eq!(ip("2001:db8::1").as_deref(), Some("2001:db8::1"));
        for bad in ["", "unknown", "203.0.113.9, ", "203.0.113.9:1234", "not an address"] {
            assert_eq!(ip(bad), None, "{bad:?}");
        }
    }
}
