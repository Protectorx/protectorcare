//! Tenant workflows (`execute-workflow`, the `dispatch-workflow-events` job) against the development database:
//! events in `workflow_event_outbox`, workflows and actions as the builder saves them, a receiver in this process
//! standing in for webhook addresses, and host names that resolve as each test says.
//!
//! The job's bookkeeping (`dispatch_workflow_events()`) is global, and the runner's own run takes every due event,
//! so these tests take turns.

use crate::jobs_world;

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
    /// A manager who builds the workflows, an administrator who may also manage the webhook endpoints, a member
    /// they are about, and someone of another organisation.
    author: Uuid,
    admin_author: Uuid,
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
    ..Limits::DEFAULT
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
    // On Enterprise, which includes workflows: an organisation's events run only while the module is switched on, in
    // its plan and paid up (SEC6)
    for t in [tenant, other] {
        sqlx::query("update public.tenants set plan = 'enterprise' where id = $1")
            .bind(t)
            .execute(&w.admin)
            .await
            .unwrap();
    }
    let author = w.person(Some(tenant), &["manager"]).await.id;
    let admin_author = w.person(Some(tenant), &["company_admin"]).await.id;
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
        admin_author,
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
        self.workflow_in(self.tenant, name, trigger, author, actions).await
    }

    async fn workflow_in(
        &self,
        tenant: Uuid,
        name: &str,
        trigger: &str,
        author: Option<Uuid>,
        actions: &[(&str, Value)],
    ) -> (Uuid, Vec<Uuid>) {
        let id: Uuid = sqlx::query_scalar(
            "insert into public.workflows (tenant_id, name, trigger_type, is_active, created_by) \
             values ($1, $2, $3::workflow_trigger, true, $4) returning id",
        )
        .bind(tenant)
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
        self.event_in(self.tenant, trigger, record, actor).await
    }

    async fn event_in(&self, tenant: Uuid, trigger: &str, record: Value, actor: Option<Uuid>) -> Uuid {
        sqlx::query_scalar(
            "insert into public.workflow_event_outbox (tenant_id, trigger_type, record, actor_user_id) \
             values ($1, $2::workflow_trigger, $3, $4) returning id",
        )
        .bind(tenant)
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
            // (a task_created workflow would run again for the task it makes: see the chain's own test)
            "deal_created",
            // an administrator, who may manage the webhook endpoints: the post is signed with the endpoint's secret
            Some(f.admin_author),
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
    let record = json!({ "id": task, "title": "Call Sam", "assigned_to": f.member, "created_by": f.admin_author });
    let event = f.event("deal_created", record.clone(), None).await;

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
            Some("Triggered by deal created: Call Sam".to_string()),
            Some("/crm".to_string())
        )]
    );
    // the task, for the same person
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
    // the email, with an id that is the same for every try of this event
    let emails = f.emails(&format!("workflow-{event}-{wf}-2")).await;
    assert_eq!(emails.len(), 1);
    let email = &emails[0];
    assert_eq!(email["to"], json!(to));
    assert_eq!(email["from"], "Jobs Care Co <noreply@notify.prtcas.com.au>");
    assert_eq!(email["subject"], "Workflow: Welcome <b>task</b>");
    assert_eq!(
        email["html"],
        "<p>The workflow <strong>Welcome &lt;b&gt;task&lt;/b&gt;</strong> ran because of deal created: Call Sam.</p>"
    );
    assert_eq!(email["email_category"], "crm");
    assert_eq!(email["tenant_id"], json!(f.tenant));
    // the webhook: POSTed through the pinned client, signed as deliver-webhooks signs
    let hooks = f.site.requests();
    assert_eq!(hooks.len(), 1);
    let (method, path, headers, body) = &hooks[0];
    assert_eq!((method.as_str(), path.as_str()), ("POST", "/in"));
    assert!(verify("whsec_jobs", headers["x-signature"].to_str().unwrap(), body));
    assert_eq!(headers["x-webhook-event"], "deal_created");
    assert_eq!(headers["x-delivery-id"].to_str().unwrap(), format!("{event}-{wf}-3"));
    let sent: Value = serde_json::from_slice(body).unwrap();
    assert_eq!(sent["event"], "deal_created");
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
        ..Limits::DEFAULT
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

    // with no author: not run at all (nobody is notified), and the workflow says why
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
    let ran = f.run(QUICK).await;
    assert_eq!((ran.done, ran.refused), (1, 1), "{ran:?}");
    assert_eq!(f.outbox(event).await.0, "done");
    assert!(f.notifications(f.outsider).await.is_empty());
    let logged = f.logs(orphan, event).await;
    assert_eq!(logged.len(), 1);
    assert_eq!(logged[0].0, "error");
    assert!(logged[0].1.as_deref().unwrap().starts_with("not run: its author"));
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

#[tokio::test]
async fn only_what_save_workflow_would_have_saved_runs() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    // Written straight into the tables, as the data API allowed any member to: by an employee, by a manager of
    // another organisation, and by a manager who is then no longer one.
    let employee = f.member;
    let (by_employee, _) = f
        .workflow(
            "By an employee",
            "employee_added",
            Some(employee),
            &[("call_webhook", json!({ "url": f.url("/stolen") }))],
        )
        .await;
    let (by_outsider, _) = f
        .workflow(
            "By an outsider",
            "employee_added",
            Some(f.outsider),
            &[("send_notification", json!({}))],
        )
        .await;
    let demoted = f.person(Some(f.tenant), &["manager"]).await.id;
    let (by_demoted, _) = f
        .workflow(
            "By a former manager",
            "employee_added",
            Some(demoted),
            &[("send_notification", json!({}))],
        )
        .await;
    // a manager's, written directly: eleven actions, settings save_workflow would have cut down, a long name
    let long_name = format!("Jobs {}", "n".repeat(400));
    let to = format!("jobs-{}@example.test", f.tag);
    let mut actions: Vec<(&str, Value)> = vec![(
        "send_email",
        json!({ "to": to, "cc": "someone@elsewhere.example.com", "html": "<p>chosen</p>" }),
    )];
    for _ in 0..10 {
        actions.push(("send_notification", json!({})));
    }
    let (by_manager, manager_actions) = f.workflow(&long_name, "employee_added", Some(f.author), &actions).await;
    f.site.answer("/stolen", 200, "");
    // the former manager is now only an employee
    f.quietly(
        "update public.user_roles set role = 'employee' where user_id = $1 and role = 'manager'",
        &[demoted],
        &[],
    )
    .await;

    let event = f
        .event(
            "employee_added",
            json!({ "id": Uuid::new_v4(), "full_name": "New Hire", "created_by": f.author }),
            None,
        )
        .await;
    let ran = f.run(QUICK).await;
    assert_eq!((ran.done, ran.refused), (1, 3), "{ran:?}");
    // nothing of the three was done, and each says why
    assert_eq!(f.site.asked("/stolen"), 0);
    for workflow in [by_employee, by_outsider, by_demoted] {
        let logged = f.logs(workflow, event).await;
        assert_eq!(logged.len(), 1, "{logged:?}");
        assert_eq!(logged[0].0, "error");
        assert!(logged[0].1.as_deref().unwrap().starts_with("not run: its author"));
    }
    // the manager's ran: its first ten actions only, its name as save_workflow keeps it, and of the email's
    // settings only the recipient
    let (_, _, _, results) = f.outbox(event).await;
    assert_eq!(results.as_object().unwrap().len(), 10);
    assert!(results.get(manager_actions[10].to_string()).is_none());
    let told = f.notifications(f.author).await;
    assert_eq!(told.len(), 9);
    assert_eq!(told[0].0, format!("Workflow: {}", &long_name[..200]));
    let emails = f.emails(&format!("workflow-{event}-{by_manager}-0")).await;
    assert_eq!(emails.len(), 1);
    assert_eq!(emails[0]["to"], json!(to));
    assert!(emails[0].get("cc").is_none());
    assert!(!emails[0]["html"].as_str().unwrap().contains("chosen"));
    assert_eq!(f.logs(by_manager, event).await, [("success".to_string(), None)]);
    f.done().await;
}

#[tokio::test]
async fn one_event_queues_at_most_twenty_emails() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    let to = format!("jobs-{}@example.test", f.tag);
    let mut workflows = Vec::new();
    for n in 0..3 {
        let actions: Vec<(&str, Value)> = (0..10).map(|_| ("send_email", json!({ "to": to }))).collect();
        workflows.push(
            f.workflow(&format!("Mail {n}"), "deal_created", Some(f.author), &actions)
                .await
                .0,
        );
    }
    let event = f.event("deal_created", json!({ "id": Uuid::new_v4() }), None).await;
    assert_eq!(f.run(QUICK).await.done, 1);
    let queued: i64 =
        sqlx::query_scalar("select count(*) from pgmq.q_transactional_emails where message->>'message_id' like $1")
            .bind(format!("workflow-{event}-%"))
            .fetch_one(&f.admin)
            .await
            .unwrap();
    assert_eq!(queued, 20);
    assert_eq!(f.logs(workflows[1], event).await, [("success".to_string(), None)]);
    let last = f.logs(workflows[2], event).await;
    assert_eq!(last[0].0, "partial");
    assert!(
        last[0]
            .1
            .as_deref()
            .unwrap()
            .starts_with("action 1 (send_email): not sent: one event may send at most 20 emails")
    );
    f.done().await;
}

#[tokio::test]
async fn a_client_who_asked_not_to_be_emailed_is_not_emailed_by_a_workflow() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    let client_to = format!("client-{}@example.test", f.tag);
    let staff_to = format!("staff-{}@example.test", f.tag);
    // the organisation's client asked for text messages; another organisation's client at the staff address asked
    // the same, which does not hold back this organisation's mail
    for (tenant, email) in [(f.tenant, &client_to), (f.other, &staff_to)] {
        sqlx::query(
            "insert into public.clients (tenant_id, name, email, contact_channel_preference) values ($1, 'Pat Client', $2, 'sms')",
        )
        .bind(tenant)
        .bind(email)
        .execute(&f.admin)
        .await
        .unwrap();
    }
    let (wf, _) = f
        .workflow(
            "Mail the client",
            "deal_created",
            Some(f.author),
            // the client's address as typed, in another case
            &[("send_email", json!({ "to": client_to.to_uppercase() })), ("send_email", json!({ "to": staff_to }))],
        )
        .await;
    let event = f.event("deal_created", json!({ "id": Uuid::new_v4() }), None).await;
    assert_eq!(f.run(QUICK).await.done, 1);
    let queued: Vec<String> =
        sqlx::query_scalar("select message->>'to' from pgmq.q_transactional_emails where message->>'message_id' like $1")
            .bind(format!("workflow-{event}-%"))
            .fetch_all(&f.admin)
            .await
            .unwrap();
    assert_eq!(queued, vec![staff_to.clone()]);
    let logs = f.logs(wf, event).await;
    assert_eq!(logs[0].0, "partial", "{logs:?}");
    assert!(
        logs[0].1.as_deref().unwrap().starts_with(
            "action 1 (send_email): not sent: the recipient is a client who asked to be contacted by text message, not by email"
        ),
        "{logs:?}"
    );
    // not tried again: the event is finished
    assert_eq!(f.outbox(event).await.0, "done");
    f.done().await;
}

#[tokio::test]
async fn a_workflow_is_signed_only_with_an_active_endpoint_and_an_author_who_manages_endpoints() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    f.site.answer("/active", 200, "");
    f.site.answer("/off", 200, "");
    for (path, active) in [("/active", true), ("/off", false)] {
        sqlx::query(
            "insert into public.webhook_endpoints (tenant_id, url, secret, is_active) values ($1, $2, 'whsec_jobs', $3)",
        )
        .bind(f.tenant)
        .bind(f.url(path))
        .bind(active)
        .execute(&f.admin)
        .await
        .unwrap();
    }
    // an administrator's workflow to both addresses, and a manager's to the active one
    f.workflow(
        "Admin's",
        "order_created",
        Some(f.admin_author),
        &[
            ("call_webhook", json!({ "url": f.url("/active") })),
            ("call_webhook", json!({ "url": f.url("/off") })),
        ],
    )
    .await;
    f.workflow(
        "Manager's",
        "order_created",
        Some(f.author),
        &[("call_webhook", json!({ "url": f.url("/active") }))],
    )
    .await;
    f.event("order_created", json!({ "id": Uuid::new_v4() }), None).await;
    assert_eq!(f.run(QUICK).await.done, 1);
    let signed: Vec<(String, bool, String)> = f
        .site
        .requests()
        .into_iter()
        .map(|(_, path, headers, body)| {
            let workflow = serde_json::from_slice::<Value>(&body).unwrap()["workflow"]
                .as_str()
                .unwrap()
                .to_string();
            let ok = headers
                .get("x-signature")
                .is_some_and(|h| verify("whsec_jobs", h.to_str().unwrap(), &body));
            (path, ok, workflow)
        })
        .collect();
    assert_eq!(
        signed,
        [
            ("/active".to_string(), true, "Admin's".to_string()),
            ("/off".to_string(), false, "Admin's".to_string()),
            ("/active".to_string(), false, "Manager's".to_string()),
        ]
    );
    f.done().await;
}

#[tokio::test]
async fn a_database_failure_in_one_action_does_not_stop_the_others() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    // a task with this title cannot be written
    let refused = format!("jobs-refuse-{}", f.tag);
    let function = format!("jobs_refuse_{}", f.tag);
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "create function public.{function}() returns trigger language plpgsql as $f$ begin \
           if new.title = 'Follow up: {refused}' then raise exception 'refused for the test'; end if; return new; end $f$"
    )))
    .execute(&f.admin)
    .await
    .unwrap();
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "create trigger {function} before insert on public.tasks for each row execute function public.{function}()"
    )))
    .execute(&f.admin)
    .await
    .unwrap();
    let (first, first_actions) = f
        .workflow(
            "Task then notice",
            "deal_stage_changed",
            Some(f.author),
            &[("create_task", json!({})), ("send_notification", json!({}))],
        )
        .await;
    let (second, _) = f
        .workflow(
            "Notice",
            "deal_stage_changed",
            Some(f.author),
            &[("send_notification", json!({}))],
        )
        .await;
    let event = f
        .event(
            "deal_stage_changed",
            json!({ "id": Uuid::new_v4(), "title": refused }),
            None,
        )
        .await;
    let ran = f.run(QUICK).await;
    for sql in [
        format!("drop trigger {function} on public.tasks"),
        format!("drop function public.{function}()"),
    ] {
        sqlx::query(sqlx::AssertSqlSafe(sql)).execute(&f.admin).await.unwrap();
    }
    assert_eq!(ran.retrying, 1, "{ran:?}");
    let (status, _, error, results) = f.outbox(event).await;
    assert_eq!(status, "pending");
    assert_eq!(
        error.as_deref(),
        Some("\"Task then notice\" action 1 (create_task): the database failed while it ran")
    );
    // the failed task is not recorded; the notice after it, and the second workflow, ran
    assert!(results.get(first_actions[0].to_string()).is_none());
    assert_eq!(results[first_actions[1].to_string()], json!({ "ok": true }));
    assert_eq!(f.notifications(f.author).await.len(), 2);
    assert!(f.logs(first, event).await.is_empty());
    assert_eq!(f.logs(second, event).await, [("success".to_string(), None)]);
    // tried again, only the task is done
    f.due(event).await;
    assert_eq!(f.run(QUICK).await.done, 1);
    assert_eq!(f.notifications(f.author).await.len(), 2);
    assert_eq!(f.logs(first, event).await, [("success".to_string(), None)]);
    f.done().await;
}

#[tokio::test]
async fn a_run_takes_batch_after_batch_while_its_time_lasts() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    f.workflow(
        "Count",
        "task_completed",
        Some(f.author),
        &[("send_notification", json!({}))],
    )
    .await;
    // far more than one batch, and more than one batch's share of one organisation
    for _ in 0..30 {
        f.event("task_completed", json!({ "id": Uuid::new_v4() }), None).await;
    }
    let ran = f.run(QUICK).await;
    assert_eq!((ran.done, ran.released), (30, 0), "{ran:?}");
    assert_eq!(f.notifications(f.author).await.len(), 30);
    f.done().await;
}

#[tokio::test]
async fn one_organisations_slow_events_do_not_hold_up_another() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    // the first organisation's receiver takes longer than an event may
    f.site.answer("/tarpit", 200, "");
    f.site
        .slow
        .lock()
        .unwrap()
        .insert("/tarpit".into(), Duration::from_secs(4));
    f.workflow(
        "Tarpit",
        "order_created",
        Some(f.author),
        &[("call_webhook", json!({ "url": f.url("/tarpit") }))],
    )
    .await;
    let mut slow = Vec::new();
    for _ in 0..5 {
        slow.push(f.event("order_created", json!({ "id": Uuid::new_v4() }), None).await);
    }
    // the second organisation's event is queued after all of them
    let other_author = f.person(Some(f.other), &["manager"]).await.id;
    f.workflow_in(
        f.other,
        "Quick",
        "order_created",
        Some(other_author),
        &[("send_notification", json!({}))],
    )
    .await;
    let quick = f
        .event_in(f.other, "order_created", json!({ "id": Uuid::new_v4() }), None)
        .await;
    let limits = Limits {
        event: Duration::from_secs(2),
        webhook: Duration::from_secs(10),
        run: Duration::from_secs(60),
        tenant: Duration::from_secs(1),
    };
    let started = std::time::Instant::now();
    let ran = f.run(limits).await;
    // the first organisation had its second's worth: one event ran out of time, the other four were put back
    // without being tried; the second organisation's ran meanwhile
    assert_eq!((ran.done, ran.retrying, ran.released), (1, 1, 4), "{ran:?}");
    assert!(started.elapsed() < Duration::from_secs(10), "{:?}", started.elapsed());
    assert_eq!(f.outbox(quick).await.0, "done");
    let mut attempts = Vec::new();
    for event in &slow {
        let (status, tries, _, _) = f.outbox(*event).await;
        attempts.push((status, tries));
    }
    attempts.sort();
    assert_eq!(
        attempts,
        [
            ("pending".to_string(), 0),
            ("pending".to_string(), 0),
            ("pending".to_string(), 0),
            ("pending".to_string(), 0),
            ("pending".to_string(), 1),
        ]
    );
    f.site.slow.lock().unwrap().clear();
    f.done().await;
}

#[tokio::test]
async fn a_chain_of_workflow_made_tasks_runs_in_one_run_and_stops_at_its_depth() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    f.workflow(
        "Task begets task",
        "task_created",
        Some(f.author),
        &[("create_task", json!({}))],
    )
    .await;
    let first = f
        .event("task_created", json!({ "id": Uuid::new_v4(), "title": "Start" }), None)
        .await;
    let ran = f.run(QUICK).await;
    // each task the workflow makes queues an event one level deeper, claimed by the same run's next batch, until
    // the schema stops queueing them
    let events: Vec<(i32, String)> = sqlx::query_as(
        "select depth, status from public.workflow_event_outbox where tenant_id = $1 order by depth",
    )
    .bind(f.tenant)
    .fetch_all(&f.admin)
    .await
    .unwrap();
    assert_eq!(
        events,
        [(0, "done".to_string()), (1, "done".to_string()), (2, "done".to_string())],
        "{ran:?}"
    );
    assert_eq!(ran.done, 3);
    assert_eq!(f.outbox(first).await.0, "done");
    let tasks: i64 = sqlx::query_scalar("select count(*) from public.tasks where tenant_id = $1")
        .bind(f.tenant)
        .fetch_one(&f.admin)
        .await
        .unwrap();
    assert_eq!(tasks, 3);
    f.done().await;
}

#[tokio::test]
async fn only_the_first_twenty_five_active_workflows_of_a_trigger_run_and_the_rest_say_so() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    let mut made = Vec::new();
    for n in 0..26 {
        let (id, _) = f
            .workflow(
                &format!("Jobs cap {n:02}"),
                "deal_created",
                Some(f.author),
                &[("send_notification", json!({}))],
            )
            .await;
        // created_at orders them; one statement's now() would tie
        sqlx::query("update public.workflows set created_at = now() - make_interval(mins => 100 - $2) where id = $1")
            .bind(id)
            .bind(n)
            .execute(&f.admin)
            .await
            .unwrap();
        made.push(id);
    }
    let event = f.event("deal_created", json!({ "id": Uuid::new_v4() }), None).await;
    let ran = f.run(QUICK).await;
    assert_eq!(ran.done, 1, "{ran:?}");
    assert_eq!(f.notifications(f.author).await.len(), 25);
    for workflow in &made[..25] {
        assert_eq!(f.logs(*workflow, event).await, [("success".to_string(), None)]);
    }
    let last = f.logs(made[25], event).await;
    assert_eq!(last.len(), 1, "{last:?}");
    assert_eq!(last[0].0, "error");
    assert!(
        last[0]
            .1
            .as_deref()
            .unwrap()
            .starts_with("not run: only the first 25 active workflows")
    );
    f.done().await;
}

#[tokio::test]
async fn a_run_starts_at_most_five_hundred_events() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    // no workflow listens for them, so each is quickly skipped
    for tenant in [f.tenant, f.other] {
        sqlx::query(
            "insert into public.workflow_event_outbox (tenant_id, trigger_type, record) \
             select $1, 'employee_added'::workflow_trigger, jsonb_build_object('id', gen_random_uuid()) \
               from generate_series(1, 255)",
        )
        .bind(tenant)
        .execute(&f.admin)
        .await
        .unwrap();
    }
    let ran = f.run(QUICK).await;
    assert_eq!((ran.skipped, ran.released), (500, 0), "{ran:?}");
    let pending: i64 = sqlx::query_scalar(
        "select count(*) from public.workflow_event_outbox where tenant_id = any($1) and status = 'pending'",
    )
    .bind([f.tenant, f.other])
    .fetch_one(&f.admin)
    .await
    .unwrap();
    assert_eq!(pending, 10);
    f.done().await;
}

#[tokio::test]
async fn a_slow_organisation_holds_one_place_for_its_time_and_no_longer() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    f.site.answer("/tarpit", 200, "");
    f.site
        .slow
        .lock()
        .unwrap()
        .insert("/tarpit".into(), Duration::from_secs(3));
    f.workflow(
        "Tarpit",
        "order_created",
        Some(f.author),
        &[("call_webhook", json!({ "url": f.url("/tarpit") }))],
    )
    .await;
    let mut slow = Vec::new();
    for _ in 0..6 {
        slow.push(f.event("order_created", json!({ "id": Uuid::new_v4() }), None).await);
    }
    // the second organisation has more than one claim's share of events, all queued after the first's
    let other_author = f.person(Some(f.other), &["manager"]).await.id;
    f.workflow_in(
        f.other,
        "Quick",
        "order_created",
        Some(other_author),
        &[("send_notification", json!({}))],
    )
    .await;
    for _ in 0..12 {
        f.event_in(f.other, "order_created", json!({ "id": Uuid::new_v4() }), None)
            .await;
    }
    let limits = Limits {
        event: Duration::from_secs(5),
        webhook: Duration::from_secs(10),
        run: Duration::from_secs(60),
        tenant: Duration::from_secs(4),
    };
    let began: chrono::DateTime<chrono::Utc> = sqlx::query_scalar("select now()").fetch_one(&f.admin).await.unwrap();
    let started = std::time::Instant::now();
    let ran = f.run(limits).await;
    let took = started.elapsed();
    // the first organisation: its first event had its whole time and finished (3 s); the second had only the
    // second left of the organisation's 4, was cut short and put back without counting as a try, and so were
    // the rest of its claim
    assert_eq!((ran.done, ran.retrying, ran.released), (13, 0, 4), "{ran:?}");
    assert!(took < Duration::from_secs(6), "{took:?}");
    let mut attempts = Vec::new();
    for event in &slow {
        let (status, tries, _, _) = f.outbox(*event).await;
        attempts.push((status, tries));
    }
    attempts.sort();
    assert_eq!(attempts[0], ("done".to_string(), 1));
    assert!(attempts[1..].iter().all(|a| *a == ("pending".to_string(), 0)), "{attempts:?}");
    // the second organisation's twelve did not wait for the first's to finish
    assert_eq!(f.notifications(other_author).await.len(), 12);
    let last: f64 = sqlx::query_scalar(
        "select extract(epoch from max(created_at) - $2)::float8 from public.notifications where user_id = $1",
    )
    .bind(other_author)
    .bind(began)
    .fetch_one(&f.admin)
    .await
    .unwrap();
    assert!(last < 2.5, "the second organisation's last event ran {last} s into the run");
    f.site.slow.lock().unwrap().clear();
    f.done().await;
}

#[tokio::test]
async fn an_organisation_that_may_not_use_workflows_has_its_events_skipped() {
    let _turn = TURN.lock().await;
    let f = flows().await;
    let (wf, _) = f
        .workflow("Follow up", "deal_created", Some(f.author), &[("create_task", json!({}))])
        .await;
    let record = |title: &str| json!({ "id": Uuid::new_v4(), "title": title, "assigned_to": f.member });
    let tasks = || async {
        sqlx::query_scalar::<_, i64>("select count(*) from public.tasks where tenant_id = $1")
            .bind(f.tenant)
            .fetch_one(&f.admin)
            .await
            .unwrap()
    };
    let before = tasks().await;
    let skipped = |why: Option<String>| {
        assert_eq!(
            why.as_deref(),
            Some(
                "module_not_enabled: the organisation's workflows module is switched off, not in its plan, \
                 or its subscription has ended"
            )
        )
    };

    // switched off
    sqlx::query("update public.tenant_modules set is_enabled = false where tenant_id = $1 and module_id = 'workflows'")
        .bind(f.tenant)
        .execute(&f.admin)
        .await
        .unwrap();
    let off = f.event("deal_created", record("Off"), None).await;
    let ran = f.run(QUICK).await;
    assert_eq!((ran.skipped, ran.done, ran.retrying), (1, 0, 0), "{ran:?}");
    let (status, _, why, results) = f.outbox(off).await;
    assert_eq!((status.as_str(), &results), ("skipped", &json!({})));
    skipped(why);

    // switched on again, but the subscription's payment failed and its grace ran out: the read-only window
    sqlx::query("update public.tenant_modules set is_enabled = true where tenant_id = $1 and module_id = 'workflows'")
        .bind(f.tenant)
        .execute(&f.admin)
        .await
        .unwrap();
    sqlx::query(
        "insert into public.subscriptions (tenant_id, name, status, is_platform_billing, stripe_subscription_id, past_due_since) \
         values ($1, 'Platform', 'past_due', true, 'sub_q55_' || $1::text, now() - interval '15 days')",
    )
    .bind(f.tenant)
    .execute(&f.admin)
    .await
    .unwrap();
    let lapsed = f.event("deal_created", record("Lapsed"), None).await;
    let ran = f.run(QUICK).await;
    assert_eq!((ran.skipped, ran.done), (1, 0), "{ran:?}");
    let (status, _, why, _) = f.outbox(lapsed).await;
    assert_eq!(status, "skipped");
    skipped(why);
    // nothing was run or logged for either
    assert_eq!(tasks().await, before);
    assert!(f.logs(wf, off).await.is_empty() && f.logs(wf, lapsed).await.is_empty());

    // paid again: the next event runs
    sqlx::query("delete from public.subscriptions where tenant_id = $1")
        .bind(f.tenant)
        .execute(&f.admin)
        .await
        .unwrap();
    let paid = f.event("deal_created", record("Paid"), None).await;
    let ran = f.run(QUICK).await;
    assert_eq!(ran.done, 1, "{ran:?}");
    assert_eq!(f.outbox(paid).await.0, "done");
    assert_eq!(tasks().await, before + 1);
    f.done().await;
}
