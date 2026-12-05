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
    // The email dispatcher: a pass over the queues every few seconds, one pass at a time. Each pass runs as its
    // own task, so that if one ever panicked the next would still run.
    let dispatcher = state.clone();
    let dispatching = tokio::spawn(async move {
        use protectorcare_api::email_dispatch;
        if !email_dispatch::configured(&dispatcher) {
            tracing::warn!("SES is not configured: queued email will wait, nothing is sent");
            return;
        }
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(10));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            let pass = dispatcher.clone();
            let outcome = tokio::spawn(async move { email_dispatch::drain(&pass).await }).await;
            match outcome {
                Ok(Ok(outcome)) if outcome.stopped == Some("shutting_down") => return,
                Ok(Ok(outcome)) if outcome.sent > 0 || outcome.stopped.is_some() => {
                    tracing::info!(sent = outcome.sent, stopped = outcome.stopped, "email dispatch");
                }
                Ok(Ok(_)) => {}
                Ok(Err(e)) => tracing::error!(error = %e, "email dispatch failed"),
                Err(e) => tracing::error!(error = %e, "email dispatch pass ended abnormally"),
            }
        }
    });
    let stopping = state.clone();
    // with the address of each connection, which the public forms' rate limits are keyed on
    // The email dispatcher: a pass over the queues every few seconds, one pass at a time.
    let dispatcher = state.clone();
    tokio::spawn(async move {
        if !protectorcare_api::email_dispatch::configured(&dispatcher) {
            tracing::warn!("SES is not configured: queued email will wait, nothing is sent");
            return;
        }
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(10));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            match protectorcare_api::email_dispatch::drain(&dispatcher).await {
                Ok(outcome) if outcome.sent > 0 || outcome.stopped.is_some() => {
                    tracing::info!(sent = outcome.sent, stopped = outcome.stopped, "email dispatch");
                }
                Ok(_) => {}
                Err(e) => tracing::error!(error = %e, "email dispatch failed"),
            }
        }
    });
    axum::serve(
        listener,
        app(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
    })
    .await?;
    // Let the dispatcher finish the message in hand (so it is recorded as sent, not sent again on restart).
    stopping.begin_shutdown();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(15), dispatching).await;
    Ok(())
}
