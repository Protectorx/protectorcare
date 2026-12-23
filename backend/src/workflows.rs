//! Tenant workflows: the events the schema queues in `workflow_event_outbox` (a task, invoice, deal, order or
//! employee written, an invoice falling overdue), run against each organisation's active workflows for that
//! trigger. The `dispatch-workflow-events` job, every two minutes. Ported from the dispatcher path of
//! `supabase/functions/execute-workflow`; it has no HTTP address (the browser's path had no caller left, and it
//! trusted whatever record the caller sent).
//!
//! A run: the schema's own bookkeeping first (`dispatch_workflow_events()`, which since migration
//! `20261217160000` no longer posts anything: it settles events the old dispatcher left behind, queues
//! `invoice_overdue` for unpaid invoices past due, and removes finished events after 30 days); then a bounded
//! batch of due events is claimed (`for update skip locked`; at most 20, 5 of any one organisation), each is run,
//! and each is settled through `_workflow_outbox_settle` (a failure waits 5, 10, 15 ... minutes; the fifth gives
//! up and tells the workflows' authors).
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
//! when the organisation has a webhook endpoint at that same address with a signing secret, unsigned otherwise.
//! An event may take at most 30 seconds; one run starts no new event after 90.

use crate::AppState;
use crate::webhooks::{self, Outbound, TestNetwork};
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use std::time::{Duration, Instant};
use uuid::Uuid;

/// Events claimed in one run, and the most of them from one organisation.
pub const BATCH: i64 = 20;
pub const PER_TENANT: i64 = 5;
/// No new event is started once a run has gone on this long (the job comes round every two minutes).
const RUN_BUDGET: Duration = Duration::from_secs(90);
const SENDER_DOMAIN: &str = "notify.prtcas.com.au";

/// How long things may take.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// One event, all its workflows and actions.
    pub event: Duration,
    /// One webhook.
    pub webhook: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            event: Duration::from_secs(30),
            webhook: Duration::from_secs(5),
        }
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
    /// Events claimed but not started (the run's time was up, or the service stopping), put back.
    pub released: usize,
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
    action_id: Option<Uuid>,
    action_type: Option<String>,
    action_config: Option<Value>,
}

struct Workflow {
    id: Uuid,
    name: String,
    created_by: Option<Uuid>,
    actions: Vec<(Uuid, String, Value)>,
}

/// How an event ends this time.
enum End {
    Done,
    Retry(String),
    Skipped,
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
    action: &(Uuid, String, Value),
    tenant_name: &str,
    network: Option<&TestNetwork>,
    limits: Limits,
) -> Result<Did, sqlx::Error> {
    let (action_id, kind, config) = action;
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
            let to = config.get("to").and_then(Value::as_str).unwrap_or("").trim();
            let mut tx = as_service(state).await?;
            if !valid_address(to) {
                let why = "the recipient address is not a valid email address";
                record(&mut tx, event.id, *action_id, &failed(why)).await?;
                tx.commit().await?;
                return Ok(Did::Failed(why.into()));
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
            let url = config
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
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
            // signed with the organisation's own secret for that address, when it has one
            let secret: Option<String> = {
                let mut tx = as_service(state).await?;
                let secret = sqlx::query_scalar(
                    "select secret from public.webhook_endpoints \
                      where tenant_id = $1 and btrim(url) = $2 and coalesce(secret, '') <> '' \
                      order by is_active desc, created_at, id limit 1",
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
) -> Result<End, sqlx::Error> {
    let (steps, logged, tenant_name) = {
        let mut tx = as_service(state).await?;
        let steps: Vec<Step> = sqlx::query_as(
            "select w.id as workflow_id, w.name, w.created_by, a.id as action_id, a.action_type::text as action_type, \
                    a.action_config \
               from public.workflows w \
               left join public.workflow_actions a on a.workflow_id = w.id \
              where w.tenant_id = $1 and w.trigger_type::text = $2 and w.is_active \
              order by w.created_at, w.id, a.action_order, a.id",
        )
        .bind(event.tenant_id)
        .bind(&event.trigger_type)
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
        (steps, logged, name.unwrap_or_else(|| "ProtectorCare".into()))
    };
    let mut workflows: Vec<Workflow> = Vec::new();
    for step in steps {
        if workflows.last().is_none_or(|w| w.id != step.workflow_id) {
            workflows.push(Workflow {
                id: step.workflow_id,
                name: step.name,
                created_by: step.created_by,
                actions: Vec::new(),
            });
        }
        if let (Some(id), Some(kind), Some(workflow)) = (step.action_id, step.action_type, workflows.last_mut()) {
            workflow
                .actions
                .push((id, kind, step.action_config.unwrap_or_else(|| json!({}))));
        }
    }
    if workflows.is_empty() {
        return Ok(End::Skipped);
    }

    // what earlier tries of this event already did
    let mut results: Map<String, Value> = event.action_results.as_object().cloned().unwrap_or_default();
    let mut again: Vec<String> = Vec::new();
    for workflow in workflows.iter().filter(|w| !logged.contains(&w.id)) {
        let mut complete = true;
        for (place, action) in workflow.actions.iter().enumerate() {
            let key = action.0.to_string();
            if results.contains_key(&key) {
                continue;
            }
            match act(state, event, workflow, place, action, &tenant_name, network, limits).await? {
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
                        action.1
                    ));
                }
            }
        }
        if complete {
            let errors: Vec<String> = workflow
                .actions
                .iter()
                .enumerate()
                .filter_map(|(place, (id, kind, _))| {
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
        End::Skipped => {
            sqlx::query(
                "update public.workflow_event_outbox set status = 'skipped', completed_at = now(), \
                        last_error = 'no active workflow for this trigger any more' \
                  where id = $1 and status = 'dispatched'",
            )
            .bind(event.id)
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

/// The job: the schema's bookkeeping, then a batch of due events.
pub async fn run(state: &AppState) -> Result<Ran, String> {
    run_for(state, None, Limits::default()).await
}

/// As `run`, for the events of only these organisations (when given), with these limits. For tests.
#[doc(hidden)]
pub async fn run_for(state: &AppState, only: Option<&[Uuid]>, limits: Limits) -> Result<Ran, String> {
    let started = Instant::now();
    let mut ran = Ran::default();
    let mut troubles: Vec<String> = Vec::new();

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
            ran.overdue_queued = summary["overdue_enqueued"].as_i64().unwrap_or(0);
            ran.cleaned_up = summary["cleaned_up"].as_i64().unwrap_or(0);
        }
        Err(e) => {
            tracing::error!(error = %e, "workflows: the outbox's bookkeeping failed");
            troubles.push("the outbox's bookkeeping could not be done".into());
        }
    }

    let claimed: Result<Vec<Event>, sqlx::Error> = async {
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
                              ) ranked \
                              where nth <= $2 order by created_at, id limit $1) \
                 for update skip locked) \
             returning o.id, o.created_at, o.tenant_id, o.trigger_type::text as trigger_type, o.record, o.actor_user_id, o.depth, \
                       o.attempts, o.action_results",
        )
        .bind(BATCH)
        .bind(PER_TENANT)
        .bind(only)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(events)
    }
    .await;
    let mut events = match claimed {
        Ok(events) => events,
        Err(e) => {
            tracing::error!(error = %e, "workflows: due events could not be claimed");
            troubles.push("due events could not be claimed".into());
            Vec::new()
        }
    };
    // the oldest first, as they were picked
    events.sort_by_key(|e| (e.created_at, e.id));
    let network = state.config.test_network.as_ref();

    for (at, event) in events.iter().enumerate() {
        if state.is_stopping() || started.elapsed() > RUN_BUDGET {
            // not started: put back for the next run, as if never claimed
            let rest: Vec<Uuid> = events[at..].iter().map(|e| e.id).collect();
            let released = async {
                let mut tx = as_service(state).await?;
                let n = sqlx::query(
                    "update public.workflow_event_outbox \
                        set status = 'pending', attempts = greatest(attempts - 1, 0), dispatched_at = null \
                      where id = any($1) and status = 'dispatched'",
                )
                .bind(&rest)
                .execute(&mut *tx)
                .await?
                .rows_affected();
                tx.commit().await?;
                Ok::<_, sqlx::Error>(n)
            };
            match released.await {
                Ok(n) => ran.released += n as usize,
                Err(e) => {
                    tracing::error!(error = %e, "workflows: events not started could not be put back");
                    troubles.push("events not started could not be put back; they are tried again later".into());
                }
            }
            break;
        }
        let end = match tokio::time::timeout(limits.event, run_event(state, event, network, limits)).await {
            Ok(Ok(end)) => end,
            Ok(Err(e)) => {
                tracing::error!(event = %event.id, error = %e, "workflows: an event failed on a database error");
                End::Retry("the database failed while the workflows ran".into())
            }
            Err(_) => End::Retry(format!(
                "did not finish within {} seconds; the actions not yet done are tried again",
                limits.event.as_secs()
            )),
        };
        match settle(state, event, &end).await {
            Ok(gave_up) => match end {
                End::Done => ran.done += 1,
                End::Skipped => ran.skipped += 1,
                End::Retry(_) if gave_up => ran.failed += 1,
                End::Retry(_) => ran.retrying += 1,
            },
            Err(e) => {
                tracing::error!(event = %event.id, error = %e, "workflows: an event's outcome could not be recorded");
                troubles.push("an event's outcome could not be recorded; it is tried again later".into());
            }
        }
    }
    if ran != Ran::default() {
        tracing::info!(
            done = ran.done,
            retrying = ran.retrying,
            failed = ran.failed,
            skipped = ran.skipped,
            released = ran.released,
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
