use protectorcare_api::{AppState, app, config::Config};
use sqlx::postgres::PgPoolOptions;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt::init();
    let config = Config::from_env()?;
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .connect(&config.database_url)
        .await?;
    let auth_pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&config.auth_database_url)
        .await?;
    let listener = tokio::net::TcpListener::bind(&config.bind_addr).await?;
    tracing::info!("listening on {}", config.bind_addr);
    let state = AppState::new(pool, auth_pool, config);
    let housekeeper = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(3600));
        loop {
            tick.tick().await;
            if let Err(e) = protectorcare_api::signin::housekeeping(&housekeeper).await {
                tracing::error!(error = %e, "sign-in housekeeping failed");
            }
        }
    });
    // with the address of each connection, which the public forms' rate limits are keyed on
    axum::serve(
        listener,
        app(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
    })
    .await?;
    Ok(())
}
