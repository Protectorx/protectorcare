//! The job runner, against the development database. Each test registers jobs of its own under a name no other
//! test uses, and its runner looks at those alone: the platform's real jobs are never set running here. Each test
//! removes its jobs when it ends, and what a test that failed left behind is swept up by the next run.

use crate::common;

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

async fn world_with(timeout_seconds: i64, grace_seconds: u64) -> World {
    let admin = admin().await;
    let prefix = format!("jrt-{}-", Uuid::new_v4().simple());
    // tests start at the same moment: one at a time through the shared set-up
    let mut tx = admin.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(7001)")
        .execute(&mut *tx)
        .await
        .unwrap();
    for statement in [
        "create table if not exists cron.runner_test_marks \
           (job text, app text, path text, who text, at timestamptz not null default now())",
        "create table if not exists cron.runner_test_live (prefix text primary key, started timestamptz not null default now())",
        // what earlier test runs left registered (a test that failed never got to remove its jobs)
        "delete from cron.runner_test_live where started < now() - interval '10 minutes'",
        "delete from cron.job j where j.jobname like 'jrt-%' \
            and not exists (select 1 from cron.runner_test_live l where j.jobname like l.prefix || '%')",
        "delete from cron.runner_test_marks where at < now() - interval '1 day'",
    ] {
        sqlx::query(statement).execute(&mut *tx).await.unwrap();
    }
    sqlx::query("insert into cron.runner_test_live (prefix) values ($1)")
        .bind(&prefix)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let runner = Runner::connect(&owner_url(), timeout_seconds)
        .await
        .unwrap()
        .with_grace(grace_seconds)
        .limited_to(&prefix);
    World { admin, runner, prefix }
}

async fn world() -> World {
    world_with(60, 30).await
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

    /// Remove this test's jobs, so that nothing of it is left for a real runner to find.
    async fn done(self) {
        sqlx::query("delete from cron.job where jobname like $1 || '%'")
            .bind(&self.prefix)
            .execute(&self.admin)
            .await
            .unwrap();
        sqlx::query("delete from cron.runner_test_live where prefix = $1")
            .bind(&self.prefix)
            .execute(&self.admin)
            .await
            .unwrap();
    }
}

const EVERY_MINUTE: &str = "* * * * *";

/// A schedule that does not fire in the minute containing `now`, nor in the one after.
fn not_now(now: DateTime<Utc>) -> String {
    format!("{} * * * *", (now.minute() + 30) % 60)
}

fn outcome<'a>(outcomes: &'a [(String, Outcome)], job: &str) -> Option<&'a Outcome> {
    outcomes
        .iter()
        .find(|(name, _)| name == job)
        .map(|(_, outcome)| outcome)
}

fn failed_with(outcomes: &[(String, Outcome)], job: &str, expected: &str) {
    let Some(Outcome::Failed(why)) = outcome(outcomes, job) else {
        panic!("{job}: {outcomes:?}");
    };
    assert!(why.contains(expected), "{job}: {why}");
}

fn as_the_runner() -> Vec<(String, String, String)> {
    vec![("pg_cron".to_string(), "cron".to_string(), "postgres".to_string())]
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
    assert_eq!(w.marks(&due).await, as_the_runner());
    assert!(w.marks(&later).await.is_empty());
    assert_eq!(w.runs(&due).await, [("succeeded".to_string(), None)]);
    let (finished, command, for_this_minute): (bool, String, bool) = sqlx::query_as(
        "select d.end_time >= d.start_time, d.command, d.scheduled_for = date_trunc('minute', $2::timestamptz) \
           from cron.job_run_details d join cron.job j on j.jobid = d.jobid where j.jobname = $1",
    )
    .bind(&due)
    .bind(now)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert!(finished && for_this_minute && command.contains("runner_test_marks"));

    // another pass over the same minute (a second instance, or this one coming round again) does not run it again
    for _ in 0..3 {
        assert_eq!(outcome(&w.pass(now).await, &due), Some(&Outcome::AlreadyDone));
    }
    // nor does one that is seconds off within the same minute, as an instance with a slightly different clock is
    let same_minute = now.with_second((now.second() + 30) % 60).unwrap();
    assert_eq!(outcome(&w.pass(same_minute).await, &due), Some(&Outcome::AlreadyDone));
    assert_eq!(w.marks(&due).await.len(), 1);
    assert_eq!(w.runs(&due).await.len(), 1);
    // the next minute is another run
    assert_eq!(
        outcome(&w.pass(now + Duration::minutes(1)).await, &due),
        Some(&Outcome::Succeeded)
    );
    assert_eq!(w.marks(&due).await.len(), 2);
    w.done().await;
}

#[tokio::test]
async fn a_minute_is_run_once_whatever_the_clocks_of_the_service_and_the_database_say() {
    let w = world().await;
    // The minute a run is for is the one the runner was asked about, not when the database says it started: a
    // minute well in the past or the future is still run exactly once.
    let job = w.job("skewed", EVERY_MINUTE, "{mark}").await;
    for minute in [Utc::now() - Duration::minutes(90), Utc::now() + Duration::minutes(90)] {
        assert_eq!(outcome(&w.pass(minute).await, &job), Some(&Outcome::Succeeded));
        for _ in 0..2 {
            assert_eq!(outcome(&w.pass(minute).await, &job), Some(&Outcome::AlreadyDone));
        }
    }
    assert_eq!(w.marks(&job).await.len(), 2);
    w.done().await;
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
    w.done().await;
}

#[tokio::test]
async fn a_slow_job_delays_nothing_but_its_own_next_run() {
    let w = world().await;
    let now = Utc::now();
    let slow = w.job("slow", EVERY_MINUTE, "select pg_sleep(3); {mark}").await;
    let quick = w.job("quick", EVERY_MINUTE, "{mark}").await;

    // starting a minute's jobs does not wait for them
    let before = std::time::Instant::now();
    let first = w.runner.start_due(now).await.unwrap();
    assert!(
        before.elapsed() < std::time::Duration::from_secs(1),
        "{:?}",
        before.elapsed()
    );

    // the next minute comes round while the slow job is still running
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let before = std::time::Instant::now();
    let second = w.pass(now + Duration::minutes(1)).await;
    assert!(
        before.elapsed() < std::time::Duration::from_secs(2),
        "the quick job did not wait behind the slow one"
    );
    assert_eq!(outcome(&second, &quick), Some(&Outcome::Succeeded));
    // the slow job does not overlap itself: it sits this one out
    assert_eq!(outcome(&second, &slow), Some(&Outcome::AlreadyDone));

    for started in first {
        let (name, outcome) = started.outcome().await;
        assert_eq!(outcome, Outcome::Succeeded, "{name}");
    }
    assert_eq!(w.marks(&slow).await.len(), 1);
    assert_eq!(w.marks(&quick).await.len(), 2);
    w.done().await;
}

#[tokio::test]
async fn a_failing_or_overlong_job_is_recorded_as_failed_and_holds_nothing_else_up() {
    let w = world_with(1, 1).await;
    let now = Utc::now();
    let broken = w.job("broken", EVERY_MINUTE, "select 1 / 0").await;
    let missing = w
        .job("missing", EVERY_MINUTE, "select public.no_such_function_exists()")
        .await;
    let endless = w.job("endless", EVERY_MINUTE, "select pg_sleep(30); {mark}").await;
    // lifts the database's limit for itself; the runner's own limit still ends it
    let defiant = w
        .job(
            "defiant",
            EVERY_MINUTE,
            "set statement_timeout = 0; select pg_sleep(6); {mark}",
        )
        .await;
    let fine = w.job("fine", EVERY_MINUTE, "{mark}").await;

    let started = std::time::Instant::now();
    let outcomes = w.pass(now).await;
    assert!(
        started.elapsed() < std::time::Duration::from_secs(5),
        "every overlong job was ended at its limit: {:?}",
        started.elapsed()
    );
    assert_eq!(outcome(&outcomes, &fine), Some(&Outcome::Succeeded));
    for (job, expected) in [
        (&broken, "division by zero"),
        (&missing, "does not exist"),
        (&endless, "statement timeout"),
        (&defiant, "abandoned"),
    ] {
        failed_with(&outcomes, job, expected);
        let runs = w.runs(job).await;
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].0, "failed");
        assert!(runs[0].1.as_deref().unwrap_or_default().contains(expected), "{runs:?}");
    }
    assert!(w.marks(&endless).await.is_empty());
    assert_eq!(w.marks(&fine).await.len(), 1);
    // the one that lifted its own limit was stopped in the database too, not left to finish unseen
    tokio::time::sleep(std::time::Duration::from_secs(7)).await;
    assert!(w.marks(&defiant).await.is_empty());
    // a failed run still counts as this minute's run: it is not tried again and again within the minute
    assert_eq!(outcome(&w.pass(now).await, &broken), Some(&Outcome::AlreadyDone));
    w.done().await;
}

#[tokio::test]
async fn what_a_job_leaves_on_its_connection_does_not_reach_the_next_job_or_spoil_its_own_record() {
    let w = world().await;
    let now = Utc::now();
    // changes settings and leaves a transaction open with work in it: nothing it did is kept, and it is not
    // called a success
    let open = w
        .job(
            "open",
            EVERY_MINUTE,
            "set search_path = pg_temp; begin; create temporary table leftover (x int); {mark}",
        )
        .await;
    // finishes normally, but leaves a setting, a temporary table and a weaker role behind
    let untidy = w
        .job(
            "untidy",
            EVERY_MINUTE,
            "{mark}; set application_name = 'something else'; set search_path = pg_temp; \
             create temporary table leftover_too (x int); set role anon",
        )
        .await;
    // changes who the session itself is (which only a superuser login can do)
    let disguised = w
        .job("disguised", EVERY_MINUTE, "{mark}; set session authorization anon")
        .await;
    // ends its own connection
    let gone = w
        .job("gone", EVERY_MINUTE, "select pg_terminate_backend(pg_backend_pid())")
        .await;

    let outcomes = w.pass(now).await;
    failed_with(&outcomes, &open, "left a transaction open");
    assert!(w.marks(&open).await.is_empty(), "rolled back");
    assert_eq!(outcome(&outcomes, &untidy), Some(&Outcome::Succeeded));
    assert_eq!(outcome(&outcomes, &disguised), Some(&Outcome::Succeeded));
    assert!(
        matches!(outcome(&outcomes, &gone), Some(Outcome::Failed(_))),
        "{outcomes:?}"
    );
    // every one of them has its outcome on record, whatever it did to the connection it ran on
    assert_eq!(w.runs(&open).await[0].0, "failed");
    assert_eq!(w.runs(&untidy).await, [("succeeded".to_string(), None)]);
    assert_eq!(w.runs(&disguised).await, [("succeeded".to_string(), None)]);
    assert_eq!(w.runs(&gone).await[0].0, "failed");

    // Every connection the runner has is then used by ordinary jobs: each finds itself the runner's own login,
    // announced as a scheduled job, with no leftovers.
    let mut clean = Vec::new();
    for n in 0..12 {
        clean.push(
            w.job(
                &format!("clean-{n}"),
                EVERY_MINUTE,
                "select pg_sleep(0.2); {mark}; select 1 / (case when to_regclass('pg_temp.leftover') is null \
                 and to_regclass('pg_temp.leftover_too') is null and session_user = 'postgres' then 1 else 0 end)",
            )
            .await,
        );
    }
    let outcomes = w.pass(now + Duration::minutes(1)).await;
    for job in &clean {
        assert_eq!(outcome(&outcomes, job), Some(&Outcome::Succeeded), "{job}");
        assert_eq!(w.marks(job).await, as_the_runner(), "{job}");
    }
    // On connections that have all been used and wiped, the same judgements are still made, and for the same
    // reason: an open transaction is named as one, whether it wrote anything or only read.
    for (n, what) in ["begin; {mark}", "begin; select 1"].into_iter().enumerate() {
        for round in 0..3 {
            let name = w.job(&format!("open-again-{n}-{round}"), EVERY_MINUTE, what).await;
            let outcomes = w.pass(now + Duration::minutes(2 + round)).await;
            if n == 0 {
                failed_with(&outcomes, &name, "left a transaction open");
            } else {
                // a transaction that changed nothing has nothing to lose
                assert_eq!(outcome(&outcomes, &name), Some(&Outcome::Succeeded), "{name}");
            }
        }
    }
    w.done().await;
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
    w.done().await;
}

#[tokio::test]
async fn the_user_a_job_is_registered_for_is_a_label_and_every_job_runs_as_the_runners_login() {
    let w = world().await;
    let now = Utc::now();
    let labelled = w.job("labelled", EVERY_MINUTE, "{mark}").await;
    let unknown = w.job("unknown", EVERY_MINUTE, "{mark}").await;
    for (job, user) in [(&labelled, "service_role"), (&unknown, "no_such_role_at_all")] {
        sqlx::query("update cron.job set username = $2 where jobname = $1")
            .bind(job)
            .bind(user)
            .execute(&w.admin)
            .await
            .unwrap();
    }
    let outcomes = w.pass(now).await;
    for job in [&labelled, &unknown] {
        assert_eq!(outcome(&outcomes, job), Some(&Outcome::Succeeded));
        // not as the role named: a role switched to could be switched back by the command, so it would be no
        // boundary, and it is not offered as one
        assert_eq!(w.marks(job).await, as_the_runner(), "{job}");
    }
    w.done().await;
}

#[tokio::test]
async fn only_the_owner_of_the_schema_can_put_a_command_where_the_runner_will_run_it() {
    let w = world().await;
    let existing = w.job("existing", &not_now(Utc::now()), "select 1").await;

    // By the catalogue: no role but superusers and the owner holds any right on the schema, its tables, its
    // sequences or its functions, directly or through PUBLIC.
    let holders: Vec<(String, String)> = sqlx::query_as(
        "with roles as (select rolname from pg_roles where not rolsuper and rolname !~ '^pg_') \
         select r.rolname::text, 'schema'::text from roles r \
          where has_schema_privilege(r.rolname, 'cron', 'usage') or has_schema_privilege(r.rolname, 'cron', 'create') \
         union all \
         select r.rolname::text, c.relname::text from roles r, pg_class c \
          where c.relnamespace = 'cron'::regnamespace and c.relkind in ('r', 'S') \
            and case c.relkind when 'r' then has_table_privilege(r.rolname, c.oid, 'select,insert,update,delete,truncate') \
                               else has_sequence_privilege(r.rolname, c.oid, 'usage,select,update') end \
         union all \
         select r.rolname::text, p.oid::regprocedure::text from roles r, pg_proc p \
          where p.pronamespace = 'cron'::regnamespace and has_function_privilege(r.rolname, p.oid, 'execute')",
    )
    .fetch_all(&w.admin)
    .await
    .unwrap();
    // (the tests' own scratch tables in that schema are not part of the product)
    let holders: Vec<_> = holders
        .into_iter()
        .filter(|(_, what)| !what.starts_with("runner_test_"))
        .collect();
    assert!(holders.is_empty(), "{holders:?}");

    // And by trying, as each client role and as each of the service's other logins.
    let state = common::state(2).await;
    let statements = [
        "select cron.schedule('x-' || $1, '* * * * *', 'select 1')",
        "select cron.schedule('* * * * *', 'select 1 -- ' || $1)",
        "insert into cron.job (schedule, command, jobname) values ('* * * * *', 'select 1', 'x-' || $1)",
        "update cron.job set command = 'select 2' where jobname = $1",
        "select cron.alter_job((select jobid from cron.job where jobname = $1), command := 'select 2')",
        "delete from cron.job where jobname = $1",
        "select count(*) from cron.job where jobname = $1",
        "insert into cron.job_run_details (jobid, status) select 1, 'succeeded' where $1 <> ''",
        "delete from cron.job_run_details where $1 <> ''",
    ];
    for role in [None, Some("anon"), Some("authenticated"), Some("service_role")] {
        for statement in statements {
            let mut tx = state.pool.begin().await.unwrap();
            if let Some(role) = role {
                sqlx::query(sqlx::AssertSqlSafe(format!("set local role {role}")))
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
            let error = sqlx::query(statement)
                .bind(&existing)
                .execute(&mut *tx)
                .await
                .expect_err(&format!("{role:?}: {statement}"))
                .to_string();
            assert!(error.contains("permission denied"), "{role:?}: {statement}: {error}");
        }
    }
    let auth = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&common::config().auth_database_url)
        .await
        .unwrap();
    for statement in statements {
        let error = sqlx::query(statement)
            .bind(&existing)
            .execute(&auth)
            .await
            .expect_err(statement)
            .to_string();
        assert!(
            error.contains("permission denied"),
            "the sign-in login: {statement}: {error}"
        );
    }
    let (command,): (String,) = sqlx::query_as("select command from cron.job where jobname = $1")
        .bind(&existing)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(command, "select 1");
    w.done().await;
}

#[tokio::test]
async fn a_run_left_as_running_by_a_runner_that_stopped_is_closed() {
    let w = world().await;
    let job = w.job("abandoned", &not_now(Utc::now()), "select 1").await;
    for age in ["1 hour", "30 seconds"] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "insert into cron.job_run_details (jobid, status, start_time) \
             select jobid, 'running', now() - interval '{age}' from cron.job where jobname = $1"
        )))
        .bind(&job)
        .execute(&w.admin)
        .await
        .unwrap();
    }
    assert_eq!(w.runner.close_abandoned_runs().await.unwrap(), 1);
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
    w.done().await;
}

async fn all_runs(w: &World) -> Vec<String> {
    sqlx::query_as::<_, (String,)>(
        "select d.status from cron.job_run_details d join cron.job j on j.jobid = d.jobid where j.jobname like $1 || '%'",
    )
    .bind(&w.prefix)
    .fetch_all(&w.admin)
    .await
    .unwrap()
    .into_iter()
    .map(|(status,)| status)
    .collect()
}

#[tokio::test]
async fn when_the_service_stops_running_jobs_are_stopped_and_recorded_and_nothing_new_starts() {
    let w = world().await;
    // more long jobs than run at once: some are running when the stop comes, the rest are waiting for a turn
    let mut long = Vec::new();
    for n in 0..7 {
        long.push(
            w.job(&format!("long-{n}"), EVERY_MINUTE, "select pg_sleep(60); {mark}")
                .await,
        );
    }
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let service = {
        let runner = w.runner.clone();
        tokio::spawn(async move {
            runner
                .run_forever(async move {
                    let _ = stopped.await;
                })
                .await
        })
    };
    // the runner's first pass starts as many as run at once
    for _ in 0..80 {
        if all_runs(&w).await.len() >= 4 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(all_runs(&w).await, ["running"; 4]);

    let before = std::time::Instant::now();
    stop.send(()).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(20), service)
        .await
        .expect("the runner stops when asked")
        .unwrap();
    assert!(
        before.elapsed() < std::time::Duration::from_secs(15),
        "{:?}",
        before.elapsed()
    );
    // By the time the runner has returned, every job that was running has been stopped and has its outcome on
    // record; the ones that were waiting for a turn never began.
    assert_eq!(w.runner.unfinished(), 0);
    assert_eq!(
        all_runs(&w).await,
        ["failed"; 4],
        "none left as running, none started after the stop"
    );
    let (cancelled,): (i64,) = sqlx::query_as(
        "select count(*) from cron.job_run_details d join cron.job j on j.jobid = d.jobid           where j.jobname like $1 || '%' and d.return_message like '%canceling statement%'",
    )
    .bind(&w.prefix)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(cancelled, 4);
    for job in &long {
        assert!(
            w.marks(job).await.is_empty(),
            "{job}: its work was rolled back or never begun"
        );
    }
    w.done().await;
}

#[tokio::test]
async fn a_runner_that_starts_goes_back_over_the_last_few_minutes() {
    let w = world().await;
    let now = Utc::now();
    // due three minutes ago, while the service was restarting; and due ten minutes ago, too long ago to matter
    let missed = w
        .job(
            "missed",
            &format!("{} * * * *", (now - Duration::minutes(3)).minute()),
            "{mark}",
        )
        .await;
    let stale = w
        .job(
            "stale",
            &format!("{} * * * *", (now - Duration::minutes(10)).minute()),
            "{mark}",
        )
        .await;
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let service = {
        let runner = w.runner.clone();
        tokio::spawn(async move {
            runner
                .run_forever(async move {
                    let _ = stopped.await;
                })
                .await
        })
    };
    for _ in 0..80 {
        if !w.marks(&missed).await.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    stop.send(()).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(20), service)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(w.marks(&missed).await.len(), 1);
    let (minutes_late,): (f64,) = sqlx::query_as(
        "select extract(epoch from d.start_time - d.scheduled_for)::float8 / 60 from cron.job_run_details d            join cron.job j on j.jobid = d.jobid where j.jobname = $1",
    )
    .bind(&missed)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert!(
        (2.0..=4.5).contains(&minutes_late),
        "recorded as the run for the minute it was due: {minutes_late}"
    );
    assert!(w.marks(&stale).await.is_empty());
    w.done().await;
}
