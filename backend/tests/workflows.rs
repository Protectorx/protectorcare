//! Tenant workflows (`execute-workflow`, the `dispatch-workflow-events` job) against the development database:
//! events in `workflow_event_outbox`, workflows and actions as the builder saves them, a receiver in this process
//! standing in for webhook addresses, and host names that resolve as each test says.
//!
//! The job's bookkeeping (`dispatch_workflow_events()`) is global, and the runner's own run takes every due event,
//! so these tests take turns.

mod common;
mod jobs_world;

use hmac::{Hmac, KeyInit, Mac};
use jobs_world::{Site, World, serve};
use protectorcare_api::jobs::{Outcome, PortedFunctions, Runner, posted_function};
use protectorcare_api::scheduled::Scheduled;
use protectorcare_api::webhooks::TestNetwork;
use protectorcare_api::workflows::{Limits, Ran, run_for};
use serde_json::{Value, json};
use sha2::Sha256;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use uuid::Uuid;

static TURN: Mutex<()> = Mutex::const_new(());

struct Flows {
    w: World,
    site: Arc<Site>,
    /// The host webhooks are delivered to (the receiver above), and one that resolves to a private address.
    host: String,
    inside: String,
    tenant: Uuid,
    other: Uuid,
    /// A manager who builds the workflows, a member they are about, and someone of another organisation.
    author: Uuid,
    member: Uuid,
    outsider: Uuid,
}

impl std::ops::Deref for Flows {
    type Target = World;
    fn deref(&self) -> &World {
        &self.w
    }
}

const QUICK: Limits = Limits {
    event: Duration::from_secs(20),
    webhook: Duration::from_secs(3),
};

async fn flows() -> Flows {
    let site = Arc::new(Site::default());
    let address = serve(site.clone()).await;
    let tag = Uuid::new_v4().simple().to_string()[..12].to_string();
    let host = format!("hooks-{tag}.example.com");
    let inside = format!("inside-{tag}.example.com");
    let w = World::new(TestNetwork {
        stand_in: Some((host.clone(), address)),
        resolves: vec![(inside.clone(), vec!["10.0.0.7".parse::<IpAddr>().unwrap()])],
    })
    .await;
    let tenant = w.tenant("Jobs Care <Co>").await;
    let other = w.tenant("Jobs Elsewhere").await;
    let author = w.person(Some(tenant), &["manager"]).await.id;
    let member = w.person(Some(tenant), &["employee"]).await.id;
    let outsider = w.person(Some(other), &["manager"]).await.id;
    Flows {
        w,
        site,
        host,
        inside,
        tenant,
        other,
        author,
        member,
        outsider,
    }
}

impl Flows {
    fn url(&self, path: &str) -> String {
        format!("https://{}{path}", self.host)
    }

    /// A workflow as `save_workflow` writes one: its actions in order.
    async fn workflow(
        &self,
        name: &str,
        trigger: &str,
        author: Option<Uuid>,
        actions: &[(&str, Value)],
    ) -> (Uuid, Vec<Uuid>) {
        let id: Uuid = sqlx::query_scalar(
            "insert into public.workflows (tenant_id, name, trigger_type, is_active, created_by) \
             values ($1, $2, $3::workflow_trigger, true, $4) returning id",
        )
        .bind(self.tenant)
        .bind(name)
        .bind(trigger)
        .bind(author)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        let mut ids = Vec::new();
        for (order, (kind, config)) in actions.iter().enumerate() {
            let action: Uuid = sqlx::query_scalar(
                "insert into public.workflow_actions (workflow_id, action_type, action_config, action_order) \
                 values ($1, $2::workflow_action_type, $3, $4) returning id",
            )
            .bind(id)
            .bind(kind)
            .bind(config)
            .bind(order as i32)
            .fetch_one(&self.admin)
            .await
            .unwrap();
            ids.push(action);
        }
        (id, ids)
    }

    /// An event as the schema's triggers queue one.
    async fn event(&self, trigger: &str, record: Value, actor: Option<Uuid>) -> Uuid {
        sqlx::query_scalar(
            "insert into public.workflow_event_outbox (tenant_id, trigger_type, record, actor_user_id) \
             values ($1, $2::workflow_trigger, $3, $4) returning id",
        )
        .bind(self.tenant)
        .bind(trigger)
        .bind(record)
        .bind(actor)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    async fn run(&self, limits: Limits) -> Ran {
        run_for(&self.state, Some(&[self.tenant, self.other]), limits)
            .await
            .unwrap()
    }

    /// Make an event due now (a retry waits minutes).
    async fn due(&self, event: Uuid) {
        sqlx::query("update public.workflow_event_outbox set next_attempt_at = now() where id = $1")
            .bind(event)
            .execute(&self.admin)
            .await
            .unwrap();
    }

    /// status, attempts, last error, action results
    async fn outbox(&self, event: Uuid) -> (String, i32, Option<String>, Value) {
        sqlx::query_as(
            "select status, attempts, last_error, action_results from public.workflow_event_outbox where id = $1",
        )
        .bind(event)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    /// status, error message, of each run logged for the workflow and event
    async fn logs(&self, workflow: Uuid, event: Uuid) -> Vec<(String, Option<String>)> {
        sqlx::query_as(
            "select status, error_message from public.workflow_logs \
              where workflow_id = $1 and trigger_data->>'outbox_id' = $2 order by executed_at",
        )
        .bind(workflow)
        .bind(event.to_string())
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// Queued emails with this message id.
    async fn emails(&self, message_id: &str) -> Vec<Value> {
        sqlx::query_scalar("select message from pgmq.q_transactional_emails where message->>'message_id' = $1")
            .bind(message_id)
            .fetch_all(&self.admin)
            .await
            .unwrap()
    }

    async fn done(self) {
        self.w.done().await;
    }
}

fn verify(secret: &str, header: &str, body: &[u8]) -> bool {
    let parts: std::collections::HashMap<&str, &str> = header.split(',').filter_map(|p| p.split_once('=')).collect();
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(format!("{}.{}.", parts["t"], parts["n"]).as_bytes());
    mac.update(body);
    hex::encode(mac.finalize().into_bytes()) == parts["v1"]
}

#[tokio::test]
async fn every_action_of_an_event_runs_once() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    let to = format!("jobs-{}@example.test", f.tag);
    let (wf, actions) = f
        .workflow(
            "Welcome <b>task</b>",
            "task_created",
            Some(f.author),
            &[
                ("send_notification", json!({})),
                ("create_task", json!({})),
                ("send_email", json!({ "to": to })),
                // POST, whatever the action says
                ("call_webhook", json!({ "url": f.url("/in"), "method": "GET" })),
            ],
        )
        .await;
    // the organisation's signing secret for that address
    sqlx::query("insert into public.webhook_endpoints (tenant_id, url, secret) values ($1, $2, 'whsec_jobs')")
        .bind(f.tenant)
        .bind(f.url("/in"))
        .execute(&f.admin)
        .await
        .unwrap();
    f.site.answer("/in", 204, "");
    let task = Uuid::new_v4();
    let record = json!({ "id": task, "title": "Call Sam", "assigned_to": f.member, "created_by": f.author });
    let event = f.event("task_created", record.clone(), None).await;

    let ran = f.run(QUICK).await;
    assert_eq!((ran.done, ran.retrying, ran.failed), (1, 0, 0), "{ran:?}");
    let (status, attempts, error, results) = f.outbox(event).await;
    assert_eq!((status.as_str(), attempts, error), ("done", 1, None));
    for action in &actions {
        assert_eq!(results[action.to_string()], json!({ "ok": true }));
    }
    assert_eq!(f.logs(wf, event).await, [("success".to_string(), None)]);

    // the notification, to the record's assignee
    assert_eq!(
        f.notifications(f.member).await,
        [(
            "Workflow: Welcome <b>task</b>".to_string(),
            Some("Triggered by task created: Call Sam".to_string()),
            Some("/projects".to_string())
        )]
    );
    // the task, for the same person, one level deeper in the chain
    let (title, assignee, description): (String, Option<Uuid>, Option<String>) =
        sqlx::query_as("select title, assigned_to, description from public.tasks where tenant_id = $1")
            .bind(f.tenant)
            .fetch_one(&f.admin)
            .await
            .unwrap();
    assert_eq!(title, "Follow up: Call Sam");
    assert_eq!(assignee, Some(f.member));
    assert_eq!(
        description.as_deref(),
        Some("Auto-created by workflow \"Welcome <b>task</b>\"")
    );
    let (depth,): (i32,) = sqlx::query_as(
        "select depth from public.workflow_event_outbox where tenant_id = $1 and id <> $2 and trigger_type = 'task_created'",
    )
    .bind(f.tenant)
    .bind(event)
    .fetch_one(&f.admin)
    .await
    .unwrap();
    assert_eq!(depth, 1);
    // the email, with an id that is the same for every try of this event
    let emails = f.emails(&format!("workflow-{event}-{wf}-2")).await;
    assert_eq!(emails.len(), 1);
    let email = &emails[0];
    assert_eq!(email["to"], json!(to));
    assert_eq!(email["from"], "Jobs Care Co <noreply@notify.prtcas.com.au>");
    assert_eq!(email["subject"], "Workflow: Welcome <b>task</b>");
    assert_eq!(
        email["html"],
        "<p>The workflow <strong>Welcome &lt;b&gt;task&lt;/b&gt;</strong> ran because of task created: Call Sam.</p>"
    );
    assert_eq!(email["email_category"], "crm");
    assert_eq!(email["tenant_id"], json!(f.tenant));
    // the webhook: POSTed through the pinned client, signed as deliver-webhooks signs
    let hooks = f.site.requests();
    assert_eq!(hooks.len(), 1);
    let (method, path, headers, body) = &hooks[0];
    assert_eq!((method.as_str(), path.as_str()), ("POST", "/in"));
    assert!(verify("whsec_jobs", headers["x-signature"].to_str().unwrap(), body));
    assert_eq!(headers["x-webhook-event"], "task_created");
    assert_eq!(headers["x-delivery-id"].to_str().unwrap(), format!("{event}-{wf}-3"));
    let sent: Value = serde_json::from_slice(body).unwrap();
    assert_eq!(sent["event"], "task_created");
    assert_eq!(sent["workflow"], "Welcome <b>task</b>");
    assert_eq!(sent["tenant_id"], json!(f.tenant));
    assert_eq!(sent["record"], record);

    // run again: the event is done, and nothing happens twice (the task's own event, one level down, is
    // another event, and taken away here)
    sqlx::query("delete from public.workflow_event_outbox where tenant_id = $1 and id <> $2")
        .bind(f.tenant)
        .bind(event)
        .execute(&f.admin)
        .await
        .unwrap();
    f.due(event).await;
    f.run(QUICK).await;
    assert_eq!(f.notifications(f.member).await.len(), 1);
    assert_eq!(f.emails(&format!("workflow-{event}-{wf}-2")).await.len(), 1);
    assert_eq!(f.site.asked("/in"), 1);
    f.done().await;
}

#[tokio::test]
async fn an_event_tried_again_runs_only_the_actions_not_yet_done() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    let to = format!("jobs-{}@example.test", f.tag);
    let (wf, actions) = f
        .workflow(
            "Deal follow-up",
            "deal_created",
            Some(f.author),
            &[
                ("send_notification", json!({})),
                ("call_webhook", json!({ "url": f.url("/flaky") })),
                ("send_email", json!({ "to": to })),
            ],
        )
        .await;
    // the receiver fails once, then works
    f.site
        .answers("/flaky", vec![(500, b"down".to_vec()), (200, Vec::new())]);
    let event = f
        .event(
            "deal_created",
            json!({ "id": Uuid::new_v4(), "title": "Big deal", "assigned_to": f.author }),
            None,
        )
        .await;
    let message_id = format!("workflow-{event}-{wf}-2");

    let ran = f.run(QUICK).await;
    assert_eq!((ran.done, ran.retrying), (0, 1), "{ran:?}");
    let (status, attempts, error, results) = f.outbox(event).await;
    assert_eq!((status.as_str(), attempts), ("pending", 1));
    assert_eq!(
        error.as_deref(),
        Some("\"Deal follow-up\" action 2 (call_webhook): the receiver answered HTTP 500")
    );
    // the notification and the email are recorded as done; the webhook is not
    assert_eq!(results.as_object().unwrap().len(), 2);
    assert!(results.get(actions[1].to_string()).is_none());
    assert!(f.logs(wf, event).await.is_empty(), "the workflow has not finished");

    f.due(event).await;
    let ran = f.run(QUICK).await;
    assert_eq!(ran.done, 1, "{ran:?}");
    assert_eq!(f.outbox(event).await.0, "done");
    // only the webhook ran again
    assert_eq!(f.notifications(f.author).await.len(), 1);
    assert_eq!(f.emails(&message_id).await.len(), 1);
    assert_eq!(f.site.asked("/flaky"), 2);
    assert_eq!(f.logs(wf, event).await, [("success".to_string(), None)]);

    // The email's id is the event's, the workflow's and the action's place, not a new one each try: were it
    // queued again (its record lost), the dispatcher would see the same id and send it once.
    sqlx::query(
        "update public.workflow_event_outbox set status = 'pending', next_attempt_at = now(), \
                action_results = action_results - $2 where id = $1",
    )
    .bind(event)
    .bind(actions[2].to_string())
    .execute(&f.admin)
    .await
    .unwrap();
    sqlx::query("delete from public.workflow_logs where workflow_id = $1")
        .bind(wf)
        .execute(&f.admin)
        .await
        .unwrap();
    assert_eq!(f.run(QUICK).await.done, 1);
    let queued = f.emails(&message_id).await;
    assert_eq!(queued.len(), 2);
    assert_eq!(queued[0], queued[1]);
    assert_eq!(f.notifications(f.author).await.len(), 1);
    assert_eq!(f.site.asked("/flaky"), 2);

    // An event cut short by its time limit: what it finished stays done, and the next try does the rest. The
    // email (first) is queued before the slow webhook makes the event run out of time.
    let (slow_wf, slow_actions) = f
        .workflow(
            "Slow receiver",
            "order_created",
            Some(f.author),
            &[
                ("send_email", json!({ "to": to })),
                ("call_webhook", json!({ "url": f.url("/slow") })),
            ],
        )
        .await;
    f.site.answer("/slow", 200, "");
    f.site
        .slow
        .lock()
        .unwrap()
        .insert("/slow".into(), Duration::from_secs(3));
    let slow = f.event("order_created", json!({ "id": Uuid::new_v4() }), None).await;
    let cut_short = Limits {
        event: Duration::from_secs(1),
        webhook: Duration::from_secs(10),
    };
    let ran = f.run(cut_short).await;
    assert_eq!(ran.retrying, 1, "{ran:?}");
    let (status, _, error, results) = f.outbox(slow).await;
    assert_eq!(status, "pending");
    assert_eq!(
        error.as_deref(),
        Some("did not finish within 1 seconds; the actions not yet done are tried again")
    );
    assert_eq!(
        results.as_object().unwrap().keys().collect::<Vec<_>>(),
        [&slow_actions[0].to_string()]
    );
    let slow_email = format!("workflow-{slow}-{slow_wf}-0");
    assert_eq!(f.emails(&slow_email).await.len(), 1);
    f.site.slow.lock().unwrap().clear();
    f.due(slow).await;
    assert_eq!(f.run(QUICK).await.done, 1);
    // the email was not queued again, and the webhook was asked again
    assert_eq!(f.emails(&slow_email).await.len(), 1);
    assert_eq!(f.site.asked("/slow"), 2);

    // A crash after the first action: the event was left claimed, and its first action recorded. The job's
    // bookkeeping puts it back after half an hour, and only the rest is done.
    let (crash_wf, crash_actions) = f
        .workflow(
            "After a crash",
            "employee_added",
            Some(f.author),
            &[("send_notification", json!({})), ("send_email", json!({ "to": to }))],
        )
        .await;
    let crashed = f
        .event(
            "employee_added",
            json!({ "id": Uuid::new_v4(), "full_name": "New Hire" }),
            None,
        )
        .await;
    sqlx::query(
        "update public.workflow_event_outbox set status = 'dispatched', attempts = 1, \
                dispatched_at = now() - interval '2 hours', action_results = jsonb_build_object($2::text, '{\"ok\": true}'::jsonb) \
          where id = $1",
    )
    .bind(crashed)
    .bind(crash_actions[0].to_string())
    .execute(&f.admin)
    .await
    .unwrap();
    let before = f.notifications(f.author).await.len();
    f.run(QUICK).await;
    assert_eq!(f.outbox(crashed).await.0, "pending");
    f.due(crashed).await;
    assert_eq!(f.run(QUICK).await.done, 1);
    assert_eq!(
        f.notifications(f.author).await.len(),
        before,
        "the first action was not done again"
    );
    assert_eq!(f.emails(&format!("workflow-{crashed}-{crash_wf}-1")).await.len(), 1);
    assert_eq!(f.logs(crash_wf, crashed).await, [("success".to_string(), None)]);
    f.done().await;
}

#[tokio::test]
async fn nobody_outside_the_organisation_is_notified_or_given_a_task() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    // the record names people of another organisation: the workflow's author gets it instead
    let (wf, _) = f
        .workflow(
            "Completed",
            "task_completed",
            Some(f.author),
            &[("send_notification", json!({})), ("create_task", json!({}))],
        )
        .await;
    let event = f
        .event(
            "task_completed",
            json!({ "id": Uuid::new_v4(), "title": "Done", "assigned_to": f.outsider, "created_by": f.outsider }),
            Some(f.outsider),
        )
        .await;
    assert_eq!(f.run(QUICK).await.done, 1);
    assert!(f.notifications(f.outsider).await.is_empty());
    assert_eq!(f.notifications(f.author).await.len(), 1);
    let (assignee, created_by): (Option<Uuid>, Option<Uuid>) =
        sqlx::query_as("select assigned_to, created_by from public.tasks where tenant_id = $1")
            .bind(f.tenant)
            .fetch_one(&f.admin)
            .await
            .unwrap();
    assert_eq!((assignee, created_by), (Some(f.author), None));
    assert_eq!(f.logs(wf, event).await, [("success".to_string(), None)]);
    let (other_tasks,): (i64,) = sqlx::query_as("select count(*) from public.tasks where tenant_id = $1")
        .bind(f.other)
        .fetch_one(&f.admin)
        .await
        .unwrap();
    assert_eq!(other_tasks, 0);

    // with no author and only outsiders named: nobody is notified, and the workflow says why
    let (orphan, _) = f
        .workflow(
            "No author",
            "invoice_created",
            None,
            &[("send_notification", json!({}))],
        )
        .await;
    let event = f
        .event(
            "invoice_created",
            json!({ "id": Uuid::new_v4(), "created_by": f.outsider }),
            Some(f.outsider),
        )
        .await;
    assert_eq!(
        f.run(QUICK).await.done,
        1,
        "a recipient that cannot be found is not tried again"
    );
    assert_eq!(f.outbox(event).await.0, "done");
    assert!(f.notifications(f.outsider).await.is_empty());
    let logged = f.logs(orphan, event).await;
    assert_eq!(logged.len(), 1);
    assert_eq!(logged[0].0, "partial");
    assert!(
        logged[0]
            .1
            .as_deref()
            .unwrap()
            .starts_with("action 1 (send_notification): no recipient")
    );
    f.done().await;
}

#[tokio::test]
async fn webhooks_go_only_to_public_https_addresses_and_redirects_are_not_followed() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    f.site.redirect("/moved", 302, "/followed");
    f.site.answer("/plain", 200, "");
    let not_allowed = "the address is not allowed: webhooks go only to public https:// addresses";
    let (wf, _) = f
        .workflow(
            "Hooks",
            "order_created",
            Some(f.author),
            &[
                ("call_webhook", json!({ "url": format!("https://{}/x", f.inside) })),
                ("call_webhook", json!({ "url": "https://127.0.0.1/x" })),
                (
                    "call_webhook",
                    json!({ "url": "https://169.254.169.254/latest/meta-data" }),
                ),
                ("call_webhook", json!({ "url": format!("http://{}/plain", f.host) })),
                ("call_webhook", json!({ "url": f.url("/moved") })),
                // no endpoint with a secret at this address: sent unsigned, as before
                ("call_webhook", json!({ "url": f.url("/plain") })),
                ("call_webhook", json!({})),
            ],
        )
        .await;
    let event = f
        .event(
            "order_created",
            json!({ "id": Uuid::new_v4(), "order_number": "SO-1" }),
            None,
        )
        .await;
    assert_eq!(f.run(QUICK).await.done, 1);
    let logged = f.logs(wf, event).await;
    assert_eq!(logged.len(), 1);
    assert_eq!(logged[0].0, "partial");
    assert_eq!(
        logged[0].1.as_deref().unwrap(),
        [
            format!("action 1 (call_webhook): {not_allowed}"),
            format!("action 2 (call_webhook): {not_allowed}"),
            format!("action 3 (call_webhook): {not_allowed}"),
            format!("action 4 (call_webhook): {not_allowed}"),
            "action 5 (call_webhook): the receiver answered HTTP 302, a redirect, which is not followed".to_string(),
            "action 7 (call_webhook): no URL configured".to_string(),
        ]
        .join("; ")
    );
    // only the two public https addresses were asked; the redirect was not followed
    let asked: Vec<(String, String)> = f.site.requests().into_iter().map(|(m, p, _, _)| (m, p)).collect();
    assert_eq!(
        asked,
        [
            ("POST".to_string(), "/moved".to_string()),
            ("POST".to_string(), "/plain".to_string())
        ]
    );
    let plain = &f.site.requests()[1].2;
    assert!(plain.get("x-signature").is_none());
    f.done().await;
}

#[tokio::test]
async fn the_overdue_sweep_and_the_30_day_clean_up_run_with_the_job() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    let (wf, _) = f
        .workflow(
            "Chase",
            "invoice_overdue",
            Some(f.author),
            &[("send_notification", json!({}))],
        )
        .await;
    let invoice: Uuid = sqlx::query_scalar(
        "insert into public.invoices (tenant_id, invoice_number, subtotal, total, status, due_date, source_type, source_id, created_by) \
         values ($1, 'JOBS-INV-1', 110, 110, 'sent', current_date - 1, 'manual', gen_random_uuid(), $2) returning id",
    )
    .bind(f.tenant)
    .bind(f.author)
    .fetch_one(&f.admin)
    .await
    .unwrap();
    let old = |status: &'static str, days: i32| {
        let f = &f;
        async move {
            sqlx::query_scalar::<_, Uuid>(
                "insert into public.workflow_event_outbox (tenant_id, trigger_type, status, completed_at) \
                 values ($1, 'task_created', $2, now() - make_interval(days => $3)) returning id",
            )
            .bind(f.tenant)
            .bind(status)
            .bind(days)
            .fetch_one(&f.admin)
            .await
            .unwrap()
        }
    };
    let old_done = old("done", 31).await;
    let old_skipped = old("skipped", 40).await;
    let recent = old("done", 29).await;
    let old_failed = old("failed", 60).await;

    let ran = f.run(QUICK).await;
    assert!(ran.overdue_queued >= 1, "{ran:?}");
    assert!(ran.cleaned_up >= 2, "{ran:?}");
    let swept: Vec<(Uuid, String)> = sqlx::query_as(
        "select id, status from public.workflow_event_outbox where tenant_id = $1 and trigger_type = 'invoice_overdue'",
    )
    .bind(f.tenant)
    .fetch_all(&f.admin)
    .await
    .unwrap();
    assert_eq!(swept.len(), 1);
    assert_eq!(swept[0].1, "done");
    assert_eq!(f.logs(wf, swept[0].0).await, [("success".to_string(), None)]);
    let told = f.notifications(f.author).await;
    assert_eq!(told[0].1.as_deref(), Some("Triggered by invoice overdue"));
    assert_eq!(told[0].2.as_deref(), Some("/finance"));
    // finished events over 30 days old are gone; a recent one, and a failure, stay
    let left: Vec<Uuid> = sqlx::query_scalar("select id from public.workflow_event_outbox where id = any($1)")
        .bind(vec![old_done, old_skipped, recent, old_failed])
        .fetch_all(&f.admin)
        .await
        .unwrap();
    assert!(left.contains(&recent) && left.contains(&old_failed));
    assert!(!left.contains(&old_done) && !left.contains(&old_skipped));
    let _ = invoice;
    // an event no active workflow listens for any more is skipped, not run
    sqlx::query("update public.workflows set is_active = false where id = $1")
        .bind(wf)
        .execute(&f.admin)
        .await
        .unwrap();
    let orphan = f.event("invoice_overdue", json!({ "id": Uuid::new_v4() }), None).await;
    assert_eq!(f.run(QUICK).await.skipped, 1);
    let (status, _, error, _) = f.outbox(orphan).await;
    assert_eq!(
        (status.as_str(), error.as_deref()),
        ("skipped", Some("no active workflow for this trigger any more"))
    );
    f.done().await;
}

#[tokio::test]
async fn the_job_posts_nothing_and_is_run_here() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    let admin = f.admin.clone();
    // The schema's job is now a post to execute-workflow that carries no key, which the runner replaces with
    // the call here.
    let (command,): (String,) =
        sqlx::query_as("select command from cron.job where jobname = 'dispatch-workflow-events'")
            .fetch_one(&admin)
            .await
            .unwrap();
    assert_eq!(posted_function(&command), Some("execute-workflow"));
    assert!(!command.contains("service_role_key") && !command.contains("Authorization"));
    let scheduled = Scheduled::new(f.state.clone());
    assert!(scheduled.has("execute-workflow"));

    // dispatch_workflow_events() queues no post, even with the service key in the vault (in a transaction
    // that is rolled back, so no other session ever sees the key)
    f.workflow(
        "Any",
        "employee_added",
        Some(f.author),
        &[("send_notification", json!({}))],
    )
    .await;
    let event = f.event("employee_added", json!({ "id": Uuid::new_v4() }), None).await;
    let mut tx = admin.begin().await.unwrap();
    sqlx::query("select vault.create_secret('jobs-test-not-a-key', 'service_role_key')")
        .execute(&mut *tx)
        .await
        .unwrap();
    let before: i64 = sqlx::query_scalar("select count(*) from net.http_request_queue")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let summary: Value = sqlx::query_scalar("select public.dispatch_workflow_events(50)")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let after: i64 = sqlx::query_scalar("select count(*) from net.http_request_queue")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let status: String = sqlx::query_scalar("select status from public.workflow_event_outbox where id = $1")
        .bind(event)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    tx.rollback().await.unwrap();
    assert_eq!(summary["status"], "ran");
    assert_eq!(after, before, "no post was queued");
    assert_eq!(status, "pending", "left for the service");
    let definition: String =
        sqlx::query_scalar("select pg_get_functiondef('public.dispatch_workflow_events(int)'::regprocedure)")
            .fetch_one(&admin)
            .await
            .unwrap();
    assert!(!definition.contains("http_post") && !definition.contains("service_role_key"));

    // the runner runs the schema's command as the call here, under the job's claim and record
    let owner = std::env::var("ADMIN_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://postgres:postgres@127.0.0.1:55432/postgres".into());
    // registered as the job runner's own tests register theirs, so that neither sweeps up the other's
    let prefix = format!("jrt-{}-", Uuid::new_v4().simple());
    let name = format!("{prefix}dispatch-workflow-events");
    sqlx::query("create table if not exists cron.runner_test_live (prefix text primary key, started timestamptz not null default now())")
        .execute(&admin)
        .await
        .unwrap();
    sqlx::query("insert into cron.runner_test_live (prefix) values ($1)")
        .bind(&prefix)
        .execute(&admin)
        .await
        .unwrap();
    sqlx::query("select cron.schedule($1, '* * * * *', $2)")
        .bind(&name)
        .bind(&command)
        .execute(&admin)
        .await
        .unwrap();
    let runner = Runner::connect(&owner, 120)
        .await
        .unwrap()
        .limited_to(&prefix)
        .with_functions(Arc::new(Scheduled::new(f.state.clone())));
    let outcomes = runner.run_due(chrono::Utc::now()).await.unwrap();
    sqlx::query("delete from cron.job where jobname = $1")
        .bind(&name)
        .execute(&admin)
        .await
        .unwrap();
    sqlx::query("delete from cron.runner_test_live where prefix = $1")
        .bind(&prefix)
        .execute(&admin)
        .await
        .unwrap();
    assert_eq!(outcomes, [(name, Outcome::Succeeded)]);
    assert_eq!(f.outbox(event).await.0, "done");
    assert_eq!(f.notifications(f.author).await.len(), 1);
    f.done().await;
}
