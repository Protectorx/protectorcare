//! Scheduled work that used to be an edge function: how the job runner calls it in place of the post, and what
//! the ported functions themselves do, against the development database.

use crate::common;

use chrono::{DateTime, Duration, NaiveDate, TimeZone, Utc};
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
        ["works", "fails", "sleeps", "panics"].contains(&name)
    }
    fn call(&self, name: &str) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> {
        self.called.lock().unwrap().push(name.to_string());
        let name = name.to_string();
        Box::pin(async move {
            match name.as_str() {
                "works" => Ok(()),
                "fails" => Err("the function said no".into()),
                "panics" => panic!("a fault inside the function"),
                _ => {
                    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                    Ok(())
                }
            }
        })
    }
}

/// A job command as the schema writes them: one post to an edge function, with the address and the service key
/// from the vault.
fn post_to(function: &str) -> String {
    format!(
        "\n    SELECT net.http_post(\n      url := COALESCE(\n        (SELECT decrypted_secret FROM vault.decrypted_secrets \
         WHERE name = 'supabase_url' LIMIT 1),\n        'https://jobs-test.example.test'\n      ) || '/functions/v1/{function}',\n      \
         headers := jsonb_build_object(\n        'Content-Type', 'application/json',\n        'Authorization', 'Bearer ' || COALESCE(\n          \
         (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1), '')\n      ),\n      \
         body := jsonb_build_object('time', now(), 'source', 'cron'),\n      timeout_milliseconds := 60000\n    ) AS request_id;\n  "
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

    /// Posts waiting to be sent to the addresses only these tests' jobs use.
    async fn posts_made(&self) -> i64 {
        let (n,): (i64,) = sqlx::query_as(
            "select count(*) from net.http_request_queue where url like '%jobs-test.example.test%' or url like '%x.test%'",
        )
        .fetch_one(&self.admin)
        .await
        .unwrap();
        n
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
fn only_a_command_that_is_nothing_but_one_post_to_one_function_is_recognised() {
    assert_eq!(
        posted_function(&post_to("compliance-expiry-reminders")),
        Some("compliance-expiry-reminders")
    );
    for (command, function) in [
        (
            "select net.http_post(url := 'https://x.test/functions/v1/a-1', body := '{}'::jsonb)",
            "a-1",
        ),
        (
            "SELECT  net.http_post( url:='https://x.test/functions/v1/works' ) ;",
            "works",
        ),
        (
            "select net.http_post(url := 'https://x.test/functions/v1/works') as request_id",
            "works",
        ),
        (
            "select net.http_post(url := coalesce((select decrypted_secret from vault.decrypted_secrets where name='supabase_url' limit 1), 'https://x.test') || '/functions/v1/works')",
            "works",
        ),
        // text inside a literal is not looked at: brackets, commas and keywords there mean nothing
        (
            "select net.http_post(url := 'https://x.test/functions/v1/works', body := '{\"note\":\"a) , (b select f() from t\"}'::jsonb)",
            "works",
        ),
    ] {
        assert_eq!(posted_function(command), Some(function), "{command}");
    }
    for not_one in [
        // other work beside the post would be lost if the post were replaced by a call
        "insert into t values (1); SELECT net.http_post(url := 'https://x.test/functions/v1/works')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works'); delete from t".to_string(),
        "select public.do_things(), net.http_post(url := 'https://x.test/functions/v1/works')".to_string(),
        "select net.http_post(url := 'https://x.test/functions/v1/works'), public.do_things()".to_string(),
        "with x as (delete from t returning 1) select net.http_post(url := 'https://x.test/functions/v1/works') from x"
            .to_string(),
        "select net.http_post(url := 'https://x.test/functions/v1/works') from public.t".to_string(),
        "select net.http_post(url := 'https://x.test/functions/v1/works') where exists (select 1 from public.t)"
            .to_string(),
        // ...also when hidden behind a bracket inside a literal or a comment
        "select net.http_post(url := 'https://x.test/(' || '/functions/v1/works'), public.do_things(')')".to_string(),
        "select net.http_post(url := 'https://x.test/functions/v1/works' /* ( */), public.do_things() /* ) */"
            .to_string(),
        "select net.http_post(url := 'https://x.test/functions/v1/works') -- , public.do_things()".to_string(),
        // something called inside the post's arguments would not be called
        "select net.http_post(url := 'https://x.test/functions/v1/works', body := public.claim_batch())".to_string(),
        "select net.http_post(url := 'https://x.test/functions/v1/works', body := (select to_jsonb(x) from public.t x))"
            .to_string(),
        "select net.http_post(url := 'https://x.test/functions/v1/works', body := (delete from public.t returning 1))"
            .to_string(),
        "select net.http_post(url := public.pick() || '/functions/v1/works')".to_string(),
        // a look-up that is not the vault's, or reads more than one named secret
        "select net.http_post(url := (select decrypted_secret from public.secrets where name = 'x') || '/functions/v1/works')"
            .to_string(),
        "select net.http_post(url := (select decrypted_secret from vault.decrypted_secrets where name = 'x' or true) || '/functions/v1/works')"
            .to_string(),
        "select net.http_post(url := (select public.f() from vault.decrypted_secrets where name = 'x') || '/functions/v1/works')"
            .to_string(),
        // the function's address somewhere other than the address posted to
        "select net.http_post(url := 'https://hooks.partner.example/n', body := jsonb_build_object('cb', '/functions/v1/works'))"
            .to_string(),
        "select net.http_post(body := '{}'::jsonb, url := 'https://x.test/functions/v1/works')".to_string(),
        "select net.http_post('https://x.test/functions/v1/works')".to_string(),
        // a post inside a post, or one that is the tail of another statement
        "select net.http_post(url := 'https://x.test/functions/v1/works', body := net.http_post(url := 'https://y.test/hook'))"
            .to_string(),
        "insert into public.t select net.http_post(url := 'https://x.test/functions/v1/works')".to_string(),
        "explain analyze select net.http_post(url := 'https://x.test/functions/v1/works')".to_string(),
        // an argument that only looks like the address
        "select net.http_post(urlx := 'https://x.test/functions/v1/works')".to_string(),
        "select net.http_post(url = 'https://x.test/functions/v1/works')".to_string(),
        // two posts, or two addresses
        format!("{};{}", post_to("works"), post_to("works")),
        "SELECT net.http_post(url := '/functions/v1/works' || '/functions/v1/fails')".to_string(),
        // not a function's address, or not a plain name, or more joined on after it
        "SELECT net.http_post(url := 'https://x.test/hooks/works')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/Works')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works/../fails')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works?x=1')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works' || '/more')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works' || now())".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/wor''ks')".to_string(),
        // other ways of writing SQL that this does not try to read
        "SELECT net.http_post(url := $$https://x.test/functions/v1/works$$)".to_string(),
        "SELECT net.http_post(url := E'https://x.test/functions/v1/works\\n')".to_string(),
        "SELECT net.http_post (url := 'https://x.test/functions/v1/works')".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works'".to_string(),
        "SELECT net.http_post(url := 'https://x.test/functions/v1/works".to_string(),
        "perform net.http_post(url := 'https://x.test/functions/v1/works')".to_string(),
        "select 1".to_string(),
        String::new(),
    ] {
        assert_eq!(posted_function(&not_one), None, "{not_one}");
    }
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
    let panics = jobs.job("panics", &post_to("panics")).await;
    let unported = jobs.job("unported", &post_to("not-ported-yet")).await;
    // a ported function's post beside other work is not replaced: the other work would be lost
    let mixed = jobs
        .job(
            "mixed",
            "create table if not exists cron.runner_test_never (x int); SELECT net.http_post(url := 'https://x.test/functions/v1/works')",
        )
        .await;
    assert_eq!(jobs.posts_made().await, 0);
    let given_up = |o: Option<&Outcome>| matches!(o, Some(Outcome::Failed(why)) if why.contains("abandoned"));
    let abnormal = Outcome::Failed("the function ended abnormally".into());

    let now = Utc::now();
    let outcomes = runner.run_due(now).await.unwrap();
    assert_eq!(outcome(&outcomes, &works), Some(&Outcome::Succeeded));
    assert_eq!(
        outcome(&outcomes, &fails),
        Some(&Outcome::Failed("the function said no".into()))
    );
    assert!(
        given_up(outcome(&outcomes, &sleeps)),
        "{:?}",
        outcome(&outcomes, &sleeps)
    );
    assert_eq!(outcome(&outcomes, &panics), Some(&abnormal));
    assert_eq!(outcome(&outcomes, &unported), Some(&Outcome::NotRunHere));
    assert_eq!(outcome(&outcomes, &mixed), Some(&Outcome::NotRunHere));

    // each ported function was called once; the others not at all
    let mut called = fakes.called.lock().unwrap().clone();
    called.sort();
    assert_eq!(called, ["fails", "panics", "sleeps", "works"]);
    // recorded like any job
    assert_eq!(jobs.runs(&works).await, [("succeeded".to_string(), None)]);
    assert_eq!(
        jobs.runs(&fails).await,
        [("failed".to_string(), Some("the function said no".to_string()))]
    );
    let slept = jobs.runs(&sleeps).await;
    assert_eq!((slept.len(), slept[0].0.as_str()), (1, "failed"));
    assert_eq!(jobs.runs(&panics).await[0].0, "failed");
    assert!(jobs.runs(&unported).await.is_empty() && jobs.runs(&mixed).await.is_empty());
    // and the post itself was never made, and the mixed command did not run
    assert_eq!(jobs.posts_made().await, 0);
    let (never,): (Option<String>,) = sqlx::query_as("select to_regclass('cron.runner_test_never')::text")
        .fetch_one(&jobs.admin)
        .await
        .unwrap();
    assert_eq!(never, None);

    // the same minute again: claimed already, not called again
    let again = runner.run_due(now).await.unwrap();
    assert_eq!(outcome(&again, &works), Some(&Outcome::AlreadyDone));
    assert_eq!(fakes.called.lock().unwrap().len(), 4);

    // The next minute every one of them runs again, the one that was given up on and the one that panicked
    // included: neither left its job locked.
    let next = runner.run_due(now + Duration::minutes(1)).await.unwrap();
    assert_eq!(outcome(&next, &works), Some(&Outcome::Succeeded));
    assert_eq!(outcome(&next, &panics), Some(&abnormal));
    assert!(given_up(outcome(&next, &sleeps)), "{:?}", outcome(&next, &sleeps));
    assert_eq!(fakes.called.lock().unwrap().len(), 8);

    // a runner given no functions runs none of them
    let bare = Runner::connect(&owner_url(), 2).await.unwrap().limited_to(&jobs.prefix);
    let outcomes = bare.run_due(now + Duration::minutes(2)).await.unwrap();
    assert_eq!(outcome(&outcomes, &works), Some(&Outcome::NotRunHere));
    jobs.done().await;
}

#[tokio::test]
async fn the_functions_run_here_are_the_ported_ones_and_no_others() {
    let scheduled = Scheduled::new(state(1).await);
    for name in [
        "qualification-expiry-reminders",
        "compliance-expiry-reminders",
        "deliver-webhooks",
        "load-public-holidays",
    ] {
        assert!(scheduled.has(name), "{name}");
    }
    for name in [
        "run-scheduled-reports",
        "scan-upload",
        "dlq-processor",
        // the childcare segment is removed from the product: its job is not one this service runs
        "childcare-compliance-daily-checks",
        "",
        "atomic-onboard",
        "tenant-email-domain",
    ] {
        assert!(!scheduled.has(name), "{name}");
    }
    // the email queue's job is run here only where there is something to send with
    assert!(!scheduled.has("process-email-queue"));
    let mut with_ses = config();
    with_ses.ses_access_key_id = Some("AKIDTEST".into());
    with_ses.ses_secret_access_key = Some("secret".into());
    assert!(Scheduled::new(state_with(with_ses, 1).await).has("process-email-queue"));
    // asked for something it does not have, it says so and does nothing
    let refused = scheduled.call("run-scheduled-reports").await;
    assert!(refused.is_err_and(|why| why.contains("not a function this service runs")));
}

#[tokio::test]
async fn the_qualification_reminders_run_through_the_runner_as_the_schema_s_own_job() {
    let jobs = Jobs::new().await;
    let runner = Runner::connect(&owner_url(), 120)
        .await
        .unwrap()
        .limited_to(&jobs.prefix)
        .with_functions(Arc::new(Scheduled::new(state(3).await)));
    let name = jobs
        .job(
            "qualification-expiry-reminders",
            &post_to("qualification-expiry-reminders"),
        )
        .await;
    let outcomes = runner.run_due(Utc::now()).await.unwrap();
    assert_eq!(outcome(&outcomes, &name), Some(&Outcome::Succeeded));
    assert_eq!(jobs.runs(&name).await, [("succeeded".to_string(), None)]);
    assert_eq!(jobs.posts_made().await, 0);
    jobs.done().await;
}

struct Care {
    state: protectorcare_api::AppState,
    admin: PgPool,
    tenant: Uuid,
    /// Every email address this test uses ends with this.
    domain: String,
    others: Mutex<Vec<Uuid>>,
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
            others: Mutex::default(),
        }
    }

    async fn another_tenant(&self, active: bool) -> Uuid {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug, is_active) values ($1, 'Other', $2, $3)")
            .bind(tenant)
            .bind(format!("sched-{tenant}"))
            .bind(active)
            .execute(&self.admin)
            .await
            .unwrap();
        self.others.lock().unwrap().push(tenant);
        tenant
    }

    async fn worker_in(&self, tenant: Uuid, name: &str, email: Option<&str>) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query("insert into public.employees (id, tenant_id, full_name, email) values ($1, $2, $3, $4)")
            .bind(id)
            .bind(tenant)
            .bind(name)
            .bind(email.map(|local| format!("{local}{}", self.domain)))
            .execute(&self.admin)
            .await
            .unwrap();
        id
    }

    async fn worker(&self, name: &str, email: Option<&str>) -> Uuid {
        self.worker_in(self.tenant, name, email).await
    }

    async fn document_in(
        &self,
        tenant: Uuid,
        worker: Uuid,
        kind: &str,
        name: &str,
        expires: NaiveDate,
        blocks: bool,
    ) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query(
            "insert into public.document_compliance (id, tenant_id, employee_id, document_type, document_name, expiry_date, blocks_shifts) \
             values ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(id)
        .bind(tenant)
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

    async fn document(&self, worker: Uuid, kind: &str, name: &str, expires: NaiveDate, blocks: bool) -> Uuid {
        self.document_in(self.tenant, worker, kind, name, expires, blocks).await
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

    async fn remind(&self, now: DateTime<Utc>) -> Result<Reminded, String> {
        compliance_expiry_reminders(&self.state, now, Some(self.tenant)).await
    }

    async fn done(self) {
        sqlx::query("delete from pgmq.q_transactional_emails where message->>'to' like '%' || $1")
            .bind(&self.domain)
            .execute(&self.admin)
            .await
            .unwrap();
        let mut tenants = self.others.lock().unwrap().clone();
        tenants.push(self.tenant);
        for statement in [
            "delete from public.document_compliance where tenant_id = any($1)",
            "delete from public.employees where tenant_id = any($1)",
        ] {
            sqlx::query(statement)
                .bind(&tenants)
                .execute(&self.admin)
                .await
                .unwrap();
        }
    }
}

#[tokio::test]
async fn compliance_reminders_go_to_current_workers_whose_documents_are_due_once_each() {
    let care = Care::new().await;
    // Eight in the evening UTC, when the job runs: already the next morning in Sydney, and that is the day the
    // reminders are counted from.
    let now = Utc.with_ymd_and_hms(2031, 5, 9, 20, 0, 0).unwrap();
    let today = NaiveDate::from_ymd_opt(2031, 5, 10).unwrap();
    let day = |n: i64| today + Duration::days(n);
    let sam = care.worker("Sam <b>Lee</b>", Some("sam")).await;
    let kim = care.worker("Kim", Some("kim")).await;
    let silent = care.worker("No Address", None).await;
    let in_90 = care
        .document(sam, "first_aid_certificate", "HLTAID011 \"renewal\"", day(90), false)
        .await;
    let in_30 = care
        .document(kim, "police_check", "National check", day(30), true)
        .await;
    let due_today = care.document(kim, "wwcc", "WWCC", today, true).await;
    care.document(silent, "wwcc", "WWCC", day(60), false).await;
    // missed on their day (the service was down): still sent, saying what is true now
    let late = care.document(sam, "cpr", "CPR", day(88), false).await;
    let lapsed = care.document(sam, "ndis_screening", "Screening", day(-2), true).await;
    // not in any tier, today or in the days this test goes on to
    for off in [95, 84, 35, 24, 5, -6] {
        care.document(sam, "other", "not due", day(off), false).await;
    }
    // someone who has left, and a document filed under a worker of another organisation
    let gone = care.worker("Gone", Some("gone")).await;
    sqlx::query("update public.employees set is_active = false where id = $1")
        .bind(gone)
        .execute(&care.admin)
        .await
        .unwrap();
    care.document(gone, "wwcc", "WWCC", day(30), true).await;
    let elsewhere = care.another_tenant(true).await;
    let stranger = care.worker_in(elsewhere, "Stranger", Some("stranger")).await;
    care.document(stranger, "wwcc", "WWCC", day(30), true).await;

    let done = care.remind(now).await.unwrap();
    assert_eq!(
        done,
        Reminded {
            queued: 5,
            already: 0,
            no_email: 1,
            not_current: 2,
            failed: 0
        }
    );
    let queued = care.queued().await;
    assert_eq!(queued.len(), 5);
    assert!(queued.iter().all(|m| {
        let to = m["to"].as_str().unwrap();
        to.starts_with("sam@") || to.starts_with("kim@")
    }));
    let by_id = |id: Uuid, tier: &str, on: NaiveDate| {
        let wanted = format!("doc-expiry-{id}-{tier}-{on}");
        queued
            .iter()
            .find(|m| m["message_id"] == Value::String(wanted.clone()))
            .unwrap_or_else(|| panic!("no email {wanted} among {queued:?}"))
            .clone()
    };
    let email = by_id(in_90, "90_days", day(90));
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
    let email = by_id(in_30, "30_days", day(30));
    assert!(email["html"].as_str().unwrap().contains("cannot be rostered"));
    let email = by_id(due_today, "expired", today);
    assert_eq!(email["subject"], "Action needed: your wwcc expires today");
    let email = by_id(late, "90_days", day(88));
    assert_eq!(email["subject"], "Reminder: your cpr expires in 88 days");
    let email = by_id(lapsed, "expired", day(-2));
    assert_eq!(email["subject"], "Action needed: your ndis screening has expired");

    // each document reminded is marked, the others are not
    let (marked,): (i64,) = sqlx::query_as(
        "select count(*) from public.document_compliance where tenant_id = $1 and reminder_sent_at is not null",
    )
    .bind(care.tenant)
    .fetch_one(&care.admin)
    .await
    .unwrap();
    assert_eq!(marked, 5);

    // Run again the same evening, and the next two: nobody is reminded a second time for the same tier.
    for later in [0, 1, 2] {
        let again = care.remind(now + Duration::days(later)).await.unwrap();
        assert_eq!((again.queued, again.failed), (0, 0), "{later} days later: {again:?}");
        assert!(again.already >= 3, "{again:?}");
    }
    assert_eq!(care.queued().await.len(), 5);

    // Thirty days on, the next tier is due for the same documents, and is sent.
    let done = care.remind(now + Duration::days(30)).await.unwrap();
    assert_eq!(done.queued, 3, "{done:?}");
    let queued = care.queued().await;
    let ids: Vec<&str> = queued.iter().map(|m| m["message_id"].as_str().unwrap()).collect();
    for wanted in [
        format!("doc-expiry-{in_90}-60_days-{}", day(90)),
        format!("doc-expiry-{in_30}-expired-{}", day(30)),
        format!("doc-expiry-{late}-60_days-{}", day(88)),
    ] {
        assert!(ids.contains(&wanted.as_str()), "{wanted} not among {ids:?}");
    }
    care.done().await;
}

#[tokio::test]
async fn an_inactive_organisation_gets_no_reminders_and_a_stopping_service_says_so() {
    let care = Care::new().await;
    let now = Utc.with_ymd_and_hms(2031, 8, 1, 20, 0, 0).unwrap();
    let today = NaiveDate::from_ymd_opt(2031, 8, 2).unwrap();
    let closed = care.another_tenant(false).await;
    let worker = care.worker_in(closed, "Pat", Some("pat")).await;
    care.document_in(closed, worker, "wwcc", "WWCC", today, true).await;
    let done = compliance_expiry_reminders(&care.state, now, Some(closed))
        .await
        .unwrap();
    assert_eq!(done, Reminded::default());
    assert!(care.queued().await.is_empty());

    // The service is stopping: the run ends as a failure that says so, having queued nothing more, and the
    // next run does the work.
    let sam = care.worker("Sam", Some("sam")).await;
    care.document(sam, "wwcc", "WWCC", today, false).await;
    let stopping = state(2).await;
    stopping.begin_shutdown();
    let cut_short = compliance_expiry_reminders(&stopping, now, Some(care.tenant)).await;
    assert!(cut_short.is_err_and(|why| why.contains("stopped with the service")));
    assert!(care.queued().await.is_empty());
    assert_eq!(care.remind(now).await.unwrap().queued, 1);
    care.done().await;
}
