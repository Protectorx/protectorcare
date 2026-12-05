//! ProtectorCare API.
//!
//! Every request that touches data runs inside one transaction that first tells Postgres who is calling
//! (`db::begin`). Row-level security and the schema's own functions then decide what the caller may see or do,
//! exactly as they are tested in `supabase/tests`.

pub mod auth;
pub mod config;
pub mod db;
pub mod error;
pub mod routes;
pub mod signin;

use sqlx::PgPool;
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    /// The sign-in service's connections. Nothing but `signin` uses them.
    pub auth_pool: PgPool,
    pub config: Arc<config::Config>,
}

pub fn app(state: AppState) -> axum::Router {
    routes::router()
        .with_state(state)
        .layer(tower_http::trace::TraceLayer::new_for_http())
}
