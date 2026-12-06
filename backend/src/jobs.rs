//! The job runner: runs what the schema has scheduled in `cron.job`, on schedule.
//!
//! This replaces the `pg_cron` extension. The schema registers its jobs with `cron.schedule(name, schedule,
//! command)`; this reads that table once a minute, starts each command that is due, and records the run in
//! `cron.job_run_details`, as `pg_cron` did.
//!
//! Rules it keeps:
//! - A job's command runs as the database login this runner was given (`JOBS_DATABASE_URL`), on a connection that
//!   calls itself `pg_cron`: that name is how the schema recognises a change made by a scheduled job
//!   (`public._write_path()`). The `username` on a job is a label; every job runs as this one login.
//! - A job runs once for each minute it is due, however many instances of the service run and whatever their
//!   clocks say: a run is claimed by writing its (job, minute) to the run history, which holds each pair once.
//! - A job never overlaps itself: each run is made under a lock on the job, and a job whose previous run is
//!   still going when it comes due again is skipped that time.
//! - A pass starts what is due and moves on without waiting for it; a slow job delays nothing but its own next
//!   run. A few run at a time, the rest wait their turn, and one that has waited too long is not started.
//! - Once the service is stopping no job begins; those running are given a moment, then cancelled, and the
//!   runner returns only when every one has its outcome on record.
//! - A job that runs longer than the time limit is stopped and recorded as failed. The limit is enforced from
//!   this side as well as by the database, so a command cannot lift it for itself.
//! - A command that leaves a transaction open has done nothing (the transaction is rolled back), and is recorded
//!   as failed, not as a success.
//! - A schedule this runner does not understand is reported, not guessed at, and the job is not run.
//! - A command that posts to an edge function over HTTP (`net.http_post`) is never run as written: nothing here
//!   sends those requests. If the function it names has been ported into this service (`scheduled`), that is
//!   called in its place, under the same claim, time limit and record as any job. Otherwise the job is reported
//!   and not run.
//! - What a command leaves behind on its connection (a changed role, session settings, temporary tables, locks)
//!   is discarded before the connection is used again, and the outcome is recorded on a different connection.
//!
//! What is in `cron.job` is run as written, with the full rights of that login. Only the owner of the schema can
//! write to that table; that is the boundary, and `tests/jobs.rs` pins it.

use crate::schedule::Schedule;
use chrono::{DateTime, Duration, DurationRound, Utc};
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions};
use sqlx::{Connection, Executor};
use std::collections::HashSet;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;

/// The name the schema knows a scheduled job's connection by.
const APPLICATION_NAME: &str = "pg_cron";
/// Jobs running at once.
const MAX_RUNNING: usize = 4;
/// How far back a pass still picks up a minute that was missed (the service was busy, or the database away).
const CATCH_UP_MINUTES: i64 = 5;
/// How much of an error message is kept.
const MAX_MESSAGE_CHARS: usize = 2000;
/// The limit on the runner's own statements (not a job's), so that it never waits forever on the database.
const OWN_STATEMENT_SECONDS: u64 = 30;
/// How long past a job's time limit this side waits before giving up on its connection.
const GRACE_SECONDS: u64 = 30;

fn own_limit() -> std::time::Duration {
    std::time::Duration::from_secs(OWN_STATEMENT_SECONDS + 15)
}

#[derive(Clone)]
pub struct Runner {
    pool: PgPool,
    /// The longest one job may run, in seconds.
    timeout_seconds: i64,
    /// How long past that limit this side waits before giving up on a job's connection.
    grace_seconds: u64,
    running: Arc<Semaphore>,
    /// Database process ids of the jobs running now, so that they can be stopped when the service stops.
    in_progress: Arc<Mutex<HashSet<i32>>>,
    /// Job tasks started and not yet finished (waiting for a turn, running, or recording their outcome).
    active: Arc<AtomicUsize>,
    /// Set when the service is stopping: a job that has not begun does not begin.
    stopping: Arc<AtomicBool>,
    /// Jobs already reported as not runnable, so each is reported once and not every minute.
    reported: Arc<Mutex<HashSet<i64>>>,
    /// When set, only jobs whose name starts with this are considered. For tests, which must not set the
    /// platform's real jobs running.
    only_named: Option<String>,
    /// The edge functions that have been ported into this service, for jobs that post to one.
    functions: Option<Arc<dyn PortedFunctions>>,
}

/// Work that used to be an edge function and now runs in this process when its job is due.
pub trait PortedFunctions: Send + Sync {
    /// Whether the function of that name is one of them.
    fn has(&self, name: &str) -> bool;
    /// Run it. An error is the reason the run failed.
    fn call(&self, name: &str) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>>;
}

/// The edge function a command posts to, if the command is exactly one such post: one `net.http_post`, naming
/// one `/functions/v1/<name>`. Anything else (two posts, a post among other statements' addresses, a name with
/// anything but lower-case letters, digits and `-`) is not recognised.
pub fn posted_function(command: &str) -> Option<&str> {
    let lower = command.to_ascii_lowercase();
    if lower.matches("net.http_post").count() != 1 {
        return None;
    }
    // The post must be the whole command: one statement that selects the post and nothing beside it. Anything
    // else the command did would be lost when the post is replaced by a call.
    let statement: Vec<&str> = lower.split_whitespace().collect();
    let statement = statement.join(" ");
    let statement = statement.trim_end_matches(';').trim_end();
    if !statement.starts_with("select net.http_post(") || statement.contains(';') {
        return None;
    }
    // and the post's closing bracket is where the statement ends (apart from a name given to its result)
    let mut depth = 0usize;
    let mut closed_at = None;
    for (at, c) in statement.char_indices().skip("select net.http_post".len()) {
        match c {
            '(' => depth += 1,
            ')' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    closed_at = Some(at);
                    break;
                }
            }
            _ => {}
        }
    }
    let after = statement[closed_at? + 1..].trim();
    if !(after.is_empty()
        || (after.starts_with("as ") && after[3..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')))
    {
        return None;
    }
    const MARK: &str = "/functions/v1/";
    if command.matches(MARK).count() != 1 {
        return None;
    }
    let rest = &command[command.find(MARK)? + MARK.len()..];
    let end = rest.find('\'')?;
    let name = &rest[..end];
    // the address ends with the name: nothing is joined on after it
    let next = rest[end + 1..].trim_start();
    if !(next.starts_with(',') || next.starts_with(')')) {
        return None;
    }
    let plain = !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    plain.then_some(name)
}

/// What became of one job in a pass.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Succeeded,
    Failed(String),
    /// Not run: it already ran for this minute, or its previous run is still going.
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

/// A job started in a pass: its name, and its outcome when it is known.
pub struct Started {
    pub name: String,
    task: Option<JoinHandle<Outcome>>,
    known: Option<Outcome>,
}

impl Started {
    /// Wait for the job to finish.
    pub async fn outcome(self) -> (String, Outcome) {
        let outcome = match (self.known, self.task) {
            (Some(outcome), _) => outcome,
            (None, Some(task)) => task
                .await
                .unwrap_or_else(|e| Outcome::Failed(format!("ended abnormally: {e}"))),
            (None, None) => Outcome::Failed("was never started".into()),
        };
        (self.name, outcome)
    }
}

impl Runner {
    /// Connect as the login jobs run as. Every connection announces itself as `pg_cron`.
    pub async fn connect(database_url: &str, timeout_seconds: i64) -> Result<Self, sqlx::Error> {
        let limit = format!("{OWN_STATEMENT_SECONDS}s");
        let options = PgConnectOptions::from_str(database_url)?
            .application_name(APPLICATION_NAME)
            // the runner's own statements; a job's limit is set for the job, and reset with everything else
            .options([("statement_timeout", limit.as_str()), ("lock_timeout", limit.as_str())])
            // Nothing is kept prepared: each connection is wiped after a job (`discard all`), which would leave
            // the driver holding names of statements the server no longer has.
            .statement_cache_capacity(0);
        let pool = PgPoolOptions::new()
            .max_connections(MAX_RUNNING as u32 * 2 + 2)
            .acquire_timeout(std::time::Duration::from_secs(OWN_STATEMENT_SECONDS))
            .connect_with(options)
            .await?;
        let (superuser,): (bool,) = sqlx::query_as("select rolsuper from pg_roles where rolname = current_user")
            .fetch_one(&pool)
            .await?;
        if superuser {
            // Everything in cron.job would run able to read files and run programs on the database host.
            tracing::error!(
                "job runner: JOBS_DATABASE_URL is a database superuser. Jobs should run as the role that owns the \
                 schema's functions, without superuser rights."
            );
        }
        Ok(Self {
            pool,
            timeout_seconds,
            grace_seconds: GRACE_SECONDS,
            running: Arc::new(Semaphore::new(MAX_RUNNING)),
            in_progress: Arc::default(),
            active: Arc::default(),
            stopping: Arc::default(),
            reported: Arc::default(),
            only_named: None,
            functions: None,
        })
    }

    /// Wait this long past the time limit, instead of the usual half minute, before giving up on a job.
    pub fn with_grace(mut self, seconds: u64) -> Self {
        self.grace_seconds = seconds;
        self
    }

    /// Call these in place of a job's post to the edge function of the same name.
    pub fn with_functions(mut self, functions: Arc<dyn PortedFunctions>) -> Self {
        self.functions = Some(functions);
        self
    }

    /// The ported function a job's command posts to, if it is one this runner will call.
    fn ported<'a>(&self, command: &'a str) -> Option<&'a str> {
        let name = posted_function(command)?;
        self.functions.as_ref().is_some_and(|f| f.has(name)).then_some(name)
    }

    /// Consider only jobs whose name starts with `prefix`.
    pub fn limited_to(mut self, prefix: &str) -> Self {
        self.only_named = Some(prefix.to_string());
        self
    }

    fn report_once(&self, jobid: i64) -> bool {
        self.reported.lock().map(|mut seen| seen.insert(jobid)).unwrap_or(true)
    }

    /// Start every job due in the minute containing `minute`, and return without waiting for any of them.
    pub async fn start_due(&self, minute: DateTime<Utc>) -> Result<Vec<Started>, sqlx::Error> {
        let minute = minute.duration_trunc(Duration::minutes(1)).unwrap_or(minute);
        let listing = sqlx::query_as(
            "select jobid, schedule, command, jobname, username::text from cron.job where active order by jobid",
        )
        .fetch_all(&self.pool);
        // bounded from this side too: a connection that has stopped answering must not stop the runner
        let jobs: Vec<Job> = tokio::time::timeout(own_limit(), listing)
            .await
            .map_err(|_| sqlx::Error::PoolTimedOut)??;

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
            let known = |outcome| Started {
                name: name.clone(),
                task: None,
                known: Some(outcome),
            };
            let Some(schedule) = Schedule::parse(&job.schedule) else {
                if self.report_once(job.jobid) {
                    tracing::error!(
                        job = name,
                        schedule = job.schedule,
                        "job runner: schedule not understood, job never run"
                    );
                }
                started.push(known(Outcome::BadSchedule));
                continue;
            };
            if !schedule.matches(minute) {
                continue;
            }
            if job.command.to_ascii_lowercase().contains("net.http_post") && self.ported(&job.command).is_none() {
                if self.report_once(job.jobid) {
                    tracing::warn!(
                        job = name,
                        "job runner: this job posts to an edge function and is not run here"
                    );
                }
                started.push(known(Outcome::NotRunHere));
                continue;
            }
            let runner = self.clone();
            let job_name = name.clone();
            let queued = std::time::Instant::now();
            self.active.fetch_add(1, Ordering::SeqCst);
            let task = tokio::spawn(async move {
                // counted down however the task ends, a panic included
                struct Finished(Arc<AtomicUsize>);
                impl Drop for Finished {
                    fn drop(&mut self) {
                        self.0.fetch_sub(1, Ordering::SeqCst);
                    }
                }
                let _finished = Finished(runner.active.clone());
                let outcome = runner.run(&job, minute, queued).await;
                if let Outcome::Failed(why) = &outcome {
                    tracing::error!(job = job_name, why, "job runner: job failed");
                }
                outcome
            });
            started.push(Started {
                name,
                task: Some(task),
                known: None,
            });
        }
        Ok(started)
    }

    /// Start every job due in that minute and wait for all of them. (The service itself does not wait: see
    /// `run_forever`.)
    pub async fn run_due(&self, minute: DateTime<Utc>) -> Result<Vec<(String, Outcome)>, sqlx::Error> {
        let mut outcomes = Vec::new();
        for started in self.start_due(minute).await? {
            outcomes.push(started.outcome().await);
        }
        Ok(outcomes)
    }

    /// Run one job for one minute, on a connection of its own, and record what became of it.
    async fn run(&self, job: &Job, minute: DateTime<Utc>, queued: std::time::Instant) -> Outcome {
        let Ok(_turn) = self.running.acquire().await else {
            return Outcome::Failed("the runner is closed".into());
        };
        // Its turn has come. If the service is stopping, or the turn was so long in coming that the minute it was
        // for is past catching up, it does not begin: a job is not run long after it was due.
        if self.stopping.load(Ordering::SeqCst) {
            return Outcome::Failed("not started: the service is stopping".into());
        }
        if queued.elapsed() > std::time::Duration::from_secs(CATCH_UP_MINUTES as u64 * 60) {
            return Outcome::Failed("not started: it waited too long for a turn behind other jobs".into());
        }
        // The database may be briefly away (a restart, a failover): the job is not given up on at once.
        let mut attempt = 0;
        let mut conn = loop {
            match self.pool.acquire().await {
                Ok(conn) => break conn,
                Err(e) if attempt >= 3 => return Outcome::Failed(format!("no connection: {e}")),
                Err(_) => {
                    attempt += 1;
                    tokio::time::sleep(std::time::Duration::from_secs(5 * attempt)).await;
                }
            }
        };

        // One run of a job at a time, across every instance: the lock lasts as long as this connection's session.
        let locking = sqlx::query_as("select pg_try_advisory_lock(hashtextextended('job-runner:' || $1::text, 0))")
            .bind(job.jobid)
            .fetch_one(&mut *conn);
        let locked: Result<(bool,), String> = match tokio::time::timeout(own_limit(), locking).await {
            Ok(locked) => locked.map_err(|e| e.to_string()),
            Err(_) => Err("no answer from the database".into()),
        };
        match locked {
            Ok((true,)) => {}
            Ok((false,)) => {
                tracing::info!(
                    job = job.jobname,
                    "job runner: previous run still going, skipped this time"
                );
                return Outcome::AlreadyDone;
            }
            Err(e) => {
                let _ = conn.detach().close_hard().await;
                return Outcome::Failed(format!("could not take the job's lock: {e}"));
            }
        }
        // Claim this minute's run. The run history holds each (job, minute) once, so whoever writes it first runs
        // the job and everyone else, on any instance and with any clock, finds it taken.
        let claimed: Result<Option<(i64, i32)>, _> = sqlx::query_as(
            "insert into cron.job_run_details (jobid, scheduled_for, job_pid, database, username, command, status, start_time) \
             values ($1, $2, pg_backend_pid(), current_database(), $3, $4, 'running', now()) \
             on conflict (jobid, scheduled_for) where scheduled_for is not null do nothing \
             returning runid, job_pid",
        )
        .bind(job.jobid)
        .bind(minute)
        .bind(&job.username)
        .bind(&job.command)
        .fetch_optional(&mut *conn)
        .await;
        let (runid, pid) = match claimed {
            Ok(Some(claim)) => claim,
            Ok(None) => {
                let _ = conn.execute("discard all").await;
                return Outcome::AlreadyDone;
            }
            Err(e) => {
                let _ = conn.execute("discard all").await;
                return Outcome::Failed(format!("could not record the run: {e}"));
            }
        };
        if let Ok(mut in_progress) = self.in_progress.lock() {
            in_progress.insert(pid);
        }

        // The command, bounded from this side too: a command can lift the database's limit for itself, and a
        // connection can simply stop answering.
        let limit = std::time::Duration::from_secs(self.timeout_seconds.max(1) as u64 + self.grace_seconds);
        let (result, abandoned) = match tokio::time::timeout(limit, self.execute(&mut conn, job)).await {
            Ok(result) => (result, false),
            Err(_) => (
                Err(format!("still running after {} seconds; abandoned", limit.as_secs())),
                true,
            ),
        };
        if abandoned {
            // the database is asked to stop it too, so that it does not run on (and hold the job's lock) unseen
            let _ = sqlx::query("select pg_cancel_backend($1)")
                .bind(pid)
                .execute(&self.pool)
                .await;
        }
        if let Ok(mut in_progress) = self.in_progress.lock() {
            in_progress.remove(&pid);
        }

        // Whatever the command left on the connection (role, settings, temporary tables, the lock) goes. If the
        // connection cannot be cleaned it is closed, not handed to the next job in an unknown state.
        let clean = async {
            if abandoned {
                // its connection is not waited on any further
                return Err(sqlx::Error::PoolClosed);
            }
            conn.execute("rollback").await?;
            conn.execute("reset session authorization").await?;
            conn.execute("discard all").await
        };
        if tokio::time::timeout(std::time::Duration::from_secs(OWN_STATEMENT_SECONDS), clean)
            .await
            .map_or(true, |cleaned| cleaned.is_err())
        {
            let _ = conn.detach().close_hard().await;
        } else {
            drop(conn);
        }

        // The outcome is recorded on another connection: nothing the command did to its own can prevent it.
        let (status, message) = match &result {
            Ok(()) => ("succeeded", None),
            Err(e) => ("failed", Some(e.chars().take(MAX_MESSAGE_CHARS).collect::<String>())),
        };
        let recorded = sqlx::query(
            "update cron.job_run_details set status = $2, return_message = $3, end_time = now() where runid = $1",
        )
        .bind(runid)
        .bind(status)
        .bind(&message)
        .execute(&self.pool)
        .await;
        if let Err(e) = recorded {
            tracing::error!(error = %e, runid, status, "job runner: the outcome of a run could not be recorded");
        }
        match message {
            None => Outcome::Succeeded,
            Some(message) => Outcome::Failed(message),
        }
    }

    /// Run the command on its connection. An error is the reason the run failed.
    async fn execute(&self, conn: &mut sqlx::PgConnection, job: &Job) -> Result<(), String> {
        let failed = |e: sqlx::Error| e.to_string();
        // A post to an edge function is never sent. A job is only started for one when the function has been
        // ported, and then that is what runs: here, not on this connection (which holds the job's lock and claim).
        if job.command.to_ascii_lowercase().contains("net.http_post") {
            let (Some(name), Some(functions)) = (self.ported(&job.command), self.functions.as_ref()) else {
                return Err("posts to an edge function that is not run here".into());
            };
            return functions.call(name).await;
        }
        sqlx::query("select set_config('statement_timeout', $1, false), set_config('lock_timeout', '0', false)")
            .bind(format!("{}s", self.timeout_seconds))
            .execute(&mut *conn)
            .await
            .map_err(failed)?;
        // The command is run exactly as stored: running what the schema scheduled is this module's purpose, and
        // only the schema's owner can store one.
        conn.execute(sqlx::raw_sql(sqlx::AssertSqlSafe(job.command.clone())))
            .await
            .map_err(failed)?;
        // A command that began a transaction and did not end it has changed nothing: say so, do not call it done.
        // (A transaction that has written anything has an id; a statement on its own, like this one, has none.)
        let open: Result<(bool,), _> = sqlx::query_as("select pg_current_xact_id_if_assigned() is not null")
            .fetch_one(&mut *conn)
            .await;
        match open {
            Ok((false,)) => Ok(()),
            Ok((true,)) => Err("the command left a transaction open; what it did was rolled back".into()),
            Err(e) => Err(format!("the command left its connection unusable: {e}")),
        }
    }

    /// Mark as failed the runs still recorded as running long after any job could be: their runner stopped.
    pub async fn close_abandoned_runs(&self) -> Result<u64, sqlx::Error> {
        let done = sqlx::query(
            "update cron.job_run_details d \
                set status = 'failed', return_message = 'the job runner stopped before this run finished', \
                    end_time = now() \
              where d.status = 'running' and d.start_time < now() - make_interval(secs => $1) \
                and ($2::text is null or exists (select 1 from cron.job j where j.jobid = d.jobid and j.jobname like $2 || '%'))",
        )
        .bind((self.timeout_seconds + self.grace_seconds as i64 + 300) as f64)
        .bind(&self.only_named)
        .execute(&self.pool)
        .await?;
        Ok(done.rows_affected())
    }

    /// Ask the database to stop the jobs this runner has running now. Each then fails, and is recorded as failed,
    /// in the ordinary way.
    pub async fn cancel_running(&self) -> Result<usize, sqlx::Error> {
        let pids: Vec<i32> = self
            .in_progress
            .lock()
            .map(|pids| pids.iter().copied().collect())
            .unwrap_or_default();
        let mut first_error = None;
        for pid in &pids {
            let cancelled = sqlx::query("select pg_cancel_backend($1)")
                .bind(pid)
                .execute(&self.pool)
                .await;
            if let Err(e) = cancelled {
                first_error.get_or_insert(e);
            }
        }
        match first_error {
            None => Ok(pids.len()),
            Some(e) => Err(e),
        }
    }

    /// Job tasks not yet finished: waiting for a turn, running, or recording their outcome.
    pub fn unfinished(&self) -> usize {
        self.active.load(Ordering::SeqCst)
    }

    /// From now on no job begins. (Those already running are not touched: see `cancel_running`.)
    pub fn stop_starting(&self) {
        self.stopping.store(true, Ordering::SeqCst);
    }

    /// Run until `stopping` resolves: once a minute, start every job due since the last pass. Then stop the jobs
    /// still running (after giving them a moment to finish) and return.
    pub async fn run_forever(self, stopping: impl std::future::Future<Output = ()>) {
        tokio::pin!(stopping);
        let this_minute = || {
            Utc::now()
                .duration_trunc(Duration::minutes(1))
                .unwrap_or_else(|_| Utc::now())
        };
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(20));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        // The last minute whose jobs were started. At start-up, the last few minutes are gone over again: a run is
        // claimed once, so repeating a minute is harmless, and a restart that spanned 02:00 does not cost the
        // jobs due at 02:00.
        let mut last = this_minute() - Duration::minutes(CATCH_UP_MINUTES + 1);
        'ticks: loop {
            tokio::select! {
                biased;
                () = &mut stopping => break 'ticks,
                _ = tick.tick() => {}
            }
            let now = this_minute();
            let mut minute = (last + Duration::minutes(1)).max(now - Duration::minutes(CATCH_UP_MINUTES));
            while minute <= now && !self.stopping.load(Ordering::SeqCst) {
                // A pass only reads the job list and starts tasks. If it fails (the database is away), the minute
                // is not counted as done: the next tick tries it again, for as long as it is within reach.
                match self.start_due(minute).await {
                    Ok(_) => last = minute,
                    Err(e) => {
                        tracing::error!(error = %e, %minute, "job runner: could not start this minute's jobs");
                        continue 'ticks;
                    }
                }
                minute += Duration::minutes(1);
            }
            if let Err(e) = self.close_abandoned_runs().await {
                tracing::error!(error = %e, "job runner: could not close abandoned runs");
            }
        }

        // Stopping: nothing new is started. Jobs under way get a few seconds to finish, then are asked to stop,
        // so that each ends with its work rolled back and its run recorded, not cut off unrecorded.
        // (Jobs still waiting for a turn see the flag when their turn comes and do not begin.)
        self.stop_starting();
        for _ in 0..16 {
            if self.unfinished() == 0 {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        match self.cancel_running().await {
            Ok(stopped) => tracing::warn!(stopped, "job runner: stopping, running jobs were asked to stop"),
            Err(e) => tracing::error!(error = %e, "job runner: stopping, a running job could not be asked to stop"),
        }
        // until every task has finished, its outcome recorded
        for _ in 0..32 {
            if self.unfinished() == 0 {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        tracing::error!(
            unfinished = self.unfinished(),
            "job runner: stopped with jobs unfinished"
        );
    }
}
