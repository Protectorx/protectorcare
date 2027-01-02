//! ProtectorCare API.
//!
//! Every request that touches data runs inside one transaction that first tells Postgres who is calling
//! (`db::begin`). Row-level security and the schema's own functions then decide what the caller may see or do,
//! exactly as they are tested in `supabase/tests`.

pub mod account;
pub mod auth;
pub mod config;
pub mod db;
pub mod email_dispatch;
pub mod error;
pub mod functions;
pub mod holidays;
pub mod jobs;
mod mail;
pub mod mfa;
mod net;
mod payslip;
mod print_html;
pub mod provider_register;
pub mod rate_watch;
pub mod rest;
pub mod routes;
mod s3;
pub mod scan;
pub mod schedule;
pub mod scheduled;
pub mod signin;
mod sigv4;
mod sns;
mod statement_email;
pub mod storage;
mod storage_path;
mod templates;
pub mod throttle;
mod tracked_email;
pub mod webhooks;
mod worker_auth;
pub mod workflows;

use axum::http::{HeaderName, HeaderValue, Method, header};
use sqlx::PgPool;
use std::sync::Arc;
use tokio::sync::Semaphore;
use tower_http::cors::{AllowOrigin, CorsLayer};

/// How long, in all, the service waits for its background work to finish once it has stopped answering requests
/// ([`AppState::background_finished`]).
pub const STOP_WAIT: std::time::Duration = std::time::Duration::from_secs(15);

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<config::Config>,
    /// The sign-in service's connections. Private to the crate so that only `signin` can reach the account tables.
    pub(crate) auth_pool: PgPool,
    /// Password checks are deliberately slow; this caps how many run at once so they cannot take every core.
    pub(crate) password_checks: Arc<Semaphore>,
    /// The same for the slow hashes anonymous callers can ask for: the worker app's PINs (`worker_auth`) and the
    /// compliance buyers' access codes. Kept apart so that this traffic cannot take the turns staff sign-ins need.
    pub(crate) pin_checks: Arc<Semaphore>,
    /// For the bridge to the data API.
    pub(crate) http: reqwest::Client,
    /// For calls to services outside (the spam check). HTTPS, with certificates checked against the system's.
    pub(crate) outbound: reqwest::Client,
    /// The bridge's requests in flight: signed-in callers, and signed-out callers separately.
    pub(crate) rest_slots: Arc<Semaphore>,
    pub(crate) rest_slots_anon: Arc<Semaphore>,
    pub(crate) rate_limiter: Arc<functions::RateLimiter>,
    /// The request limits' buckets (`throttle`).
    pub(crate) request_limits: Arc<throttle::Throttle>,
    /// The public sitemap as last built, and until when it is served.
    pub(crate) sitemap: Arc<tokio::sync::Mutex<Option<(std::time::Instant, String)>>>,
    /// The public NDIS price list (`ndis-price-catalogue`) as last built, and until when it is served.
    pub(crate) price_catalogue: Arc<functions::PriceCatalogueCache>,
    /// Set when the service has been asked to stop: background work finishes what it is doing and starts
    /// nothing new.
    pub(crate) shutting_down: Arc<std::sync::atomic::AtomicBool>,
    stop: Arc<tokio::sync::Notify>,
    /// Public keys of Amazon SNS signing certificates already fetched, by the address they came from.
    pub(crate) sns_keys: Arc<std::sync::Mutex<std::collections::HashMap<String, Vec<u8>>>>,
    /// Certificate addresses that could not be fetched or read, and when.
    pub(crate) sns_failures: Arc<std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>>,
    /// Certificate fetches in flight.
    pub(crate) sns_fetches: Arc<Semaphore>,
    /// Spam-check answers being verified at once.
    pub(crate) turnstile_checks: Arc<Semaphore>,
    /// Reset emails being prepared after their request was answered.
    pub(crate) reset_emails: Arc<Semaphore>,
    /// Files held in memory on their way to the store, from signed-in callers: storage uploads, participant reports,
    /// price-guide imports.
    pub(crate) uploads: Arc<Semaphore>,
    /// Documents of public forms (submit-form, which anyone may call) held in memory on their way to the store:
    /// places of their own, so that anonymous visitors can never hold the ones above.
    pub(crate) form_documents: Arc<Semaphore>,
    /// Of those, the ones arriving through a signed upload (no sign-in): they may hold only a few of the places.
    pub(crate) signed_uploads: Arc<Semaphore>,
    /// The signed uploads in progress: each one's token and holder, and how many each network has (`storage`).
    pub(crate) signed_in_progress: Arc<std::sync::Mutex<storage::SignedInProgress>>,
    /// The background removal of old logos nobody uses (`compliance-business-profile`): one at a time in this
    /// process.
    pub(crate) logo_sweep: Arc<functions::LogoSweep>,
    /// For a function that caps them per user (participant-reports): how many requests that may be large each
    /// signed-in user has in progress.
    pub(crate) uploads_by_user: Arc<std::sync::Mutex<std::collections::HashMap<uuid::Uuid, usize>>>,
    /// The same for an anonymous public form (submit-form): by the visitor's network (`net::ClientIp::bucket`).
    pub(crate) uploads_by_network: Arc<std::sync::Mutex<std::collections::HashMap<String, usize>>>,
    /// Anonymous public forms (submit-form) whose organisation is being found and whose request is being counted:
    /// the database work a request does before it has used any of its network's allowance.
    pub(crate) forms_being_checked: Arc<Semaphore>,
    /// Attempts by each network (`net::ClientIp::bucket`, and an IPv6 network's /56 and /48) to have a public form
    /// checked, a minute: in memory and of its own, so the `rate-limit` route's caller-chosen identifiers cannot
    /// fill it.
    pub(crate) form_attempts: Arc<functions::RateLimiter>,
    /// Each network's own turns (an IPv4 address, an IPv6 /48) among the public forms being checked.
    pub(crate) checks_by_network: Arc<functions::NetworkTurns>,
    /// For the malware scanner only: every uploaded file and the scanner's token go through it, so it takes no
    /// proxy from the environment and follows no redirect.
    pub(crate) scanner: reqwest::Client,
    /// What the upload scanner remembers between passes.
    pub(crate) scan_memory: Arc<std::sync::Mutex<scan::Memory>>,
}

impl AppState {
    pub fn new(pool: PgPool, auth_pool: PgPool, config: config::Config) -> Self {
        let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
        let rest_timeout = std::time::Duration::from_secs(config.postgrest_timeout_seconds as u64);
        Self {
            pool,
            auth_pool,
            config: Arc::new(config),
            password_checks: Arc::new(Semaphore::new(cores.max(2))),
            pin_checks: Arc::new(Semaphore::new(cores.max(2))),
            // To a fixed private address only: a time limit on every call, no proxy from the environment, and a
            // redirect is an answer to pass back, never one to follow.
            http: reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(3))
                .timeout(rest_timeout)
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("an HTTP client with only time limits set"),
            outbound: reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(3))
                .timeout(std::time::Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("an HTTP client with only time limits set"),
            rest_slots: Arc::new(Semaphore::new(rest::MAX_IN_FLIGHT_SIGNED_IN)),
            rest_slots_anon: Arc::new(Semaphore::new(rest::MAX_IN_FLIGHT_ANON)),
            rate_limiter: Arc::default(),
            request_limits: Arc::default(),
            sitemap: Arc::default(),
            price_catalogue: Arc::default(),
            shutting_down: Arc::default(),
            stop: Arc::default(),
            sns_keys: Arc::default(),
            sns_failures: Arc::default(),
            sns_fetches: Arc::new(Semaphore::new(functions::MAX_CERTIFICATE_FETCHES)),
            turnstile_checks: Arc::new(Semaphore::new(net::MAX_TURNSTILE_CHECKS)),
            reset_emails: Arc::new(Semaphore::new(account::MAX_RESET_EMAILS_IN_PROGRESS)),
            uploads: Arc::new(Semaphore::new(storage::MAX_UPLOADS_IN_PROGRESS)),
            form_documents: Arc::new(Semaphore::new(functions::MAX_FORM_DOCUMENTS_IN_PROGRESS)),
            signed_uploads: Arc::new(Semaphore::new(storage::MAX_SIGNED_UPLOADS_IN_PROGRESS)),
            signed_in_progress: Arc::default(),
            logo_sweep: Arc::default(),
            uploads_by_user: Arc::default(),
            uploads_by_network: Arc::default(),
            forms_being_checked: Arc::new(Semaphore::new(functions::MAX_FORMS_BEING_CHECKED)),
            form_attempts: Arc::default(),
            checks_by_network: Arc::default(),
            scanner: reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(3))
                .timeout(std::time::Duration::from_secs(60))
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("an HTTP client with only time limits set"),
            scan_memory: Arc::default(),
        }
    }
}

impl AppState {
    /// Tell background work (the email dispatcher) to stop after the message in hand.
    pub fn begin_shutdown(&self) {
        self.shutting_down.store(true, std::sync::atomic::Ordering::Relaxed);
        self.stop.notify_waiters();
    }

    /// For tests: every free turn at hashing a worker PIN, held until the permit is dropped, as when the service is
    /// busy with as many as it runs at once.
    #[doc(hidden)]
    pub async fn hold_pin_checks(&self) -> tokio::sync::OwnedSemaphorePermit {
        let free = u32::try_from(self.pin_checks.available_permits()).unwrap_or(u32::MAX);
        self.pin_checks
            .clone()
            .acquire_many_owned(free)
            .await
            .expect("the PIN-hashing semaphore is never closed")
    }

    /// For tests: more turns at hashing a worker PIN at once, so a test's burst of sign-ins is not answered `busy`
    /// on a machine with few cores (the pool has one turn per core).
    #[doc(hidden)]
    pub fn widen_pin_checks(&self, more: usize) {
        self.pin_checks.add_permits(more);
    }

    /// For tests: how many of the places files arriving through signed uploads may hold are free now.
    #[doc(hidden)]
    pub fn signed_upload_places_free(&self) -> usize {
        self.signed_uploads.available_permits()
    }

    /// For tests: every free place files arriving through signed uploads may hold, held until the permit is
    /// dropped, as when that many uploads are in progress.
    #[doc(hidden)]
    pub async fn hold_signed_upload_places(&self) -> tokio::sync::OwnedSemaphorePermit {
        let free = u32::try_from(self.signed_uploads.available_permits()).unwrap_or(u32::MAX);
        self.signed_uploads
            .clone()
            .acquire_many_owned(free)
            .await
            .expect("the signed-upload semaphore is never closed")
    }

    /// For tests: every free place of the ones all uploads share (signed or not), held until the permit is dropped,
    /// as when that many uploads are in progress.
    #[doc(hidden)]
    pub async fn hold_upload_places(&self) -> tokio::sync::OwnedSemaphorePermit {
        let free = u32::try_from(self.uploads.available_permits()).unwrap_or(u32::MAX);
        self.uploads
            .clone()
            .acquire_many_owned(free)
            .await
            .expect("the upload semaphore is never closed")
    }

    /// For tests: one batch of the logo sweep (`compliance-business-profile`), run by the background sweep's own
    /// code, with `between` given the old logos no profile named that it has chosen and locked, and awaited before
    /// the batch looks at them again and removes, row and bytes, those no profile names then. The names removed.
    #[doc(hidden)]
    pub async fn sweep_old_logos_between<F, Fut>(&self, between: F) -> Result<Vec<String>, String>
    where
        F: FnOnce(Vec<String>) -> Fut,
        Fut: std::future::Future<Output = ()>,
    {
        functions::sweep_old_logos_between(self, between)
            .await
            .map_err(|e| e.to_string())
    }

    /// For tests: the batches of old logos this service has begun and finished sweeping (`compliance-business-profile`:
    /// other services sweep the same bucket, so the bucket alone cannot tell whether this one did).
    #[doc(hidden)]
    pub fn logo_sweeps(&self) -> (u64, u64) {
        self.logo_sweep.counts()
    }

    /// For tests: keep this service's next batch of the logo sweep waiting at its start (once it has begun) until
    /// the guard is dropped.
    #[doc(hidden)]
    pub async fn hold_logo_sweeps(&self) -> tokio::sync::OwnedMutexGuard<()> {
        self.logo_sweep.hold().await
    }

    /// Resolves once no sweep of old logos is in progress: for a stop, so a sweep that has removed rows also removes
    /// their bytes from the store (the caller bounds the wait: [`AppState::background_finished`]).
    pub async fn logo_sweep_finished(&self) {
        while self.logo_sweep.is_running() {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }

    /// Once the service has stopped answering requests (and told its background work to stop): wait for what is
    /// still finishing, all of it at once and under one `deadline` in all (not one each), so a stop never takes
    /// longer than that whatever hangs. Waited for: the email `dispatcher`, finishing the message in hand; the job
    /// runner (`jobs`), which starts nothing new once told to stop, gives running jobs a few seconds, then asks the
    /// database to stop them, so each ends rolled back and recorded; and a sweep of old logos
    /// (compliance-business-profile), which starts nothing new once told to stop: one in progress has already
    /// removed its rows, and is given the time to remove their bytes too, so none are left in the store with nothing
    /// pointing at them. Whether all of it finished in time.
    pub async fn background_finished(
        &self,
        deadline: std::time::Duration,
        dispatcher: tokio::task::JoinHandle<()>,
        jobs: Option<tokio::task::JoinHandle<()>>,
    ) -> bool {
        let dispatcher = async {
            let _ = dispatcher.await;
        };
        let jobs = async {
            if let Some(jobs) = jobs {
                let _ = jobs.await;
            }
        };
        tokio::time::timeout(deadline, async {
            tokio::join!(dispatcher, jobs, self.logo_sweep_finished());
        })
        .await
        .is_ok()
    }

    /// Whether the service has been asked to stop.
    pub fn is_stopping(&self) -> bool {
        self.shutting_down.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Resolves once the service has been asked to stop.
    pub async fn stopping(&self) {
        let notified = self.stop.notified();
        tokio::pin!(notified);
        // register first, then look: a stop between the two is not missed
        notified.as_mut().enable();
        if !self.shutting_down.load(std::sync::atomic::Ordering::Relaxed) {
            notified.await;
        }
    }
}

pub fn app(state: AppState) -> axum::Router {
    signin::warm_up();
    let origins: Vec<HeaderValue> = state
        .config
        .allowed_origins
        .iter()
        .filter_map(|o| o.parse().ok())
        .collect();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::PATCH, Method::DELETE])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            HeaderName::from_static("apikey"),
            HeaderName::from_static("x-client-info"),
            HeaderName::from_static("x-supabase-api-version"),
            HeaderName::from_static("prefer"),
            HeaderName::from_static("range"),
            HeaderName::from_static("range-unit"),
            HeaderName::from_static("accept-profile"),
            HeaderName::from_static("content-profile"),
            HeaderName::from_static("x-upsert"),
            header::CACHE_CONTROL,
        ])
        .expose_headers([
            HeaderName::from_static("content-range"),
            HeaderName::from_static("range-unit"),
            // when a refused request may be tried again (`throttle`)
            HeaderName::from_static("retry-after"),
        ]);
    routes::router()
        .fallback(routes::not_found)
        // inside CORS, so a refusal carries the CORS headers and the browser can read it
        .layer(axum::middleware::from_fn_with_state(state.clone(), throttle::layer))
        .with_state(state)
        .layer(cors)
        // The path only, never the query: links to files and the bounce endpoint carry a secret there. A calendar
        // feed carries its token in the path, so that part is redacted (loggable_path).
        .layer(
            tower_http::trace::TraceLayer::new_for_http().make_span_with(|request: &axum::http::Request<_>| {
                tracing::debug_span!("request", method = %request.method(), path = %loggable_path(request.uri().path()))
            }),
        )
}

/// A request path safe to log: a calendar feed's token (`/functions/v1/calendar-feed/<token>`) is replaced.
pub(crate) fn loggable_path(path: &str) -> std::borrow::Cow<'_, str> {
    const FEED: &str = "/calendar-feed/";
    match path.find(FEED) {
        Some(i) => format!("{}{}<token>", &path[..i], FEED).into(),
        None => path.into(),
    }
}

#[cfg(test)]
mod loggable_path_tests {
    use super::loggable_path;

    #[test]
    fn a_calendar_feed_token_never_reaches_the_log() {
        assert_eq!(
            loggable_path("/functions/v1/calendar-feed/pcf_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.ics"),
            "/functions/v1/calendar-feed/<token>"
        );
        assert_eq!(loggable_path("/rest/v1/clients"), "/rest/v1/clients");
    }
}
