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

/// The visitor's address. `unknown` when it cannot be told, so such requests share one allowance instead of
/// escaping the limit.
pub(crate) struct ClientIp {
    /// The address itself, for the spam check.
    pub address: String,
    /// What rate limits count under: the address, or for IPv6 its /64 network (one subscriber holds a whole /64,
    /// so counting single addresses there would count nothing).
    pub bucket: String,
}

/// The same address always in the same form: an IPv4 address written as IPv6 is that IPv4 address.
fn canonical(ip: IpAddr) -> IpAddr {
    ip.to_canonical()
}

pub(crate) fn bucket(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
        }
    }
}

/// For an IPv6 network (`ClientIp::bucket`, `a:b:c:d::/64`), the /56 it is in (what an ISP commonly gives one
/// household) and the /48 (what one subscriber may be given whole, and an ISP may number 256 households' /56s
/// from). `None` for an IPv4 address or `unknown`, which are limited as they are.
pub(crate) fn wider_networks(bucket: &str) -> Option<[String; 2]> {
    let prefix = bucket.strip_suffix("::/64")?;
    let mut groups = prefix.split(':');
    let (a, b, c, d) = (groups.next()?, groups.next()?, groups.next()?, groups.next()?);
    let d = u16::from_str_radix(d, 16).ok()? & 0xff00;
    Some([format!("{a}:{b}:{c}:{d:x}::/56"), format!("{a}:{b}:{c}::/48")])
}

impl ClientIp {
    /// The /56 and /48 an IPv6 network is in ([`wider_networks`]); `None` for an IPv4 address or `unknown`.
    pub(crate) fn wider(&self) -> Option<[String; 2]> {
        wider_networks(&self.bucket)
    }

    /// The widest network this visitor is counted under: an IPv6 address's /48, else the address itself (or
    /// `unknown`). For what one subscriber may hold at once, since one may be given a whole /48.
    pub(crate) fn widest(&self) -> String {
        self.wider().map_or_else(|| self.bucket.clone(), |[_, at_48]| at_48)
    }
}

pub(crate) const UNKNOWN_IP: &str = "unknown";

/// The address the hosting layer reported in `value`: the last entry of a comma-separated list, which is the one
/// written by the layer nearest to this service. Earlier entries are whatever the sender typed.
fn reported_address(value: &str) -> Option<IpAddr> {
    value.rsplit(',').next()?.trim().parse().ok().map(canonical)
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
                .map(|ConnectInfo(addr)| canonical(addr.ip())),
        };
        Ok(match ip {
            Some(ip) => Self {
                address: ip.to_string(),
                bucket: bucket(ip),
            },
            None => Self {
                address: UNKNOWN_IP.into(),
                bucket: UNKNOWN_IP.into(),
            },
        })
    }
}

fn refused(status: StatusCode, error: &str, message: &str) -> FnError {
    FnError::with_body(status, json!({ "error": error, "message": message }))
}

const TRY_AGAIN: &str = "The verification check failed. Please complete it again and resubmit.";

/// How many answers are checked with Cloudflare at once; a request that cannot get a turn in time is refused.
pub(crate) const MAX_TURNSTILE_CHECKS: usize = 32;
const TURNSTILE_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// Check a Turnstile answer with Cloudflare. With no secret configured the check is skipped (the form stays open
/// and its rate limits still apply). With one, it fails closed: no token, Cloudflare unreachable, or a token
/// Cloudflare does not say was solved on this very form, and the request is refused with a message the visitor
/// can act on.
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
    let Ok(Ok(_turn)) = tokio::time::timeout(TURNSTILE_WAIT, state.turnstile_checks.acquire()).await else {
        return Err(unavailable());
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
    // a token solved on another form, or one that does not say which form, is not an answer for this one
    if body.get("action").and_then(Value::as_str) != Some(expected_action) {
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
        // one address, one form
        assert_eq!(ip("::ffff:203.0.113.9").as_deref(), Some("203.0.113.9"));
    }

    #[test]
    fn limits_count_an_ipv6_network_not_each_of_its_addresses() {
        let of = |v: &str| bucket(reported_address(v).unwrap());
        assert_eq!(of("203.0.113.9"), "203.0.113.9");
        assert_eq!(of("::ffff:203.0.113.9"), "203.0.113.9");
        assert_eq!(of("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), "2001:db8:1:2::/64");
        assert_eq!(of("2001:db8:1:2::1"), of("2001:db8:1:2:ffff:ffff:ffff:ffff"));
        assert_ne!(of("2001:db8:1:2::1"), of("2001:db8:1:3::1"));
    }

    #[test]
    fn an_ipv6_network_is_also_limited_by_its_56_and_48() {
        assert_eq!(
            wider_networks("2001:db8:a:b::/64").unwrap(),
            ["2001:db8:a:0::/56", "2001:db8:a::/48"]
        );
        assert_eq!(
            wider_networks("2001:db8:a:1ff::/64").unwrap(),
            ["2001:db8:a:100::/56", "2001:db8:a::/48"]
        );
        assert_eq!(
            wider_networks("2001:db8:a:ffff::/64").unwrap()[0],
            "2001:db8:a:ff00::/56"
        );
        assert_eq!(wider_networks("0:0:0:0::/64").unwrap(), ["0:0:0:0::/56", "0:0:0::/48"]);
        assert_eq!(wider_networks("2001:db8:a:zz::/64"), None);
        // as `bucket` writes them, zero groups and all
        let of = |address: &str| wider_networks(&bucket(address.parse::<IpAddr>().unwrap().to_canonical()));
        assert_eq!(of("2001:db8::1").unwrap(), ["2001:db8:0:0::/56", "2001:db8:0::/48"]);
        assert_eq!(
            of("2001:DB8:A:1FF:0:0:0:1").unwrap(),
            ["2001:db8:a:100::/56", "2001:db8:a::/48"]
        );
        assert_eq!(of("::ffff:203.0.113.7"), None);
        assert_eq!(of("203.0.113.7"), None);
        assert_eq!(wider_networks("203.0.113.7"), None);
        assert_eq!(wider_networks(UNKNOWN_IP), None);
    }

    #[test]
    fn the_widest_network_is_an_ipv6_48_or_the_address() {
        let ip = |v: &str| {
            let ip = reported_address(v).unwrap();
            ClientIp {
                address: ip.to_string(),
                bucket: bucket(ip),
            }
        };
        assert_eq!(ip("2001:db8:a:1ff::9").widest(), "2001:db8:a::/48");
        assert_eq!(
            ip("2001:db8:a:1ff::9").wider().unwrap(),
            ["2001:db8:a:100::/56", "2001:db8:a::/48"]
        );
        assert_eq!(ip("203.0.113.7").widest(), "203.0.113.7");
        assert_eq!(ip("203.0.113.7").wider(), None);
        let unknown = ClientIp {
            address: UNKNOWN_IP.into(),
            bucket: UNKNOWN_IP.into(),
        };
        assert_eq!(unknown.widest(), UNKNOWN_IP);
    }
}
