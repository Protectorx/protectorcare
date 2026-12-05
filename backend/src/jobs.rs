//! The job runner: runs what the schema has scheduled in `cron.job`, on schedule.
//!
//! This replaces the `pg_cron` extension. The schema registers its jobs with `cron.schedule(name, schedule,
//! command)`; this reads that table once a minute, runs each command that is due, and records the run in
//! `cron.job_run_details`, as `pg_cron` did.
//!
//! Rules it keeps:
//! - A job's command runs as the database login this runner was given (`JOBS_DATABASE_URL`), on a connection that
//!   calls itself `pg_cron`: that name is how the schema recognises a change made by a scheduled job
//!   (`public._write_path()`).
//! - A job never runs twice for the same minute and never overlaps itself, however many instances of the service
//!   run: each run is made under a lock on the job, and a job that already ran for a minute is skipped.
//! - A job that runs longer than the time limit is stopped and recorded as failed. One job failing, or being
//!   slow, does not hold up the others.
//! - A schedule this runner does not understand is reported, not guessed at, and the job is not run.
//! - A command that posts to an edge function over HTTP (`net.http_post`) is not run: nothing here sends those
//!   requests yet, and the functions they call are being ported into this service one at a time.
//! - What a command leaves behind on its connection (a changed role, session settings, locks) is discarded
//!   before the connection is used again.
//!
//! What is in `cron.job` is run as written, with the full rights of that login. Only the owner of the schema can
//! write to that table; that is the boundary, and `tests/jobs.rs` pins it.

use crate::schedule::Schedule;
use chrono::{DateTime, Duration, DurationRound, Utc};
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions};
use sqlx::{Connection, Executor};
use std::str::FromStr;
use std::sync::Arc;
use tokio::sync::Semaphore;

/// The name the schema knows a scheduled job's connection by.
const APPLICATION_NAME: &str = "pg_cron";
/// Jobs running at once.
const MAX_RUNNING: usize = 4;
/// How far back a late pass still picks up a minute it missed.
const CATCH_UP_MINUTES: i64 = 5;
/// How much of an error message is kept.
const MAX_MESSAGE_CHARS: usize = 2000;

#[derive(Clone)]
pub struct Runner {
    pool: PgPool,
    /// The longest one job may run, in seconds.
    timeout_seconds: i64,
    running: Arc<Semaphore>,
    /// When set, only jobs whose name starts with this are considered. For tests, which must not set the
    /// platform's real jobs running.
    only_named: Option<String>,
}

/// What became of one job in a pass.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Succeeded,
    Failed(String),
    /// Not run: another run of it is in progress, or it already ran for this minute.
    AlreadyDone,
    /// Not run: its schedule is not one this runner understands.
    BadSchedule,
    /// Not run: it posts to an edge function.
    NotRunHere,
}

#[derive(sqlx::FromRow, Clone)]
struct Job {
    jobid: i64,
    schedule: String,
    command: String,
    jobname: Option<String>,
    username: String,
}

impl Runner {
    /// Connect as the login jobs run as. Every connection announces itself as `pg_cron`.
    pub async fn connect(database_url: &str, timeout_seconds: i64) -> Result<Self, sqlx::Error> {
        let options = PgConnectOptions::from_str(database_url)?.application_name(APPLICATION_NAME);
        let pool = PgPoolOptions::new()
            .max_connections(MAX_RUNNING as u32 + 2)
            .connect_with(options)
            .await?;
        Ok(Self {
            pool,
            timeout_seconds,
            running: Arc::new(Semaphore::new(MAX_RUNNING)),
            only_named: None,
        })
    }

    /// Consider only jobs whose name starts with `prefix`.
    pub fn limited_to(mut self, prefix: &str) -> Self {
        self.only_named = Some(prefix.to_string());
        self
    }

    /// Run every job due in the minute containing `minute`. Returns each due job's name (or id) and outcome.
    /// Jobs run side by side, a few at a time; the call returns when all have finished.
    pub async fn run_due(&self, minute: DateTime<Utc>) -> Result<Vec<(String, Outcome)>, sqlx::Error> {
        let minute = minute.duration_trunc(Duration::minutes(1)).unwrap_or(minute);
        let jobs: Vec<Job> = sqlx::query_as(
            "select jobid, schedule, command, jobname, username::text from cron.job where active order by jobid",
        )
        .fetch_all(&self.pool)
        .await?;

        let mut started = Vec::new();
        for job in jobs {
            let name = job.jobname.clone().unwrap_or_else(|| format!("job {}", job.jobid));
            if self
                .only_named
                .as_deref()
                .is_some_and(|prefix| !name.starts_with(prefix))
            {
                continue;
            }
            let Some(schedule) = Schedule::parse(&job.schedule) else {
                tracing::error!(
                    job = name,
                    schedule = job.schedule,
                    "job runner: schedule not understood, job not run"
                );
                started.push((name, None, Some(Outcome::BadSchedule)));
                continue;
            };
            if !schedule.matches(minute) {
                continue;
            }
            if job.command.to_ascii_lowercase().contains("net.http_post") {
                tracing::debug!(job = name, "job runner: posts to an edge function, not run here");
                started.push((name, None, Some(Outcome::NotRunHere)));
                continue;
            }
            let runner = self.clone();
            let task = tokio::spawn(async move { runner.run(&job, minute).await });
            started.push((name, Some(task), None));
        }

        let mut outcomes = Vec::new();
        for (name, task, known) in started {
            let outcome = match (task, known) {
                (_, Some(outcome)) => outcome,
                (Some(task), None) => match task.await {
                    Ok(Ok(outcome)) => outcome,
                    Ok(Err(e)) => Outcome::Failed(format!("could not run: {e}")),
                    Err(e) => Outcome::Failed(format!("ended abnormally: {e}")),
                },
                (None, None) => continue,
            };
            if let Outcome::Failed(why) = &outcome {
                tracing::error!(job = name, why, "job runner: job failed");
            }
            outcomes.push((name, outcome));
        }
        Ok(outcomes)
    }

    /// Run one job for one minute, on a connection of its own.
    async fn run(&self, job: &Job, minute: DateTime<Utc>) -> Result<Outcome, sqlx::Error> {
        let _turn = self.running.acquire().await.map_err(|_| sqlx::Error::PoolClosed)?;
        let mut conn = self.pool.acquire().await?;

        // One run of a job at a time, across every instance: the lock lasts as long as this connection's session.
        let (mine,): (bool,) =
            sqlx::query_as("select pg_try_advisory_lock(hashtextextended('job-runner:' || $1::text, 0))")
                .bind(job.jobid)
                .fetch_one(&mut *conn)
                .await?;
        if !mine {
            return Ok(Outcome::AlreadyDone);
        }
        let outcome = self.run_locked(&mut conn, job, minute).await;
        // Whatever the command left on the connection (role, settings, temporary tables, this lock) goes. If that
        // fails, the connection is closed rather than handed to the next job in an unknown state.
        if conn.execute("discard all").await.is_err() {
            let _ = conn.detach().close().await;
        }
        outcome
    }

    async fn run_locked(
        &self,
        conn: &mut sqlx::PgConnection,
        job: &Job,
        minute: DateTime<Utc>,
    ) -> Result<Outcome, sqlx::Error> {
        // Already run for this minute (by another instance, or by an earlier pass)?
        let (done,): (bool,) =
            sqlx::query_as("select exists (select 1 from cron.job_run_details where jobid = $1 and start_time >= $2)")
                .bind(job.jobid)
                .bind(minute)
                .fetch_one(&mut *conn)
                .await?;
        if done {
            return Ok(Outcome::AlreadyDone);
        }
        let (runid,): (i64,) = sqlx::query_as(
            "insert into cron.job_run_details (jobid, job_pid, database, username, command, status, start_time) \
             values ($1, pg_backend_pid(), current_database(), $2, $3, 'running', now()) returning runid",
        )
        .bind(job.jobid)
        .bind(&job.username)
        .bind(&job.command)
        .fetch_one(&mut *conn)
        .await?;

        let result = async {
            sqlx::query("select set_config('statement_timeout', $1, false)")
                .bind(format!("{}s", self.timeout_seconds))
                .execute(&mut *conn)
                .await?;
            // A job registered for another database user runs as that user, if this login may become it.
            sqlx::query("select set_config('role', $1, false) where $1 <> current_user")
                .bind(&job.username)
                .execute(&mut *conn)
                .await?;
            // The command is run exactly as stored: running what the schema scheduled is this module's purpose,
            // and only the schema's owner can store one.
            conn.execute(sqlx::raw_sql(sqlx::AssertSqlSafe(job.command.clone())))
                .await?;
            Ok::<_, sqlx::Error>(())
        }
        .await;

        // Back to this runner's own role and limits before recording the result. If the command left a
        // transaction open (or failed inside one), that is ended first.
        let _ = conn.execute("rollback").await;
        conn.execute("reset role").await?;
        conn.execute("reset statement_timeout").await?;
        let (status, message) = match &result {
            Ok(()) => ("succeeded", None),
            Err(e) => (
                "failed",
                Some(e.to_string().chars().take(MAX_MESSAGE_CHARS).collect::<String>()),
            ),
        };
        sqlx::query(
            "update cron.job_run_details set status = $2, return_message = $3, end_time = now() where runid = $1",
        )
        .bind(runid)
        .bind(status)
        .bind(&message)
        .execute(&mut *conn)
        .await?;
        Ok(match message {
            None => Outcome::Succeeded,
            Some(message) => Outcome::Failed(message),
        })
    }

    /// Mark as failed the runs still recorded as running long after any job could be: their runner stopped.
    pub async fn close_abandoned_runs(&self) -> Result<u64, sqlx::Error> {
        let done = sqlx::query(
            "update cron.job_run_details \
                set status = 'failed', return_message = 'the job runner stopped before this run finished', \
                    end_time = now() \
              where status = 'running' and start_time < now() - make_interval(secs => $1)",
        )
        .bind((self.timeout_seconds + 300) as f64)
        .execute(&self.pool)
        .await?;
        Ok(done.rows_affected())
    }

    /// Run until `stopping` resolves: once a minute, every job due since the last pass (a pass that ran long
    /// picks up the minutes it missed, up to a few).
    pub async fn run_forever(self, stopping: impl std::future::Future<Output = ()>) {
        tokio::pin!(stopping);
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(20));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last = Utc::now()
            .duration_trunc(Duration::minutes(1))
            .unwrap_or_else(|_| Utc::now())
            - Duration::minutes(1);
        loop {
            tokio::select! {
                _ = tick.tick() => {}
                () = &mut stopping => return,
            }
            let now = Utc::now()
                .duration_trunc(Duration::minutes(1))
                .unwrap_or_else(|_| Utc::now());
            let mut minute = (last + Duration::minutes(1)).max(now - Duration::minutes(CATCH_UP_MINUTES));
            while minute <= now {
                // each pass as its own task: if one ever panicked, the next would still run
                let runner = self.clone();
                match tokio::spawn(async move { runner.run_due(minute).await }).await {
                    Ok(Ok(_)) => {}
                    Ok(Err(e)) => tracing::error!(error = %e, "job runner: pass failed"),
                    Err(e) => tracing::error!(error = %e, "job runner: pass ended abnormally"),
                }
                last = minute;
                minute += Duration::minutes(1);
            }
            if let Err(e) = self.close_abandoned_runs().await {
                tracing::error!(error = %e, "job runner: could not close abandoned runs");
            }
        }
    }
}
