use crate::auth::Caller;
use sqlx::{PgPool, Postgres, Transaction};

/// Start the transaction a request runs in, as the caller.
///
/// Both settings are transaction-local, so they end with the transaction and never leak to the next request that
/// borrows this connection. The role name comes from a fixed enum and the claims are passed as a parameter, so
/// nothing from the request is ever spliced into SQL.
pub async fn begin<'a>(
    pool: &'a PgPool,
    caller: &Caller,
) -> Result<Transaction<'a, Postgres>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)")
        .bind(caller.role.as_str())
        .bind(caller.claims.to_string())
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}
