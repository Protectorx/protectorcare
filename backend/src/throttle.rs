//! Request limits for the whole API, against scraping and floods: how fast one network, and one signed-in user, may
//! call it. Every request is counted before it reaches its route (`layer`), in memory, per running service.
//!
//! Each class of request has a token bucket per key, as Supabase Auth limits its own endpoints: a bucket holds up to
//! `burst` requests and refills at `per_minute`. An idle client can make a short burst; a sustained rate above the
//! refill is refused with 429 and a `Retry-After`.
//!
//! - `sign_in`: password sign-in and the PKCE exchange (`/auth/v1/token`), sign-up, password reset, email link checks
//!   and code sends, by network. Signed in or not.
//! - `token_refresh`: `/auth/v1/token?grant_type=refresh_token`, by network, apart from sign-in and generous: a
//!   neighbour's junk sign-ins on the same network must not stop the browsers there from refreshing their tokens.
//!   It is refused with 503 rather than 429: supabase-js retries a 503 and keeps its session, but removes the
//!   session (signs the user out) on any other refusal of a refresh, 429 included.
//! - `worker_app`: the worker phone app's calls (`/rest/v1/rpc/worker_mobile_*`, its PIN and set-up functions, and
//!   a payslip asked for with a PIN session), which carry a PIN session or an invite token in the body and no user
//!   token, by network. Generous, because many phones share one mobile-network address.
//! - `integration`: the public API for partner systems (`/functions/v1/public-api/...`), which signs its clients in
//!   with its own OAuth tokens and limits each client itself, and Amazon SES's bounce and complaint events (signed,
//!   and retried only a few times), by network. Loose: several clients may share one address.
//! - `anon`: everything else from a caller with no user token (public price search, knowledge hub, sitemap, public
//!   forms, portal links), by network.
//! - `user` and `user_network`: a caller with a valid user token, by user and, more loosely, by network (an office
//!   of staff behind one address).
//! - `sign_out`: a signed-in user's sign-out, by user alone, apart from everything else: supabase-js keeps its
//!   session when a sign-out is refused (anything but 401, 403 or 404), so a sign-out refused because the office or
//!   the user's own other tabs were busy would leave the next person on a shared computer signed in as them.
//!
//! A request is counted in every bucket it belongs to or in none: one refused by any is not counted by the others,
//! so a user over their own limit does not use up their office's, and the other way round.
//!
//! The limits on particular actions that already exist (failed sign-ins per email, sign-ups and resets per network
//! and per email, staff email per person) still apply on top; these are the coarse outer limits.
//!
//! The network is the address the hosting layer reports (`CLIENT_IP_HEADER`), or the connection's own: behind a
//! proxy, set `CLIENT_IP_HEADER`, or every visitor shares the proxy's allowance (production refuses to start without
//! it). An IPv6 address counts as its /64, and also under its /56 (twice the allowance) and /48 (eight times), as the
//! form limits do (`net::wider_networks`), so holding many /64s does not multiply the allowance without end.
//! A user token is checked (signature, issuer, expiry) before its user is counted, so nobody can spend another
//! user's allowance; whether the session is still live is the route's business. A bearer longer than
//! `MAX_TOKEN_BYTES` is not checked here at all: it is counted as anonymous.

use crate::AppState;
use crate::auth::Caller;
use crate::net::ClientIp;
use axum::extract::{FromRequestParts, Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// One class's bucket: how many requests at once, and how many a minute after that.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rate {
    pub burst: u32,
    pub per_minute: u32,
}

impl Rate {
    fn times(self, n: u32) -> Rate {
        Rate {
            burst: self.burst.saturating_mul(n),
            per_minute: self.per_minute.saturating_mul(n),
        }
    }
}

/// The limits, by class. `Config::request_limits`; `None` there turns the layer off.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Limits {
    pub sign_in: Rate,
    pub sign_out: Rate,
    pub token_refresh: Rate,
    pub worker_app: Rate,
    pub integration: Rate,
    pub anon: Rate,
    pub user: Rate,
    pub user_network: Rate,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            // a shift's sign-ins at once behind one office address, then one every two seconds
            sign_in: Rate {
                burst: 100,
                per_minute: 30,
            },
            // nobody signs out more than a few times a minute
            sign_out: Rate {
                burst: 30,
                per_minute: 30,
            },
            // a browser refreshes about once an hour: thousands of users behind one address fit
            token_refresh: Rate {
                burst: 300,
                per_minute: 600,
            },
            worker_app: Rate {
                burst: 300,
                per_minute: 600,
            },
            // the public API allows each client 60 calls a minute itself; this only stops floods from one address
            integration: Rate {
                burst: 600,
                per_minute: 600,
            },
            anon: Rate {
                burst: 60,
                per_minute: 60,
            },
            user: Rate {
                burst: 300,
                per_minute: 300,
            },
            user_network: Rate {
                burst: 3000,
                per_minute: 3000,
            },
        }
    }
}

impl Limits {
    /// The defaults, each scaled by `factor` (`REQUEST_LIMITS_SCALE`), at least 1.
    pub fn scaled(factor: f64) -> Self {
        let s = |r: Rate| Rate {
            burst: ((f64::from(r.burst) * factor).round() as u32).max(1),
            per_minute: ((f64::from(r.per_minute) * factor).round() as u32).max(1),
        };
        let mut l = Self::default();
        for class in Class::ALL {
            let r = l.rate_mut(class);
            *r = s(*r);
        }
        l
    }

    /// One class's rate (`REQUEST_LIMITS_<CLASS>` sets it).
    pub fn rate_mut(&mut self, class: Class) -> &mut Rate {
        match class {
            Class::SignIn => &mut self.sign_in,
            Class::SignOut => &mut self.sign_out,
            Class::TokenRefresh => &mut self.token_refresh,
            Class::WorkerApp => &mut self.worker_app,
            Class::Integration => &mut self.integration,
            Class::Anon => &mut self.anon,
            Class::User => &mut self.user,
            Class::UserNetwork => &mut self.user_network,
        }
    }

    fn rate(&self, class: Class) -> Rate {
        let mut l = *self;
        *l.rate_mut(class)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Class {
    SignIn,
    SignOut,
    TokenRefresh,
    WorkerApp,
    Integration,
    Anon,
    User,
    UserNetwork,
}

impl Class {
    pub const ALL: [Class; 8] = [
        Class::SignIn,
        Class::SignOut,
        Class::TokenRefresh,
        Class::WorkerApp,
        Class::Integration,
        Class::Anon,
        Class::User,
        Class::UserNetwork,
    ];

    /// Its name in keys, logs and `REQUEST_LIMITS_<NAME>` (upper case there).
    pub fn as_str(self) -> &'static str {
        match self {
            Class::SignIn => "sign_in",
            Class::SignOut => "sign_out",
            Class::TokenRefresh => "token_refresh",
            Class::WorkerApp => "worker_app",
            Class::Integration => "integration",
            Class::Anon => "anon",
            Class::User => "user",
            Class::UserNetwork => "user_network",
        }
    }
}

/// The sign-in service's endpoints counted as `sign_in`, whoever calls them (a token refresh aside).
const SIGN_IN_PATHS: [&str; 7] = [
    "/auth/v1/token",
    "/auth/v1/signup",
    "/auth/v1/recover",
    "/auth/v1/verify",
    "/auth/v1/otp",
    "/auth/v1/resend",
    "/auth/v1/magiclink",
];

/// The worker app's functions that a caller with no user token reaches with a PIN session or an invite token.
const WORKER_APP_FUNCTIONS: [&str; 6] = [
    "/functions/v1/worker-mobile-pin-verify",
    "/functions/v1/worker-mobile-setup/complete",
    "/functions/v1/worker-mobile-setup/send-code",
    "/functions/v1/worker-mobile-setup/verify-code",
    "/functions/v1/worker-mobile-setup/set-pin",
    "/functions/v1/generate-payslip",
];

/// A bearer longer than this is not checked: it is counted as anonymous (and the route refuses it). Real tokens are
/// about a kilobyte; this keeps a flood of huge forged tokens from costing a signature check each before it is
/// counted.
pub const MAX_TOKEN_BYTES: usize = 8 * 1024;

/// Not counted: the health check, and browsers' CORS preflights (they carry no credentials and do nothing; the CORS
/// layer outside this one answers them before they get here, so this is only a second guard).
pub(crate) fn exempt(method: &Method, path: &str) -> bool {
    method == Method::OPTIONS || path == "/health"
}

/// Which buckets a request is counted in, before who it is from is known. A token refresh is told from a sign-in by
/// the query exactly as supabase-js sends it; anything else on `/auth/v1/token` is counted as a sign-in, the
/// stricter class, whatever the route then makes of it.
pub(crate) fn classify(path: &str, query: Option<&str>, signed_in: bool) -> &'static [Class] {
    let path = path.trim_end_matches('/');
    if path == "/auth/v1/token" && query == Some("grant_type=refresh_token") {
        &[Class::TokenRefresh]
    } else if path == "/auth/v1/logout" && signed_in {
        &[Class::SignOut]
    } else if SIGN_IN_PATHS.contains(&path) {
        &[Class::SignIn]
    } else if path.starts_with("/rest/v1/rpc/worker_mobile_") {
        &[Class::WorkerApp]
    } else if path == "/functions/v1/public-api"
        || path.starts_with("/functions/v1/public-api/")
        || path == "/functions/v1/ses-sns-events"
    {
        &[Class::Integration]
    } else if signed_in {
        &[Class::User, Class::UserNetwork]
    } else if WORKER_APP_FUNCTIONS.contains(&path) {
        &[Class::WorkerApp]
    } else {
        &[Class::Anon]
    }
}

/// The buckets one request takes from: its classes' keys, an IPv6 network's /56 and /48 too.
pub(crate) fn keys(classes: &[Class], limits: &Limits, ip: &ClientIp, user: Option<uuid::Uuid>) -> Vec<(String, Rate)> {
    let wider = ip.wider();
    let mut out = Vec::new();
    for &class in classes {
        let rate = limits.rate(class);
        match (class, user) {
            (Class::User, Some(u)) => out.push((format!("user:{u}"), rate)),
            (Class::SignOut, Some(u)) => out.push((format!("sign_out:{u}"), rate)),
            _ => {
                let name = class.as_str();
                out.push((format!("{name}:{}", ip.bucket), rate));
                if let Some([at_56, at_48]) = &wider {
                    out.push((format!("{name}:{at_56}"), rate.times(2)));
                    out.push((format!("{name}:{at_48}"), rate.times(8)));
                }
            }
        }
    }
    out
}

struct Bucket {
    tokens: f64,
    at: Instant,
    /// this bucket's own refill a second and capacity (classes differ)
    refill: f64,
    cap: f64,
}

impl Bucket {
    fn level(&self, now: Instant) -> f64 {
        (self.tokens + now.saturating_duration_since(self.at).as_secs_f64() * self.refill).min(self.cap)
    }
}

/// The most keys kept. When full, buckets that have refilled (idle clients) are dropped, at most once every
/// `SWEEP_EVERY`; if it is still full, a key not already counted is let through uncounted rather than evicting
/// anyone's count, so nobody can reset another's bucket by flooding the table with new keys.
const MAX_KEYS: usize = 200_000;
const SWEEP_EVERY: Duration = Duration::from_secs(10);

#[derive(Default)]
struct Table {
    map: HashMap<String, Bucket>,
    swept: Option<Instant>,
}

#[derive(Default)]
pub struct Throttle {
    table: Mutex<Table>,
    /// When `address_warning` last logged (at most once a minute).
    warned: Mutex<Option<Instant>>,
}

/// Headers a proxy in front of the service commonly writes the visitor's address in.
const FORWARDING_HEADERS: [&str; 5] = [
    "x-forwarded-for",
    "forwarded",
    "x-real-ip",
    "cf-connecting-ip",
    "true-client-ip",
];

/// What is wrong with how visitors' addresses are being read, if anything can be seen from one request: the
/// configured header missing (every such visitor counted as one, `unknown`), or a proxy's header present while the
/// service counts connections directly (behind that proxy, every visitor shares its address).
pub(crate) fn address_warning(
    client_ip_header: Option<&str>,
    ip: &ClientIp,
    headers: &axum::http::HeaderMap,
) -> Option<String> {
    match client_ip_header {
        Some(name) if ip.bucket == crate::net::UNKNOWN_IP => Some(format!(
            "requests arrive without the {name} header that CLIENT_IP_HEADER names: each is counted as the one address \
             \"unknown\", so they share one allowance under every limit"
        )),
        None => FORWARDING_HEADERS.iter().copied().find(|h| headers.contains_key(*h)).map(|h| {
            format!(
                "requests carry {h} but CLIENT_IP_HEADER is direct (or unset): if a proxy is in front of this service, \
                 every visitor is counted as the proxy and shares its allowance"
            )
        }),
        _ => None,
    }
}

fn per_second(rate: Rate) -> f64 {
    f64::from(rate.per_minute) / 60.0
}

impl Throttle {
    /// Take one request from every bucket in `wants`, or from none: `Err(seconds)` until all of them have room.
    pub(crate) fn take_all(&self, wants: &[(String, Rate)], now: Instant) -> Result<(), u64> {
        let mut t = self.table.lock().unwrap_or_else(|p| p.into_inner());
        let new = wants.iter().filter(|(k, _)| !t.map.contains_key(k)).count();
        if new > 0
            && t.map.len() + new > MAX_KEYS
            && t.swept
                .is_none_or(|at| now.saturating_duration_since(at) >= SWEEP_EVERY)
        {
            // idle buckets are full again: drop them, they carry nothing
            t.map.retain(|_, b| b.level(now) < b.cap);
            t.swept = Some(now);
        }
        let mut wait = 0u64;
        for (key, rate) in wants {
            let level = t.map.get(key).map_or(f64::from(rate.burst), |b| b.level(now));
            if level < 1.0 {
                wait = wait.max(((1.0 - level) / per_second(*rate)).ceil().max(1.0) as u64);
            }
        }
        if wait > 0 {
            return Err(wait);
        }
        for (key, rate) in wants {
            if let Some(b) = t.map.get_mut(key) {
                b.tokens = b.level(now) - 1.0;
                b.at = now;
            } else if t.map.len() < MAX_KEYS {
                let cap = f64::from(rate.burst);
                t.map.insert(
                    key.clone(),
                    Bucket {
                        tokens: cap - 1.0,
                        at: now,
                        refill: per_second(*rate),
                        cap,
                    },
                );
            }
        }
        Ok(())
    }

    /// Whether a warning may be logged now: at most once a minute.
    pub(crate) fn may_warn(&self, now: Instant) -> bool {
        let mut at = self.warned.lock().unwrap_or_else(|p| p.into_inner());
        if at.is_some_and(|t| now.saturating_duration_since(t) < Duration::from_secs(60)) {
            return false;
        }
        *at = Some(now);
        true
    }

    #[cfg(test)]
    fn take(&self, key: &str, rate: Rate, now: Instant) -> Result<(), u64> {
        self.take_all(&[(key.to_string(), rate)], now)
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.table.lock().unwrap().map.len()
    }
}

fn refused(status: StatusCode, retry_after: u64) -> Response {
    let mut res = (
        status,
        axum::Json(json!({
            "code": "over_request_rate_limit",
            "message": format!("Too many requests. Try again in {retry_after} seconds."),
        })),
    )
        .into_response();
    if let Ok(v) = HeaderValue::from_str(&retry_after.to_string()) {
        res.headers_mut().insert(header::RETRY_AFTER, v);
    }
    res
}

/// The layer: count the request in all of its buckets, or refuse it.
pub async fn layer(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let Some(limits) = state.config.request_limits else {
        return next.run(request).await;
    };
    if exempt(request.method(), request.uri().path()) {
        return next.run(request).await;
    }
    let (mut parts, body) = request.into_parts();
    let ip = match ClientIp::from_request_parts(&mut parts, &state).await {
        Ok(ip) => ip,
        Err(never) => match never {},
    };
    // a token that does not verify, or is too long to check, is counted as anonymous; the route refuses it
    let checkable = parts
        .headers
        .get(header::AUTHORIZATION)
        .is_none_or(|v| v.len() <= MAX_TOKEN_BYTES);
    let user = if checkable {
        Caller::from_request_parts(&mut parts, &state)
            .await
            .ok()
            .and_then(|c| c.signed_in)
            .map(|s| s.user_id)
    } else {
        None
    };
    let now = Instant::now();
    if let Some(warning) = address_warning(state.config.client_ip_header.as_deref(), &ip, &parts.headers)
        && state.request_limits.may_warn(now)
    {
        tracing::warn!("request limits: {warning}");
    }
    let classes = classify(parts.uri.path(), parts.uri.query(), user.is_some());
    if let Err(after) = state.request_limits.take_all(&keys(classes, &limits, &ip, user), now) {
        let class = classes[0];
        tracing::warn!(class = class.as_str(), "request refused: over the rate limit");
        let status = if class == Class::TokenRefresh {
            StatusCode::SERVICE_UNAVAILABLE
        } else {
            StatusCode::TOO_MANY_REQUESTS
        };
        return refused(status, after);
    }
    next.run(Request::from_parts(parts, body)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const R: Rate = Rate {
        burst: 3,
        per_minute: 60,
    };

    #[test]
    fn a_burst_then_the_refill_rate() {
        let t = Throttle::default();
        let t0 = Instant::now();
        assert!((0..3).all(|_| t.take("k", R, t0).is_ok()));
        assert_eq!(t.take("k", R, t0), Err(1));
        // one a second comes back
        assert!(t.take("k", R, t0 + Duration::from_millis(1000)).is_ok());
        assert!(t.take("k", R, t0 + Duration::from_millis(1000)).is_err());
        // never more than the burst, however long it was idle
        let later = t0 + Duration::from_secs(3600);
        assert!((0..3).all(|_| t.take("k", R, later).is_ok()));
        assert!(t.take("k", R, later).is_err());
    }

    #[test]
    fn keys_do_not_share_a_bucket() {
        let t = Throttle::default();
        let t0 = Instant::now();
        assert!((0..3).all(|_| t.take("a", R, t0).is_ok()));
        assert!(t.take("a", R, t0).is_err());
        assert!(t.take("b", R, t0).is_ok());
    }

    #[test]
    fn retry_after_says_when() {
        let t = Throttle::default();
        let t0 = Instant::now();
        let slow = Rate {
            burst: 1,
            per_minute: 2,
        };
        assert!(t.take("k", slow, t0).is_ok());
        assert_eq!(t.take("k", slow, t0), Err(30));
    }

    #[test]
    fn requests_are_classed_by_path_and_caller() {
        let refresh = Some("grant_type=refresh_token");
        assert_eq!(
            classify("/auth/v1/token", Some("grant_type=password"), true),
            &[Class::SignIn]
        );
        assert_eq!(classify("/auth/v1/token", refresh, false), &[Class::TokenRefresh]);
        assert_eq!(classify("/auth/v1/token", refresh, true), &[Class::TokenRefresh]);
        // anything but the exact refresh query is a sign-in, the stricter class
        for q in [
            "grant_type=refresh_token&x=1",
            "grant_type=refresh%5Ftoken",
            "grant_type=pkce",
            "",
        ] {
            assert_eq!(classify("/auth/v1/token", Some(q), false), &[Class::SignIn], "{q}");
        }
        assert_eq!(classify("/auth/v1/token", None, false), &[Class::SignIn]);
        assert_eq!(classify("/auth/v1/recover/", None, false), &[Class::SignIn]);
        assert_eq!(classify("/auth/v1/signup", refresh, false), &[Class::SignIn]);
        assert_eq!(
            classify("/rest/v1/rpc/worker_mobile_get_shift", None, false),
            &[Class::WorkerApp]
        );
        assert_eq!(
            classify("/functions/v1/worker-mobile-pin-verify", None, false),
            &[Class::WorkerApp]
        );
        assert_eq!(
            classify("/functions/v1/worker-mobile-setup/set-pin", None, false),
            &[Class::WorkerApp]
        );
        // a payslip: the worker app's PIN session, or a signed-in user as any other call
        assert_eq!(
            classify("/functions/v1/generate-payslip", None, false),
            &[Class::WorkerApp]
        );
        assert_eq!(
            classify("/functions/v1/generate-payslip", None, true),
            &[Class::User, Class::UserNetwork]
        );
        assert_eq!(
            classify("/rest/v1/clients", None, true),
            &[Class::User, Class::UserNetwork]
        );
        assert_eq!(classify("/rest/v1/rpc/search_ndis_prices", None, false), &[Class::Anon]);
        assert_eq!(classify("/functions/v1/sitemap-xml", None, false), &[Class::Anon]);
        assert_eq!(
            classify("/auth/v1/user", None, true),
            &[Class::User, Class::UserNetwork]
        );
        assert_eq!(
            classify("/functions/v1/public-api/v1/clients", None, false),
            &[Class::Integration]
        );
        assert_eq!(classify("/functions/v1/public-apix", None, false), &[Class::Anon]);
        assert_eq!(
            classify("/functions/v1/ses-sns-events", None, false),
            &[Class::Integration]
        );
        // a sign-out: the user's own bucket; one with no valid token is anonymous (the route refuses it)
        assert_eq!(
            classify("/auth/v1/logout", Some("scope=global"), true),
            &[Class::SignOut]
        );
        assert_eq!(classify("/auth/v1/logout", None, false), &[Class::Anon]);
        assert!(exempt(&Method::OPTIONS, "/rest/v1/clients") && exempt(&Method::GET, "/health"));
        assert!(!exempt(&Method::GET, "/rest/v1/clients"));
    }

    #[test]
    fn a_refusal_by_one_bucket_spends_none_of_the_others() {
        let t = Throttle::default();
        let t0 = Instant::now();
        let one = Rate {
            burst: 1,
            per_minute: 1,
        };
        let two = Rate {
            burst: 2,
            per_minute: 1,
        };
        assert!(t.take("full", one, t0).is_ok());
        assert!(t.take("spare", two, t0).is_ok());
        // "full" is empty: the request is refused, and "spare" (already counted, one left) is not spent
        let both = [("spare".to_string(), two), ("full".to_string(), one)];
        assert_eq!(t.take_all(&both, t0), Err(60));
        assert!(t.take("spare", two, t0).is_ok());
        assert!(t.take("spare", two, t0).is_err());
        // nor a bucket not yet counted
        let fresh = [("fresh".to_string(), one), ("full".to_string(), one)];
        assert!(t.take_all(&fresh, t0).is_err());
        assert!(t.take("fresh", one, t0).is_ok());
    }

    #[test]
    fn an_ipv6_network_is_counted_under_its_56_and_48_too() {
        let l = Limits::default();
        let v6 = ClientIp {
            address: "2001:db8:a:1ff::9".into(),
            bucket: "2001:db8:a:1ff::/64".into(),
        };
        let k = keys(&[Class::Anon], &l, &v6, None);
        assert_eq!(
            k,
            [
                ("anon:2001:db8:a:1ff::/64".to_string(), l.anon),
                ("anon:2001:db8:a:100::/56".to_string(), l.anon.times(2)),
                ("anon:2001:db8:a::/48".to_string(), l.anon.times(8)),
            ]
        );
        let v4 = ClientIp {
            address: "203.0.113.7".into(),
            bucket: "203.0.113.7".into(),
        };
        assert_eq!(
            keys(&[Class::Anon], &l, &v4, None),
            [("anon:203.0.113.7".to_string(), l.anon)]
        );
        // a signed-in user: their own bucket, and their network's (with its wider networks)
        let u = uuid::Uuid::nil();
        let k = keys(&[Class::User, Class::UserNetwork], &l, &v4, Some(u));
        assert_eq!(
            k,
            [
                (format!("user:{u}"), l.user),
                ("user_network:203.0.113.7".to_string(), l.user_network)
            ]
        );
        // a sign-out: the user's own sign-out bucket, nothing by network
        assert_eq!(
            keys(&[Class::SignOut], &l, &v6, Some(u)),
            [(format!("sign_out:{u}"), l.sign_out)]
        );
    }

    #[test]
    fn a_wrongly_read_visitor_address_is_warned_about_at_most_once_a_minute() {
        use axum::http::{HeaderMap, HeaderValue};
        let known = ClientIp {
            address: "203.0.113.7".into(),
            bucket: "203.0.113.7".into(),
        };
        let unknown = ClientIp {
            address: crate::net::UNKNOWN_IP.into(),
            bucket: crate::net::UNKNOWN_IP.into(),
        };
        let none = HeaderMap::new();
        let mut proxied = HeaderMap::new();
        proxied.insert("x-forwarded-for", HeaderValue::from_static("198.51.100.1"));
        // the named header missing from a request
        assert!(
            address_warning(Some("cf-connecting-ip"), &unknown, &none).is_some_and(|w| w.contains("cf-connecting-ip"))
        );
        assert_eq!(address_warning(Some("cf-connecting-ip"), &known, &none), None);
        // a proxy's header while counting connections directly
        assert!(address_warning(None, &known, &proxied).is_some_and(|w| w.contains("x-forwarded-for")));
        assert_eq!(address_warning(None, &known, &none), None);
        let t = Throttle::default();
        let t0 = Instant::now();
        assert!(t.may_warn(t0));
        assert!(!t.may_warn(t0 + Duration::from_secs(59)));
        assert!(t.may_warn(t0 + Duration::from_secs(60)));
    }

    #[test]
    fn the_table_is_bounded_and_a_flood_resets_nobody() {
        let t = Throttle::default();
        let t0 = Instant::now();
        assert!((0..3).all(|_| t.take("victim", R, t0).is_ok()));
        for i in 0..MAX_KEYS {
            let _ = t.take(&format!("flood-{i}"), R, t0);
        }
        assert!(t.len() <= MAX_KEYS);
        // the victim's empty bucket was not evicted by the flood
        assert!(t.take("victim", R, t0).is_err());
    }

    #[test]
    fn scaled_limits_never_reach_zero() {
        let l = Limits::scaled(0.0001);
        for class in Class::ALL {
            assert_eq!(
                l.rate(class),
                Rate {
                    burst: 1,
                    per_minute: 1
                },
                "{class:?}"
            );
        }
        let d = Limits::default();
        let twice = Limits::scaled(2.0);
        for class in Class::ALL {
            assert_eq!(twice.rate(class), d.rate(class).times(2), "{class:?}");
        }
    }

    #[test]
    fn a_full_table_is_swept_at_most_every_few_seconds() {
        let t = Throttle::default();
        let t0 = Instant::now();
        let r = Rate {
            burst: 2,
            per_minute: 60,
        };
        // fill the table with half-spent buckets, then let them all refill
        for i in 0..MAX_KEYS {
            let _ = t.take(&format!("k{i}"), r, t0);
        }
        let later = t0 + Duration::from_secs(5);
        // full, never swept: the sweep drops the refilled ones and the new key is counted
        assert!(t.take("new-1", r, later).is_ok());
        assert_eq!(t.len(), 1);
        for i in 0..MAX_KEYS - 1 {
            let _ = t.take(&format!("j{i}"), r, later);
        }
        // full again within SWEEP_EVERY: no sweep, the new key passes uncounted
        let soon = later + Duration::from_secs(5);
        assert!(t.take("new-2", r, soon).is_ok());
        assert_eq!(t.len(), MAX_KEYS);
    }
}
