//! Who is calling. A request with no `Authorization` header is `anon`; one with a valid access token is
//! `authenticated` and carries the token's claims. A token that is present but invalid is refused: it is never
//! downgraded to `anon`.

use crate::{AppState, error::ApiError};
use axum::extract::FromRequestParts;
use axum::http::{header::AUTHORIZATION, request::Parts};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode};
use serde_json::{Value, json};
use uuid::Uuid;

/// The database role a request runs as. Only these two can be reached from a request; `service_role` is used by
/// the backend's own jobs and is never taken from a token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Anon,
    Authenticated,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Anon => "anon",
            Role::Authenticated => "authenticated",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Caller {
    pub role: Role,
    pub user_id: Option<Uuid>,
    /// What `auth.jwt()` returns inside the database for this request.
    pub claims: Value,
}

impl Caller {
    pub fn anon() -> Self {
        Self {
            role: Role::Anon,
            user_id: None,
            claims: json!({ "role": "anon" }),
        }
    }

    pub fn from_token(token: &str, secret: &str) -> Result<Self, ApiError> {
        let mut validation = Validation::new(Algorithm::HS256);
        validation.set_required_spec_claims(&["exp", "sub"]);
        validation.set_audience(&["authenticated"]);
        let key =
            DecodingKey::from_secret(secret.as_bytes()).map_err(|_| ApiError::Unauthorized)?;
        let data = decode::<Value>(token, &key, &validation).map_err(|_| ApiError::Unauthorized)?;
        let mut claims = data.claims;
        let user_id = claims
            .get("sub")
            .and_then(Value::as_str)
            .and_then(|s| Uuid::parse_str(s).ok())
            .ok_or(ApiError::Unauthorized)?;
        // The role is decided here, not by the token: a token cannot ask for service_role.
        claims["role"] = json!("authenticated");
        Ok(Self {
            role: Role::Authenticated,
            user_id: Some(user_id),
            claims,
        })
    }
}

impl FromRequestParts<AppState> for Caller {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let Some(header) = parts.headers.get(AUTHORIZATION) else {
            return Ok(Caller::anon());
        };
        let token = header
            .to_str()
            .ok()
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(ApiError::Unauthorized)?;
        Caller::from_token(token, &state.config.jwt_secret)
    }
}
