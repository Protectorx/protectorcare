use protectorcare_api::{AppState, app, config::Config, email_dispatch};
use sqlx::postgres::PgPoolOptions;

/// Resolves when the service is asked to stop: Ctrl-C, or the termination signal a container runtime or service
/// manager sends.
async fn stop_requested() {
    let interrupt = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = interrupt => {}
        () = terminate => {}
    }
}

/// The email dispatcher: a pass over the queues every few seconds, one pass at a time, until the service is asked
/// to stop. Each pass runs as its own task, so that if one ever panicked the next would still run.
async fn dispatch_email(state: AppState) {
    if !email_dispatch::configured(&state) {
        tracing::warn!("SES is not configured: queued email will wait, nothing is sent");
        return;
    }
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(10));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            () = state.stopping() => return,
        }
        let pass = state.clone();
        match tokio::spawn(async move { email_dispatch::drain(&pass).await }).await {
            Ok(Ok(outcome)) if outcome.stopped == Some("shutting_down") => return,
            Ok(Ok(outcome)) if outcome.sent > 0 || outcome.stopped.is_some() => {
                tracing::info!(sent = outcome.sent, stopped = outcome.stopped, "email dispatch");
            }
            Ok(Ok(_)) => {}
            Ok(Err(e)) => tracing::error!(error = %e, "email dispatch failed"),
            Err(e) => tracing::error!(error = %e, "email dispatch pass ended abnormally"),
        }
    }
}

/// The upload scanner: a pass over the files waiting for a verdict every few seconds, until the service is asked
/// to stop.
async fn scan_uploads(state: AppState) {
    if !protectorcare_api::scan::configured(&state) {
        tracing::warn!("no malware scanner is configured: uploads are not scanned");
        return;
    }
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(15));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            () = state.stopping() => return,
        }
        let pass = state.clone();
        match tokio::spawn(async move { protectorcare_api::scan::scan_pending(&pass).await }).await {
            Ok(Ok(done)) if done.stopped == Some("shutting_down") => return,
            Ok(Ok(done))
                if done != protectorcare_api::scan::Pass::default()
                    && done.stopped != Some("another_scanner_is_running") =>
            {
                tracing::info!(
                    clean = done.clean,
                    infected = done.infected,
                    failed = done.failed,
                    left = done.left,
                    stopped = done.stopped,
                    "upload scan"
                );
            }
            Ok(Ok(_)) => {}
            Ok(Err(e)) => tracing::error!(error = %e, "upload scan failed"),
            Err(e) => tracing::error!(error = %e, "upload scan pass ended abnormally"),
        }
    }
}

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
    let dispatching = tokio::spawn(dispatch_email(state.clone()));
    let scanning = tokio::spawn(scan_uploads(state.clone()));
    // Scheduled jobs, when a login for them is configured.
    let running_jobs = match state.config.jobs_database_url.as_deref() {
        Some(url) => {
            let runner = protectorcare_api::jobs::Runner::connect(url, state.config.job_timeout_seconds)
                .await?
                .with_functions(std::sync::Arc::new(protectorcare_api::scheduled::Scheduled::new(
                    state.clone(),
                )));
            let stopping = state.clone();
            Some(tokio::spawn(async move {
                let stop = stopping.clone();
                runner.run_forever(async move { stop.stopping().await }).await;
                // it only ever returns when asked to stop; anything else must not pass unnoticed
                if !stopping.is_stopping() {
                    tracing::error!(
                        "job runner: ended on its own; no scheduled job will run until the service restarts"
                    );
                }
            }))
        }
        None => {
            tracing::warn!("JOBS_DATABASE_URL is not set: no scheduled job will run");
            None
        }
    };

    let stopping = state.clone();
    let sweeping = state.clone();
    axum::serve(
        listener,
        // with the address of each connection, which the public forms' rate limits are keyed on
        app(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        stop_requested().await;
        // Background work is told first, while requests in flight are still being answered: the dispatcher starts
        // nothing new and finishes the message in hand (so it is recorded as sent, not sent again on restart).
        stopping.begin_shutdown();
    })
    .await?;
    // (No waiting for the scanner: a scan cut short when the process ends leaves its file waiting, and it is
    // scanned again after the restart.)
    scanning.abort();
    // The rest (the dispatcher, the job runner and a sweep of old logos) is waited for together, under one deadline
    // (15 seconds in all, not each).
    if !sweeping
        .background_finished(protectorcare_api::STOP_WAIT, dispatching, running_jobs)
        .await
    {
        tracing::warn!("stopping: background work was still running after 15 seconds and is cut short");
    }
    Ok(())
}
