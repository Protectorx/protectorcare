//! Scheduled work that used to be an edge function.
//!
//! Many of the schema's scheduled jobs do nothing in the database themselves: they post to an edge function
//! (`net.http_post(... '/functions/v1/<name>' ...)`) which did the work. As each such function is ported it is
//! listed here, and the job runner then calls it in this process, in place of the post, whenever the job is due.
//! The job's claim and its recorded outcome are the runner's, exactly as for any other job.
//!
//! Nothing here can be reached over HTTP. The edge functions had to check that their caller held the service
//! key; these have no caller but the runner.
//!
//! Each function works as the service (`service_role`), as the edge function did. Unlike a job that is SQL, the
//! database cannot be asked to cancel one of these: each watches for the service stopping, and does its work in
//! small transactions so that being cut short leaves nothing half done. What a run that was cut short did not
//! get to, the next run picks up.

use crate::jobs::PortedFunctions;
use crate::provider_register::Refresh;
use crate::{AppState, email_dispatch, mail};
use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde_json::Value;
use sqlx::{Postgres, Transaction};
use std::future::Future;
use std::pin::Pin;
use uuid::Uuid;

/// The address reminder emails name as their sender. (The dispatcher decides the real one: see `email_dispatch`.)
const SENDER_DOMAIN: &str = "notify.prtcas.com.au";
/// The longest one statement of a scheduled function may run.
const STATEMENT_SECONDS: u32 = 300;

pub struct Scheduled {
    state: AppState,
}

impl Scheduled {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }
}

impl PortedFunctions for Scheduled {
    fn has(&self, name: &str) -> bool {
        match name {
            "qualification-expiry-reminders"
            | "compliance-expiry-reminders"
            | "deliver-webhooks"
            | "load-public-holidays"
            | "check-rate-updates"
            | "refresh-provider-register"
            | "execute-workflow" => true,
            // only where there is something to send with: otherwise the job is reported as not run here, not
            // recorded as a success every two minutes
            "process-email-queue" => email_dispatch::configured(&self.state),
            _ => false,
        }
    }

    fn call(&self, name: &str) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> {
        let state = self.state.clone();
        let name = name.to_string();
        Box::pin(async move {
            match name.as_str() {
                // The dispatcher already runs on its own timer; the job is one more pass, which is safe (every
                // message is sent under a lock of its own). The job's record says whether mail is going out.
                "process-email-queue" => match email_dispatch::drain(&state).await {
                    Ok(outcome) => match outcome.stopped {
                        Some(why @ ("ses_refused" | "ses_not_configured")) => {
                            Err(format!("email is not going out: {why}"))
                        }
                        _ => Ok(()),
                    },
                    Err(e) => Err(e.to_string()),
                },
                "qualification-expiry-reminders" => qualification_expiry_reminders(&state).await,
                "deliver-webhooks" => crate::webhooks::deliver_due(&state).await.map(|_| ()),
                "load-public-holidays" => crate::holidays::load(&state).await.map(|_| ()),
                "check-rate-updates" => crate::rate_watch::check(&state).await.map(|_| ()),
                // the `dispatch-workflow-events` job (migration 20261224000700 points it here)
                "execute-workflow" => crate::workflows::run(&state).await.map(|_| ()),
                "refresh-provider-register" => match crate::provider_register::refresh(&state).await {
                    Ok(Refresh::Ran(refreshed)) if refreshed.failures.is_empty() => Ok(()),
                    Ok(Refresh::Ran(refreshed)) => Err(refreshed.failures.join("; ")),
                    // a refresh pressed on the Admin page is running: the register is being brought up to date
                    Ok(Refresh::Busy) => {
                        tracing::info!(
                            "provider register: a refresh was already running, so the job's was not started"
                        );
                        Ok(())
                    }
                    Err(e) => {
                        tracing::error!(error = %e, "provider register: the sources could not be read");
                        Err("the register sources could not be read".into())
                    }
                },
                "compliance-expiry-reminders" => {
                    compliance_expiry_reminders(&state, Utc::now(), None).await.map(|_| ())
                }
                other => Err(format!("{other} is not a function this service runs")),
            }
        })
    }
}

async fn as_service(state: &AppState) -> Result<Transaction<'_, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', $1, true), \
                set_config('jit', 'off', true)",
    )
    .bind(format!("{STATEMENT_SECONDS}s"))
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

/// The whole of this one is in the database: `run_qualification_expiry_reminders()` finds what is due, notifies
/// and queues email, and keeps its own record of what it has sent, in one transaction.
async fn qualification_expiry_reminders(state: &AppState) -> Result<(), String> {
    let run = async {
        let mut tx = as_service(state).await?;
        let (result,): (Option<Value>,) = sqlx::query_as("select public.run_qualification_expiry_reminders()")
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(result)
    };
    let result = run.await.map_err(|e| e.to_string())?;
    let summary = result.unwrap_or_default().to_string();
    tracing::info!(summary, "qualification expiry reminders");
    Ok(())
}

/// What one run of the compliance reminders did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Reminded {
    pub queued: usize,
    /// Reminders this tier of the document has already had.
    pub already: usize,
    /// Documents whose worker has no email address on record.
    pub no_email: usize,
    /// Documents of someone no longer a current worker of that organisation.
    pub not_current: usize,
    pub failed: usize,
}

/// (days before expiry, label): a reminder goes out 90, 60 and 30 days before a document expires and on the day.
const TIERS: [(i64, &str); 4] = [(0, "expired"), (30, "30_days"), (60, "60_days"), (90, "90_days")];
/// A reminder that was missed on its day (the service was down, or a run was cut short) is still sent up to
/// this many days late.
const CATCH_UP_DAYS: i64 = 3;

/// The tier a document with that many days left is in today, if any.
fn tier_for(days_left: i64) -> Option<(i64, &'static str)> {
    TIERS
        .into_iter()
        .find(|(days, _)| (days - CATCH_UP_DAYS..=*days).contains(&days_left))
}

#[derive(sqlx::FromRow)]
struct Expiring {
    id: Uuid,
    tenant_id: Uuid,
    document_type: String,
    document_name: String,
    expiry_date: NaiveDate,
    blocks_shifts: Option<bool>,
    reminder_sent_at: Option<DateTime<Utc>>,
    /// Days from today, in the organisation's own time zone, to the expiry date.
    days_left: i32,
    worker_id: Option<Uuid>,
    worker_name: Option<String>,
    worker_email: Option<String>,
    tenant_name: Option<String>,
}

/// The reminder for one document, as (subject, html, text). Everything that came from a person's typing is
/// escaped in the HTML: a document's name is not markup.
fn reminder(doc: &Expiring) -> (String, String, String) {
    let label = doc.document_type.replace('_', " ");
    let name = doc
        .worker_name
        .as_deref()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or("there");
    let tenant = doc.tenant_name.as_deref().unwrap_or("ProtectorCare");
    // said as it is on the day the email is written, which may be a day or two after the tier's own day
    let (subject, when, when_html) = match doc.days_left {
        0 => (
            format!("Action needed: your {label} expires today"),
            "expires today".to_string(),
            "expires <strong>today</strong>".to_string(),
        ),
        n if n < 0 => (
            format!("Action needed: your {label} has expired"),
            "expired".to_string(),
            "<strong>expired</strong>".to_string(),
        ),
        1 => (
            format!("Reminder: your {label} expires tomorrow"),
            "expires tomorrow".to_string(),
            "expires tomorrow".to_string(),
        ),
        n => (
            format!("Reminder: your {label} expires in {n} days"),
            format!("expires in {n} days"),
            format!("expires in {n} days"),
        ),
    };
    let blocked = match (doc.blocks_shifts == Some(true), doc.days_left < 0) {
        (true, false) => " Once it expires you cannot be rostered onto shifts until it is renewed.",
        (true, true) => " You cannot be rostered onto shifts until it is renewed.",
        _ => "",
    };
    let html = format!(
        "<p>Hi {},</p><p>Your <strong>{}</strong> ({}) {when_html} on {}.{blocked}</p>\
         <p>Please upload a renewed copy in your {} worker portal to stay compliant.</p>",
        mail::escape(name),
        mail::escape(&label),
        mail::escape(&doc.document_name),
        doc.expiry_date,
        mail::escape(tenant),
    );
    let text = format!(
        "Hi {name}, your {label} ({}) {when} on {}.{blocked} Please upload a renewed copy in your {tenant} worker portal.",
        doc.document_name, doc.expiry_date,
    );
    (subject, html, text)
}

/// Whether this tier's reminder for the document has been queued before: the document was marked on or after the
/// day the tier began.
fn already_reminded(doc: &Expiring, tier_days: i64) -> bool {
    doc.reminder_sent_at
        // (a day's allowance for the mark being in UTC and the tier's day in the organisation's time zone)
        .is_some_and(|at| at.date_naive() >= doc.expiry_date - Duration::days(tier_days + 1))
}

/// Queue a reminder to each current worker whose compliance document expires in 90, 60 or 30 days, or today,
/// counted in their organisation's own time zone.
///
/// A document is marked in the same transaction that queues its reminder, and a marked tier is not queued again,
/// so a run can be repeated, or cut short and repeated, without anyone being reminded twice or missed: what one
/// run did not get to, the next does, up to `CATCH_UP_DAYS` late. `only_tenant` keeps a run to one organisation
/// (tests use it).
pub async fn compliance_expiry_reminders(
    state: &AppState,
    now: DateTime<Utc>,
    only_tenant: Option<Uuid>,
) -> Result<Reminded, String> {
    let found = async {
        let mut tx = as_service(state).await?;
        let docs: Vec<Expiring> = sqlx::query_as(
            "select d.id, d.tenant_id, d.document_type, d.document_name, d.expiry_date, d.blocks_shifts, \
                    d.reminder_sent_at, \
                    d.expiry_date - ($1 at time zone t.timezone)::date as days_left, \
                    e.id as worker_id, e.full_name as worker_name, e.email as worker_email, t.name as tenant_name \
               from public.document_compliance d \
               join public.tenants t on t.id = d.tenant_id and t.is_active \
               left join public.employees e on e.id = d.employee_id and e.tenant_id = d.tenant_id \
                    and e.deleted_at is null and coalesce(e.is_active, true) \
              where d.expiry_date between ($1 at time zone 'UTC')::date - 5 and ($1 at time zone 'UTC')::date + 92 \
                and ($2::uuid is null or d.tenant_id = $2) \
              order by d.expiry_date, d.id",
        )
        .bind(now)
        .bind(only_tenant)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(docs)
    };
    // (ordered by expiry date: the most pressing first, should the run be cut short)
    let docs = found.await.map_err(|e| e.to_string())?;
    let mut done = Reminded::default();
    for (at, doc) in docs.iter().enumerate() {
        let Some((tier_days, label)) = tier_for(i64::from(doc.days_left)) else {
            continue;
        };
        if state.is_stopping() {
            return Err(format!(
                "stopped with the service after {} of {} documents; the next run takes up the rest",
                at,
                docs.len()
            ));
        }
        if already_reminded(doc, tier_days) {
            done.already += 1;
            continue;
        }
        if doc.worker_id.is_none() {
            done.not_current += 1;
            continue;
        }
        let Some(to) = doc.worker_email.as_deref().map(str::trim).filter(|e| !e.is_empty()) else {
            done.no_email += 1;
            continue;
        };
        let (subject, html, text) = reminder(doc);
        let tenant = doc.tenant_name.as_deref().unwrap_or("ProtectorCare");
        let payload = serde_json::json!({
            // one per document, tier and expiry date: sent once, however often it is queued
            "message_id": format!("doc-expiry-{}-{label}-{}", doc.id, doc.expiry_date),
            "to": to,
            "from": format!("{} <noreply@{SENDER_DOMAIN}>", display_name(tenant)),
            "sender_domain": SENDER_DOMAIN,
            "subject": subject,
            "html": html,
            "text": text,
            "purpose": "transactional",
            "tenant_id": doc.tenant_id,
        });
        // queued and marked together: one document's failure is that document's, not the run's
        let queued = async {
            let mut tx = as_service(state).await?;
            sqlx::query("select public.enqueue_email('transactional_emails', $1)")
                .bind(&payload)
                .execute(&mut *tx)
                .await?;
            sqlx::query("update public.document_compliance set reminder_sent_at = $2 where id = $1")
                .bind(doc.id)
                .bind(now)
                .execute(&mut *tx)
                .await?;
            tx.commit().await
        };
        match queued.await {
            Ok(()) => done.queued += 1,
            Err(e) => {
                done.failed += 1;
                tracing::error!(document = %doc.id, error = %e, "compliance reminder could not be queued");
            }
        }
    }
    tracing::info!(
        queued = done.queued,
        already = done.already,
        no_email = done.no_email,
        not_current = done.not_current,
        failed = done.failed,
        "compliance expiry reminders"
    );
    // What was queued stays queued; but a run in which any reminder could not be queued is not a success.
    if done.failed > 0 {
        return Err(format!(
            "{} reminders could not be queued ({} were); the next run tries them again",
            done.failed, done.queued
        ));
    }
    Ok(done)
}

/// A name that is safe as the display name of a sender: no characters that could end it or start a new header.
pub(crate) fn display_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control() && !"<>\"\\,;:@".contains(*c))
        .take(60)
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        "ProtectorCare".into()
    } else {
        cleaned.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(name: &str, document_name: &str, blocks: bool, days_left: i32) -> Expiring {
        Expiring {
            id: Uuid::nil(),
            tenant_id: Uuid::nil(),
            document_type: "first_aid_certificate".into(),
            document_name: document_name.into(),
            expiry_date: NaiveDate::from_ymd_opt(2027, 3, 1).unwrap(),
            blocks_shifts: Some(blocks),
            reminder_sent_at: None,
            days_left,
            worker_id: Some(Uuid::nil()),
            worker_name: Some(name.into()),
            worker_email: Some("w@example.test".into()),
            tenant_name: Some("Acme <Care> & Co".into()),
        }
    }

    #[test]
    fn a_reminder_says_what_expires_when_and_what_follows() {
        let (subject, html, text) = reminder(&doc("Sam", "HLTAID011", true, 30));
        assert_eq!(subject, "Reminder: your first aid certificate expires in 30 days");
        assert!(html.contains("<strong>first aid certificate</strong> (HLTAID011) expires in 30 days on 2027-03-01."));
        assert!(html.contains("Once it expires you cannot be rostered"));
        assert!(text.starts_with("Hi Sam, your first aid certificate (HLTAID011) expires in 30 days on 2027-03-01."));
        let (subject, html, text) = reminder(&doc("", "HLTAID011", false, 0));
        assert_eq!(subject, "Action needed: your first aid certificate expires today");
        assert!(html.starts_with("<p>Hi there,</p>") && html.contains("expires <strong>today</strong> on 2027-03-01."));
        assert!(!html.contains("rostered") && text.contains("expires today on"));
        // sent late, it says what is true on the day it is written
        let (subject, _, text) = reminder(&doc("Sam", "HLTAID011", false, 28));
        assert_eq!(subject, "Reminder: your first aid certificate expires in 28 days");
        assert!(text.contains("expires in 28 days on"));
        let (subject, html, text) = reminder(&doc("Sam", "HLTAID011", true, -2));
        assert_eq!(subject, "Action needed: your first aid certificate has expired");
        assert!(html.contains("<strong>expired</strong> on 2027-03-01. You cannot be rostered"));
        assert!(text.contains("expired on 2027-03-01"));
        assert_eq!(
            reminder(&doc("Sam", "x", false, 1)).0,
            "Reminder: your first aid certificate expires tomorrow"
        );
    }

    #[test]
    fn what_people_typed_is_not_markup_in_the_email() {
        let (_, html, text) = reminder(&doc(
            "<img src=x onerror=alert(1)>",
            "\"><script>alert(2)</script>",
            false,
            60,
        ));
        assert!(!html.contains("<img") && !html.contains("<script"));
        assert!(html.contains("&lt;img src=x onerror=alert(1)&gt;") && html.contains("&lt;script&gt;"));
        assert!(html.contains("Acme &lt;Care&gt; &amp; Co worker portal"));
        // the plain text part is plain text: nothing to escape
        assert!(text.contains("<script>alert(2)</script>"));
    }

    #[test]
    fn a_tier_is_its_day_and_the_few_days_after_for_catching_up() {
        assert_eq!(tier_for(90), Some((90, "90_days")));
        assert_eq!(tier_for(87), Some((90, "90_days")));
        assert_eq!(tier_for(60), Some((60, "60_days")));
        assert_eq!(tier_for(30), Some((30, "30_days")));
        assert_eq!(tier_for(27), Some((30, "30_days")));
        assert_eq!(tier_for(0), Some((0, "expired")));
        assert_eq!(tier_for(-3), Some((0, "expired")));
        for none in [91, 86, 61, 56, 31, 26, 1, -4, 365, -400] {
            assert_eq!(tier_for(none), None, "{none}");
        }
    }

    #[test]
    fn a_tier_already_marked_is_not_queued_again_but_the_next_tier_is() {
        let expiry = NaiveDate::from_ymd_opt(2027, 3, 1).unwrap();
        let marked = |days_before: i64| {
            let mut d = doc("Sam", "x", false, 0);
            d.reminder_sent_at = Some(
                (expiry - Duration::days(days_before))
                    .and_hms_opt(20, 0, 0)
                    .unwrap()
                    .and_utc(),
            );
            d
        };
        // marked on the 90-day tier's day, or late within it: that tier is done
        assert!(already_reminded(&marked(90), 90));
        assert!(already_reminded(&marked(88), 90));
        // marked the evening before in UTC, which is already the day in Australia
        assert!(already_reminded(&marked(91), 90));
        // but the 60-day tier, and those after it, are not
        assert!(!already_reminded(&marked(88), 60));
        assert!(!already_reminded(&marked(60 + 2), 60));
        assert!(!already_reminded(&marked(31 + 1), 30));
        assert!(!already_reminded(&marked(27), 0));
        assert!(already_reminded(&marked(0), 0));
        assert!(!already_reminded(&doc("Sam", "x", false, 0), 0), "never marked");
    }

    #[test]
    fn an_organisation_s_name_cannot_rewrite_the_sender() {
        assert_eq!(display_name("Acme Care"), "Acme Care");
        assert_eq!(
            display_name("Evil\" <boss@bank.example>\r\nBcc: x@y"),
            "Evil bossbank.exampleBcc xy"
        );
        assert_eq!(display_name(" \r\n "), "ProtectorCare");
        assert_eq!(display_name(&"a".repeat(200)).len(), 60);
    }
}
