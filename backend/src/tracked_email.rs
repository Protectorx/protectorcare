//! Email whose delivery staff can follow: payslips, statements and worker app invitations.
//!
//! Ported from `supabase/functions/_shared/tracked-email.ts`. Each request writes a `pending` row to
//! `email_send_log` carrying what it is for (`ref_type`, `ref_id`, `tenant_id`, `resend`, ...) and puts the message
//! on the `transactional_emails` queue. The dispatcher (`email_dispatch`) then writes its own rows under the same
//! `message_id` (sent, failed, suppressed, ...), so the newest row of a message is its status, which
//! `public.email_delivery_status()` reads back for the screens.
//!
//! Idempotency: an automatic send uses the base key, so a retry or a double click cannot deliver twice. A
//! deliberate re-send adds a fresh nonce to the key, so the dispatcher's "already sent" guard does not swallow it.
//!
//! Different from the TypeScript, on purpose:
//!
//! - The check for an earlier send, the `pending` row and the queueing are one transaction, under a lock on the
//!   record the email is about. Two requests at the same moment are decided one after the other, so the second
//!   sees the first instead of queueing a copy. Before, both could pass the check.
//! - A re-send moments after another request counts as the same only if it goes to the same address: once an
//!   address has been corrected, Resend sends to the new one at once.
//!
//! If queueing fails, a `pending` row and a `dlq` row under one message id say so, as before (the transaction
//! that would have queued it is rolled back, so they are written afterwards), and nothing is queued.

use crate::AppState;
use chrono::Utc;
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// The idempotency key of one email: the base key, plus a nonce for a deliberate re-send.
pub(crate) fn key(base: &str, resend_nonce: Option<&str>) -> String {
    match resend_nonce {
        Some(nonce) => format!("{base}:resend:{nonce}"),
        None => base.to_string(),
    }
}

/// What has already happened to an email.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Prior {
    /// Sent; the message id.
    Sent(Option<String>),
    /// Still on its way (queued, or failed and to be tried again); the message id.
    InFlight(Option<String>),
    /// Nothing sent and nothing on its way (never asked, or it ended in the dead-letter queue, suppressed, ...).
    Nothing,
}

/// From the log rows of a set of messages: sent wins; otherwise a message whose newest row says it will still be
/// tried is in flight, unless that row is over a day old (the dispatcher gives a message up within hours, so one
/// still "waiting" after a day was never picked up: an old enqueue that failed half-way). On a timestamp tie the
/// row that is not `pending` is the later state.
const OUTCOME: &str = "
    , latest as (select distinct on (message_id) message_id, status, created_at from logged
                  order by message_id, created_at desc, (status = 'pending'))
    select exists (select 1 from logged where status = 'sent'),
           (select message_id from logged where status = 'sent' limit 1),
           (select message_id from latest where status in ('pending', 'failed', 'rate_limited')
                                            and created_at > now() - interval '1 day' limit 1)";

fn prior_from((sent, sent_id, in_flight): (bool, Option<String>, Option<String>)) -> Prior {
    if sent {
        Prior::Sent(sent_id)
    } else if let Some(id) = in_flight {
        Prior::InFlight(Some(id))
    } else {
        Prior::Nothing
    }
}

/// Has an email with this key already been sent, or is one still on its way?
pub(crate) async fn prior_by_key(
    tx: &mut Transaction<'_, Postgres>,
    idempotency_key: &str,
) -> Result<Prior, sqlx::Error> {
    let sql = format!(
        "with ids as (select distinct message_id from public.email_send_log \
                       where idempotency_key = $1 and message_id is not null limit 50), \
              logged as (select l.message_id, l.status, l.created_at from public.email_send_log l \
                          where l.message_id in (select message_id from ids)) {OUTCOME}"
    );
    let row = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(idempotency_key)
        .fetch_one(&mut **tx)
        .await?;
    Ok(prior_from(row))
}

/// A re-send moments after another request for the same record (a double click, two tabs) is not a new decision
/// to email again: within `window_seconds` of an earlier request that is still on its way or sent, that request
/// is reported instead. Older requests, and ones that ended in failure, never stand in the way.
pub(crate) async fn recent_request(
    tx: &mut Transaction<'_, Postgres>,
    ref_type: &str,
    ref_id: Uuid,
    tenant_id: Uuid,
    recipient: &str,
    window_seconds: i64,
) -> Result<Prior, sqlx::Error> {
    let sql = format!(
        "with ids as (select distinct message_id from public.email_send_log \
                       where status = 'pending' and metadata ->> 'ref_type' = $1 and metadata ->> 'ref_id' = $2 \
                         and metadata ->> 'tenant_id' = $3 and created_at >= now() - make_interval(secs => $4) \
                         and lower(recipient_email) = lower($5) and message_id is not null limit 20), \
              logged as (select l.message_id, l.status, l.created_at from public.email_send_log l \
                          where l.message_id in (select message_id from ids)) {OUTCOME}"
    );
    let row = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(ref_type)
        .bind(ref_id.to_string())
        .bind(tenant_id.to_string())
        .bind(window_seconds as f64)
        .bind(recipient)
        .fetch_one(&mut **tx)
        .await?;
    Ok(prior_from(row))
}

/// Wait for the lock that decides requests about one email (or one record) one at a time, until the end of the
/// transaction.
pub(crate) async fn lock(tx: &mut Transaction<'_, Postgres>, what: &str) -> Result<(), sqlx::Error> {
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('tracked-email:' || $1, 0))")
        .bind(what)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub(crate) struct TrackedEmail {
    pub to: String,
    pub from: String,
    pub sender_domain: String,
    pub subject: String,
    pub html: String,
    pub text: String,
    pub label: String,
    pub idempotency_key: String,
    pub ref_type: &'static str,
    pub ref_id: Uuid,
    /// The organisation the email is about; `Uuid::nil()` for platform mail about no organisation (a compliance
    /// buyer's access code), which is then not recorded.
    pub tenant_id: Uuid,
    pub resend: bool,
    /// Who asked for it; `Uuid::nil()` for an anonymous request, which is then not recorded.
    pub requested_by: Uuid,
    pub extra: Map<String, Value>,
}

impl TrackedEmail {
    fn metadata(&self) -> Value {
        let mut m = Map::new();
        m.insert("ref_type".into(), json!(self.ref_type));
        m.insert("ref_id".into(), json!(self.ref_id));
        if !self.tenant_id.is_nil() {
            m.insert("tenant_id".into(), json!(self.tenant_id));
        }
        m.insert("resend".into(), json!(self.resend));
        if !self.requested_by.is_nil() {
            m.insert("requested_by".into(), json!(self.requested_by));
        }
        for (k, v) in &self.extra {
            m.insert(k.clone(), v.clone());
        }
        Value::Object(m)
    }
}

/// Who a message is sent as.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Sender {
    /// One-to-one mail from an organisation: from its verified domain when it has one, otherwise from the
    /// platform's address (the dispatcher decides).
    Organisation,
    /// The platform's own mail (an invitation to the platform), always from the platform's address. The
    /// organisation is still recorded with the request, for following it.
    Platform,
}

/// Record the request and queue the message, in the caller's transaction, as the organisation's mail. Returns the
/// message id.
pub(crate) async fn enqueue(tx: &mut Transaction<'_, Postgres>, e: &TrackedEmail) -> Result<String, sqlx::Error> {
    enqueue_from(tx, e, Sender::Organisation).await
}

/// `enqueue`, saying who the message is sent as.
pub(crate) async fn enqueue_from(
    tx: &mut Transaction<'_, Postgres>,
    e: &TrackedEmail,
    sender: Sender,
) -> Result<String, sqlx::Error> {
    let message_id = Uuid::new_v4().to_string();
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key, metadata) \
         values ($1, $2, $3, 'pending', $4, $5)",
    )
    .bind(&message_id)
    .bind(&e.label)
    .bind(&e.to)
    .bind(&e.idempotency_key)
    .bind(e.metadata())
    .execute(&mut **tx)
    .await?;
    let mut payload = json!({
        "message_id": message_id,
        "to": e.to,
        "from": e.from,
        "sender_domain": e.sender_domain,
        "subject": e.subject,
        "html": e.html,
        "text": e.text,
        "purpose": "transactional",
        "label": e.label,
        "idempotency_key": e.idempotency_key,
        "queued_at": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    });
    match sender {
        Sender::Organisation => {
            payload["tenant_id"] = json!(e.tenant_id);
            payload["email_category"] = json!("transactional");
        }
        // no organisation in the message, so the dispatcher sends it from the platform's address
        Sender::Platform => payload["email_category"] = json!("platform"),
    }
    sqlx::query("select public.enqueue_email('transactional_emails', $1)")
        .bind(payload)
        .execute(&mut **tx)
        .await?;
    Ok(message_id)
}

/// After a failed attempt to queue (its transaction rolled back): a `dlq` row, so the request's status says it
/// was not queued. Nothing will retry it.
pub(crate) async fn record_not_queued(state: &AppState, e: &TrackedEmail, error: &str) {
    let message_id = Uuid::new_v4().to_string();
    let detail: String = format!("could not enqueue: {error}").chars().take(1000).collect();
    let recorded = async {
        let mut tx = state.pool.begin().await?;
        sqlx::query(
            "select set_config('role', 'service_role', true), set_config('statement_timeout', '15s', true), \
                    set_config('lock_timeout', '5s', true)",
        )
        .execute(&mut *tx)
        .await?;
        // the request and its end, under one message id: the status the screens read is the newest row of the
        // newest request, so the failure shows (the dlq row is the later state on a timestamp tie)
        sqlx::query(
            "insert into public.email_send_log (message_id, template_name, recipient_email, status, error_message, idempotency_key, metadata) \
             values ($1, $2, $3, 'pending', null, $5, $6), ($1, $2, $3, 'dlq', $4, $5, $6)",
        )
        .bind(&message_id)
        .bind(&e.label)
        .bind(&e.to)
        .bind(&detail)
        .bind(&e.idempotency_key)
        .bind(e.metadata())
        .execute(&mut *tx)
        .await?;
        tx.commit().await
    };
    if let Err(e) = recorded.await {
        tracing::error!(error = %e, "tracked email: a failure to queue was not recorded");
    }
}
