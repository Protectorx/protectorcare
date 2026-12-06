//! Scheduled work that used to be an edge function.
//!
//! Many of the schema's scheduled jobs do nothing in the database themselves: they post to an edge function
//! (`net.http_post(... '/functions/v1/<name>' ...)`) which did the work. As each such function is ported it is
//! listed here, and the job runner then calls it in this process, in place of the post, whenever the job is due.
//! The job's claim, its time limit and its recorded outcome are the runner's, exactly as for any other job.
//!
//! Nothing here can be reached over HTTP. The edge functions had to check that their caller held the service
//! key; these have no caller but the runner.
//!
//! Each function works as the service (`service_role`), as the edge function did.

use crate::jobs::PortedFunctions;
use crate::{AppState, email_dispatch, mail};
use chrono::{Duration, NaiveDate, Utc};
use sqlx::{Postgres, Transaction};
use std::future::Future;
use std::pin::Pin;
use uuid::Uuid;

/// The address reminder emails name as their sender. (The dispatcher decides the real one: see `email_dispatch`.)
const SENDER_DOMAIN: &str = "notify.prtcas.com.au";
/// The functions the runner will call here, by the name the schema posts to.
const PORTED: [&str; 3] = [
    "process-email-queue",
    "qualification-expiry-reminders",
    "compliance-expiry-reminders",
];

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
        PORTED.contains(&name)
    }

    fn call(&self, name: &str) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> {
        let state = self.state.clone();
        let name = name.to_string();
        Box::pin(async move {
            match name.as_str() {
                // The dispatcher already runs on its own timer; the job is one more pass, which is harmless
                // (every message is sent under a lock of its own) and keeps the job's history meaningful.
                "process-email-queue" => email_dispatch::drain(&state)
                    .await
                    .map(|_| ())
                    .map_err(|e| e.to_string()),
                "qualification-expiry-reminders" => qualification_expiry_reminders(&state).await,
                "compliance-expiry-reminders" => compliance_expiry_reminders(&state, Utc::now().date_naive())
                    .await
                    .map(|_| ()),
                other => Err(format!("{other} is not a function this service runs")),
            }
        })
    }
}

async fn as_service(state: &AppState) -> Result<Transaction<'_, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '60s', true), \
                set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

/// The whole of this one is in the database: `run_qualification_expiry_reminders()` finds what is due, notifies
/// and queues email, and keeps its own record of what it has sent, in one transaction.
async fn qualification_expiry_reminders(state: &AppState) -> Result<(), String> {
    let run = async {
        let mut tx = as_service(state).await?;
        sqlx::query("select public.run_qualification_expiry_reminders()")
            .execute(&mut *tx)
            .await?;
        tx.commit().await
    };
    run.await.map_err(|e: sqlx::Error| e.to_string())
}

/// What one run of the compliance reminders did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Reminded {
    pub queued: usize,
    /// Documents whose worker has no email address on record.
    pub no_email: usize,
    pub failed: usize,
}

/// (days before expiry, label, how the email puts it)
const TIERS: [(i64, &str, &str); 4] = [
    (90, "90_days", "in 90 days"),
    (60, "60_days", "in 60 days"),
    (30, "30_days", "in 30 days"),
    (0, "expired", "today"),
];

#[derive(sqlx::FromRow)]
struct Expiring {
    id: Uuid,
    tenant_id: Uuid,
    document_type: String,
    document_name: String,
    expiry_date: NaiveDate,
    blocks_shifts: Option<bool>,
    worker_name: Option<String>,
    worker_email: Option<String>,
    tenant_name: Option<String>,
}

/// The reminder for one document, as (subject, html, text). Everything that came from a person's typing is
/// escaped in the HTML: a document's name is not markup.
fn reminder(doc: &Expiring, how_soon: &str, expires_today: bool) -> (String, String, String) {
    let label = doc.document_type.replace('_', " ");
    let name = doc
        .worker_name
        .as_deref()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or("there");
    let tenant = doc.tenant_name.as_deref().unwrap_or("ProtectorCare");
    let when = if expires_today {
        "expires today".to_string()
    } else {
        format!("expires {how_soon}")
    };
    let subject = if expires_today {
        format!("Action needed: your {label} expires today")
    } else {
        format!("Reminder: your {label} expires {how_soon}")
    };
    let blocked = if doc.blocks_shifts == Some(true) {
        " Once it expires you cannot be rostered onto shifts until it is renewed."
    } else {
        ""
    };
    let when_html = if expires_today {
        "expires <strong>today</strong>".to_string()
    } else {
        format!("expires {how_soon}")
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

/// A name that is safe as the display name of a sender: no characters that could end it or start a new header.
fn display_name(name: &str) -> String {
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

/// Queue a reminder to each worker whose compliance document expires in exactly 90, 60 or 30 days, or today.
/// Each email carries an id made from the document, the tier and the date, so a second run on the same day
/// queues nothing that is sent twice.
pub async fn compliance_expiry_reminders(state: &AppState, today: NaiveDate) -> Result<Reminded, String> {
    let mut done = Reminded::default();
    for (days, label, how_soon) in TIERS {
        let on = today + Duration::days(days);
        let found = async {
            let mut tx = as_service(state).await?;
            let docs: Vec<Expiring> = sqlx::query_as(
                "select d.id, d.tenant_id, d.document_type, d.document_name, d.expiry_date, d.blocks_shifts, \
                        e.full_name as worker_name, e.email as worker_email, t.name as tenant_name \
                   from public.document_compliance d \
                   left join public.employees e on e.id = d.employee_id and e.tenant_id = d.tenant_id \
                   left join public.tenants t on t.id = d.tenant_id \
                  where d.expiry_date = $1 \
                  order by d.id",
            )
            .bind(on)
            .fetch_all(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok::<_, sqlx::Error>(docs)
        };
        let docs = found.await.map_err(|e| e.to_string())?;
        for doc in docs {
            let Some(to) = doc.worker_email.as_deref().map(str::trim).filter(|e| !e.is_empty()) else {
                done.no_email += 1;
                continue;
            };
            let (subject, html, text) = reminder(&doc, how_soon, days == 0);
            let tenant = doc.tenant_name.as_deref().unwrap_or("ProtectorCare");
            let payload = serde_json::json!({
                "message_id": format!("doc-expiry-{}-{label}-{on}", doc.id),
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
                sqlx::query("update public.document_compliance set reminder_sent_at = now() where id = $1")
                    .bind(doc.id)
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
    }
    if done.failed > 0 && done.queued == 0 {
        return Err(format!("no reminder could be queued ({} failed)", done.failed));
    }
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(name: &str, document_name: &str, blocks: bool) -> Expiring {
        Expiring {
            id: Uuid::nil(),
            tenant_id: Uuid::nil(),
            document_type: "first_aid_certificate".into(),
            document_name: document_name.into(),
            expiry_date: NaiveDate::from_ymd_opt(2027, 3, 1).unwrap(),
            blocks_shifts: Some(blocks),
            worker_name: Some(name.into()),
            worker_email: Some("w@example.test".into()),
            tenant_name: Some("Acme <Care> & Co".into()),
        }
    }

    #[test]
    fn a_reminder_says_what_expires_when_and_what_follows() {
        let (subject, html, text) = reminder(&doc("Sam", "HLTAID011", true), "in 30 days", false);
        assert_eq!(subject, "Reminder: your first aid certificate expires in 30 days");
        assert!(html.contains("<strong>first aid certificate</strong> (HLTAID011) expires in 30 days on 2027-03-01."));
        assert!(html.contains("cannot be rostered"));
        assert!(text.starts_with("Hi Sam, your first aid certificate (HLTAID011) expires in 30 days on 2027-03-01."));
        let (subject, html, text) = reminder(&doc("", "HLTAID011", false), "today", true);
        assert_eq!(subject, "Action needed: your first aid certificate expires today");
        assert!(html.starts_with("<p>Hi there,</p>") && html.contains("expires <strong>today</strong> on 2027-03-01."));
        assert!(!html.contains("rostered") && text.contains("expires today on"));
    }

    #[test]
    fn what_people_typed_is_not_markup_in_the_email() {
        let (_, html, text) = reminder(
            &doc("<img src=x onerror=alert(1)>", "\"><script>alert(2)</script>", false),
            "in 60 days",
            false,
        );
        assert!(!html.contains("<img") && !html.contains("<script"));
        assert!(html.contains("&lt;img src=x onerror=alert(1)&gt;") && html.contains("&lt;script&gt;"));
        assert!(html.contains("Acme &lt;Care&gt; &amp; Co worker portal"));
        // the plain text part is plain text: nothing to escape
        assert!(text.contains("<script>alert(2)</script>"));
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

    #[test]
    fn only_listed_functions_are_run_here() {
        for name in PORTED {
            assert!(PORTED.contains(&name));
        }
        for other in ["run-scheduled-reports", "scan-upload", "", "process-email-queue/../x"] {
            assert!(!PORTED.contains(&other), "{other}");
        }
    }
}
