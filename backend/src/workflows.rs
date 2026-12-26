//! Tenant workflows: the events the schema queues in `workflow_event_outbox` (a task, invoice, deal, order or
//! employee written, an invoice falling overdue), run against each organisation's active workflows for that
//! trigger. The `dispatch-workflow-events` job, every two minutes. Ported from the dispatcher path of
//! `supabase/functions/execute-workflow`; it has no HTTP address (the browser's path had no caller left, and it
//! trusted whatever record the caller sent).
//!
//! A run: the schema's own bookkeeping first (`dispatch_workflow_events()`, which since migration
//! `20261224000700` no longer posts anything: it settles events the old dispatcher left behind, queues
//! `invoice_overdue` for unpaid invoices past due, and removes finished events after 30 days); then batches of due
//! events are claimed (`for update skip locked`; at most 20 a batch, 5 of any one organisation, taken in turn
//! across organisations rather than oldest first) while the run's 90 seconds last, up to 500 events. Four
//! organisations' events run side by side, each organisation's in order, as a work queue: a place freed goes
//! straight to the next organisation's claimed events, and more are claimed as soon as none are waiting (never
//! of an organisation whose events are running or waiting). Each organisation may use at most 30 seconds of a
//! run: its first event of the run has an event's whole time, each one after it only what is left of the
//! organisation's, and none goes on past the run's 90 seconds; an event cut short by either is put back, not
//! counted as a try, and the organisation is not claimed from again in that run. So a slow organisation holds
//! one place for at most 30 seconds; only with four or more of them at once do the others wait (for those
//! seconds).
//! Each event is settled through `_workflow_outbox_settle` (a failure waits 5, 10, 15 ... minutes; the fifth gives
//! up and tells the workflows' authors).
//!
//! **Only what `save_workflow` would have saved runs.** The tables can be written around `save_workflow` (by a
//! manager through the data API; migration `20261224000800` closes them to everyone else), so the engine checks
//! again, at each event: a workflow runs only while its author is a member of the organisation holding the
//! manager, company_admin or platform_admin role (otherwise it is logged as not run, with why); at most 25
//! active workflows a trigger are run, the oldest first (`save_workflow` sets no such limit, so each one past
//! them is logged as not run, with why), and the first 10 actions of each are read; of an action's settings only `url` (at most
//! 2,048 characters) and `to` (at most 320) are read, and of a workflow's name its first 200 characters; and at
//! most 20 emails are queued for one event.
//!
//! **Each action is done once.** Every action that has its outcome is recorded on the event
//! (`action_results`), in the same transaction as the action's own writes where it has any, so an event tried
//! again after a failure, a crash or a time-out runs only the actions not yet done. A webhook is recorded once the
//! receiver has answered: a crash between its answer and the record sends it again (`X-Delivery-Id` is the same
//! each time, so a receiver can drop the repeat). An action that cannot succeed (no recipient, an address that is
//! not allowed) is recorded as failed and not tried again; one that may (a receiver that is down, a database that
//! is busy) is not recorded, and the event is tried again for it.
//!
//! The actions, as before: `send_notification` and `create_task` go to the record's assignee, else its creator,
//! else whoever caused the event, else the workflow's author: **the first of them who belongs to the
//! organisation** (the edge function took the first named, whoever's they were); `create_task` through
//! `workflow_create_task` with the event's chain depth; `send_email` queued for the email dispatcher, its
//! `message_id` the event's, the workflow's and the action's place (`workflow-<event>-<workflow>-<n>`), so a
//! retry is never a second email; `call_webhook` POSTed (only POST, whatever the action says) through the same
//! safeguards as customer webhooks (`webhooks::post_public`), within 5 seconds, signed as `deliver-webhooks` signs
//! when the organisation has an active webhook endpoint at that same address with a signing secret and the
//! workflow's author may manage webhook endpoints (company_admin or platform_admin), unsigned otherwise. An event
//! may take at most 30 seconds; one run starts no new event after 90.
//!
//! A database failure in one action is that action's alone: it is tried again with the event, and the event's
//! other actions and workflows still run.

use crate::AppState;
use crate::webhooks::{self, Outbound, TestNetwork};
use futures_util::StreamExt;
use futures_util::stream::FuturesUnordered;
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use uuid::Uuid;

/// Events claimed at a time, and the most of them from one organisation in one claim.
pub const BATCH: i64 = 20;
pub const PER_TENANT: i64 = 5;
/// The most events one run starts.
pub const MAX_PER_RUN: usize = 500;
/// Organisations whose events run at the same time.
const SIDE_BY_SIDE: usize = 4;
/// The actions of a workflow read (what `save_workflow` allows), and the active workflows of a trigger run (a
/// cap of the engine's own: those past it are logged as not run).
pub const MAX_ACTIONS: i64 = 10;
pub const MAX_WORKFLOWS: i64 = 25;
/// Emails one event may queue, over all its workflows.
pub const MAX_EMAILS: usize = 20;
const SENDER_DOMAIN: &str = "notify.prtcas.com.au";
/// The roles `save_workflow` lets build a workflow, and those that may manage webhook endpoints.
const BUILDERS: &[&str] = &["manager", "company_admin", "platform_admin"];
const ENDPOINT_MANAGERS: &[&str] = &["company_admin", "platform_admin"];

/// How long things may take.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// One event, all its workflows and actions.
    pub event: Duration,
    /// One webhook.
    pub webhook: Duration,
    /// No new event is started once a run has gone on this long (the job comes round every two minutes).
    pub run: Duration,
    /// The most of a run one organisation's events may use.
    pub tenant: Duration,
}

impl Limits {
    pub const DEFAULT: Limits = Limits {
        event: Duration::from_secs(30),
        webhook: Duration::from_secs(5),
        run: Duration::from_secs(90),
        tenant: Duration::from_secs(30),
    };
}

impl Default for Limits {
    fn default() -> Self {
        Self::DEFAULT
    }
}

/// What one run did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Ran {
    /// Events whose every workflow has run.
    pub done: usize,
    /// Events to be tried again for actions not yet done.
    pub retrying: usize,
    /// Events given up on (their fifth attempt failed).
    pub failed: usize,
    /// Events no active workflow listens for any more.
    pub skipped: usize,
    /// Events claimed but not started (the run's or the organisation's time was up, or the service stopping), put
    /// back.
    pub released: usize,
    /// Workflows not run for an event because their author may not build workflows (any more).
    pub refused: usize,
    /// `invoice_overdue` events the sweep queued.
    pub overdue_queued: i64,
    /// Finished events over 30 days old removed.
    pub cleaned_up: i64,
}

#[derive(sqlx::FromRow, Debug)]
struct Event {
    id: Uuid,
    created_at: chrono::DateTime<chrono::Utc>,
    tenant_id: Uuid,
    trigger_type: String,
    record: Value,
    actor_user_id: Option<Uuid>,
    depth: i32,
    attempts: i32,
    action_results: Value,
}

#[derive(sqlx::FromRow)]
struct Step {
    workflow_id: Uuid,
    name: String,
    created_by: Option<Uuid>,
    may_build: bool,
    may_sign: bool,
    action_id: Option<Uuid>,
    action_type: Option<String>,
    url: Option<String>,
    to: Option<String>,
}

/// An action as `save_workflow` keeps one: its kind, and its address or recipient.
struct Action {
    id: Uuid,
    kind: String,
    url: String,
    to: String,
}

struct Workflow {
    id: Uuid,
    name: String,
    created_by: Option<Uuid>,
    /// The author is a member of the organisation and may build workflows.
    may_build: bool,
    /// The author may manage the organisation's webhook endpoints, so its secret may sign.
    may_sign: bool,
    actions: Vec<Action>,
}

/// How an event ends this time.
enum End {
    Done,
    Retry(String),
    /// Nothing to run, and why (kept on the event as its last error).
    Skipped(&'static str),
}

/// Why an event of an organisation without the workflows module is skipped.
const MODULE_OFF: &str = "module_not_enabled: the organisation's workflows module is switched off, not in its plan, \
                          or its subscription has ended";

/// A client's contact preference (clients.contact_channel_preference), in words.
fn contact_preference_words(preference: &str) -> &str {
    match preference {
        "sms" => "text message",
        "phone" => "phone",
        "written" => "post",
        other => other,
    }
}

/// How one action went.
enum Did {
    Done,
    /// Will not succeed if tried again: recorded, with why.
    Failed(String),
    /// May succeed if tried again: not recorded.
    Again(String),
}

async fn as_service(state: &AppState) -> Result<Transaction<'_, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '30s', true), \
                set_config('lock_timeout', '10s', true), set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

/// Where a notification for the trigger links to, as before.
fn link_for(trigger: &str) -> Option<&'static str> {
    if trigger.starts_with("deal_") {
        Some("/crm")
    } else if trigger.starts_with("invoice_") {
        Some("/finance")
    } else if trigger.starts_with("task_") {
        Some("/projects")
    } else if trigger.starts_with("order_") {
        Some("/sales")
    } else if trigger == "employee_added" {
        Some("/hr")
    } else {
        None
    }
}

fn words(trigger: &str) -> String {
    trigger.replace('_', " ")
}

fn record_text<'a>(record: &'a Value, field: &str) -> Option<&'a str> {
    record
        .get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
}

fn record_id(record: &Value, field: &str) -> Option<Uuid> {
    record_text(record, field).and_then(|s| Uuid::parse_str(s.trim()).ok())
}

/// The first of these people who belongs to the organisation.
async fn first_member(
    tx: &mut Transaction<'_, Postgres>,
    tenant: Uuid,
    candidates: &[Uuid],
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "select c.id from unnest($2::uuid[]) with ordinality as c (id, n) \
           join public.profiles p on p.id = c.id and p.tenant_id = $1 \
          order by c.n limit 1",
    )
    .bind(tenant)
    .bind(candidates)
    .fetch_optional(&mut **tx)
    .await
}

/// Record an action's outcome on the event, in the transaction that did its work.
async fn record(
    tx: &mut Transaction<'_, Postgres>,
    event: Uuid,
    action: Uuid,
    outcome: &Value,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "update public.workflow_event_outbox set action_results = action_results || jsonb_build_object($2::text, $3::jsonb) \
          where id = $1",
    )
    .bind(event)
    .bind(action.to_string())
    .bind(outcome)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

fn subject_safe(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(200).collect()
}

fn valid_address(to: &str) -> bool {
    let Some((local, domain)) = to.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.contains('@')
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !to.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// One action of one workflow for one event: done, and its outcome recorded with it where it is final.
#[allow(clippy::too_many_arguments)]
async fn act(
    state: &AppState,
    event: &Event,
    workflow: &Workflow,
    place: usize,
    action: &Action,
    tenant_name: &str,
    network: Option<&TestNetwork>,
    limits: Limits,
) -> Result<Did, sqlx::Error> {
    let action_id = &action.id;
    let kind = &action.kind;
    let trigger = event.trigger_type.as_str();
    let record_title = record_text(&event.record, "title");
    let candidates: Vec<Uuid> = [
        record_id(&event.record, "assigned_to"),
        record_id(&event.record, "created_by"),
        event.actor_user_id,
        workflow.created_by,
    ]
    .into_iter()
    .flatten()
    .collect();
    let done = json!({ "ok": true });
    let failed = |why: &str| json!({ "ok": false, "error": why });

    match kind.as_str() {
        "send_notification" => {
            let mut tx = as_service(state).await?;
            let Some(to) = first_member(&mut tx, event.tenant_id, &candidates).await? else {
                let why = "no recipient: neither the record's assignee or creator, nor whoever caused the event, nor \
                           the workflow's author belongs to the organisation";
                record(&mut tx, event.id, *action_id, &failed(why)).await?;
                tx.commit().await?;
                return Ok(Did::Failed(why.into()));
            };
            let message = match record_title {
                Some(title) => format!("Triggered by {}: {title}", words(trigger)),
                None => format!("Triggered by {}", words(trigger)),
            };
            sqlx::query(
                "insert into public.notifications (tenant_id, user_id, title, message, type, link) \
                 values ($1, $2, $3, $4, 'info', $5)",
            )
            .bind(event.tenant_id)
            .bind(to)
            .bind(format!("Workflow: {}", workflow.name))
            .bind(message)
            .bind(link_for(trigger))
            .execute(&mut *tx)
            .await?;
            record(&mut tx, event.id, *action_id, &done).await?;
            tx.commit().await?;
            Ok(Did::Done)
        }
        "create_task" => {
            let mut tx = as_service(state).await?;
            let assignee = first_member(&mut tx, event.tenant_id, &candidates).await?;
            let about = record_title
                .or_else(|| record_text(&event.record, "invoice_number"))
                .map(str::to_string)
                .unwrap_or_else(|| words(trigger));
            // (the schema's function leaves out an assignee or author who is not a member)
            sqlx::query("select public.workflow_create_task($1, $2, $3, $4, $5, $6)")
                .bind(event.tenant_id)
                .bind(format!("Follow up: {about}"))
                .bind(format!("Auto-created by workflow \"{}\"", workflow.name))
                .bind(assignee)
                .bind(event.actor_user_id.or(workflow.created_by))
                .bind(event.depth)
                .execute(&mut *tx)
                .await?;
            record(&mut tx, event.id, *action_id, &done).await?;
            tx.commit().await?;
            Ok(Did::Done)
        }
        "send_email" => {
            let to = action.to.trim();
            let mut tx = as_service(state).await?;
            if !valid_address(to) {
                let why = "the recipient address is not a valid email address";
                record(&mut tx, event.id, *action_id, &failed(why)).await?;
                tx.commit().await?;
                return Ok(Did::Failed(why.into()));
            }
            // A client of the organisation who asked to be contacted another way (by phone or text message) is not
            // emailed by a workflow either, as transactional mail and campaigns already honour (Q25). Recorded, not
            // tried again: the preference is the client's answer, not a fault.
            let (withheld_by,): (Option<String>,) =
                sqlx::query_as("select public.client_contact_withheld($1, 'email', $2)")
                    .bind(event.tenant_id)
                    .bind(to)
                    .fetch_one(&mut *tx)
                    .await?;
            if let Some(preference) = withheld_by {
                let why = format!(
                    "not sent: the recipient is a client who asked to be contacted by {}, not by email",
                    contact_preference_words(&preference)
                );
                record(&mut tx, event.id, *action_id, &failed(&why)).await?;
                tx.commit().await?;
                return Ok(Did::Failed(why));
            }
            let what = match record_title.or_else(|| record_text(&event.record, "invoice_number")) {
                Some(about) => format!("{}: {about}", words(trigger)),
                None => words(trigger),
            };
            let payload = json!({
                // the same for every try of this event, so the dispatcher sends it once
                "message_id": format!("workflow-{}-{}-{place}", event.id, workflow.id),
                "to": to,
                "from": format!("{} <noreply@{SENDER_DOMAIN}>", crate::scheduled::display_name(tenant_name)),
                "sender_domain": SENDER_DOMAIN,
                "subject": subject_safe(&format!("Workflow: {}", workflow.name)),
                "html": format!(
                    "<p>The workflow <strong>{}</strong> ran because of {}.</p>",
                    crate::mail::escape(&workflow.name),
                    crate::mail::escape(&what)
                ),
                "text": format!("The workflow \"{}\" ran because of {what}.", workflow.name),
                "purpose": "transactional",
                "label": "workflow_email",
                "tenant_id": event.tenant_id,
                // automated messages of the organisation's own: held while its sending domain is paused
                "email_category": "crm",
            });
            sqlx::query("select public.enqueue_email('transactional_emails', $1)")
                .bind(&payload)
                .execute(&mut *tx)
                .await?;
            record(&mut tx, event.id, *action_id, &done).await?;
            tx.commit().await?;
            Ok(Did::Done)
        }
        "call_webhook" => {
            let url = action.url.trim().to_string();
            let finish = |outcome: Value, did: Did| async move {
                let mut tx = as_service(state).await?;
                record(&mut tx, event.id, *action_id, &outcome).await?;
                tx.commit().await?;
                Ok::<_, sqlx::Error>(did)
            };
            if url.is_empty() {
                let why = "no URL configured";
                return finish(failed(why), Did::Failed(why.into())).await;
            }
            // signed with the organisation's own secret for that address, when it has an active endpoint there and
            // the author may manage the endpoints (a manager's workflow is not posted as the endpoint's delivery)
            let secret: Option<String> = if !workflow.may_sign {
                None
            } else {
                let mut tx = as_service(state).await?;
                let secret = sqlx::query_scalar(
                    "select secret from public.webhook_endpoints \
                      where tenant_id = $1 and btrim(url) = $2 and coalesce(secret, '') <> '' and is_active \
                      order by created_at, id limit 1",
                )
                .bind(event.tenant_id)
                .bind(&url)
                .fetch_optional(&mut *tx)
                .await?;
                tx.commit().await?;
                secret
            };
            let body = json!({
                "event": trigger,
                "workflow": workflow.name,
                "tenant_id": event.tenant_id,
                "record": event.record,
                "timestamp": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            })
            .to_string();
            let delivery = format!("{}-{}-{place}", event.id, workflow.id);
            let mut headers = vec![("x-webhook-event", trigger.to_string()), ("x-delivery-id", delivery)];
            if let Some(secret) = &secret {
                let nonce = Uuid::new_v4().to_string();
                let at = chrono::Utc::now().timestamp();
                headers.push(("x-signature", webhooks::signature(secret, at, &nonce, &body)));
            }
            match webhooks::post_public(&url, network, headers, body, limits.webhook).await {
                Ok(200..=299) => finish(done, Did::Done).await,
                Ok(status @ 300..=399) => {
                    let why = format!("the receiver answered HTTP {status}, a redirect, which is not followed");
                    finish(failed(&why), Did::Failed(why)).await
                }
                Ok(status @ (408 | 425 | 429 | 500..)) => {
                    Ok(Did::Again(format!("the receiver answered HTTP {status}")))
                }
                Ok(status) => {
                    let why = format!("the receiver answered HTTP {status}");
                    finish(failed(&why), Did::Failed(why)).await
                }
                Err(Outbound::Blocked(why)) => {
                    tracing::warn!(event = %event.id, why, "workflows: a webhook's address was refused");
                    let why = "the address is not allowed: webhooks go only to public https:// addresses";
                    finish(failed(why), Did::Failed(why.into())).await
                }
                Err(Outbound::Unresolved) => Ok(Did::Again("the receiver's host name did not resolve".into())),
                Err(Outbound::Failed(why)) => Ok(Did::Again(format!("the receiver did not answer: {why}"))),
            }
        }
        other => {
            // update_field and assign_user are in the schema's list but were never run; save_workflow no longer
            // takes them
            let why = format!("\"{other}\" is not an action the workflow engine runs");
            let mut tx = as_service(state).await?;
            record(&mut tx, event.id, *action_id, &failed(&why)).await?;
            tx.commit().await?;
            Ok(Did::Failed(why))
        }
    }
}

/// Log a workflow's run for this event, once.
async fn log_run(
    state: &AppState,
    event: &Event,
    workflow: Uuid,
    status: &str,
    error: Option<String>,
) -> Result<(), sqlx::Error> {
    let mut tx = as_service(state).await?;
    sqlx::query(
        "insert into public.workflow_logs (workflow_id, tenant_id, status, error_message, trigger_data) \
         select $1, $2, $3, $4, jsonb_build_object('trigger_type', $5::text, 'record_id', $6::jsonb, \
                                                   'outbox_id', $7::text, 'depth', $8::int) \
          where not exists (select 1 from public.workflow_logs \
                             where workflow_id = $1 and trigger_data->>'outbox_id' = $7::text)",
    )
    .bind(workflow)
    .bind(event.tenant_id)
    .bind(status)
    .bind(error)
    .bind(&event.trigger_type)
    .bind(event.record.get("id").cloned().unwrap_or(Value::Null))
    .bind(event.id.to_string())
    .bind(event.depth)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

/// Run one event's workflows: every action not done before.
async fn run_event(
    state: &AppState,
    event: &Event,
    network: Option<&TestNetwork>,
    limits: Limits,
    refused: &mut usize,
) -> Result<End, sqlx::Error> {
    let (steps, over, logged, tenant_name) = {
        let mut tx = as_service(state).await?;
        // SEC6: the workflows module switched on, in the plan and paid up for the event's organisation, before any
        // workflow is read or run (as execute-workflow asked, for the dispatcher's calls too)
        let active: Option<bool> = sqlx::query_scalar("select public.module_active_for_tenant($1, 'workflows')")
            .bind(event.tenant_id)
            .fetch_one(&mut *tx)
            .await?;
        if active != Some(true) {
            return Ok(End::Skipped(MODULE_OFF));
        }
        // Only what save_workflow keeps is read: so many workflows, their first actions, the address or the
        // recipient of each, and the name cut to save_workflow's length. Whether the author may build workflows
        // (and sign with the endpoints' secret) is asked now, not when the workflow was saved.
        let steps: Vec<Step> = sqlx::query_as(
            "select w.id as workflow_id, left(w.name, 200) as name, w.created_by, \
                    coalesce(p.tenant_id = w.tenant_id and exists (select 1 from public.user_roles r \
                              where r.user_id = w.created_by and r.role::text = any($4)), false) as may_build, \
                    coalesce(p.tenant_id = w.tenant_id and exists (select 1 from public.user_roles r \
                              where r.user_id = w.created_by and r.role::text = any($5)), false) as may_sign, \
                    a.id as action_id, a.action_type::text as action_type, \
                    left(btrim(a.action_config->>'url'), 2048) as url, left(btrim(a.action_config->>'to'), 320) as to \
               from (select id, tenant_id, name, created_by, created_at from public.workflows \
                      where tenant_id = $1 and trigger_type::text = $2 and is_active \
                      order by created_at, id limit $3) w \
               left join public.profiles p on p.id = w.created_by \
               left join lateral (select id, action_type, action_config, action_order from public.workflow_actions \
                                   where workflow_id = w.id order by action_order, id limit $6) a on true \
              order by w.created_at, w.id, a.action_order, a.id",
        )
        .bind(event.tenant_id)
        .bind(&event.trigger_type)
        .bind(MAX_WORKFLOWS)
        .bind(BUILDERS)
        .bind(ENDPOINT_MANAGERS)
        .bind(MAX_ACTIONS)
        .fetch_all(&mut *tx)
        .await?;
        // the active workflows past the cap are not run, and say so
        let over: Vec<Uuid> = sqlx::query_scalar(
            "select id from public.workflows where tenant_id = $1 and trigger_type::text = $2 and is_active \
              order by created_at, id offset $3 limit 100",
        )
        .bind(event.tenant_id)
        .bind(&event.trigger_type)
        .bind(MAX_WORKFLOWS)
        .fetch_all(&mut *tx)
        .await?;
        let logged: Vec<Uuid> = sqlx::query_scalar(
            "select distinct workflow_id from public.workflow_logs \
              where tenant_id = $1 and trigger_data->>'outbox_id' = $2",
        )
        .bind(event.tenant_id)
        .bind(event.id.to_string())
        .fetch_all(&mut *tx)
        .await?;
        let name: Option<String> = sqlx::query_scalar("select name from public.tenants where id = $1")
            .bind(event.tenant_id)
            .fetch_optional(&mut *tx)
            .await?;
        tx.commit().await?;
        (steps, over, logged, name.unwrap_or_else(|| "ProtectorCare".into()))
    };
    for workflow in over {
        if !logged.contains(&workflow) {
            let why = format!(
                "not run: only the first {MAX_WORKFLOWS} active workflows of a trigger are run, and this one was \
                 made after them"
            );
            log_run(state, event, workflow, "error", Some(why)).await?;
        }
    }
    let mut workflows: Vec<Workflow> = Vec::new();
    for step in steps {
        if workflows.last().is_none_or(|w| w.id != step.workflow_id) {
            workflows.push(Workflow {
                id: step.workflow_id,
                name: step.name,
                created_by: step.created_by,
                may_build: step.may_build,
                may_sign: step.may_sign,
                actions: Vec::new(),
            });
        }
        if let (Some(id), Some(kind), Some(workflow)) = (step.action_id, step.action_type, workflows.last_mut()) {
            workflow.actions.push(Action {
                id,
                kind,
                url: step.url.unwrap_or_default(),
                to: step.to.unwrap_or_default(),
            });
        }
    }
    if workflows.is_empty() {
        return Ok(End::Skipped("no active workflow for this trigger any more"));
    }

    // what earlier tries of this event already did
    let mut results: Map<String, Value> = event.action_results.as_object().cloned().unwrap_or_default();
    let mut again: Vec<String> = Vec::new();
    // every email action of the event, counted in the same order each try, so the same ones are over the limit
    let mut emails = 0usize;
    for workflow in workflows.iter() {
        if !workflow.may_build {
            if !logged.contains(&workflow.id) {
                let why = "not run: its author is no longer a manager or administrator of the organisation, who \
                           alone may build workflows";
                log_run(state, event, workflow.id, "error", Some(why.into())).await?;
                *refused += 1;
            }
            continue;
        }
        let mut complete = true;
        for (place, action) in workflow.actions.iter().enumerate() {
            let over_email_limit = action.kind == "send_email" && {
                emails += 1;
                emails > MAX_EMAILS
            };
            if logged.contains(&workflow.id) {
                continue;
            }
            let key = action.id.to_string();
            if results.contains_key(&key) {
                continue;
            }
            let did = if over_email_limit {
                let why = format!("not sent: one event may send at most {MAX_EMAILS} emails");
                let mut tx = as_service(state).await?;
                record(&mut tx, event.id, action.id, &json!({ "ok": false, "error": why })).await?;
                tx.commit().await?;
                Did::Failed(why)
            } else {
                match act(state, event, workflow, place, action, &tenant_name, network, limits).await {
                    Ok(did) => did,
                    // this action's alone: it is tried again with the event, and the others still run
                    Err(e) => {
                        tracing::error!(event = %event.id, workflow = %workflow.id, error = %e, "workflows: an action failed on a database error");
                        Did::Again("the database failed while it ran".into())
                    }
                }
            };
            match did {
                Did::Done => {
                    results.insert(key, json!({ "ok": true }));
                }
                Did::Failed(why) => {
                    results.insert(key, json!({ "ok": false, "error": why }));
                }
                Did::Again(why) => {
                    complete = false;
                    again.push(format!(
                        "\"{}\" action {} ({}): {why}",
                        workflow.name,
                        place + 1,
                        action.kind
                    ));
                }
            }
        }
        if complete && !logged.contains(&workflow.id) {
            let errors: Vec<String> = workflow
                .actions
                .iter()
                .enumerate()
                .filter_map(|(place, Action { id, kind, .. })| {
                    let outcome = results.get(&id.to_string())?;
                    (outcome["ok"] == json!(false)).then(|| {
                        format!(
                            "action {} ({kind}): {}",
                            place + 1,
                            outcome["error"].as_str().unwrap_or("failed")
                        )
                    })
                })
                .collect();
            let (status, error) = if errors.is_empty() {
                ("success", None)
            } else {
                ("partial", Some(errors.join("; ")))
            };
            log_run(state, event, workflow.id, status, error).await?;
        }
    }
    if again.is_empty() {
        Ok(End::Done)
    } else {
        Ok(End::Retry(again.join("; ")))
    }
}

/// Settle an event as `_workflow_outbox_settle` does. On the last try, the workflows that did not finish are
/// logged as failed. Returns whether the event was given up on.
async fn settle(state: &AppState, event: &Event, end: &End) -> Result<bool, sqlx::Error> {
    let mut tx = as_service(state).await?;
    let mut gave_up = false;
    match end {
        End::Done => {
            sqlx::query("select public._workflow_outbox_settle($1, true, null)")
                .bind(event.id)
                .execute(&mut *tx)
                .await?;
        }
        End::Skipped(why) => {
            sqlx::query(
                "update public.workflow_event_outbox set status = 'skipped', completed_at = now(), last_error = $2 \
                  where id = $1 and status = 'dispatched'",
            )
            .bind(event.id)
            .bind(*why)
            .execute(&mut *tx)
            .await?;
        }
        End::Retry(why) => {
            if event.attempts >= 5 {
                gave_up = true;
                sqlx::query(
                    "insert into public.workflow_logs (workflow_id, tenant_id, status, error_message, trigger_data) \
                     select w.id, w.tenant_id, 'error', $3, \
                            jsonb_build_object('trigger_type', $4::text, 'record_id', $5::jsonb, \
                                               'outbox_id', $1::text, 'depth', $6::int) \
                       from public.workflows w \
                      where w.tenant_id = $2 and w.trigger_type::text = $4 and w.is_active \
                        and not exists (select 1 from public.workflow_logs l \
                                         where l.workflow_id = w.id and l.trigger_data->>'outbox_id' = $1::text)",
                )
                .bind(event.id.to_string())
                .bind(event.tenant_id)
                .bind(format!("gave up after {} attempts: {why}", event.attempts))
                .bind(&event.trigger_type)
                .bind(event.record.get("id").cloned().unwrap_or(Value::Null))
                .bind(event.depth)
                .execute(&mut *tx)
                .await?;
            }
            sqlx::query("select public._workflow_outbox_settle($1, false, $2)")
                .bind(event.id)
                .bind(why)
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(gave_up)
}

/// The job: the schema's bookkeeping, then batches of due events.
pub async fn run(state: &AppState) -> Result<Ran, String> {
    run_for(state, None, Limits::default()).await
}

/// Claim due events: at most `most` (the caller asks for `BATCH` at most), `PER_TENANT` of any one organisation,
/// the organisations taken in turn (each one's oldest first, then each one's second, and so on), none of those
/// in `spent`.
async fn claim(state: &AppState, only: Option<&[Uuid]>, spent: &[Uuid], most: i64) -> Result<Vec<Event>, sqlx::Error> {
    let mut tx = as_service(state).await?;
    let events = sqlx::query_as(
        "update public.workflow_event_outbox o \
            set status = 'dispatched', attempts = o.attempts + 1, dispatched_at = now(), request_id = null \
          where o.id in ( \
            select id from public.workflow_event_outbox \
             where status = 'pending' \
               and id in (select id from ( \
                            select id, created_at, \
                                   row_number() over (partition by tenant_id order by created_at, id) as nth \
                              from public.workflow_event_outbox \
                             where status = 'pending' and next_attempt_at <= now() \
                               and ($3::uuid[] is null or tenant_id = any($3::uuid[])) \
                               and not (tenant_id = any($4::uuid[])) \
                          ) ranked \
                          where nth <= $2 order by nth, created_at, id limit $1) \
             for update skip locked) \
         returning o.id, o.created_at, o.tenant_id, o.trigger_type::text as trigger_type, o.record, o.actor_user_id, o.depth, \
                   o.attempts, o.action_results",
    )
    .bind(most)
    .bind(PER_TENANT)
    .bind(only)
    .bind(spent)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(events)
}

/// Put claimed events that were not started back, as if never claimed.
async fn release(state: &AppState, events: &[Uuid]) -> Result<u64, sqlx::Error> {
    let mut tx = as_service(state).await?;
    let n = sqlx::query(
        "update public.workflow_event_outbox \
            set status = 'pending', attempts = greatest(attempts - 1, 0), dispatched_at = null \
          where id = any($1) and status = 'dispatched'",
    )
    .bind(events)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(n)
}

/// What a run has done so far, shared by the organisations running side by side.
#[derive(Default)]
struct Tally {
    ran: Ran,
    troubles: Vec<String>,
    /// The time each organisation's events have taken in this run.
    spent: HashMap<Uuid, Duration>,
}

/// Put claimed events that were not started (or were cut short by the organisation's or the run's time) back.
async fn put_back(state: &AppState, events: &[Uuid], tally: &Mutex<Tally>) {
    let released = release(state, events).await;
    let Ok(mut tally) = tally.lock() else { return };
    match released {
        Ok(n) => tally.ran.released += n as usize,
        Err(e) => {
            tracing::error!(error = %e, "workflows: events not started could not be put back");
            tally
                .troubles
                .push("events not started could not be put back; they are tried again later".into());
        }
    }
}

/// One organisation's claimed events, in order, while its time and the run's last. Its first event of a run has
/// an event's whole time; each one after has at most what is left of the organisation's time, and none goes on
/// past the run's end. An event cut short by either is put back, not counted as a try (the actions it finished
/// are recorded, and are not done again).
async fn run_tenant(
    state: &AppState,
    tenant: Uuid,
    events: &[Event],
    started: Instant,
    limits: Limits,
    tally: &Mutex<Tally>,
) {
    let network = state.config.test_network.as_ref();
    let mut used = tally
        .lock()
        .map(|t| t.spent.get(&tenant).copied().unwrap_or_default())
        .unwrap_or_default();
    for (at, event) in events.iter().enumerate() {
        let run_left = limits.run.saturating_sub(started.elapsed());
        if state.is_stopping() || run_left.is_zero() || used >= limits.tenant {
            let rest: Vec<Uuid> = events[at..].iter().map(|e| e.id).collect();
            put_back(state, &rest, tally).await;
            break;
        }
        let allowed = if used.is_zero() {
            limits.event
        } else {
            limits.event.min(limits.tenant - used)
        }
        .min(run_left);
        let began = Instant::now();
        let mut refused = 0usize;
        let end = match tokio::time::timeout(allowed, run_event(state, event, network, limits, &mut refused)).await {
            Ok(Ok(end)) => end,
            Ok(Err(e)) => {
                tracing::error!(event = %event.id, error = %e, "workflows: an event failed on a database error");
                End::Retry("the database failed while the workflows ran".into())
            }
            Err(_) if allowed < limits.event => {
                // the organisation's or the run's time is up, not the event's
                used += began.elapsed();
                if let Ok(mut tally) = tally.lock() {
                    tally.spent.insert(tenant, used);
                    tally.ran.refused += refused;
                }
                let rest: Vec<Uuid> = events[at..].iter().map(|e| e.id).collect();
                put_back(state, &rest, tally).await;
                break;
            }
            Err(_) => End::Retry(format!(
                "did not finish within {} seconds; the actions not yet done are tried again",
                limits.event.as_secs()
            )),
        };
        let settled = settle(state, event, &end).await;
        used += began.elapsed();
        let Ok(mut tally) = tally.lock() else { return };
        tally.spent.insert(tenant, used);
        tally.ran.refused += refused;
        match settled {
            Ok(gave_up) => match end {
                End::Done => tally.ran.done += 1,
                End::Skipped(_) => tally.ran.skipped += 1,
                End::Retry(_) if gave_up => tally.ran.failed += 1,
                End::Retry(_) => tally.ran.retrying += 1,
            },
            Err(e) => {
                tracing::error!(event = %event.id, error = %e, "workflows: an event's outcome could not be recorded");
                tally
                    .troubles
                    .push("an event's outcome could not be recorded; it is tried again later".into());
            }
        }
    }
}

/// As `run`, for the events of only these organisations (when given), with these limits. For tests.
#[doc(hidden)]
pub async fn run_for(state: &AppState, only: Option<&[Uuid]>, limits: Limits) -> Result<Ran, String> {
    let started = Instant::now();
    let tally = Mutex::new(Tally::default());

    let bookkeeping = async {
        let mut tx = as_service(state).await?;
        let summary: Value = sqlx::query_scalar("select public.dispatch_workflow_events()")
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(summary)
    };
    match bookkeeping.await {
        Ok(summary) => {
            if let Ok(mut tally) = tally.lock() {
                tally.ran.overdue_queued = summary["overdue_enqueued"].as_i64().unwrap_or(0);
                tally.ran.cleaned_up = summary["cleaned_up"].as_i64().unwrap_or(0);
            }
        }
        Err(e) => {
            tracing::error!(error = %e, "workflows: the outbox's bookkeeping failed");
            if let Ok(mut tally) = tally.lock() {
                tally.troubles.push("the outbox's bookkeeping could not be done".into());
            }
        }
    }

    // A work queue: as soon as an organisation's events are done and a place is free, the next organisation's
    // claimed events start, and when none are waiting more are claimed (never of an organisation whose events are
    // running or waiting, so each one's run in order, nor of one that has used its time).
    let mut claimed_so_far = 0usize;
    let mut waiting: VecDeque<(Uuid, Vec<Event>)> = VecDeque::new();
    let mut busy: HashSet<Uuid> = HashSet::new();
    let mut running = FuturesUnordered::new();
    // nothing more will be claimed in this run
    let mut no_more = false;
    loop {
        while running.len() < SIDE_BY_SIDE {
            if waiting.is_empty() && !no_more {
                if state.is_stopping() || started.elapsed() > limits.run || claimed_so_far >= MAX_PER_RUN {
                    no_more = true;
                } else {
                    let mut leave_out: Vec<Uuid> = busy.iter().copied().collect();
                    if let Ok(t) = tally.lock() {
                        leave_out.extend(
                            t.spent
                                .iter()
                                .filter(|(_, used)| **used >= limits.tenant)
                                .map(|(tenant, _)| *tenant),
                        );
                    }
                    let most = BATCH.min(i64::try_from(MAX_PER_RUN - claimed_so_far).unwrap_or(BATCH));
                    match claim(state, only, &leave_out, most).await {
                        Ok(events) if events.is_empty() => {
                            // the organisations running may have more once they are done
                            if busy.is_empty() {
                                no_more = true;
                            }
                        }
                        Ok(mut events) => {
                            claimed_so_far += events.len();
                            // each organisation's oldest first; the organisations in the order of their oldest
                            events.sort_by_key(|e| (e.created_at, e.id));
                            for event in events {
                                match waiting.iter_mut().find(|(tenant, _)| *tenant == event.tenant_id) {
                                    Some((_, group)) => group.push(event),
                                    None => {
                                        busy.insert(event.tenant_id);
                                        waiting.push_back((event.tenant_id, vec![event]));
                                    }
                                }
                            }
                        }
                        Err(e) => {
                            tracing::error!(error = %e, "workflows: due events could not be claimed");
                            if let Ok(mut tally) = tally.lock() {
                                tally.troubles.push("due events could not be claimed".into());
                            }
                            no_more = true;
                        }
                    }
                }
            }
            let Some((tenant, group)) = waiting.pop_front() else {
                break;
            };
            let tally = &tally;
            running.push(async move {
                run_tenant(state, tenant, &group, started, limits, tally).await;
                tenant
            });
        }
        match running.next().await {
            Some(tenant) => {
                busy.remove(&tenant);
            }
            None => break,
        }
    }

    drop(running);
    let Tally { ran, troubles, .. } = tally.into_inner().unwrap_or_else(std::sync::PoisonError::into_inner);
    if ran != Ran::default() {
        tracing::info!(
            done = ran.done,
            retrying = ran.retrying,
            failed = ran.failed,
            skipped = ran.skipped,
            released = ran.released,
            refused = ran.refused,
            overdue_queued = ran.overdue_queued,
            cleaned_up = ran.cleaned_up,
            "workflow events"
        );
    }
    if !troubles.is_empty() {
        return Err(troubles.join("; "));
    }
    Ok(ran)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_one_plain_address() {
        for good in ["a@b.co", "first.last+tag@example.com.au"] {
            assert!(valid_address(good), "{good}");
        }
        for bad in [
            "",
            "a",
            "a@b",
            "@b.co",
            "a@.co",
            "a@b.",
            "a@b@c.co",
            "a b@c.co",
            "a@b.co\r\nBcc: x@y.z",
        ] {
            assert!(!valid_address(bad), "{bad:?}");
        }
    }

    #[test]
    fn notifications_link_where_they_did() {
        assert_eq!(link_for("deal_stage_changed"), Some("/crm"));
        assert_eq!(link_for("invoice_overdue"), Some("/finance"));
        assert_eq!(link_for("task_created"), Some("/projects"));
        assert_eq!(link_for("order_created"), Some("/sales"));
        assert_eq!(link_for("employee_added"), Some("/hr"));
        assert_eq!(link_for("something_else"), None);
        assert_eq!(subject_safe("Workflow: a\r\nBcc: x"), "Workflow: aBcc: x");
    }
}
