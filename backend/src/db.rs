use crate::auth::Caller;
use crate::error::ApiError;
use sqlx::{PgPool, Postgres, Transaction};

/// Start the transaction a request runs in, as the caller.
///
/// A signed-in caller's session is checked first: a session that was signed out, expired, or whose account was
/// banned or deleted is refused here, on every request, not when its access token eventually runs out.
///
/// The role and claims are transaction-local, so they end with the transaction and never leak to the next request
/// that borrows this connection. The role name comes from a fixed enum and the claims are passed as a parameter,
/// so nothing from the request is ever spliced into SQL.
pub async fn begin<'a>(pool: &'a PgPool, caller: &Caller) -> Result<Transaction<'a, Postgres>, ApiError> {
    let mut tx = pool.begin().await?;
    if let Some(signed_in) = caller.signed_in {
        let (active,): (bool,) = sqlx::query_as("select auth.session_active($1, $2)")
            .bind(signed_in.session_id)
            .bind(signed_in.user_id)
            .fetch_one(&mut *tx)
            .await?;
        if !active {
            return Err(ApiError::session_ended());
        }
    }
    // A role's own statement_timeout setting only applies at login, so it is set here for the transaction.
    // Just-in-time compilation is switched off with it: compiling the schema's large access policies costs
    // seconds per query and these are short lookups (see db/compat/00_roles.sql, which sets the same for the
    // login; this makes it hold whatever the server was given).
    sqlx::query(
        "select set_config('role', $1, true), set_config('request.jwt.claims', $2, true), \
                set_config('statement_timeout', $3, true), set_config('jit', 'off', true)",
    )
    .bind(caller.role.as_str())
    .bind(caller.claims.to_string())
    .bind(caller.role.statement_timeout())
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}
