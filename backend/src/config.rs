use anyhow::{Context, Result};

pub struct Config {
    /// Connection string for the `authenticator` login (never a superuser: it must not bypass row-level security).
    pub database_url: String,
    /// Connection string for the sign-in service's own login (`supabase_auth_admin`).
    pub auth_database_url: String,
    /// Secret that signs and verifies access tokens (HS256). Must not be shared with any other token issuer.
    pub jwt_secret: String,
    /// The `iss` claim this service puts in the tokens it signs, and the only one it accepts.
    pub jwt_issuer: String,
    pub bind_addr: String,
    /// Lifetime of an access token, in seconds.
    pub access_token_ttl: i64,
    /// A session that is not refreshed for this long ends, in seconds.
    pub session_idle_seconds: i64,
    /// A session ends this long after sign-in whatever happens, in seconds.
    pub session_max_seconds: i64,
    /// Browser origins allowed to call the API. Empty means no cross-origin browser access.
    pub allowed_origins: Vec<String>,
}

fn seconds(name: &str, default: i64) -> Result<i64> {
    match std::env::var(name) {
        Ok(v) => {
            let n: i64 = v
                .parse()
                .with_context(|| format!("{name} must be a number of seconds"))?;
            anyhow::ensure!(n > 0, "{name} must be positive");
            Ok(n)
        }
        Err(_) => Ok(default),
    }
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let jwt_secret = std::env::var("JWT_SECRET").context("JWT_SECRET is not set")?;
        anyhow::ensure!(
            jwt_secret.len() >= 32,
            "JWT_SECRET must be at least 32 characters"
        );
        let config = Self {
            database_url: std::env::var("DATABASE_URL").context("DATABASE_URL is not set")?,
            auth_database_url: std::env::var("AUTH_DATABASE_URL")
                .context("AUTH_DATABASE_URL is not set")?,
            jwt_secret,
            jwt_issuer: std::env::var("JWT_ISSUER").unwrap_or_else(|_| "protectorcare-api".into()),
            bind_addr: std::env::var("BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8787".into()),
            access_token_ttl: seconds("ACCESS_TOKEN_TTL", 3600)?,
            session_idle_seconds: seconds("SESSION_IDLE_SECONDS", 7 * 24 * 3600)?,
            session_max_seconds: seconds("SESSION_MAX_SECONDS", 30 * 24 * 3600)?,
            allowed_origins: std::env::var("ALLOWED_ORIGINS")
                .unwrap_or_default()
                .split(',')
                .map(str::trim)
                .filter(|o| !o.is_empty())
                .map(str::to_string)
                .collect(),
        };
        anyhow::ensure!(
            config.session_idle_seconds > config.access_token_ttl,
            "SESSION_IDLE_SECONDS must be longer than ACCESS_TOKEN_TTL"
        );
        Ok(config)
    }
}
