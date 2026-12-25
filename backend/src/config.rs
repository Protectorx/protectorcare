use anyhow::{Context, Result};

/// The longest lifetime any setting may ask for: 400 days, in seconds.
const MAX_SECONDS: i64 = 400 * 24 * 3600;
pub const DEFAULT_TURNSTILE_VERIFY_URL: &str = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

pub struct Config {
    /// Connection string for the `authenticator` login (never a superuser: it must not bypass row-level security).
    pub database_url: String,
    /// Connection string for the sign-in service's own login (`supabase_auth_admin`).
    pub auth_database_url: String,
    /// Secret that signs and verifies access tokens (HS256). Must not be shared with any other token issuer.
    pub jwt_secret: String,
    /// The `iss` claim this service puts in the tokens it signs, and the only one it accepts.
    pub jwt_issuer: String,
    /// The public key the browser client sends when nobody is signed in. A bearer token equal to it is `anon`.
    pub anon_key: Option<String>,
    /// Where the data API (PostgREST) listens, on a private address. Unset: `/rest/v1` is not served.
    pub postgrest_url: Option<String>,
    /// The longest one call to the data API may take, in seconds.
    pub postgrest_timeout_seconds: i64,
    pub bind_addr: String,
    /// Lifetime of an access token, in seconds.
    pub access_token_ttl: i64,
    /// A session that is not refreshed for this long ends, in seconds.
    pub session_idle_seconds: i64,
    /// A session ends this long after sign-in whatever happens, in seconds.
    pub session_max_seconds: i64,
    /// Browser origins allowed to call the API. Empty means no cross-origin browser access.
    pub allowed_origins: Vec<String>,
    /// The app's own address (scheme://host[:port]). Links in emails point here, and it is where a link sends the
    /// browser when the request named no allowed address. Unset: sign-up and password reset are not served.
    pub site_url: Option<String>,
    /// The secret for Cloudflare Turnstile, the spam check on the public sign-up form. Unset: the check is skipped.
    pub turnstile_secret: Option<String>,
    /// Where a Turnstile answer is verified. Only tests change it.
    pub turnstile_verify_url: String,
    /// The request header in which the hosting layer reports the visitor's address (for example
    /// `cf-connecting-ip` or `x-forwarded-for`). Set it only when every request really passes through that layer:
    /// anyone else could put any address in it. `None` (`CLIENT_IP_HEADER=direct`, or unset outside production):
    /// the address of the connection itself is used. Production refuses to start with it unset, since behind a
    /// proxy every visitor would share the proxy's address, and so one allowance under every limit.
    pub client_ip_header: Option<String>,
    /// How fast one network and one signed-in user may call the API (`throttle`). `REQUEST_LIMITS=off` turns them
    /// off; `REQUEST_LIMITS_SCALE` (a positive number, default 1) scales every limit, and
    /// `REQUEST_LIMITS_<CLASS>=<burst>/<per minute>` sets one class (for example `REQUEST_LIMITS_USER_NETWORK`).
    /// `None`: no limit.
    pub request_limits: Option<crate::throttle::Limits>,
    /// Amazon SES credentials for outgoing email. Unset: nothing is sent, and queued email waits.
    pub ses_access_key_id: Option<String>,
    pub ses_secret_access_key: Option<String>,
    /// The AWS region email is sent through.
    pub ses_region: String,
    /// The SES configuration set platform email is sent with (it routes bounce and complaint events).
    pub ses_configuration_set: Option<String>,
    /// Where SES is reached, instead of the region's own address. Only tests set it.
    pub ses_endpoint: Option<String>,
    /// Connection string for the login scheduled jobs run as: the owner of the schema's functions. Unset: no
    /// scheduled job runs.
    pub jobs_database_url: Option<String>,
    /// The longest one scheduled job may run, in seconds.
    pub job_timeout_seconds: i64,
    /// The one SNS topic bounce and complaint events are accepted from. Unset: they are all refused.
    pub ses_sns_topic_arn: Option<String>,
    /// The secret in the address SNS is subscribed with (`...?key=<this>`). Required with the topic.
    pub ses_sns_url_key: Option<String>,
    /// Where Amazon SNS is reached (certificates, subscription confirmation), instead of the address a message
    /// names. Only tests set it.
    pub sns_endpoint: Option<String>,
    /// The object store files are kept in: any S3-compatible service, addressed as `<endpoint>/<bucket>/<key>`.
    /// The four of them are set together. Unset: `/storage/v1` is not served.
    pub s3_endpoint: Option<String>,
    pub s3_bucket: Option<String>,
    pub s3_access_key_id: Option<String>,
    pub s3_secret_access_key: Option<String>,
    /// The region requests to the store are signed for.
    pub s3_region: String,
    /// The malware scanner: the address of the ClamAV wrapper (`/clamav` in this repository). Unset: nothing is
    /// scanned, and files in buckets that require a clean scan stay held back.
    pub av_clamav_url: Option<String>,
    /// The bearer token the scanner asks for.
    pub av_clamav_token: Option<String>,
    /// Where public holidays are loaded from, instead of the published source. Only tests set it.
    pub holidays_endpoint: Option<String>,
    /// The key internal preview tooling presents to `preview-transactional-email`. Unset: that function answers 404.
    pub preview_api_key: Option<String>,
    /// What kind of deployment this is: `production` (the default), `staging`, `preview`, `development` or `test`.
    pub environment: String,
    /// Whether `seed-demo-data` may load sample data in production too. One switch for the whole deployment: every
    /// organisation's administrators may then load it into their own organisation.
    pub allow_demo_seed: bool,
    /// For tests only, and never read from the environment (always `None` here): names that resolve, or are stood
    /// in for, as a test says, for the jobs that fetch from or post to addresses outside (the rate watch, the
    /// provider registers, workflow webhooks).
    #[doc(hidden)]
    pub test_network: Option<crate::webhooks::TestNetwork>,
}

/// The values `ENVIRONMENT` may take.
pub const ENVIRONMENTS: [&str; 5] = ["production", "staging", "preview", "development", "test"];

impl Config {
    pub fn from_env() -> Result<Self> {
        check_request_limit_names(std::env::vars_os().filter_map(|(k, _)| k.into_string().ok()))?;
        Self::from_vars(|name| std::env::var(name).ok())
    }

    /// Whether `seed-demo-data` loads sample data here: outside production, or in production where
    /// `ALLOW_DEMO_SEED=true`. Closed unless the deployment says otherwise, as the edge function was.
    pub fn demo_seed_load_allowed(&self) -> bool {
        self.environment != "production" || self.allow_demo_seed
    }

    /// Build and check the configuration from a lookup of named settings.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self> {
        let required = |name: &str| {
            var(name)
                .filter(|v| !v.is_empty())
                .with_context(|| format!("{name} is not set"))
        };
        let seconds = |name: &str, default: i64| -> Result<i64> {
            let Some(v) = var(name) else {
                return Ok(default);
            };
            let n: i64 = v
                .parse()
                .with_context(|| format!("{name} must be a number of seconds"))?;
            anyhow::ensure!(
                (1..=MAX_SECONDS).contains(&n),
                "{name} must be between 1 second and 400 days"
            );
            Ok(n)
        };

        let jwt_secret = required("JWT_SECRET")?;
        anyhow::ensure!(jwt_secret.len() >= 32, "JWT_SECRET must be at least 32 characters");
        let jwt_issuer = var("JWT_ISSUER").unwrap_or_else(|| "protectorcare-api".into());
        anyhow::ensure!(!jwt_issuer.trim().is_empty(), "JWT_ISSUER must not be empty");
        let anon_key = var("ANON_KEY").filter(|k| !k.is_empty());
        anyhow::ensure!(
            anon_key.as_deref() != Some(jwt_secret.as_str()),
            "ANON_KEY is public: it must not be the JWT_SECRET"
        );

        // The bridge speaks plain HTTP to the data API, so that address must be a private one beside this service.
        let postgrest_url = var("POSTGREST_URL").filter(|u| !u.is_empty());
        if let Some(url) = &postgrest_url {
            let ok = reqwest::Url::parse(url).is_ok_and(|u| {
                u.scheme() == "http"
                    && u.host_str().is_some()
                    && u.query().is_none()
                    && u.fragment().is_none()
                    && u.username().is_empty()
                    && u.password().is_none()
            });
            anyhow::ensure!(
                ok,
                "POSTGREST_URL must be http://host[:port][/path] with no credentials, query or fragment"
            );
        }

        let mut allowed_origins = Vec::new();
        for origin in var("ALLOWED_ORIGINS")
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|o| !o.is_empty())
        {
            let ok = (origin.starts_with("https://") || origin.starts_with("http://"))
                && !origin.ends_with('/')
                && !origin.contains('*')
                && origin.parse::<axum::http::HeaderValue>().is_ok()
                && origin.splitn(4, '/').count() == 3;
            anyhow::ensure!(
                ok,
                "ALLOWED_ORIGINS: {origin:?} is not an origin (scheme://host[:port], no path, no wildcard)"
            );
            allowed_origins.push(origin.to_string());
        }

        let is_origin = |origin: &str| {
            (origin.starts_with("https://") || origin.starts_with("http://"))
                && !origin.ends_with('/')
                && !origin.contains('*')
                && origin.parse::<axum::http::HeaderValue>().is_ok()
                && origin.splitn(4, '/').count() == 3
                && reqwest::Url::parse(origin).is_ok_and(|u| u.host_str().is_some() && u.username().is_empty())
        };
        let site_url = var("SITE_URL").filter(|u| !u.is_empty());
        if let Some(url) = &site_url {
            anyhow::ensure!(
                is_origin(url),
                "SITE_URL must be the app's address: scheme://host[:port], no path"
            );
            // The marketing site is a separate project: links sent there do not work and leak their tokens into
            // its logs (board task CFG2).
            let host = reqwest::Url::parse(url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.trim_end_matches('.').to_ascii_lowercase()));
            anyhow::ensure!(
                !matches!(host.as_deref(), Some("prtcas.com.au" | "www.prtcas.com.au")),
                "SITE_URL must be the app's address, not the marketing site (prtcas.com.au)"
            );
        }
        let turnstile_verify_url = var("TURNSTILE_VERIFY_URL")
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| DEFAULT_TURNSTILE_VERIFY_URL.into());
        anyhow::ensure!(
            reqwest::Url::parse(&turnstile_verify_url).is_ok_and(|u| matches!(u.scheme(), "https" | "http")),
            "TURNSTILE_VERIFY_URL must be an http(s) address"
        );
        // `direct`: visitors connect to this service itself, so a connection's own address is the visitor's
        let client_ip_setting = var("CLIENT_IP_HEADER")
            .filter(|h| !h.is_empty())
            .map(|h| h.to_ascii_lowercase());
        let client_ip_header = client_ip_setting.clone().filter(|h| h != "direct");
        if let Some(name) = &client_ip_header {
            anyhow::ensure!(
                axum::http::HeaderName::from_bytes(name.as_bytes()).is_ok(),
                "CLIENT_IP_HEADER must be a header name"
            );
        }

        let request_limits = match var("REQUEST_LIMITS").map(|v| v.to_ascii_lowercase()).as_deref() {
            Some("off") => None,
            None | Some("") | Some("on") => {
                let scale = match var("REQUEST_LIMITS_SCALE").filter(|v| !v.is_empty()) {
                    None => 1.0,
                    Some(v) => v
                        .parse::<f64>()
                        .ok()
                        .filter(|f| f.is_finite() && *f > 0.0 && *f <= 1000.0)
                        .context("REQUEST_LIMITS_SCALE must be a number above 0 and at most 1000")?,
                };
                let mut limits = crate::throttle::Limits::scaled(scale);
                for class in crate::throttle::Class::ALL {
                    let name = format!("REQUEST_LIMITS_{}", class.as_str().to_ascii_uppercase());
                    if let Some(v) = var(&name).filter(|v| !v.is_empty()) {
                        *limits.rate_mut(class) = parse_rate(&v).with_context(|| {
                            format!("{name} must be <burst>/<per minute>, two whole numbers from 1 to 1000000")
                        })?;
                    }
                }
                Some(limits)
            }
            Some(_) => anyhow::bail!("REQUEST_LIMITS must be on or off"),
        };

        let ses_access_key_id = var("SES_AWS_ACCESS_KEY_ID").filter(|k| !k.is_empty());
        let ses_secret_access_key = var("SES_AWS_SECRET_ACCESS_KEY").filter(|k| !k.is_empty());
        anyhow::ensure!(
            ses_access_key_id.is_some() == ses_secret_access_key.is_some(),
            "SES_AWS_ACCESS_KEY_ID and SES_AWS_SECRET_ACCESS_KEY must be set together"
        );
        let ses_region = var("SES_AWS_REGION")
            .filter(|r| !r.is_empty())
            .unwrap_or_else(|| "ap-southeast-2".into());
        anyhow::ensure!(
            ses_region.len() <= 30
                && ses_region
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'),
            "SES_AWS_REGION must be an AWS region name"
        );
        let ses_endpoint = var("SES_ENDPOINT").filter(|u| !u.is_empty());
        if let Some(url) = &ses_endpoint {
            // Mail and its signature go wherever this points: only HTTPS, or this machine (tests).
            let local = reqwest::Url::parse(url)
                .is_ok_and(|u| matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")));
            anyhow::ensure!(
                is_origin(url) && (url.starts_with("https://") || local),
                "SES_ENDPOINT must be https://host[:port] (or a local address), no path"
            );
        }

        let ses_sns_topic_arn = var("SES_SNS_TOPIC_ARN").filter(|a| !a.is_empty());
        if let Some(arn) = &ses_sns_topic_arn {
            anyhow::ensure!(
                crate::sns::host_for_topic(arn).is_some(),
                "SES_SNS_TOPIC_ARN must be the ARN of an SNS topic: arn:aws:sns:<region>:<account>:<name>"
            );
        }
        let ses_sns_url_key = var("SES_SNS_URL_KEY").filter(|k| !k.is_empty());
        anyhow::ensure!(
            ses_sns_topic_arn.is_some() == ses_sns_url_key.is_some(),
            "SES_SNS_TOPIC_ARN and SES_SNS_URL_KEY must be set together"
        );
        if let Some(key) = &ses_sns_url_key {
            anyhow::ensure!(
                key.len() >= 32 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'),
                "SES_SNS_URL_KEY must be at least 32 letters, digits, - or _"
            );
        }
        let sns_endpoint = var("SNS_ENDPOINT").filter(|u| !u.is_empty());
        if let Some(url) = &sns_endpoint {
            // With this set, the certificates that events are checked against come from wherever it points.
            anyhow::ensure!(
                cfg!(debug_assertions),
                "SNS_ENDPOINT is for tests and is refused in a release build"
            );
            let local = reqwest::Url::parse(url)
                .is_ok_and(|u| matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")));
            anyhow::ensure!(
                is_origin(url) && local,
                "SNS_ENDPOINT is for tests: it must be a local address, scheme://host[:port]"
            );
        }

        let s3_endpoint = var("S3_ENDPOINT").filter(|u| !u.is_empty());
        if let Some(url) = &s3_endpoint {
            // Every stored file and the store's credentials' signatures go here: only HTTPS, or this machine.
            let local = reqwest::Url::parse(url)
                .is_ok_and(|u| matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")));
            // nothing after the host: a query or a fragment would swallow the bucket and key put after it
            let bare = reqwest::Url::parse(url).is_ok_and(|u| {
                u.path() == "/" && u.query().is_none() && u.fragment().is_none() && u.password().is_none()
            });
            anyhow::ensure!(
                is_origin(url) && bare && (url.starts_with("https://") || local),
                "S3_ENDPOINT must be https://host[:port] (or a local address), no path"
            );
        }
        let s3_bucket = var("S3_BUCKET").filter(|b| !b.is_empty());
        if let Some(bucket) = &s3_bucket {
            anyhow::ensure!(
                (3..=63).contains(&bucket.len())
                    && bucket
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    && !bucket.starts_with('-')
                    && !bucket.ends_with('-'),
                "S3_BUCKET must be a bucket name: 3 to 63 lower-case letters, digits or -"
            );
        }
        let s3_access_key_id = var("S3_ACCESS_KEY_ID").filter(|k| !k.is_empty());
        let s3_secret_access_key = var("S3_SECRET_ACCESS_KEY").filter(|k| !k.is_empty());
        let s3_set = [
            s3_endpoint.is_some(),
            s3_bucket.is_some(),
            s3_access_key_id.is_some(),
            s3_secret_access_key.is_some(),
        ];
        anyhow::ensure!(
            s3_set.iter().all(|set| *set) || s3_set.iter().all(|set| !*set),
            "S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together"
        );
        let s3_region = var("S3_REGION")
            .filter(|r| !r.is_empty())
            .unwrap_or_else(|| "ap-southeast-2".into());
        anyhow::ensure!(
            s3_region.len() <= 30
                && s3_region
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'),
            "S3_REGION must be a region name"
        );

        let av_clamav_url = var("AV_CLAMAV_URL").filter(|u| !u.is_empty());
        if let Some(url) = &av_clamav_url {
            // Every uploaded file is sent here: only HTTPS, or this machine, and nothing after the host.
            let parsed = reqwest::Url::parse(url);
            let local = parsed
                .as_ref()
                .is_ok_and(|u| matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")));
            let bare = parsed.is_ok_and(|u| {
                u.path() == "/" && u.query().is_none() && u.fragment().is_none() && u.password().is_none()
            });
            anyhow::ensure!(
                is_origin(url) && bare && (url.starts_with("https://") || local),
                "AV_CLAMAV_URL must be https://host[:port] (or a local address), no path"
            );
        }
        let av_clamav_token = var("AV_CLAMAV_TOKEN")
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());
        anyhow::ensure!(
            av_clamav_token.is_none() || av_clamav_url.is_some(),
            "AV_CLAMAV_TOKEN is set without AV_CLAMAV_URL"
        );
        if let Some(token) = &av_clamav_token {
            anyhow::ensure!(
                token.bytes().all(|b| b.is_ascii_graphic()),
                "AV_CLAMAV_TOKEN must be printable characters with no spaces"
            );
        }

        let preview_api_key = var("PREVIEW_API_KEY")
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty());
        if let Some(key) = &preview_api_key {
            anyhow::ensure!(
                key.len() >= 32 && key.bytes().all(|b| b.is_ascii_graphic()),
                "PREVIEW_API_KEY must be at least 32 printable characters with no spaces"
            );
        }
        let holidays_endpoint = var("HOLIDAYS_ENDPOINT").filter(|u| !u.is_empty());
        if let Some(url) = &holidays_endpoint {
            // With this set, the holidays payroll works from come from wherever it points.
            anyhow::ensure!(
                cfg!(debug_assertions),
                "HOLIDAYS_ENDPOINT is for tests and is refused in a release build"
            );
            let local = reqwest::Url::parse(url)
                .is_ok_and(|u| matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")));
            anyhow::ensure!(
                is_origin(url) && local,
                "HOLIDAYS_ENDPOINT is for tests: it must be a local address, scheme://host[:port]"
            );
        }

        // A misspelt name must not open what production keeps closed ("prod" would have counted as not production
        // to the edge function), so only these are taken; unset or empty is production (the edge function took an
        // empty value as not production).
        let environment = var("ENVIRONMENT")
            .map(|e| e.trim().to_string())
            .filter(|e| !e.is_empty())
            .unwrap_or_else(|| "production".into());
        anyhow::ensure!(
            ENVIRONMENTS.contains(&environment.as_str()),
            "ENVIRONMENT must be one of {}",
            ENVIRONMENTS.join(", ")
        );
        anyhow::ensure!(
            environment != "production" || client_ip_setting.is_some(),
            "CLIENT_IP_HEADER must be set in production: the header in which the hosting layer reports the \
             visitor's address (for example cf-connecting-ip), or `direct` when visitors connect to this service itself"
        );
        let allow_demo_seed = match var("ALLOW_DEMO_SEED").as_deref().map(str::trim) {
            None | Some("" | "false") => false,
            Some("true") => true,
            Some(_) => anyhow::bail!("ALLOW_DEMO_SEED must be true or false"),
        };

        let config = Self {
            database_url: required("DATABASE_URL")?,
            auth_database_url: required("AUTH_DATABASE_URL")?,
            jwt_secret,
            jwt_issuer,
            anon_key,
            postgrest_url,
            postgrest_timeout_seconds: seconds("POSTGREST_TIMEOUT_SECONDS", 15)?,
            bind_addr: var("BIND_ADDR").unwrap_or_else(|| "127.0.0.1:8787".into()),
            access_token_ttl: seconds("ACCESS_TOKEN_TTL", 3600)?,
            session_idle_seconds: seconds("SESSION_IDLE_SECONDS", 7 * 24 * 3600)?,
            session_max_seconds: seconds("SESSION_MAX_SECONDS", 30 * 24 * 3600)?,
            allowed_origins,
            site_url,
            turnstile_secret: var("TURNSTILE_SECRET_KEY").filter(|k| !k.is_empty()),
            turnstile_verify_url,
            client_ip_header,
            request_limits,
            ses_access_key_id,
            ses_secret_access_key,
            ses_region,
            ses_configuration_set: var("SES_CONFIGURATION_SET").filter(|s| !s.is_empty()),
            ses_endpoint,
            jobs_database_url: var("JOBS_DATABASE_URL").filter(|u| !u.is_empty()),
            job_timeout_seconds: seconds("JOB_TIMEOUT_SECONDS", 600)?,
            ses_sns_topic_arn,
            ses_sns_url_key,
            sns_endpoint,
            s3_endpoint,
            s3_bucket,
            s3_access_key_id,
            s3_secret_access_key,
            s3_region,
            av_clamav_url,
            av_clamav_token,
            holidays_endpoint,
            preview_api_key,
            environment,
            allow_demo_seed,
            test_network: None,
        };
        anyhow::ensure!(
            config.job_timeout_seconds <= 24 * 3600,
            "JOB_TIMEOUT_SECONDS must be at most a day"
        );
        // Jobs run with the rights of the schema's owner. The API must never share that login.
        anyhow::ensure!(
            config.jobs_database_url.as_deref() != Some(config.database_url.as_str())
                && config.jobs_database_url.as_deref() != Some(config.auth_database_url.as_str()),
            "JOBS_DATABASE_URL must be a login of its own, not the API's or the sign-in service's"
        );
        anyhow::ensure!(
            config.session_idle_seconds > config.access_token_ttl,
            "SESSION_IDLE_SECONDS must be longer than ACCESS_TOKEN_TTL"
        );
        anyhow::ensure!(
            config.session_max_seconds >= config.session_idle_seconds,
            "SESSION_MAX_SECONDS must not be shorter than SESSION_IDLE_SECONDS"
        );
        Ok(config)
    }
}

/// Refuses a `REQUEST_LIMITS...` setting that is not one of them (a misspelt class would otherwise be ignored).
fn check_request_limit_names(names: impl Iterator<Item = String>) -> Result<()> {
    let classes = crate::throttle::Class::ALL.map(|c| format!("REQUEST_LIMITS_{}", c.as_str().to_ascii_uppercase()));
    let known = |n: &str| n == "REQUEST_LIMITS" || n == "REQUEST_LIMITS_SCALE" || classes.iter().any(|c| c == n);
    let mut unknown: Vec<String> = names.filter(|n| n.starts_with("REQUEST_LIMITS") && !known(n)).collect();
    unknown.sort();
    anyhow::ensure!(
        unknown.is_empty(),
        "unknown request limit settings: {}; the settings are REQUEST_LIMITS, REQUEST_LIMITS_SCALE and {}",
        unknown.join(", "),
        classes.join(", ")
    );
    Ok(())
}

/// `<burst>/<per minute>`, each a whole number from 1 to 1,000,000.
fn parse_rate(v: &str) -> Option<crate::throttle::Rate> {
    let (burst, per_minute) = v.split_once('/')?;
    let n = |s: &str| s.trim().parse::<u32>().ok().filter(|n| (1..=1_000_000).contains(n));
    Some(crate::throttle::Rate {
        burst: n(burst)?,
        per_minute: n(per_minute)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    fn config(overrides: &[(&str, &str)]) -> Result<Config> {
        let mut vars = vec![
            ("DATABASE_URL", "postgres://a"),
            ("AUTH_DATABASE_URL", "postgres://b"),
            ("JWT_SECRET", SECRET),
            ("CLIENT_IP_HEADER", "direct"),
        ];
        for (name, value) in overrides {
            vars.retain(|(n, _)| n != name);
            vars.push((name, value));
        }
        Config::from_vars(|name| vars.iter().find(|(n, _)| *n == name).map(|(_, v)| v.to_string()))
    }

    #[test]
    fn defaults() {
        let c = config(&[]).unwrap();
        assert_eq!(
            (c.access_token_ttl, c.session_idle_seconds, c.session_max_seconds),
            (3600, 604_800, 2_592_000)
        );
        assert_eq!(
            (c.jwt_issuer.as_str(), c.anon_key, c.allowed_origins.len()),
            ("protectorcare-api", None, 0)
        );
    }

    #[test]
    fn accepts_a_sensible_configuration() {
        let c = config(&[
            ("ALLOWED_ORIGINS", "https://app.example.test, http://localhost:8080"),
            ("ANON_KEY", "public-key"),
            ("POSTGREST_URL", "http://127.0.0.1:3000/base"),
            ("SESSION_IDLE_SECONDS", "7200"),
            ("SESSION_MAX_SECONDS", "7200"),
        ])
        .unwrap();
        assert_eq!(c.allowed_origins, ["https://app.example.test", "http://localhost:8080"]);
        assert_eq!(c.anon_key.as_deref(), Some("public-key"));
    }

    #[test]
    fn the_site_address_spam_check_and_client_address_settings() {
        let c = config(&[]).unwrap();
        assert_eq!((c.site_url, c.turnstile_secret, c.client_ip_header), (None, None, None));
        assert_eq!(c.turnstile_verify_url, DEFAULT_TURNSTILE_VERIFY_URL);
        let c = config(&[
            ("SITE_URL", "https://app.example.test"),
            ("TURNSTILE_SECRET_KEY", "s3cret"),
            ("CLIENT_IP_HEADER", "CF-Connecting-IP"),
        ])
        .unwrap();
        assert_eq!(c.site_url.as_deref(), Some("https://app.example.test"));
        assert_eq!(c.turnstile_secret.as_deref(), Some("s3cret"));
        assert_eq!(c.client_ip_header.as_deref(), Some("cf-connecting-ip"));
        for bad in [
            ("SITE_URL", "app.example.test"),
            ("SITE_URL", "https://app.example.test/"),
            ("SITE_URL", "https://app.example.test/path"),
            ("SITE_URL", "https://user@app.example.test"),
            ("SITE_URL", "javascript://x"),
            ("SITE_URL", "https://prtcas.com.au"),
            ("SITE_URL", "https://WWW.prtcas.com.au"),
            ("TURNSTILE_VERIFY_URL", "ftp://example.test"),
            ("TURNSTILE_VERIFY_URL", "not a url"),
            ("CLIENT_IP_HEADER", "bad header"),
        ] {
            assert!(config(&[bad]).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_request_limits_settings() {
        use crate::throttle::{Class, Limits, Rate};
        // on by default, at the defaults
        assert_eq!(config(&[]).unwrap().request_limits, Some(Limits::default()));
        assert_eq!(
            config(&[("REQUEST_LIMITS", "ON")]).unwrap().request_limits,
            Some(Limits::default())
        );
        assert_eq!(config(&[("REQUEST_LIMITS", "off")]).unwrap().request_limits, None);
        assert_eq!(
            config(&[("REQUEST_LIMITS_SCALE", "2")]).unwrap().request_limits,
            Some(Limits::scaled(2.0))
        );
        // one class set on its own, after the scale
        let c = config(&[
            ("REQUEST_LIMITS_SCALE", "2"),
            ("REQUEST_LIMITS_USER_NETWORK", "6000/9000"),
        ])
        .unwrap();
        let mut want = Limits::scaled(2.0);
        *want.rate_mut(Class::UserNetwork) = Rate {
            burst: 6000,
            per_minute: 9000,
        };
        assert_eq!(c.request_limits, Some(want));
        // every class has its setting
        for class in Class::ALL {
            let name = format!("REQUEST_LIMITS_{}", class.as_str().to_ascii_uppercase());
            let c = config(&[(name.as_str(), "7/8")]).unwrap();
            let mut l = c.request_limits.unwrap();
            assert_eq!(
                *l.rate_mut(class),
                Rate {
                    burst: 7,
                    per_minute: 8
                },
                "{name}"
            );
        }
        for bad in [
            ("REQUEST_LIMITS", "yes"),
            ("REQUEST_LIMITS_SCALE", "0"),
            ("REQUEST_LIMITS_SCALE", "-1"),
            ("REQUEST_LIMITS_SCALE", "1001"),
            ("REQUEST_LIMITS_SCALE", "NaN"),
            ("REQUEST_LIMITS_SIGN_IN", "30"),
            ("REQUEST_LIMITS_SIGN_IN", "0/30"),
            ("REQUEST_LIMITS_SIGN_IN", "30/0"),
            ("REQUEST_LIMITS_ANON", "a/b"),
            ("REQUEST_LIMITS_ANON", "1000001/1"),
        ] {
            assert!(config(&[bad]).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_misspelt_request_limit_setting_is_refused() {
        let names = |n: &[&str]| n.iter().map(|s| s.to_string()).collect::<Vec<_>>().into_iter();
        assert!(
            check_request_limit_names(names(&[
                "PATH",
                "REQUEST_LIMITS",
                "REQUEST_LIMITS_SCALE",
                "REQUEST_LIMITS_SIGN_OUT",
                "REQUEST_LIMITS_USER_NETWORK"
            ]))
            .is_ok()
        );
        let e = check_request_limit_names(names(&["REQUEST_LIMITS_USERNETWORK", "REQUEST_LIMIT_ANON"])).unwrap_err();
        assert!(e.to_string().contains("REQUEST_LIMITS_USERNETWORK"), "{e}");
        // REQUEST_LIMIT_ANON (no S) is not one of ours to judge
        assert!(!e.to_string().contains("REQUEST_LIMIT_ANON"), "{e}");
        assert!(check_request_limit_names(names(&["REQUEST_LIMITSX"])).is_err());
    }

    #[test]
    fn production_must_say_where_the_visitor_s_address_comes_from() {
        // unset in production: refused, since behind a proxy every visitor would share one allowance
        assert!(config(&[("CLIENT_IP_HEADER", "")]).is_err());
        assert!(config(&[("CLIENT_IP_HEADER", ""), ("ENVIRONMENT", "production")]).is_err());
        // `direct`: the connection's own address
        let c = config(&[("CLIENT_IP_HEADER", "Direct")]).unwrap();
        assert_eq!(c.client_ip_header, None);
        assert_eq!(
            config(&[("CLIENT_IP_HEADER", "x-forwarded-for")])
                .unwrap()
                .client_ip_header
                .as_deref(),
            Some("x-forwarded-for")
        );
        // outside production unset is fine
        for env in ["staging", "preview", "development", "test"] {
            let c = config(&[("CLIENT_IP_HEADER", ""), ("ENVIRONMENT", env)]).unwrap();
            assert_eq!(c.client_ip_header, None, "{env}");
        }
    }

    #[test]
    fn the_email_settings() {
        let c = config(&[]).unwrap();
        assert!(c.ses_access_key_id.is_none() && c.ses_secret_access_key.is_none() && c.ses_endpoint.is_none());
        assert_eq!(c.ses_region, "ap-southeast-2");
        let c = config(&[
            ("SES_AWS_ACCESS_KEY_ID", "AKIDEXAMPLE"),
            ("SES_AWS_SECRET_ACCESS_KEY", "secret"),
            ("SES_AWS_REGION", "us-east-1"),
            ("SES_CONFIGURATION_SET", "platform"),
        ])
        .unwrap();
        assert_eq!(
            (c.ses_region.as_str(), c.ses_configuration_set.as_deref()),
            ("us-east-1", Some("platform"))
        );
        for bad in [
            vec![("SES_AWS_ACCESS_KEY_ID", "AKIDEXAMPLE")],
            vec![("SES_AWS_SECRET_ACCESS_KEY", "secret")],
            vec![("SES_AWS_REGION", "us-east-1.evil.example.test/")],
            vec![("SES_ENDPOINT", "https://email.example.test/path")],
            vec![("SES_ENDPOINT", "email.example.test")],
            vec![("SES_ENDPOINT", "http://email.example.test")],
            vec![("SES_SNS_TOPIC_ARN", "ses-feedback")],
            // the topic and the key in its address go together
            vec![(
                "SES_SNS_TOPIC_ARN",
                "arn:aws:sns:ap-southeast-2:123456789012:ses-feedback",
            )],
            vec![("SES_SNS_URL_KEY", "0123456789abcdef0123456789abcdef")],
            vec![
                (
                    "SES_SNS_TOPIC_ARN",
                    "arn:aws:sns:ap-southeast-2:123456789012:ses-feedback",
                ),
                ("SES_SNS_URL_KEY", "too-short"),
            ],
            vec![
                (
                    "SES_SNS_TOPIC_ARN",
                    "arn:aws:sns:s3-accelerate:123456789012:ses-feedback",
                ),
                ("SES_SNS_URL_KEY", "0123456789abcdef0123456789abcdef"),
            ],
            vec![("SES_SNS_TOPIC_ARN", "arn:aws:sqs:ap-southeast-2:123456789012:queue")],
            vec![("SES_SNS_TOPIC_ARN", "arn:aws:sns:s3:123456789012:topic")],
            vec![("SNS_ENDPOINT", "https://sns.example.test")],
            vec![("SNS_ENDPOINT", "http://127.0.0.1:1/path")],
            vec![("HOLIDAYS_ENDPOINT", "https://holidays.example.test")],
            vec![("HOLIDAYS_ENDPOINT", "http://127.0.0.1:1/path")],
        ] {
            assert!(config(&bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_file_store_settings() {
        let c = config(&[]).unwrap();
        assert!(c.s3_endpoint.is_none() && c.s3_bucket.is_none() && c.s3_access_key_id.is_none());
        assert_eq!(c.s3_region, "ap-southeast-2");
        let all = [
            ("S3_ENDPOINT", "https://s3.example.test"),
            ("S3_BUCKET", "protectorcare-files"),
            ("S3_ACCESS_KEY_ID", "key"),
            ("S3_SECRET_ACCESS_KEY", "secret"),
        ];
        let c = config(&all).unwrap();
        assert_eq!(c.s3_bucket.as_deref(), Some("protectorcare-files"));
        assert!(config(&[all[1], all[2], all[3], ("S3_ENDPOINT", "http://127.0.0.1:9000")]).is_ok());
        // any one missing
        for missing in 0..4 {
            let some: Vec<_> = all
                .iter()
                .enumerate()
                .filter(|(i, _)| *i != missing)
                .map(|(_, v)| *v)
                .collect();
            assert!(config(&some).is_err(), "without {}", all[missing].0);
        }
        for bad in [
            ("S3_ENDPOINT", "http://s3.example.test"),
            ("S3_ENDPOINT", "https://s3.example.test/base"),
            ("S3_ENDPOINT", "https://user@s3.example.test"),
            ("S3_ENDPOINT", "https://:pw@s3.example.test"),
            ("S3_ENDPOINT", "https://s3.example.test#x"),
            ("S3_ENDPOINT", "https://s3.example.test?x=1"),
            ("S3_BUCKET", "Has/Slash"),
            ("S3_BUCKET", "ab"),
            ("S3_BUCKET", "-leading"),
            ("S3_BUCKET", "a.b.c"),
            ("S3_REGION", "us-east-1/x"),
        ] {
            let mut vars: Vec<_> = all.iter().filter(|(n, _)| *n != bad.0).copied().collect();
            vars.push(bad);
            assert!(config(&vars).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_scanner_settings() {
        let c = config(&[]).unwrap();
        assert!(c.av_clamav_url.is_none() && c.av_clamav_token.is_none());
        let c = config(&[
            ("AV_CLAMAV_URL", "https://av.example.test"),
            ("AV_CLAMAV_TOKEN", " tok3n "),
        ])
        .unwrap();
        assert_eq!(
            (c.av_clamav_url.as_deref(), c.av_clamav_token.as_deref()),
            (Some("https://av.example.test"), Some("tok3n"))
        );
        assert!(config(&[("AV_CLAMAV_URL", "http://127.0.0.1:3311")]).is_ok());
        for bad in [
            vec![("AV_CLAMAV_URL", "http://av.example.test")],
            vec![("AV_CLAMAV_URL", "https://av.example.test/scan")],
            vec![("AV_CLAMAV_URL", "https://av.example.test?x=1")],
            vec![("AV_CLAMAV_URL", "https://av.example.test#x")],
            vec![("AV_CLAMAV_URL", "https://user:pw@av.example.test")],
            vec![("AV_CLAMAV_URL", "av.example.test")],
            vec![("AV_CLAMAV_TOKEN", "token-without-a-scanner")],
            vec![
                ("AV_CLAMAV_URL", "https://av.example.test"),
                ("AV_CLAMAV_TOKEN", "two words"),
            ],
        ] {
            assert!(config(&bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_job_runner_settings() {
        let c = config(&[]).unwrap();
        assert_eq!((c.jobs_database_url, c.job_timeout_seconds), (None, 600));
        let c = config(&[
            ("JOBS_DATABASE_URL", "postgres://owner"),
            ("JOB_TIMEOUT_SECONDS", "120"),
        ])
        .unwrap();
        assert_eq!(
            (c.jobs_database_url.as_deref(), c.job_timeout_seconds),
            (Some("postgres://owner"), 120)
        );
        for bad in [
            // the API's own login, or the sign-in service's, must not be the one jobs run as
            vec![("JOBS_DATABASE_URL", "postgres://a")],
            vec![("JOBS_DATABASE_URL", "postgres://b")],
            vec![("JOB_TIMEOUT_SECONDS", "0")],
            vec![("JOB_TIMEOUT_SECONDS", "86401")],
        ] {
            assert!(config(&bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_demo_data_settings() {
        // closed unless the deployment says otherwise
        let c = config(&[]).unwrap();
        assert_eq!((c.environment.as_str(), c.allow_demo_seed), ("production", false));
        assert!(!c.demo_seed_load_allowed());
        assert!(
            !config(&[("ALLOW_DEMO_SEED", "false")])
                .unwrap()
                .demo_seed_load_allowed()
        );
        // set but empty is production too (the edge function took it as not production)
        for empty in ["", " "] {
            let c = config(&[("ENVIRONMENT", empty)]).unwrap();
            assert_eq!(c.environment, "production", "{empty:?}");
            assert!(!c.demo_seed_load_allowed(), "{empty:?}");
        }
        assert!(config(&[("ALLOW_DEMO_SEED", "true")]).unwrap().demo_seed_load_allowed());
        for environment in ["staging", "preview", "development", "test"] {
            let c = config(&[("ENVIRONMENT", environment)]).unwrap();
            assert!(c.demo_seed_load_allowed(), "{environment}");
        }
        for bad in [
            ("ENVIRONMENT", "prod"),
            ("ENVIRONMENT", "Production"),
            ("ENVIRONMENT", "dev"),
            ("ALLOW_DEMO_SEED", "1"),
            ("ALLOW_DEMO_SEED", "yes"),
            ("ALLOW_DEMO_SEED", "TRUE"),
        ] {
            assert!(config(&[bad]).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn refuses_unsafe_or_meaningless_settings() {
        let cases: &[(&str, &[(&str, &str)])] = &[
            ("no secret", &[("JWT_SECRET", "")]),
            ("short secret", &[("JWT_SECRET", "too-short")]),
            ("no database", &[("DATABASE_URL", "")]),
            ("no sign-in database", &[("AUTH_DATABASE_URL", "")]),
            ("empty issuer", &[("JWT_ISSUER", " ")]),
            ("public key equals the secret", &[("ANON_KEY", SECRET)]),
            ("wildcard origin", &[("ALLOWED_ORIGINS", "*")]),
            ("wildcard subdomain", &[("ALLOWED_ORIGINS", "https://*.example.test")]),
            (
                "origin with a trailing slash",
                &[("ALLOWED_ORIGINS", "https://app.example.test/")],
            ),
            (
                "origin with a path",
                &[("ALLOWED_ORIGINS", "https://app.example.test/app")],
            ),
            ("origin without a scheme", &[("ALLOWED_ORIGINS", "app.example.test")]),
            (
                "one bad origin among good ones",
                &[("ALLOWED_ORIGINS", "https://app.example.test,nonsense")],
            ),
            ("zero ttl", &[("ACCESS_TOKEN_TTL", "0")]),
            ("negative ttl", &[("ACCESS_TOKEN_TTL", "-5")]),
            ("ttl not a number", &[("ACCESS_TOKEN_TTL", "1h")]),
            ("absurd lifetime", &[("SESSION_MAX_SECONDS", "99999999999")]),
            ("idle not longer than a token", &[("SESSION_IDLE_SECONDS", "3600")]),
            ("absolute shorter than idle", &[("SESSION_MAX_SECONDS", "86400")]),
            ("data API over https", &[("POSTGREST_URL", "https://rest.example.test")]),
            (
                "data API with credentials",
                &[("POSTGREST_URL", "http://user:pw@127.0.0.1:3000")],
            ),
            (
                "data API with a query",
                &[("POSTGREST_URL", "http://127.0.0.1:3000/?x=1")],
            ),
            (
                "data API with a fragment",
                &[("POSTGREST_URL", "http://127.0.0.1:3000/#x")],
            ),
            (
                "data API with a user name",
                &[("POSTGREST_URL", "http://user@127.0.0.1:3000")],
            ),
            ("data API not a URL", &[("POSTGREST_URL", "127.0.0.1:3000")]),
            ("data API timeout of zero", &[("POSTGREST_TIMEOUT_SECONDS", "0")]),
        ];
        for (name, overrides) in cases {
            assert!(config(overrides).is_err(), "{name}");
        }
    }
}
