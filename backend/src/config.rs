use anyhow::{Context, Result};

pub struct Config {
    /// Connection string for the `authenticator` login (never a superuser: it must not bypass row-level security).
    pub database_url: String,
    /// Secret that signs and verifies access tokens (HS256).
    pub jwt_secret: String,
    pub bind_addr: String,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let jwt_secret = std::env::var("JWT_SECRET").context("JWT_SECRET is not set")?;
        anyhow::ensure!(jwt_secret.len() >= 32, "JWT_SECRET must be at least 32 characters");
        Ok(Self {
            database_url: std::env::var("DATABASE_URL").context("DATABASE_URL is not set")?,
            jwt_secret,
            bind_addr: std::env::var("BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8787".into()),
        })
    }
}
