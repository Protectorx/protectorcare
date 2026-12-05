//! The job runner, against the development database. Each test registers jobs of its own under a name no other
//! test uses, and its runner looks at those alone: the platform's real jobs are never set running here.

mod common;

use chrono::{DateTime, Duration, Timelike, Utc};
use common::admin;
use protectorcare_api::jobs::{Outcome, Runner};
use sqlx::PgPool;
use uuid::Uuid;

fn owner_url() -> String {
    std::env::var("ADMIN_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://postgres:postgres@127.0.0.1:55432/postgres".into())
}

struct World {
    admin: PgPool,
    runner: Runner,
    /// The start of every job name this test registers.
    prefix: String,
}

async fn world_with_timeout(seconds: i64) -> World {
    let admin = admin().await;
    // tests start at the same moment: one at a time through the creation of the shared table
    let mut tx = admin.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(7001)")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "create table if not exists cron.runner_test_marks            (job text, app text, path text, who text, at timestamptz not null default now())",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let prefix = format!("jrt-{}-", Uuid::new_v4().simple());
    let runner = Runner::connect(&owner_url(), seconds)
        .await
        .unwrap()
        .limited_to(&prefix);
    World { admin, runner, prefix }
}

async fn world() -> World {
    world_with_timeout(60).await
}

impl World {
    /// Register a job. `what` is the SQL it runs; `{mark}` in it becomes a statement that leaves a mark saying
    /// who ran it and how the schema would classify the write.
    async fn job(&self, name: &str, schedule: &str, what: &str) -> String {
        let name = format!("{}{name}", self.prefix);
        let mark = format!(
            "insert into cron.runner_test_marks (job, app, path, who) \
             values ('{name}', current_setting('application_name'), public._write_path(), current_user)"
        );
        sqlx::query("select cron.schedule($1, $2, $3)")
            .bind(&name)
            .bind(schedule)
            .bind(what.replace("{mark}", &mark))
            .execute(&self.admin)
            .await
            .unwrap();
        name
    }

    async fn marks(&self, job: &str) -> Vec<(String, String, String)> {
        sqlx::query_as("select app, path, who from cron.runner_test_marks where job = $1 order by at")
            .bind(job)
            .fetch_all(&self.admin)
            .await
            .unwrap()
    }

    /// The recorded runs of a job: status and message, oldest first.
    async fn runs(&self, job: &str) -> Vec<(String, Option<String>)> {
        sqlx::query_as(
            "select d.status, d.return_message from cron.job_run_details d join cron.job j on j.jobid = d.jobid \
              where j.jobname = $1 order by d.runid",
        )
        .bind(job)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    async fn pass(&self, minute: DateTime<Utc>) -> Vec<(String, Outcome)> {
        self.runner.run_due(minute).await.unwrap()
    }
}

impl Drop for World {
    fn drop(&mut self) {
        // leave no test job registered for a real runner to find
        let (admin, prefix) = (self.admin.clone(), self.prefix.clone());
        tokio::spawn(async move {
            let _ = sqlx::query("delete from cron.job where jobname like $1 || '%'")
                .bind(prefix)
                .execute(&admin)
                .await;
        });
    }
}

const EVERY_MINUTE: &str = "* * * * *";

/// A schedule that does not fire in the minute containing `now`.
fn not_now(now: DateTime<Utc>) -> String {
    format!("{} * * * *", (now.minute() + 30) % 60)
}

fn outcome<'a>(outcomes: &'a [(String, Outcome)], job: &str) -> Option<&'a Outcome> {
    outcomes
        .iter()
        .find(|(name, _)| name == job)
        .map(|(_, outcome)| outcome)
}

#[tokio::test]
async fn a_due_job_runs_once_as_a_scheduled_job_and_its_run_is_recorded() {
    let w = world().await;
    let now = Utc::now();
    let due = w.job("due", EVERY_MINUTE, "{mark}").await;
    let later = w.job("later", &not_now(now), "{mark}").await;

    let outcomes = w.pass(now).await;
    assert_eq!(outcome(&outcomes, &due), Some(&Outcome::Succeeded));
    assert_eq!(outcome(&outcomes, &later), None, "not due, not mentioned");
    // it ran once, on a connection the schema recognises as a scheduled job's, as the login the runner was given
    assert_eq!(
        w.marks(&due).await,
        [("pg_cron".to_string(), "cron".to_string(), "postgres".to_string())]
    );
    assert!(w.marks(&later).await.is_empty());
    assert_eq!(w.runs(&due).await, [("succeeded".to_string(), None)]);
    let (finished, command): (bool, String) = sqlx::query_as(
        "select d.end_time >= d.start_time, d.command from cron.job_run_details d join cron.job j on j.jobid = d.jobid \
          where j.jobname = $1",
    )
    .bind(&due)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert!(finished && command.contains("runner_test_marks"));

    // another pass over the same minute (a second instance, or this one coming round again) does not run it again
    for _ in 0..3 {
        assert_eq!(outcome(&w.pass(now).await, &due), Some(&Outcome::AlreadyDone));
    }
    assert_eq!(w.marks(&due).await.len(), 1);
    assert_eq!(w.runs(&due).await.len(), 1);
}

#[tokio::test]
async fn several_instances_passing_at_once_run_a_job_once() {
    let w = world().await;
    let now = Utc::now();
    let job = w.job("contended", EVERY_MINUTE, "select pg_sleep(0.3); {mark}").await;
    let mut passes = Vec::new();
    for _ in 0..6 {
        // each its own runner, as separate instances of the service would be
        let runner = Runner::connect(&owner_url(), 60).await.unwrap().limited_to(&w.prefix);
        passes.push(tokio::spawn(async move { runner.run_due(now).await.unwrap() }));
    }
    let mut ran = 0;
    for pass in passes {
        match outcome(&pass.await.unwrap(), &job) {
            Some(Outcome::Succeeded) => ran += 1,
            Some(Outcome::AlreadyDone) => {}
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(ran, 1);
    assert_eq!(w.marks(&job).await.len(), 1);
    assert_eq!(w.runs(&job).await.len(), 1);
}

#[tokio::test]
async fn a_job_does_not_overlap_itself() {
    let w = world().await;
    let now = Utc::now();
    let slow = w.job("slow", EVERY_MINUTE, "select pg_sleep(2); {mark}").await;
    let first = {
        let runner = w.runner.clone();
        tokio::spawn(async move { runner.run_due(now).await.unwrap() })
    };
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    // the next minute comes round while the job is still running
    let second = w.pass(now + Duration::minutes(1)).await;
    assert_eq!(outcome(&second, &slow), Some(&Outcome::AlreadyDone));
    assert_eq!(outcome(&first.await.unwrap(), &slow), Some(&Outcome::Succeeded));
    assert_eq!(w.marks(&slow).await.len(), 1);
}

#[tokio::test]
async fn a_failing_or_overlong_job_is_recorded_as_failed_and_holds_nothing_else_up() {
    let w = world_with_timeout(1).await;
    let now = Utc::now();
    let broken = w.job("broken", EVERY_MINUTE, "select 1 / 0").await;
    let missing = w
        .job("missing", EVERY_MINUTE, "select public.no_such_function_exists()")
        .await;
    let endless = w.job("endless", EVERY_MINUTE, "select pg_sleep(30); {mark}").await;
    let fine = w.job("fine", EVERY_MINUTE, "{mark}").await;

    let started = std::time::Instant::now();
    let outcomes = w.pass(now).await;
    assert!(
        started.elapsed() < std::time::Duration::from_secs(10),
        "the endless job was stopped at its limit"
    );
    assert_eq!(outcome(&outcomes, &fine), Some(&Outcome::Succeeded));
    for (job, expected) in [
        (&broken, "division by zero"),
        (&missing, "does not exist"),
        (&endless, "statement timeout"),
    ] {
        let Some(Outcome::Failed(why)) = outcome(&outcomes, job) else {
            panic!("{job}: {outcomes:?}");
        };
        assert!(why.contains(expected), "{job}: {why}");
        let runs = w.runs(job).await;
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].0, "failed");
        assert!(runs[0].1.as_deref().unwrap_or_default().contains(expected), "{runs:?}");
    }
    assert!(w.marks(&endless).await.is_empty());
    assert_eq!(w.marks(&fine).await.len(), 1);
    // a failed run still counts as this minute's run: it is not tried again and again within the minute
    assert_eq!(outcome(&w.pass(now).await, &broken), Some(&Outcome::AlreadyDone));
}

#[tokio::test]
async fn what_a_job_leaves_on_its_connection_does_not_reach_the_next_job() {
    let w = world().await;
    let now = Utc::now();
    // drops to a weak role, changes settings, and leaves a transaction open with work in it
    let messy = w
        .job(
            "messy",
            EVERY_MINUTE,
            "set search_path = pg_temp; set application_name = 'something else'; set lock_timeout = '1ms'; \
             begin; create temporary table leftover (x int); {mark}; set role anon",
        )
        .await;
    let outcomes = w.pass(now).await;
    assert_eq!(outcome(&outcomes, &messy), Some(&Outcome::Succeeded));
    // The run was recorded (which needs this runner's own role back, not the one the job left)...
    assert_eq!(w.runs(&messy).await, [("succeeded".to_string(), None)]);
    // ...and the work left in an open transaction was not kept, as with any session that ends mid-transaction.
    assert!(w.marks(&messy).await.is_empty());

    // Every connection the runner has is then used by ordinary jobs: each finds itself the runner's own login,
    // announced as a scheduled job, with no leftovers.
    let mut clean = Vec::new();
    for n in 0..8 {
        clean.push(
            w.job(
                &format!("clean-{n}"),
                EVERY_MINUTE,
                "select pg_sleep(0.2); {mark}; select 1 / (case when to_regclass('pg_temp.leftover') is null then 1 else 0 end)",
            )
            .await,
        );
    }
    let outcomes = w.pass(now).await;
    for job in &clean {
        assert_eq!(outcome(&outcomes, job), Some(&Outcome::Succeeded), "{job}");
        assert_eq!(
            w.marks(job).await,
            [("pg_cron".to_string(), "cron".to_string(), "postgres".to_string())],
            "{job}"
        );
    }
}

#[tokio::test]
async fn a_schedule_that_is_not_understood_and_a_job_that_posts_to_a_function_are_not_run() {
    let w = world().await;
    let now = Utc::now();
    let odd = w.job("odd", "@hourly", "{mark}").await;
    let seconds = w.job("seconds", "30 seconds", "{mark}").await;
    let posts = w
        .job(
            "posts",
            EVERY_MINUTE,
            "{mark}; SELECT NET.http_post(url := 'https://example.test/functions/v1/x', body := '{}'::jsonb)",
        )
        .await;
    let inactive = w.job("inactive", EVERY_MINUTE, "{mark}").await;
    sqlx::query("update cron.job set active = false where jobname = $1")
        .bind(&inactive)
        .execute(&w.admin)
        .await
        .unwrap();

    let outcomes = w.pass(now).await;
    assert_eq!(outcome(&outcomes, &odd), Some(&Outcome::BadSchedule));
    assert_eq!(outcome(&outcomes, &seconds), Some(&Outcome::BadSchedule));
    assert_eq!(outcome(&outcomes, &posts), Some(&Outcome::NotRunHere));
    assert_eq!(outcome(&outcomes, &inactive), None);
    for job in [&odd, &seconds, &posts, &inactive] {
        assert!(w.marks(job).await.is_empty(), "{job}");
        assert!(w.runs(job).await.is_empty(), "{job}");
    }
}

#[tokio::test]
async fn a_job_registered_for_another_database_user_runs_as_that_user_or_not_at_all() {
    let w = world().await;
    let now = Utc::now();
    let as_service = w.job("as-service", EVERY_MINUTE, "{mark}").await;
    let as_nobody = w.job("as-nobody", EVERY_MINUTE, "{mark}").await;
    sqlx::query("grant insert on cron.runner_test_marks to service_role")
        .execute(&w.admin)
        .await
        .unwrap();
    sqlx::query("grant usage on schema cron to service_role")
        .execute(&w.admin)
        .await
        .unwrap();
    for (job, user) in [(&as_service, "service_role"), (&as_nobody, "no_such_role_at_all")] {
        sqlx::query("update cron.job set username = $2 where jobname = $1")
            .bind(job)
            .bind(user)
            .execute(&w.admin)
            .await
            .unwrap();
    }
    let outcomes = w.pass(now).await;
    sqlx::query("revoke usage on schema cron from service_role")
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(outcome(&outcomes, &as_service), Some(&Outcome::Succeeded));
    assert_eq!(w.marks(&as_service).await[0].2, "service_role");
    assert!(
        matches!(outcome(&outcomes, &as_nobody), Some(Outcome::Failed(_))),
        "{outcomes:?}"
    );
    assert!(w.marks(&as_nobody).await.is_empty());
    assert_eq!(w.runs(&as_nobody).await[0].0, "failed");
}

#[tokio::test]
async fn only_the_owner_of_the_schema_can_put_a_command_where_the_runner_will_run_it() {
    let w = world().await;
    let existing = w.job("existing", &not_now(Utc::now()), "select 1").await;
    let state = common::state(2).await;
    for role in ["anon", "authenticated", "service_role"] {
        for statement in [
            "select cron.schedule('x-' || $1, '* * * * *', 'select 1')",
            "select cron.schedule('* * * * *', 'select 1 -- ' || $1)",
            "insert into cron.job (schedule, command, jobname) values ('* * * * *', 'select 1', 'x-' || $1)",
            "update cron.job set command = 'select 2' where jobname = $1",
            "update cron.job set username = 'postgres', active = true where jobname = $1",
            "select cron.alter_job((select jobid from cron.job where jobname = $1), command := 'select 2')",
            "delete from cron.job where jobname = $1",
            "select count(*) from cron.job where jobname = $1",
            "insert into cron.job_run_details (jobid, status) select 1, 'succeeded' where $1 <> ''",
        ] {
            let mut tx = state.pool.begin().await.unwrap();
            sqlx::query(sqlx::AssertSqlSafe(format!("set local role {role}")))
                .execute(&mut *tx)
                .await
                .unwrap();
            let error = sqlx::query(statement)
                .bind(&existing)
                .execute(&mut *tx)
                .await
                .expect_err(&format!("{role}: {statement}"))
                .to_string();
            assert!(error.contains("permission denied"), "{role}: {statement}: {error}");
        }
    }
    // and the sign-in service's own login cannot either
    let auth = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&common::config().auth_database_url)
        .await
        .unwrap();
    let error = sqlx::query("insert into cron.job (schedule, command) values ('* * * * *', 'select 1')")
        .execute(&auth)
        .await
        .expect_err("the sign-in login")
        .to_string();
    assert!(error.contains("permission denied"), "{error}");
    let (command,): (String,) = sqlx::query_as("select command from cron.job where jobname = $1")
        .bind(&existing)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(command, "select 1");
}

#[tokio::test]
async fn a_run_left_as_running_by_a_runner_that_stopped_is_closed() {
    let w = world_with_timeout(60).await;
    let job = w.job("abandoned", &not_now(Utc::now()), "select 1").await;
    for (age, _) in [("1 hour", "long ago"), ("30 seconds", "just now")] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "insert into cron.job_run_details (jobid, status, start_time) \
             select jobid, 'running', now() - interval '{age}' from cron.job where jobname = $1"
        )))
        .bind(&job)
        .execute(&w.admin)
        .await
        .unwrap();
    }
    assert!(w.runner.close_abandoned_runs().await.unwrap() >= 1);
    let runs = w.runs(&job).await;
    assert_eq!(runs[0].0, "failed");
    assert!(
        runs[0]
            .1
            .as_deref()
            .unwrap()
            .contains("stopped before this run finished")
    );
    assert_eq!(
        runs[1],
        ("running".to_string(), None),
        "one that may still be running is left alone"
    );
}
