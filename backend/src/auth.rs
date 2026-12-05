//! Who is calling. A request with no `Authorization` header is `anon`; one with a valid access token is
//! `authenticated` and carries the token's claims. A token that is present but invalid is refused: it is never
//! downgraded to `anon`.
//!
//! Only tokens this service signed are accepted: HS256 under its secret, with its issuer, the `authenticated`
//! audience, an expiry, a user and a session. Whether that session is still alive is checked when the request
//! opens its database transaction (`db::begin`) or, for the sign-in routes, by the route itself.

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

    /// The longest one statement may run for this role.
    pub fn statement_timeout(self) -> &'static str {
        match self {
            Role::Anon => "3s",
            Role::Authenticated => "8s",
        }
    }
}

/// A signed-in caller: the user and the session their token names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SignedIn {
    pub user_id: Uuid,
    pub session_id: Uuid,
}

#[derive(Debug, Clone)]
pub struct Caller {
    pub role: Role,
    pub signed_in: Option<SignedIn>,
    /// What `auth.jwt()` returns inside the database for this request.
    pub claims: Value,
}

impl Caller {
    pub fn anon() -> Self {
        Self {
            role: Role::Anon,
            signed_in: None,
            claims: json!({ "role": "anon" }),
        }
    }

    pub fn from_token(token: &str, secret: &str, issuer: &str) -> Result<Self, ApiError> {
        let mut validation = Validation::new(Algorithm::HS256);
        validation.set_required_spec_claims(&["exp", "sub", "aud", "iss"]);
        validation.set_audience(&["authenticated"]);
        validation.set_issuer(&[issuer]);
        validation.leeway = 0;
        let key = DecodingKey::from_secret(secret.as_bytes()).map_err(|_| ApiError::bad_token())?;
        let claims = decode::<Value>(token, &key, &validation)
            .map_err(|_| ApiError::bad_token())?
            .claims;
        let uuid_claim = |name: &str| {
            claims
                .get(name)
                .and_then(Value::as_str)
                .and_then(|s| Uuid::parse_str(s).ok())
        };
        let (Some(user_id), Some(session_id)) = (uuid_claim("sub"), uuid_claim("session_id")) else {
            return Err(ApiError::bad_token());
        };
        // A token this service signed always names the `authenticated` role. One that names anything else was not
        // minted by sign-in, and it must not be passed to anything that would act on its role claim.
        if claims.get("role").and_then(Value::as_str) != Some("authenticated") {
            return Err(ApiError::bad_token());
        }
        Ok(Self {
            role: Role::Authenticated,
            signed_in: Some(SignedIn { user_id, session_id }),
            claims,
        })
    }

    /// The signed-in user and session, or a refusal for an anonymous caller.
    pub fn require_signed_in(&self) -> Result<SignedIn, ApiError> {
        self.signed_in.ok_or(ApiError::bad_token())
    }
}

impl FromRequestParts<AppState> for Caller {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let Some(header) = parts.headers.get(AUTHORIZATION) else {
            return Ok(Caller::anon());
        };
        let token = header
            .to_str()
            .ok()
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(ApiError::bad_token())?;
        // The browser client sends its public key as the bearer token while nobody is signed in.
        if state.config.anon_key.as_deref().is_some_and(|key| key == token) {
            return Ok(Caller::anon());
        }
        Caller::from_token(token, &state.config.jwt_secret, &state.config.jwt_issuer)
    }
}
