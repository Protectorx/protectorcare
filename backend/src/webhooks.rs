//! Delivery of customer webhooks: events an organisation asked to be sent to an address of its own.
//!
//! The schema queues a row in `webhook_deliveries` for each event and endpoint; every five minutes this sends the
//! ones that are due. The contract with receivers is the edge function's, unchanged: a JSON body, signed
//! (`X-Signature: t=<epoch>,n=<nonce>,v1=<hex>`, HMAC-SHA256 of `<t>.<n>.<body>` under the endpoint's secret),
//! delivered at least once (`X-Delivery-Id` lets a receiver drop a repeat), retried with a doubling wait up to a
//! day, given up after 12 attempts, and an endpoint that fails 10 times running is switched off and its
//! managers told.
//!
//! **The address is the customer's, so this is the one place the service calls wherever it is told to.** What
//! keeps that from being turned on the service's own network:
//! - only `https://`, no credentials in the address, no internal names;
//! - the host is resolved once, here; every address it resolves to must be a public one, and the request is then
//!   made to exactly those addresses. (The edge function checked the name and then let the request resolve it
//!   again, so a name that answered "public" the first time and "internal" the second got through.) If the name
//!   cannot be resolved, nothing is sent and the delivery is retried;
//! - no proxy from the environment, and a redirect is a failure, never followed;
//! - a blocked address is a fault in the endpoint, not a passing one: the delivery is parked and the endpoint
//!   switched off, so it cannot be used to probe again;
//! - the receiver's answer is not read beyond its status.

use crate::AppState;
use hmac::{Hmac, KeyInit, Mac};
use serde_json::Value;
use sha2::Sha256;
use sqlx::{Postgres, Transaction};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;
use uuid::Uuid;

/// Attempts after which a delivery is given up: at a doubling wait, the twelfth comes about a day after the
/// eleventh.
pub const MAX_ATTEMPTS: i32 = 12;
/// Failures in a row after which an endpoint is switched off.
pub const BREAKER_THRESHOLD: i32 = 10;
/// Deliveries attempted in one run.
const BATCH: i64 = 25;
const LONGEST_WAIT_MINUTES: i64 = 24 * 60;
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(5);

/// What one run did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Delivered {
    pub delivered: usize,
    /// Failed and left to be tried again.
    pub failed: usize,
    /// Given up on, or parked because their endpoint is off or its address is not allowed.
    pub dead: usize,
    /// Endpoints switched off in this run.
    pub switched_off: usize,
}

/// For tests only: deliveries to this exact host name go, over plain HTTP, to this local address instead of
/// wherever the name resolves. (The schema will not hold an endpoint whose address is local, and a test cannot
/// answer for a public one.)
#[doc(hidden)]
#[derive(Clone)]
pub struct StandIn {
    pub host: String,
    pub address: SocketAddr,
}

/// Why an address is not a public one, or `None` when it is.
pub fn not_public(address: IpAddr) -> Option<&'static str> {
    match address {
        IpAddr::V4(v4) => not_public_v4(v4),
        IpAddr::V6(v6) => not_public_v6(v6),
    }
}

fn not_public_v4(address: Ipv4Addr) -> Option<&'static str> {
    const BLOCKS: [([u8; 4], u32, &str); 14] = [
        ([0, 0, 0, 0], 8, "this-network"),
        ([10, 0, 0, 0], 8, "private"),
        ([100, 64, 0, 0], 10, "carrier-grade NAT"),
        ([127, 0, 0, 0], 8, "loopback"),
        ([169, 254, 0, 0], 16, "link-local / cloud metadata"),
        ([172, 16, 0, 0], 12, "private"),
        ([192, 0, 0, 0], 24, "IETF protocol assignments"),
        ([192, 0, 2, 0], 24, "documentation"),
        ([192, 168, 0, 0], 16, "private"),
        ([198, 18, 0, 0], 15, "benchmarking"),
        ([198, 51, 100, 0], 24, "documentation"),
        ([203, 0, 113, 0], 24, "documentation"),
        ([224, 0, 0, 0], 4, "multicast"),
        ([240, 0, 0, 0], 4, "reserved"),
    ];
    let n = u32::from(address);
    BLOCKS.iter().find_map(|(base, bits, label)| {
        let mask = u32::MAX << (32 - bits);
        (n & mask == u32::from(Ipv4Addr::from(*base)) & mask).then_some(*label)
    })
}

fn not_public_v6(address: Ipv6Addr) -> Option<&'static str> {
    let h = address.segments();
    let embedded = |a: u16, b: u16| Ipv4Addr::new((a >> 8) as u8, a as u8, (b >> 8) as u8, b as u8);
    if address.is_unspecified() {
        return Some("unspecified");
    }
    if address.is_loopback() {
        return Some("loopback");
    }
    // an IPv4 address written as IPv6: ::ffff:a.b.c.d, and the old ::a.b.c.d
    if h[..5].iter().all(|x| *x == 0) && (h[5] == 0xffff || h[5] == 0) {
        return not_public_v4(embedded(h[6], h[7])).or((h[5] == 0).then_some("IPv4-compatible"));
    }
    // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) carry an IPv4 address inside them
    if h[0] == 0x64 && h[1] == 0xff9b && h[2..6].iter().all(|x| *x == 0) {
        return not_public_v4(embedded(h[6], h[7]));
    }
    if h[0] == 0x2002 && not_public_v4(embedded(h[1], h[2])).is_some() {
        return Some("6to4 to a non-public address");
    }
    if h[0] & 0xfe00 == 0xfc00 {
        return Some("unique-local");
    }
    if h[0] & 0xffc0 == 0xfe80 {
        return Some("link-local");
    }
    if h[0] & 0xffc0 == 0xfec0 {
        return Some("site-local");
    }
    if h[0] & 0xff00 == 0xff00 {
        return Some("multicast");
    }
    if h[0] == 0x2001 && h[1] == 0x0db8 {
        return Some("documentation");
    }
    if h[0] == 0x0100 && h[1..4].iter().all(|x| *x == 0) {
        return Some("discard-only");
    }
    None
}

const INTERNAL_SUFFIXES: [&str; 7] = [
    ".localhost",
    ".local",
    ".internal",
    ".home.arpa",
    ".lan",
    ".intranet",
    ".corp",
];

/// The address as written must be one a webhook may go to: `https`, no credentials, and a host that is a public
/// address or a full domain name that is not an internal one. `Err` is the reason, in words for the customer.
pub fn check_url(raw: &str) -> Result<reqwest::Url, String> {
    let input = raw.trim();
    if input.is_empty() {
        return Err("URL is required".into());
    }
    if input.len() > 2048 {
        return Err("URL is too long".into());
    }
    let url = reqwest::Url::parse(input).map_err(|_| "not a valid URL".to_string())?;
    if url.scheme() != "https" {
        return Err("webhook URLs must use https://".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URLs with embedded credentials are not allowed".into());
    }
    match url.host() {
        None => Err("URL has no host".into()),
        Some(url::Host::Ipv4(address)) => match not_public_v4(address) {
            Some(why) => Err(format!("address is {why}")),
            None => Ok(url),
        },
        Some(url::Host::Ipv6(address)) => match not_public_v6(address) {
            Some(why) => Err(format!("address is {why}")),
            None => Ok(url),
        },
        Some(url::Host::Domain(name)) => {
            let host = name.to_ascii_lowercase();
            let host = host.trim_end_matches('.');
            if host.is_empty() {
                Err("URL has no host".into())
            } else if host == "localhost" || INTERNAL_SUFFIXES.iter().any(|s| host.ends_with(s)) {
                Err("internal host names are not allowed".into())
            } else if host == "metadata" || host.starts_with("metadata.") {
                Err("cloud metadata hosts are not allowed".into())
            } else if !host.contains('.') {
                Err("host must be a fully-qualified domain name".into())
            } else {
                Ok(url)
            }
        }
    }
}

/// Every address a host resolved to must be public. `Err` names the first that is not.
fn all_public(addresses: &[SocketAddr]) -> Result<(), String> {
    for address in addresses {
        if let Some(why) = not_public(address.ip()) {
            return Err(format!("host resolves to a {why} address ({})", address.ip()));
        }
    }
    Ok(())
}

enum Destination {
    /// Send to this address, connecting only to these checked addresses (none for an address written as an IP).
    Go {
        url: reqwest::Url,
        pinned: Option<(String, Vec<SocketAddr>)>,
        plain_http: bool,
    },
    /// Not an address a webhook may go to: the reason.
    Blocked(String),
    /// The name did not resolve just now: try again later.
    Unresolved,
}

async fn destination(raw: &str, stand_in: Option<&StandIn>) -> Destination {
    let url = match check_url(raw) {
        Ok(url) => url,
        Err(why) => return Destination::Blocked(why),
    };
    let Some(url::Host::Domain(name)) = url.host() else {
        // written as a public IP address: there is nothing to resolve
        return Destination::Go {
            url,
            pinned: None,
            plain_http: false,
        };
    };
    let name = name.to_string();
    if let Some(stand_in) = stand_in.filter(|s| s.host == name) {
        let mut local = url.clone();
        if local.set_scheme("http").is_err() || local.set_port(Some(stand_in.address.port())).is_err() {
            return Destination::Blocked("not a valid URL".into());
        }
        return Destination::Go {
            url: local,
            pinned: Some((name, vec![stand_in.address])),
            plain_http: true,
        };
    }
    let port = url.port_or_known_default().unwrap_or(443);
    let lookup = async {
        let found = tokio::net::lookup_host((name.as_str(), port)).await?;
        Ok::<Vec<SocketAddr>, std::io::Error>(found.collect())
    };
    let addresses = match tokio::time::timeout(RESOLVE_TIMEOUT, lookup).await {
        Ok(Ok(found)) => found,
        // no such name, no answer, or too slow: nothing is sent on the strength of the name alone
        _ => return Destination::Unresolved,
    };
    if addresses.is_empty() {
        return Destination::Unresolved;
    }
    match all_public(&addresses) {
        Ok(()) => Destination::Go {
            url,
            pinned: Some((name, addresses)),
            plain_http: false,
        },
        Err(why) => Destination::Blocked(why),
    }
}

/// The signature header for a body: `t=<epoch>,n=<nonce>,v1=<hex of HMAC-SHA256(secret, "<t>.<n>.<body>")>`.
pub fn signature(secret: &str, timestamp: i64, nonce: &str, body: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes a key of any length");
    mac.update(format!("{timestamp}.{nonce}.{body}").as_bytes());
    format!(
        "t={timestamp},n={nonce},v1={}",
        hex::encode(mac.finalize().into_bytes())
    )
}

/// Make the request. `Ok` is the receiver's status; `Err` is why there was none.
async fn send(
    url: reqwest::Url,
    pinned: Option<(String, Vec<SocketAddr>)>,
    plain_http: bool,
    headers: [(&'static str, String); 3],
    body: String,
) -> Result<u16, String> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(SEND_TIMEOUT)
        .https_only(!plain_http);
    if let Some((host, addresses)) = &pinned {
        // the request goes to the addresses that were checked, whatever the name says a moment later
        builder = builder.resolve_to_addrs(host, addresses);
    }
    let client = builder
        .build()
        .map_err(|_| "could not prepare the request".to_string())?;
    let mut request = client.post(url).header("content-type", "application/json").body(body);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    match request.send().await {
        // the answer's body is not read: dropping it closes the connection
        Ok(response) => Ok(response.status().as_u16()),
        Err(e) if e.is_timeout() => Err("timed out".into()),
        Err(e) if e.is_connect() => Err("could not connect".into()),
        Err(_) => Err("request failed".into()),
    }
}

async fn as_service(state: &AppState) -> Result<Transaction<'_, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '30s', true), \
                set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

#[derive(sqlx::FromRow)]
struct Due {
    id: Uuid,
    tenant_id: Uuid,
    event_type: String,
    payload: Value,
    attempts: i32,
    endpoint_id: Uuid,
    url: String,
    secret: Option<String>,
    is_active: bool,
}

/// Park a delivery: it will not be tried again by itself.
async fn park(state: &AppState, delivery: &Due, why: &str, counts_as_attempt: bool) -> Result<(), sqlx::Error> {
    let mut tx = as_service(state).await?;
    sqlx::query(
        "update public.webhook_deliveries set status = 'dead', last_error = $2, last_status_code = null, \
                attempts = attempts + $3 where id = $1 and status = 'pending'",
    )
    .bind(delivery.id)
    .bind(why)
    .bind(i32::from(counts_as_attempt))
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

/// Switch an endpoint off and tell the organisation's managers why.
async fn switch_off(
    state: &AppState,
    delivery: &Due,
    reason: &str,
    title: &str,
    message: &str,
) -> Result<(), sqlx::Error> {
    let mut tx = as_service(state).await?;
    sqlx::query("update public.webhook_endpoints set is_active = false, disabled_reason = $2 where id = $1")
        .bind(delivery.endpoint_id)
        .bind(reason)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    // telling them is its own step: if it fails, the endpoint is still off and the reason is on its row
    let told = async {
        let mut tx = as_service(state).await?;
        sqlx::query("select public._notify_tenant_managers($1, $2, $3, 'error', '/api-integrations')")
            .bind(delivery.tenant_id)
            .bind(title)
            .bind(message)
            .execute(&mut *tx)
            .await?;
        tx.commit().await
    };
    if let Err(e) = told.await {
        tracing::error!(endpoint = %delivery.endpoint_id, error = %e, "webhooks: managers could not be told an endpoint was switched off");
    }
    Ok(())
}

/// Send the deliveries that are due.
pub async fn deliver_due(state: &AppState) -> Result<Delivered, String> {
    run(state, None, None).await.map_err(|e| e.to_string())
}

/// As `deliver_due`, for one organisation's deliveries and with a stand-in receiver. For tests.
#[doc(hidden)]
pub async fn deliver_due_for(state: &AppState, tenant: Uuid, stand_in: Option<StandIn>) -> Result<Delivered, String> {
    run(state, Some(tenant), stand_in).await.map_err(|e| e.to_string())
}

#[derive(Debug)]
enum Stopped {
    Database(sqlx::Error),
    ServiceStopping(usize),
}

impl std::fmt::Display for Stopped {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Stopped::Database(e) => write!(f, "{e}"),
            Stopped::ServiceStopping(left) => {
                write!(
                    f,
                    "stopped with the service; {left} deliveries are left for the next run"
                )
            }
        }
    }
}

impl From<sqlx::Error> for Stopped {
    fn from(e: sqlx::Error) -> Self {
        Stopped::Database(e)
    }
}

async fn run(state: &AppState, only_tenant: Option<Uuid>, stand_in: Option<StandIn>) -> Result<Delivered, Stopped> {
    let mut tx = as_service(state).await?;
    let due: Vec<Due> = sqlx::query_as(
        "select d.id, d.tenant_id, d.event_type, d.payload, d.attempts, \
                e.id as endpoint_id, e.url, e.secret, e.is_active \
           from public.webhook_deliveries d \
           join public.webhook_endpoints e on e.id = d.endpoint_id and e.tenant_id = d.tenant_id \
          where d.status = 'pending' and d.next_attempt_at <= now() \
            and ($2::uuid is null or d.tenant_id = $2) \
          order by d.next_attempt_at \
          limit $1",
    )
    .bind(BATCH)
    .bind(only_tenant)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let mut done = Delivered::default();
    // endpoints switched off earlier in this very run: their remaining deliveries are parked, not sent
    let mut off: Vec<Uuid> = Vec::new();
    for (at, delivery) in due.iter().enumerate() {
        if state.is_stopping() {
            return Err(Stopped::ServiceStopping(due.len() - at));
        }
        if !delivery.is_active || off.contains(&delivery.endpoint_id) {
            // switched off after this delivery was queued: parked where the console shows it; redelivering
            // from there switches the endpoint back on
            park(state, delivery, "endpoint disabled (circuit breaker)", false).await?;
            done.dead += 1;
            continue;
        }
        let Some(secret) = delivery.secret.as_deref().filter(|s| !s.is_empty()) else {
            park(state, delivery, "endpoint has no signing secret", false).await?;
            done.dead += 1;
            continue;
        };
        let body = delivery.payload.to_string();
        let timestamp = chrono::Utc::now().timestamp();
        let nonce = Uuid::new_v4().to_string();
        // an event type that could not be a header's value is never sent as one
        let event_type: String = delivery
            .event_type
            .chars()
            .filter(|c| c.is_ascii_graphic() || *c == ' ')
            .take(200)
            .collect();
        let headers = [
            ("x-signature", signature(secret, timestamp, &nonce, &body)),
            ("x-webhook-event", event_type),
            ("x-delivery-id", delivery.id.to_string()),
        ];

        let outcome = match destination(&delivery.url, stand_in.as_ref()).await {
            Destination::Blocked(why) => {
                park(state, delivery, &format!("blocked: {why}"), true).await?;
                switch_off(
                    state,
                    delivery,
                    &format!("blocked destination: {why}"),
                    "Webhook endpoint blocked",
                    &format!(
                        "Deliveries to {} were refused ({why}). Webhook endpoints must be public https:// addresses. \
                         The endpoint has been disabled.",
                        delivery.url
                    ),
                )
                .await?;
                off.push(delivery.endpoint_id);
                done.dead += 1;
                done.switched_off += 1;
                continue;
            }
            Destination::Unresolved => Err("host did not resolve".to_string()),
            Destination::Go {
                url,
                pinned,
                plain_http,
            } => send(url, pinned, plain_http, headers, body).await,
        };

        let (status, error) = match outcome {
            Ok(status @ 200..=299) => {
                let mut tx = as_service(state).await?;
                sqlx::query(
                    "update public.webhook_deliveries set status = 'delivered', delivered_at = now(), \
                            last_status_code = $2, last_error = null, attempts = attempts + 1 where id = $1",
                )
                .bind(delivery.id)
                .bind(i32::from(status))
                .execute(&mut *tx)
                .await?;
                sqlx::query("update public.webhook_endpoints set consecutive_failures = 0 where id = $1")
                    .bind(delivery.endpoint_id)
                    .execute(&mut *tx)
                    .await?;
                tx.commit().await?;
                done.delivered += 1;
                continue;
            }
            Ok(status @ 300..=399) => (
                Some(status),
                format!("HTTP {status} redirect (redirects are not followed)"),
            ),
            Ok(status) => (Some(status), format!("HTTP {status}")),
            Err(why) => (None, why),
        };

        // Failed: wait twice as long as last time (2, 4, 8 ... minutes, at most a day), or give up.
        let attempts = delivery.attempts + 1;
        let given_up = attempts >= MAX_ATTEMPTS;
        let wait_minutes = 2i64
            .checked_pow(attempts.clamp(1, 20) as u32)
            .unwrap_or(LONGEST_WAIT_MINUTES)
            .min(LONGEST_WAIT_MINUTES);
        let mut tx = as_service(state).await?;
        sqlx::query(
            "update public.webhook_deliveries set status = $2, attempts = $3, \
                    next_attempt_at = now() + make_interval(mins => $4), last_status_code = $5, last_error = $6 \
              where id = $1",
        )
        .bind(delivery.id)
        .bind(if given_up { "dead" } else { "pending" })
        .bind(attempts)
        .bind(wait_minutes as i32)
        .bind(status.map(i32::from))
        .bind(&error)
        .execute(&mut *tx)
        .await?;
        // counted in the database, one at a time: several failures in one run each count
        let (failures,): (Option<i32>,) = sqlx::query_as("select public.bump_webhook_failures($1)")
            .bind(delivery.endpoint_id)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        if given_up {
            done.dead += 1;
        } else {
            done.failed += 1;
        }
        let failures = failures.unwrap_or(0);
        if failures >= BREAKER_THRESHOLD {
            switch_off(
                state,
                delivery,
                &format!("circuit breaker: {failures} consecutive delivery failures (last: {error})"),
                "Webhook endpoint disabled",
                &format!(
                    "Deliveries to {} failed {failures} times in a row; the endpoint has been disabled. Fix the \
                     receiver, then redeliver from the API console to re-arm it.",
                    delivery.url
                ),
            )
            .await?;
            off.push(delivery.endpoint_id);
            done.switched_off += 1;
        }
    }
    if done != Delivered::default() {
        tracing::info!(
            delivered = done.delivered,
            failed = done.failed,
            dead = done.dead,
            switched_off = done.switched_off,
            "webhook deliveries"
        );
    }
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    #[test]
    fn addresses_that_are_not_public_are_known_for_what_they_are() {
        for (address, why) in [
            ("0.0.0.0", "this-network"),
            ("10.1.2.3", "private"),
            ("100.64.0.1", "carrier-grade NAT"),
            ("100.127.255.255", "carrier-grade NAT"),
            ("127.0.0.1", "loopback"),
            ("127.255.255.254", "loopback"),
            ("169.254.169.254", "link-local / cloud metadata"),
            ("172.16.0.1", "private"),
            ("172.31.255.255", "private"),
            ("192.0.0.1", "IETF protocol assignments"),
            ("192.0.2.9", "documentation"),
            ("192.168.1.1", "private"),
            ("198.18.0.1", "benchmarking"),
            ("198.19.255.255", "benchmarking"),
            ("198.51.100.7", "documentation"),
            ("203.0.113.7", "documentation"),
            ("224.0.0.1", "multicast"),
            ("255.255.255.255", "reserved"),
            ("::", "unspecified"),
            ("::1", "loopback"),
            ("::ffff:10.0.0.1", "private"),
            ("::ffff:127.0.0.1", "loopback"),
            ("::ffff:169.254.169.254", "link-local / cloud metadata"),
            ("::10.0.0.1", "private"),
            ("::8.8.8.8", "IPv4-compatible"),
            ("64:ff9b::10.0.0.1", "private"),
            ("64:ff9b::7f00:1", "loopback"),
            ("2002:0a00:0001::1", "6to4 to a non-public address"),
            ("2002:7f00:0001::1", "6to4 to a non-public address"),
            ("fc00::1", "unique-local"),
            ("fd12:3456::1", "unique-local"),
            ("fe80::1", "link-local"),
            ("fec0::1", "site-local"),
            ("ff02::1", "multicast"),
            ("2001:db8::1", "documentation"),
            ("100::1", "discard-only"),
        ] {
            assert_eq!(not_public(ip(address)), Some(why), "{address}");
        }
        for public in [
            "8.8.8.8",
            "1.1.1.1",
            "100.63.255.255",
            "100.128.0.0",
            "172.15.255.255",
            "172.32.0.0",
            "192.0.1.1",
            "198.17.255.255",
            "198.20.0.0",
            "223.255.255.255",
            "2606:4700:4700::1111",
            "::ffff:8.8.8.8",
            "64:ff9b::8.8.8.8",
            "2002:0808:0808::1",
            "2001:4860:4860::8888",
        ] {
            assert_eq!(not_public(ip(public)), None, "{public}");
        }
    }

    #[test]
    fn only_a_public_https_address_is_one_a_webhook_may_go_to() {
        for good in [
            "https://hooks.example.com/in",
            "https://hooks.example.com:8443/in?x=1",
            "  https://Hooks.Example.com./in  ",
            "https://8.8.8.8/in",
            "https://[2606:4700:4700::1111]/in",
        ] {
            assert!(check_url(good).is_ok(), "{good}");
        }
        for (bad, why) in [
            ("", "URL is required"),
            ("   ", "URL is required"),
            ("not a url", "not a valid URL"),
            ("http://hooks.example.com/in", "webhook URLs must use https://"),
            ("ftp://hooks.example.com/in", "webhook URLs must use https://"),
            ("file:///etc/passwd", "webhook URLs must use https://"),
            (
                "https://user:pw@hooks.example.com/",
                "URLs with embedded credentials are not allowed",
            ),
            (
                "https://user@hooks.example.com/",
                "URLs with embedded credentials are not allowed",
            ),
            ("https://localhost/x", "internal host names are not allowed"),
            ("https://LOCALHOST./x", "internal host names are not allowed"),
            ("https://db.internal/x", "internal host names are not allowed"),
            ("https://printer.local/x", "internal host names are not allowed"),
            ("https://nas.lan/x", "internal host names are not allowed"),
            ("https://wiki.corp/x", "internal host names are not allowed"),
            ("https://x.intranet/x", "internal host names are not allowed"),
            ("https://a.home.arpa/x", "internal host names are not allowed"),
            ("https://metadata/x", "cloud metadata hosts are not allowed"),
            (
                "https://metadata.google.internal/x",
                "internal host names are not allowed",
            ),
            ("https://metadata.example.com/x", "cloud metadata hosts are not allowed"),
            ("https://intranet/x", "host must be a fully-qualified domain name"),
            ("https://127.0.0.1/x", "address is loopback"),
            ("https://10.0.0.5:8443/x", "address is private"),
            (
                "https://169.254.169.254/latest/meta-data",
                "address is link-local / cloud metadata",
            ),
            // however an IPv4 address is spelled, it is read as the address it is
            ("https://2130706433/x", "address is loopback"),
            ("https://0x7f.1/x", "address is loopback"),
            ("https://0177.0.0.1/x", "address is loopback"),
            ("https://[::1]/x", "address is loopback"),
            ("https://[::ffff:10.0.0.1]/x", "address is private"),
            ("https://[fe80::1]/x", "address is link-local"),
        ] {
            assert_eq!(check_url(bad).err().as_deref(), Some(why), "{bad}");
        }
        assert_eq!(
            check_url(&format!("https://a.example.com/{}", "x".repeat(2048)))
                .err()
                .as_deref(),
            Some("URL is too long")
        );
    }

    #[test]
    fn a_name_is_only_as_public_as_every_address_it_resolves_to() {
        let at = |address: &str| SocketAddr::new(ip(address), 443);
        assert!(all_public(&[at("8.8.8.8"), at("2606:4700:4700::1111")]).is_ok());
        assert_eq!(
            all_public(&[at("8.8.8.8"), at("10.0.0.5")]).err().as_deref(),
            Some("host resolves to a private address (10.0.0.5)")
        );
        assert_eq!(
            all_public(&[at("::ffff:169.254.169.254")]).err().as_deref(),
            Some("host resolves to a link-local / cloud metadata address (::ffff:169.254.169.254)")
        );
    }

    #[test]
    fn the_signature_is_the_one_receivers_check() {
        // HMAC-SHA256("whsec_test", "1700000000.n-1.{\"a\":1}"), computed independently
        let header = signature("whsec_test", 1_700_000_000, "n-1", "{\"a\":1}");
        let mut mac = Hmac::<Sha256>::new_from_slice(b"whsec_test").unwrap();
        mac.update(b"1700000000.n-1.{\"a\":1}");
        assert_eq!(
            header,
            format!("t=1700000000,n=n-1,v1={}", hex::encode(mac.finalize().into_bytes()))
        );
        // the body, the time, the nonce and the secret are all under it
        for other in [
            signature("whsec_test", 1_700_000_000, "n-1", "{\"a\":2}"),
            signature("whsec_test", 1_700_000_001, "n-1", "{\"a\":1}"),
            signature("whsec_test", 1_700_000_000, "n-2", "{\"a\":1}"),
            signature("whsec_other", 1_700_000_000, "n-1", "{\"a\":1}"),
        ] {
            assert_ne!(header.rsplit('=').next(), other.rsplit('=').next());
        }
    }
}
