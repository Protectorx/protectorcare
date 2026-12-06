//! Scheduled work that used to be an edge function: how the job runner calls it in place of the post, and what
//! the ported functions themselves do, against the development database.

mod common;

use chrono::{Duration, NaiveDate, Utc};
use common::*;
use protectorcare_api::jobs::{Outcome, PortedFunctions, Runner, posted_function};
use protectorcare_api::scheduled::{Reminded, Scheduled, compliance_expiry_reminders};
use serde_json::Value;
use sqlx::PgPool;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

fn owner_url() -> String {
    std::env::var("ADMIN_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://postgres:postgres@127.0.0.1:55432/postgres".into())
}

/// Stand-ins for ported functions: they note that they were called, and do as their name says.
#[derive(Default)]
struct Fakes {
    called: Mutex<Vec<String>>,
}

impl PortedFunctions for Fakes {
    fn has(&self, name: &str) -> bool {
        ["works", "fails", "sleeps"].contains(&name)
    }
    fn call(&self, name: &str) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> {
        self.called.lock().unwrap().push(name.to_string());
        let name = name.to_string();
        Box::pin(async move {
            match name.as_str() {
                "works" => Ok(()),
                "fails" => Err("the function said no".into()),
                _ => {
                    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                    Ok(())
                }
            }
        })
    }
}

/// A job command as the schema writes them: one post to an edge function, with the service key from the vault.
fn post_to(function: &str) -> String {
    format!(
        "\n    SELECT net.http_post(\n      url := COALESCE((SELECT decrypted_secret FROM vault.decrypted_secrets \
         WHERE name = 'supabase_url' LIMIT 1), 'https://example.supabase.co') || '/functions/v1/{function}',\n      \
         headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || 'k'),\n      \
         body := jsonb_build_object('time', now(), 'source', 'cron'),\n      timeout_milliseconds := 60000\n    );\n  "
    )
}

struct Jobs {
    admin: PgPool,
    prefix: String,
}

impl Jobs {
    async fn new() -> Self {
        // the same naming and clean-up the job runner's own tests use, so each sweeps up after the other
        let admin = admin().await;
        let prefix = format!("jrt-{}-", Uuid::new_v4().simple());
        sqlx::query("create table if not exists cron.runner_test_live (prefix text primary key, started timestamptz not null default now())")
            .execute(&admin)
            .await
            .unwrap();
        sqlx::query("insert into cron.runner_test_live (prefix) values ($1)")
            .bind(&prefix)
            .execute(&admin)
            .await
            .unwrap();
        Self { admin, prefix }
    }

    async fn job(&self, name: &str, command: &str) -> String {
        let name = format!("{}{name}", self.prefix);
        sqlx::query("select cron.schedule($1, '* * * * *', $2)")
            .bind(&name)
            .bind(command)
            .execute(&self.admin)
            .await
            .unwrap();
        name
    }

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

fn outcome<'a>(outcomes: &'a [(String, Outcome)], job: &str) -> Option<&'a Outcome> {
    outcomes.iter().find(|(name, _)| name == job).map(|(_, o)| o)
}

#[test]
fn only_a_command_that_is_one_post_to_one_function_is_recognised() {
    assert_eq!(
        posted_function(&post_to("compliance-expiry-reminders")),
        Some("compliance-expiry-reminders")
    );
    assert_eq!(
        posted_function("select net.http_post(url := 'https://x.test/functions/v1/a-1', body := '{}'::jsonb)"),
        Some("a-1")
    );
    for not_one in [
        // other work beside the post would be lost if the post were replaced by a call
        "insert into t values (1); SELECT net.http_post(url := 'https://x.test/functions/v1/works')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works'); delete from t".to_string(),
        "select public.do_things(), net.http_post(url := 'https://x.test/functions/v1/works')".to_string(),
        "with x as (delete from t returning 1) select net.http_post(url := 'https://x.test/functions/v1/works') from x"
            .to_string(),
        // two posts, or two addresses
        format!("{};{}", post_to("works"), post_to("works")),
        "SELECT net.http_post(url := '/functions/v1/works' || '/functions/v1/fails')".to_string(),
        // not a function's address, or not a plain name
        "SELECT net.http_post(url := 'https://x.test/hooks/works')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/Works')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works/../fails')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works?x=1')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works' || public.suffix())".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works".to_string(),
        "select 1".to_string(),
        String::new(),
    ] {
        assert_eq!(posted_function(&not_one), None, "{not_one}");
    }
}

#[tokio::test]
async fn a_job_that_posts_to_a_ported_function_runs_it_here_and_sends_nothing() {
    let jobs = Jobs::new().await;
    let fakes = Arc::new(Fakes::default());
    let runner = Runner::connect(&owner_url(), 2)
        .await
        .unwrap()
        .with_grace(1)
        .limited_to(&jobs.prefix)
        .with_functions(fakes.clone());
    let works = jobs.job("works", &post_to("works")).await;
    let fails = jobs.job("fails", &post_to("fails")).await;
    let sleeps = jobs.job("sleeps", &post_to("sleeps")).await;
    let unported = jobs.job("unported", &post_to("not-ported-yet")).await;
    // a ported function's post beside other work is not replaced: the other work would be lost
    let mixed = jobs
        .job(
            "mixed",
            "create table if not exists cron.runner_test_never (x int); SELECT net.http_post(url := 'https://x.test/functions/v1/works')",
        )
        .await;
    let (queued_before,): (i64,) = sqlx::query_as("select count(*) from net.http_request_queue")
        .fetch_one(&jobs.admin)
        .await
        .unwrap();

    let now = Utc::now();
    let outcomes = runner.run_due(now).await.unwrap();
    assert_eq!(outcome(&outcomes, &works), Some(&Outcome::Succeeded));
    assert_eq!(
        outcome(&outcomes, &fails),
        Some(&Outcome::Failed("the function said no".into()))
    );
    assert!(
        matches!(outcome(&outcomes, &sleeps), Some(Outcome::Failed(why)) if why.contains("abandoned")),
        "{:?}",
        outcome(&outcomes, &sleeps)
    );
    assert_eq!(outcome(&outcomes, &unported), Some(&Outcome::NotRunHere));
    assert_eq!(outcome(&outcomes, &mixed), Some(&Outcome::NotRunHere));

    // each ported function was called once; the others not at all
    let mut called = fakes.called.lock().unwrap().clone();
    called.sort();
    assert_eq!(called, ["fails", "sleeps", "works"]);
    // recorded like any job
    assert_eq!(jobs.runs(&works).await, [("succeeded".to_string(), None)]);
    assert_eq!(
        jobs.runs(&fails).await,
        [("failed".to_string(), Some("the function said no".to_string()))]
    );
    assert_eq!(jobs.runs(&sleeps).await.len(), 1);
    assert!(jobs.runs(&unported).await.is_empty() && jobs.runs(&mixed).await.is_empty());
    // and the post itself was never made: nothing new waits to be sent, and the mixed command did not run
    let (queued_after,): (i64,) = sqlx::query_as("select count(*) from net.http_request_queue")
        .fetch_one(&jobs.admin)
        .await
        .unwrap();
    assert_eq!(queued_after, queued_before);
    let (never,): (Option<String>,) = sqlx::query_as("select to_regclass('cron.runner_test_never')::text")
        .fetch_one(&jobs.admin)
        .await
        .unwrap();
    assert_eq!(never, None);

    // the same minute again: claimed already, not called again
    let again = runner.run_due(now).await.unwrap();
    assert_eq!(outcome(&again, &works), Some(&Outcome::AlreadyDone));
    assert_eq!(fakes.called.lock().unwrap().len(), 3);

    // a runner given no functions runs none of them
    let bare = Runner::connect(&owner_url(), 2).await.unwrap().limited_to(&jobs.prefix);
    let outcomes = bare.run_due(now + Duration::minutes(1)).await.unwrap();
    assert_eq!(outcome(&outcomes, &works), Some(&Outcome::NotRunHere));
    jobs.done().await;
}

#[test]
fn the_functions_run_here_are_the_ported_ones_and_no_others() {
    // (has() needs no database: the state is only used when one is called)
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let scheduled = rt.block_on(async { Scheduled::new(state(1).await) });
    for name in [
        "process-email-queue",
        "qualification-expiry-reminders",
        "compliance-expiry-reminders",
    ] {
        assert!(scheduled.has(name), "{name}");
    }
    for name in [
        "run-scheduled-reports",
        "scan-upload",
        "deliver-webhooks",
        "",
        "atomic-onboard",
    ] {
        assert!(!scheduled.has(name), "{name}");
    }
}

struct Care {
    state: protectorcare_api::AppState,
    admin: PgPool,
    tenant: Uuid,
    /// Every email address this test uses ends with this.
    domain: String,
}

impl Care {
    async fn new() -> Self {
        let admin = admin().await;
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Acme <Care>', $2)")
            .bind(tenant)
            .bind(format!("sched-{tenant}"))
            .execute(&admin)
            .await
            .unwrap();
        Self {
            state: state(3).await,
            admin,
            tenant,
            domain: format!("@{}.example.test", tenant.simple()),
        }
    }

    async fn worker(&self, name: &str, email: Option<&str>) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query("insert into public.employees (id, tenant_id, full_name, email) values ($1, $2, $3, $4)")
            .bind(id)
            .bind(self.tenant)
            .bind(name)
            .bind(email.map(|local| format!("{local}{}", self.domain)))
            .execute(&self.admin)
            .await
            .unwrap();
        id
    }

    async fn document(&self, worker: Uuid, kind: &str, name: &str, expires: NaiveDate, blocks: bool) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query(
            "insert into public.document_compliance (id, tenant_id, employee_id, document_type, document_name, expiry_date, blocks_shifts) \
             values ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(id)
        .bind(self.tenant)
        .bind(worker)
        .bind(kind)
        .bind(name)
        .bind(expires)
        .bind(blocks)
        .execute(&self.admin)
        .await
        .unwrap();
        id
    }

    /// The emails waiting in the queue for this test's addresses.
    async fn queued(&self) -> Vec<Value> {
        let rows: Vec<(Value,)> = sqlx::query_as(
            "select message from pgmq.q_transactional_emails where message->>'to' like '%' || $1 order by msg_id",
        )
        .bind(&self.domain)
        .fetch_all(&self.admin)
        .await
        .unwrap();
        rows.into_iter().map(|(m,)| m).collect()
    }

    async fn done(self) {
        sqlx::query("delete from pgmq.q_transactional_emails where message->>'to' like '%' || $1")
            .bind(&self.domain)
            .execute(&self.admin)
            .await
            .unwrap();
        for statement in [
            "delete from public.document_compliance where tenant_id = $1",
            "delete from public.employees where tenant_id = $1",
        ] {
            sqlx::query(statement)
                .bind(self.tenant)
                .execute(&self.admin)
                .await
                .unwrap();
        }
    }
}

#[tokio::test]
async fn compliance_reminders_go_to_the_workers_whose_documents_are_due_and_to_nobody_else() {
    let care = Care::new().await;
    // a day far from any other test's or real data's
    let today = NaiveDate::from_ymd_opt(2031, 5, 10).unwrap();
    let sam = care.worker("Sam <b>Lee</b>", Some("sam")).await;
    let kim = care.worker("Kim", Some("kim")).await;
    let silent = care.worker("No Address", None).await;
    let in_90 = care
        .document(
            sam,
            "first_aid_certificate",
            "HLTAID011 \"renewal\"",
            today + Duration::days(90),
            false,
        )
        .await;
    let in_30 = care
        .document(kim, "police_check", "National check", today + Duration::days(30), true)
        .await;
    let due_today = care.document(kim, "wwcc", "WWCC", today, true).await;
    care.document(silent, "wwcc", "WWCC", today + Duration::days(60), false)
        .await;
    // not on a reminder day: 89 days, 31 days, tomorrow, yesterday
    for off in [89, 31, 1, -1] {
        care.document(sam, "other", "not due", today + Duration::days(off), false)
            .await;
    }

    let done = compliance_expiry_reminders(&care.state, today).await.unwrap();
    // (other tenants' documents in this database may fall on these days too: only this test's are counted on)
    assert!(done.queued >= 3 && done.no_email >= 1 && done.failed == 0, "{done:?}");
    let queued = care.queued().await;
    assert_eq!(queued.len(), 3);
    let by_id = |id: Uuid, tier: &str, on: NaiveDate| {
        let wanted = format!("doc-expiry-{id}-{tier}-{on}");
        queued
            .iter()
            .find(|m| m["message_id"] == Value::String(wanted.clone()))
            .unwrap_or_else(|| panic!("no email {wanted} among {queued:?}"))
            .clone()
    };
    let email = by_id(in_90, "90_days", today + Duration::days(90));
    assert_eq!(email["to"], Value::String(format!("sam{}", care.domain)));
    assert_eq!(
        email["subject"],
        "Reminder: your first aid certificate expires in 90 days"
    );
    assert_eq!(email["tenant_id"], Value::String(care.tenant.to_string()));
    assert_eq!(email["purpose"], "transactional");
    // what people typed is text in the email, not markup, and cannot reshape the sender
    let html = email["html"].as_str().unwrap();
    assert!(html.contains("Hi Sam &lt;b&gt;Lee&lt;/b&gt;,") && html.contains("HLTAID011 &quot;renewal&quot;"));
    assert!(!html.contains("<b>Lee</b>"));
    assert_eq!(email["from"], "Acme Care <noreply@notify.prtcas.com.au>");
    let email = by_id(in_30, "30_days", today + Duration::days(30));
    assert!(email["html"].as_str().unwrap().contains("cannot be rostered"));
    let email = by_id(due_today, "expired", today);
    assert_eq!(email["subject"], "Action needed: your wwcc expires today");

    // each document reminded is marked, the others are not
    let (marked,): (i64,) = sqlx::query_as(
        "select count(*) from public.document_compliance where tenant_id = $1 and reminder_sent_at is not null",
    )
    .bind(care.tenant)
    .fetch_one(&care.admin)
    .await
    .unwrap();
    assert_eq!(marked, 3);

    // a second run the same day queues the same ids again, which the dispatcher sends once: nothing new by id
    let again = compliance_expiry_reminders(&care.state, today).await.unwrap();
    assert!(again.queued >= 3);
    let mut ids: Vec<String> = care
        .queued()
        .await
        .iter()
        .map(|m| m["message_id"].as_str().unwrap().to_string())
        .collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 3);

    // a day on which nothing of this test's is due
    let quiet = compliance_expiry_reminders(&care.state, today + Duration::days(200))
        .await
        .unwrap();
    assert_eq!(care.queued().await.len(), 6);
    assert_eq!(quiet.failed, 0);
    let _: Reminded = quiet;
    care.done().await;
}

#[tokio::test]
async fn the_ported_functions_run_through_the_runner_as_the_schema_s_own_jobs() {
    let jobs = Jobs::new().await;
    let state = state(3).await;
    let runner = Runner::connect(&owner_url(), 60)
        .await
        .unwrap()
        .limited_to(&jobs.prefix)
        .with_functions(Arc::new(Scheduled::new(state)));
    let mut names = Vec::new();
    for function in [
        "qualification-expiry-reminders",
        "compliance-expiry-reminders",
        "process-email-queue",
    ] {
        names.push(jobs.job(function, &post_to(function)).await);
    }
    let outcomes = runner.run_due(Utc::now()).await.unwrap();
    for name in &names {
        assert_eq!(outcome(&outcomes, name), Some(&Outcome::Succeeded), "{name}");
        assert_eq!(jobs.runs(name).await, [("succeeded".to_string(), None)], "{name}");
    }
    jobs.done().await;
}

#[tokio::test]
async fn every_post_the_schema_schedules_is_recognised_as_one_function() {
    let admin = admin().await;
    let posts: Vec<(String, String)> = sqlx::query_as(
        "select jobname, command from cron.job where command ilike '%net.http_post%' and jobname not like 'jrt-%'",
    )
    .fetch_all(&admin)
    .await
    .unwrap();
    assert!(
        posts.len() >= 10,
        "the schema schedules a dozen posts; found {}",
        posts.len()
    );
    let mut functions = Vec::new();
    let mut not_read = Vec::new();
    for (job, command) in &posts {
        match posted_function(command) {
            Some(function) => functions.push(function),
            None => not_read.push(job.as_str()),
        }
    }
    // One of them posts only when a condition holds (`... ) WHERE EXISTS (...)`): that is more than a post, and
    // is rightly not read as one until its function is ported with the condition.
    assert_eq!(not_read, ["refresh-tenant-email-domains"]);
    // the ones this service runs are among them, under exactly these names
    for ported in [
        "process-email-queue",
        "qualification-expiry-reminders",
        "compliance-expiry-reminders",
    ] {
        assert!(
            functions.contains(&ported),
            "{ported} is not what any job posts to: {functions:?}"
        );
    }
}
