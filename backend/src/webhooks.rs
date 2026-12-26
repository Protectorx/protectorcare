//! Delivery of customer webhooks: events an organisation asked to be sent to an address of its own.
//!
//! The schema queues a row in `webhook_deliveries` for each event and endpoint; every five minutes this sends the
//! ones that are due. The contract with receivers is the edge function's: a JSON body, signed
//! (`X-Signature: t=<epoch>,n=<nonce>,v1=<hex>`, HMAC-SHA256 of `<t>.<n>.<body>` under the endpoint's secret),
//! delivered at least once (`X-Delivery-Id` lets a receiver drop a repeat), retried with a doubling wait up to a
//! day, given up after 12 attempts, and an endpoint that fails 10 times running is switched off and its
//! managers told.
//!
//! **The address is the customer's, so this is the one place the service calls wherever it is told to.** What
//! keeps that from being turned on the service's own network:
//! - only `https://`, no credentials in the address, no internal names;
//! - the host is resolved once, here, as a full name (no search domains); every address it resolves to must be a
//!   public one, and the request is then made to exactly those addresses. (The edge function checked the name
//!   and then let the request resolve it again, so a name that answered "public" the first time and "internal"
//!   the second got through.) If the name cannot be resolved, nothing is sent and the delivery is retried;
//! - no proxy from the environment, a redirect is a failure and never followed, and nothing is sent twice by
//!   the HTTP client on its own;
//! - a delivery to an address that is not allowed is parked and its endpoint switched off, until an
//!   administrator changes it;
//! - the customer is told that an address was not allowed, never which internal address a name led to;
//! - the receiver's answer is not read beyond its status.
//!
//! The same safeguards serve the other requests the service makes to addresses it is given rather than ones
//! fixed in its code (`fetch_public`, `post_public`): the provider registers a platform administrator points it
//! at, a workflow's webhook, the NDIS pricing page.
//!
//! **One organisation cannot hold up another's deliveries**: a run takes at most a few deliveries per endpoint
//! and per organisation, the queue of an endpoint that is off is parked in one step and takes no place in a
//! run, the body is sent as the database holds it (never parsed here, so no payload can fail the whole run),
//! and one delivery's trouble with the database is that delivery's alone.

use crate::AppState;
use hmac::{Hmac, KeyInit, Mac};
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
/// Deliveries attempted in one run, and the most of them for one endpoint and for one organisation.
pub const BATCH: i64 = 25;
pub const PER_ENDPOINT: i64 = 5;
pub const PER_TENANT: i64 = 10;
/// The largest body that is sent. An event larger than this is parked.
pub const MAX_BODY_BYTES: i32 = 256 * 1024;
const LONGEST_WAIT_MINUTES: i64 = 24 * 60;
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(5);
/// What a parked delivery says when its endpoint is off. (The console shows it.)
const ENDPOINT_OFF: &str = "endpoint disabled (circuit breaker)";
/// Why a closed organisation's delivery was not sent (SEC6, `tenant_access_state` closed).
const ORGANISATION_CLOSED: &str = "organisation_closed: not sent, as the organisation's access has ended";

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

/// For tests only: a network to deliver into that is not the real one. The schema will not hold an endpoint
/// whose address is local, and a test cannot answer for a public one, nor make a name resolve as it pleases.
#[doc(hidden)]
#[derive(Clone, Default)]
pub struct TestNetwork {
    /// Deliveries to this exact host name go, over plain HTTP, to this local address.
    pub stand_in: Option<(String, SocketAddr)>,
    /// What these host names resolve to, in place of asking the system. A name not listed is asked for real.
    pub resolves: Vec<(String, Vec<IpAddr>)>,
}

/// Why an address is not a public one, or `None` when it is.
pub fn not_public(address: IpAddr) -> Option<&'static str> {
    match address {
        IpAddr::V4(v4) => not_public_v4(v4),
        IpAddr::V6(v6) => not_public_v6(v6),
    }
}

fn not_public_v4(address: Ipv4Addr) -> Option<&'static str> {
    const BLOCKS: [([u8; 4], u32, &str); 15] = [
        ([0, 0, 0, 0], 8, "this-network"),
        ([10, 0, 0, 0], 8, "private"),
        ([100, 64, 0, 0], 10, "carrier-grade NAT"),
        ([127, 0, 0, 0], 8, "loopback"),
        ([169, 254, 0, 0], 16, "link-local / cloud metadata"),
        ([172, 16, 0, 0], 12, "private"),
        ([192, 0, 0, 0], 24, "IETF protocol assignments"),
        ([192, 0, 2, 0], 24, "documentation"),
        ([192, 88, 99, 0], 24, "6to4 relay"),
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

/// An IPv6 address is public only if it is in the space given out for the public internet (`2000::/3`) and not
/// in one of the parts of it set aside; or if it is an IPv4 address written as IPv6, and that address is public.
fn not_public_v6(address: Ipv6Addr) -> Option<&'static str> {
    let h = address.segments();
    let embedded = |a: u16, b: u16| Ipv4Addr::new((a >> 8) as u8, a as u8, (b >> 8) as u8, b as u8);
    // ::ffff:a.b.c.d
    if let Some(v4) = address.to_ipv4_mapped() {
        return not_public_v4(v4);
    }
    // NAT64's well-known prefix (64:ff9b::/96): how a host with IPv6 only reaches an IPv4 address
    if h[0] == 0x64 && h[1] == 0xff9b && h[2..6].iter().all(|x| *x == 0) {
        return not_public_v4(embedded(h[6], h[7]));
    }
    if h[0] & 0xe000 != 0x2000 {
        return Some(if address.is_unspecified() {
            "unspecified"
        } else if address.is_loopback() {
            "loopback"
        } else if h[0] & 0xfe00 == 0xfc00 {
            "unique-local"
        } else if h[0] & 0xffc0 == 0xfe80 {
            "link-local"
        } else if h[0] & 0xff00 == 0xff00 {
            "multicast"
        } else {
            "not a global"
        });
    }
    // set aside within the public space
    if h[0] == 0x2001 && h[1] < 0x0200 {
        // 2001::/23: Teredo, ORCHID, benchmarking and the like
        return Some("IETF protocol assignments");
    }
    if h[0] == 0x2001 && h[1] == 0x0db8 {
        return Some("documentation");
    }
    if h[0] == 0x2002 {
        // an IPv4 address wrapped in IPv6, by a mechanism long retired
        return Some("6to4");
    }
    if h[0] == 0x3fff && h[1] & 0xf000 == 0 {
        return Some("documentation");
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

/// The first address a host resolved to that is not public, with why; `None` when every one is public.
fn first_not_public(addresses: &[SocketAddr]) -> Option<(IpAddr, &'static str)> {
    addresses
        .iter()
        .find_map(|address| not_public(address.ip()).map(|why| (address.ip(), why)))
}

enum Destination {
    /// Send to this address, connecting only to these checked addresses (none for an address written as an IP).
    Go {
        url: reqwest::Url,
        pinned: Option<(String, Vec<SocketAddr>)>,
        plain_http: bool,
    },
    /// Not an address a webhook may go to: the reason, in words for the customer.
    Blocked(String),
    /// The name did not resolve just now: try again later.
    Unresolved,
}

async fn destination(raw: &str, network: Option<&TestNetwork>) -> Destination {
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
    let port = url.port_or_known_default().unwrap_or(443);
    if let Some((_, address)) = network
        .and_then(|n| n.stand_in.as_ref())
        .filter(|(host, _)| *host == name)
    {
        let mut local = url.clone();
        if local.set_scheme("http").is_err() || local.set_port(Some(address.port())).is_err() {
            return Destination::Blocked("not a valid URL".into());
        }
        return Destination::Go {
            url: local,
            pinned: Some((name, vec![*address])),
            plain_http: true,
        };
    }
    let told = network.and_then(|n| n.resolves.iter().find(|(host, _)| *host == name));
    let addresses: Vec<SocketAddr> = match told {
        Some((_, addresses)) => addresses.iter().map(|ip| SocketAddr::new(*ip, port)).collect(),
        None => {
            // Asked for as a full name (with its final dot), so that the machine's own search domains are not
            // tried: `a.b.svc` must not quietly become `a.b.svc.cluster.local`.
            let absolute = if name.ends_with('.') {
                name.clone()
            } else {
                format!("{name}.")
            };
            let lookup = async {
                let found = tokio::net::lookup_host((absolute.as_str(), port)).await?;
                Ok::<Vec<SocketAddr>, std::io::Error>(found.collect())
            };
            match tokio::time::timeout(RESOLVE_TIMEOUT, lookup).await {
                Ok(Ok(found)) => found,
                // no such name, no answer, or too slow: nothing is sent on the strength of the name alone
                _ => return Destination::Unresolved,
            }
        }
    };
    if addresses.is_empty() {
        return Destination::Unresolved;
    }
    if let Some((address, why)) = first_not_public(&addresses) {
        // which address, and what kind, is for the operator's log: told to the customer it would map the
        // inside of the network one name at a time
        tracing::warn!(host = name, %address, why, "webhooks: a host resolved to an address that is not public");
        return Destination::Blocked("host resolves to an address that is not public".into());
    }
    Destination::Go {
        url,
        pinned: Some((name, addresses)),
        plain_http: false,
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

/// A client of its own for one request: no proxy from the environment, no redirect followed, nothing retried, and
/// (when `pinned`) connecting only to the addresses that were checked, whatever the name says a moment later.
fn pinned_client(
    pinned: Option<&(String, Vec<SocketAddr>)>,
    plain_http: bool,
    timeout: Duration,
) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(5))
        .timeout(timeout)
        .https_only(!plain_http);
    if let Some((host, addresses)) = pinned {
        builder = builder.resolve_to_addrs(host, addresses);
    }
    builder.build().map_err(|_| "could not prepare the request".to_string())
}

/// Make the request. `Ok` is the receiver's status; `Err` is why there was none.
async fn send(
    url: reqwest::Url,
    pinned: Option<(String, Vec<SocketAddr>)>,
    plain_http: bool,
    headers: [(&'static str, String); 3],
    body: String,
) -> Result<u16, String> {
    // A client of its own for each delivery: no connection, and nothing learnt from one receiver, is carried
    // to the next.
    let client = pinned_client(pinned.as_ref(), plain_http, SEND_TIMEOUT)?;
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

/// Why a request to an address outside, made the way a webhook is sent (`fetch_public`, `post_public`), was not
/// made or not answered. Every reason is in the service's own words: never a library's, and never anything the
/// other side sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outbound {
    /// Not an address the service may call (not `https`, not public, or a name that resolves to an address that
    /// is not public), here or at a redirect. The reason is for the operator's log: which internal address a name
    /// led to is not for whoever configured it.
    Blocked(String),
    /// The name did not resolve just now.
    Unresolved,
    /// Asked, and no usable answer: "HTTP 404", "timed out", "answer too large" and the like.
    Failed(String),
}

/// Redirects `fetch_public` follows, each to an address checked as the first was.
pub const MAX_REDIRECTS: usize = 3;

/// How a request that was made failed, in the service's own words.
fn failure(e: &reqwest::Error) -> Outbound {
    Outbound::Failed(
        if e.is_timeout() {
            "timed out"
        } else if e.is_connect() {
            "could not connect"
        } else {
            "request failed"
        }
        .into(),
    )
}

/// `GET` an address on the public internet, with the safeguards a webhook has (only `https`, no credentials, no
/// internal names; the name resolved once, every address it gives public, and the request made to exactly
/// those). A redirect is followed, at most `MAX_REDIRECTS` times, only to an address that passes the same checks
/// and is resolved and pinned again. Only a 200 is an answer; it is read up to `max_bytes` (more is a failure,
/// never a cut-off file), and the whole of it, redirects included, must arrive within `timeout`.
pub async fn fetch_public(
    raw: &str,
    network: Option<&TestNetwork>,
    headers: &[(&'static str, &str)],
    max_bytes: usize,
    timeout: Duration,
) -> Result<Vec<u8>, Outbound> {
    let fetch = async {
        let mut address = raw.trim().to_string();
        for _ in 0..=MAX_REDIRECTS {
            let (url, pinned, plain_http) = match destination(&address, network).await {
                Destination::Go {
                    url,
                    pinned,
                    plain_http,
                } => (url, pinned, plain_http),
                Destination::Blocked(why) => return Err(Outbound::Blocked(why)),
                Destination::Unresolved => return Err(Outbound::Unresolved),
            };
            let client = pinned_client(pinned.as_ref(), plain_http, timeout).map_err(Outbound::Failed)?;
            let mut request = client.get(url);
            for (name, value) in headers {
                request = request.header(*name, *value);
            }
            let mut response = request.send().await.map_err(|e| failure(&e))?;
            let status = response.status().as_u16();
            if matches!(status, 301 | 302 | 303 | 307 | 308) {
                // Where it says to go, read against the address as it was written (not the one a test stood
                // in for it), and then checked from the start like any other.
                let next = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|to| reqwest::Url::parse(&address).ok()?.join(to).ok());
                let Some(next) = next else {
                    return Err(Outbound::Failed(format!("HTTP {status} redirect with nowhere to go")));
                };
                address = next.to_string();
                continue;
            }
            if status != 200 {
                return Err(Outbound::Failed(format!("HTTP {status}")));
            }
            if response.content_length().is_some_and(|n| n > max_bytes as u64) {
                return Err(Outbound::Failed("answer too large".into()));
            }
            // read piece by piece, so that an answer with no stated length cannot be larger than is allowed either
            let mut answer = Vec::new();
            loop {
                match response.chunk().await {
                    Ok(Some(piece)) => {
                        if answer.len() + piece.len() > max_bytes {
                            return Err(Outbound::Failed("answer too large".into()));
                        }
                        answer.extend_from_slice(&piece);
                    }
                    Ok(None) => return Ok(answer),
                    Err(e) => return Err(failure(&e)),
                }
            }
        }
        Err(Outbound::Failed(format!("more than {MAX_REDIRECTS} redirects")))
    };
    tokio::time::timeout(timeout, fetch)
        .await
        .unwrap_or_else(|_| Err(Outbound::Failed("timed out".into())))
}

/// `POST` a JSON body to an address on the public internet, with the safeguards a webhook has (see
/// `fetch_public`). A redirect is never followed: it is the receiver's answer. `Ok` is the receiver's status; its
/// answer is not read beyond that.
pub async fn post_public(
    raw: &str,
    network: Option<&TestNetwork>,
    headers: Vec<(&'static str, String)>,
    body: String,
    timeout: Duration,
) -> Result<u16, Outbound> {
    let (url, pinned, plain_http) = match destination(raw, network).await {
        Destination::Go {
            url,
            pinned,
            plain_http,
        } => (url, pinned, plain_http),
        Destination::Blocked(why) => return Err(Outbound::Blocked(why)),
        Destination::Unresolved => return Err(Outbound::Unresolved),
    };
    let client = pinned_client(pinned.as_ref(), plain_http, timeout).map_err(Outbound::Failed)?;
    let mut request = client.post(url).header("content-type", "application/json").body(body);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    match tokio::time::timeout(timeout, request.send()).await {
        Ok(Ok(response)) => Ok(response.status().as_u16()),
        Ok(Err(e)) => Err(failure(&e)),
        Err(_) => Err(Outbound::Failed("timed out".into())),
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
    /// The event exactly as the database holds it; `None` when it is larger than is sent.
    body: Option<String>,
    attempts: i32,
    endpoint_id: Uuid,
}

/// Park one delivery: it will not be tried again by itself.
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

/// Park, in one step, everything waiting for endpoints that are off, anything whose endpoint is not its own
/// organisation's, and everything of an organisation whose access has ended (SEC6: its read-only window is over;
/// nothing more of its records goes to its integrations, and on renewal an administrator can send any of them again
/// from the console). The read-only window still sends. None of it takes a place in a run. Returns how many were
/// parked. (Which organisations are closed is worked out once a statement, from the windows that have ended, never
/// once a delivery: a closed organisation's queue can be long.)
async fn park_what_cannot_go(state: &AppState, only_tenant: Option<Uuid>) -> Result<u64, sqlx::Error> {
    let mut tx = as_service(state).await?;
    let off = sqlx::query(
        "update public.webhook_deliveries d set status = 'dead', last_error = $2, last_status_code = null \
           from public.webhook_endpoints e \
          where e.id = d.endpoint_id and e.tenant_id = d.tenant_id and not e.is_active \
            and d.status = 'pending' and ($1::uuid is null or d.tenant_id = $1)",
    )
    .bind(only_tenant)
    .bind(ENDPOINT_OFF)
    .execute(&mut *tx)
    .await?;
    let crossed = sqlx::query(
        "update public.webhook_deliveries d set status = 'dead', last_status_code = null, \
                last_error = 'endpoint does not belong to this organisation' \
          where d.status = 'pending' and ($1::uuid is null or d.tenant_id = $1) \
            and not exists (select 1 from public.webhook_endpoints e \
                             where e.id = d.endpoint_id and e.tenant_id = d.tenant_id)",
    )
    .bind(only_tenant)
    .execute(&mut *tx)
    .await?;
    let closed = sqlx::query(
        "update public.webhook_deliveries d set status = 'dead', last_status_code = null, last_error = $2 \
          where d.status = 'pending' and ($1::uuid is null or d.tenant_id = $1) \
            and d.tenant_id = any(array(select w.tenant_id from public.tenant_lapse_windows w \
                                         where w.closes_at <= now() and not public.tenant_read_open(w.tenant_id)))",
    )
    .bind(only_tenant)
    .bind(ORGANISATION_CLOSED)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(off.rows_affected() + crossed.rows_affected() + closed.rows_affected())
}

/// Switch an endpoint off, park what is waiting for it, and tell the organisation's managers why.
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
    sqlx::query(
        "update public.webhook_deliveries set status = 'dead', last_error = $2, last_status_code = null \
          where endpoint_id = $1 and status = 'pending' and next_attempt_at <= now()",
    )
    .bind(delivery.endpoint_id)
    .bind(ENDPOINT_OFF)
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
    run(state, None, None).await
}

/// As `deliver_due`, for one organisation's deliveries and into a test network. For tests.
#[doc(hidden)]
pub async fn deliver_due_for(state: &AppState, tenant: Uuid, network: TestNetwork) -> Result<Delivered, String> {
    run(state, Some(tenant), Some(network)).await
}

/// What became of one delivery.
enum Step {
    Delivered,
    Failed,
    Dead,
    /// Dead, and its endpoint switched off with it.
    DeadAndOff,
    /// Failed (or given up), and that failure switched its endpoint off.
    FailedAndOff {
        given_up: bool,
    },
    /// Its endpoint was switched off since the run began: parked with the rest of that endpoint's queue.
    AlreadyOff,
}

async fn run(state: &AppState, only_tenant: Option<Uuid>, network: Option<TestNetwork>) -> Result<Delivered, String> {
    let mut done = Delivered::default();
    let parked = park_what_cannot_go(state, only_tenant)
        .await
        .map_err(|e| e.to_string())?;
    done.dead += parked as usize;

    let due: Vec<Due> = async {
        let mut tx = as_service(state).await?;
        // The body is taken as text, as the database holds it, and never parsed here. At most a few for each
        // endpoint and each organisation, so that no one of them fills a run. None of an organisation that closed
        // since the parking step above (the next run parks them).
        let due = sqlx::query_as(
            "select id, tenant_id, event_type, body, attempts, endpoint_id from ( \
               select *, row_number() over (partition by tenant_id order by next_attempt_at, id) as of_tenant from ( \
                 select d.id, d.tenant_id, d.event_type, d.attempts, d.endpoint_id, d.next_attempt_at, \
                        case when octet_length(d.payload::text) <= $3 then d.payload::text end as body, \
                        row_number() over (partition by d.endpoint_id order by d.next_attempt_at, d.id) as of_endpoint \
                   from public.webhook_deliveries d \
                   join public.webhook_endpoints e \
                     on e.id = d.endpoint_id and e.tenant_id = d.tenant_id and e.is_active \
                  where d.status = 'pending' and d.next_attempt_at <= now() \
                    and ($2::uuid is null or d.tenant_id = $2) \
                    and d.tenant_id <> all(array(select w.tenant_id from public.tenant_lapse_windows w \
                                                  where w.closes_at <= now() and not public.tenant_read_open(w.tenant_id))) \
               ) by_endpoint where of_endpoint <= $4 \
             ) by_tenant \
             where of_tenant <= $5 \
             order by next_attempt_at, id \
             limit $1",
        )
        .bind(BATCH)
        .bind(only_tenant)
        .bind(MAX_BODY_BYTES)
        .bind(PER_ENDPOINT)
        .bind(PER_TENANT)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(due)
    }
    .await
    .map_err(|e| e.to_string())?;

    let mut troubles = 0usize;
    for (at, delivery) in due.iter().enumerate() {
        if state.is_stopping() {
            return Err(format!(
                "stopped with the service; {} deliveries are left for the next run",
                due.len() - at
            ));
        }
        match deliver(state, delivery, network.as_ref()).await {
            Ok(Step::Delivered) => done.delivered += 1,
            Ok(Step::Failed) => done.failed += 1,
            Ok(Step::Dead | Step::AlreadyOff) => done.dead += 1,
            Ok(Step::DeadAndOff) => {
                done.dead += 1;
                done.switched_off += 1;
            }
            Ok(Step::FailedAndOff { given_up }) => {
                if given_up {
                    done.dead += 1;
                } else {
                    done.failed += 1;
                }
                done.switched_off += 1;
            }
            // one delivery's trouble with the database is that delivery's: the rest of the run goes on
            Err(e) => {
                troubles += 1;
                tracing::error!(delivery = %delivery.id, error = %e, "webhooks: a delivery could not be recorded");
            }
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
    if troubles > 0 {
        return Err(format!(
            "{troubles} deliveries could not be recorded; they are tried again"
        ));
    }
    Ok(done)
}

/// Send one delivery and record what became of it.
async fn deliver(state: &AppState, delivery: &Due, network: Option<&TestNetwork>) -> Result<Step, sqlx::Error> {
    let Some(body) = delivery.body.clone() else {
        park(state, delivery, "payload is too large to send", false).await?;
        return Ok(Step::Dead);
    };
    // The endpoint as it is now, not as it was when the run began: it may have been switched off, pointed
    // somewhere else or given a new secret since.
    let mut tx = as_service(state).await?;
    let endpoint: Option<(String, Option<String>, bool)> =
        sqlx::query_as("select url, secret, is_active from public.webhook_endpoints where id = $1 and tenant_id = $2")
            .bind(delivery.endpoint_id)
            .bind(delivery.tenant_id)
            .fetch_optional(&mut *tx)
            .await?;
    tx.commit().await?;
    let Some((url, secret, true)) = endpoint else {
        park(state, delivery, ENDPOINT_OFF, false).await?;
        return Ok(Step::AlreadyOff);
    };
    let Some(secret) = secret.filter(|s| !s.is_empty()) else {
        park(state, delivery, "endpoint has no signing secret", false).await?;
        return Ok(Step::Dead);
    };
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
        ("x-signature", signature(&secret, timestamp, &nonce, &body)),
        ("x-webhook-event", event_type),
        ("x-delivery-id", delivery.id.to_string()),
    ];

    // (whether a failure counts against the endpoint: a name that did not resolve may be our resolver's fault)
    let (outcome, counts_against_endpoint) = match destination(&url, network).await {
        Destination::Blocked(why) => {
            park(state, delivery, &format!("blocked: {why}"), true).await?;
            switch_off(
                state,
                delivery,
                &format!("blocked destination: {why}"),
                "Webhook endpoint blocked",
                &format!(
                    "Deliveries to {url} were refused ({why}). Webhook endpoints must be public https:// addresses. \
                     The endpoint has been disabled."
                ),
            )
            .await?;
            return Ok(Step::DeadAndOff);
        }
        Destination::Unresolved => (Err("host did not resolve".to_string()), false),
        Destination::Go {
            url,
            pinned,
            plain_http,
        } => (send(url, pinned, plain_http, headers, body).await, true),
    };

    let (status, error) = match outcome {
        Ok(status @ 200..=299) => {
            let mut tx = as_service(state).await?;
            sqlx::query(
                "update public.webhook_deliveries set status = 'delivered', delivered_at = now(), \
                        last_status_code = $2, last_error = null, attempts = attempts + 1 \
                  where id = $1 and status = 'pending'",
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
            return Ok(Step::Delivered);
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
          where id = $1 and status = 'pending'",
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
    let failures = if counts_against_endpoint {
        let (failures,): (Option<i32>,) = sqlx::query_as("select public.bump_webhook_failures($1)")
            .bind(delivery.endpoint_id)
            .fetch_one(&mut *tx)
            .await?;
        failures.unwrap_or(0)
    } else {
        0
    };
    tx.commit().await?;
    if failures >= BREAKER_THRESHOLD {
        switch_off(
            state,
            delivery,
            &format!("circuit breaker: {failures} consecutive delivery failures (last: {error})"),
            "Webhook endpoint disabled",
            &format!(
                "Deliveries to {url} failed {failures} times in a row; the endpoint has been disabled. Fix the \
                 receiver, then redeliver from the API console to re-arm it."
            ),
        )
        .await?;
        return Ok(Step::FailedAndOff { given_up });
    }
    Ok(if given_up { Step::Dead } else { Step::Failed })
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
            ("192.88.99.1", "6to4 relay"),
            ("192.168.1.1", "private"),
            ("198.18.0.1", "benchmarking"),
            ("198.19.255.255", "benchmarking"),
            ("198.51.100.7", "documentation"),
            ("203.0.113.7", "documentation"),
            ("224.0.0.1", "multicast"),
            ("255.255.255.255", "reserved"),
            ("::", "unspecified"),
            ("::1", "loopback"),
            // an IPv4 address written as IPv6 is the IPv4 address it is
            ("::ffff:10.0.0.1", "private"),
            ("::ffff:127.0.0.1", "loopback"),
            ("::ffff:169.254.169.254", "link-local / cloud metadata"),
            ("64:ff9b::10.0.0.1", "private"),
            ("64:ff9b::7f00:1", "loopback"),
            // other ways of carrying an IPv4 address, none of them public space
            ("::10.0.0.1", "not a global"),
            ("::8.8.8.8", "not a global"),
            ("::ffff:0:7f00:1", "not a global"),
            ("64:ff9b:1::7f00:1", "not a global"),
            ("2002:0a00:0001::1", "6to4"),
            ("2002:0808:0808::1", "6to4"),
            ("2001::1", "IETF protocol assignments"),
            ("2001:0:4136:e378:8000:63bf:3fff:fdd2", "IETF protocol assignments"),
            ("2001:10::1", "IETF protocol assignments"),
            ("2001:2::1", "IETF protocol assignments"),
            ("fc00::1", "unique-local"),
            ("fd12:3456::1", "unique-local"),
            ("fe80::1", "link-local"),
            ("fec0::1", "not a global"),
            ("ff02::1", "multicast"),
            ("2001:db8::1", "documentation"),
            ("3fff::1", "documentation"),
            ("100::1", "not a global"),
            ("5f00::1", "not a global"),
            ("4000::1", "not a global"),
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
            "192.88.98.255",
            "198.17.255.255",
            "198.20.0.0",
            "223.255.255.255",
            "2606:4700:4700::1111",
            "2001:4860:4860::8888",
            "2001:200::1",
            "2a00:1450:4001::1",
            "3ffe::1",
            "::ffff:8.8.8.8",
            "64:ff9b::8.8.8.8",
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
            ("https://127.1/x", "address is loopback"),
            ("https://[::1]/x", "address is loopback"),
            ("https://[::ffff:10.0.0.1]/x", "address is private"),
            ("https://[fe80::1]/x", "address is link-local"),
            ("https://[2002:7f00:1::1]/x", "address is 6to4"),
        ] {
            assert_eq!(check_url(bad).err().as_deref(), Some(why), "{bad}");
        }
        // a backslash is a slash to the parser, so what follows it is path: the host checked is the host called
        let odd = check_url("https://hooks.example.com\\@127.0.0.1/x").unwrap();
        assert_eq!(odd.host_str(), Some("hooks.example.com"));
        assert_eq!(odd.path(), "/@127.0.0.1/x");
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
        assert_eq!(first_not_public(&[at("8.8.8.8"), at("2606:4700:4700::1111")]), None);
        assert_eq!(
            first_not_public(&[at("8.8.8.8"), at("10.0.0.5")]),
            Some((ip("10.0.0.5"), "private"))
        );
        assert_eq!(
            first_not_public(&[at("::ffff:169.254.169.254")]),
            Some((ip("::ffff:169.254.169.254"), "link-local / cloud metadata"))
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
