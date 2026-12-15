//! Read-only reports: `integration-health` (the Integrations Status page), `security-scan` (an organisation's
//! recent security events, summarised) and `sitemap-xml` (the public sitemap).
//!
//! Ported from the edge functions of the same names. Same requests and answers, except as listed for each.

use super::{FnError, has_any_role, service_transaction, signed_in};
use crate::{AppState, auth::Caller, db, email_dispatch, error::ApiError};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Duration, Utc};
use serde_json::{Value, json};

// ---- integration-health -------------------------------------------------------------------------------------------

/// `POST /functions/v1/integration-health`: whether each integration can work on this service, for an
/// organisation's administrators.
///
/// Different from the edge function, on purpose:
///
/// - It reports what *this service* can do. Email is configured when this service has SES credentials (it is
///   what sends mail here). SMS, Stripe, bank feeds and the accounting connections are not part of this
///   service, so they are reported as not configured: on this stack nothing would send a text or take a
///   payment, whatever credentials exist elsewhere.
/// - `stuck_pending` counts messages still waiting: queued over an hour ago with nothing recorded about them
///   since. The send log is a history (one row per change), so the edge function, which counted every
///   `pending` row over an hour old, also counted every message that had since been sent.
pub(crate) async fn integration_health(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
) -> Result<Json<Value>, FnError> {
    let refused = |detail: &str| FnError::new(StatusCode::UNAUTHORIZED, "not_authenticated", Some(detail));
    let who = signed_in(caller).ok_or_else(|| refused("Sign in to view integration status."))?;
    let mut tx = service_transaction(&state, who)
        .await?
        .ok_or_else(|| refused("Your session has expired — sign in again."))?;
    // Organisation administrators only. The email backlog is a count across the platform, so it is not shown to
    // workers, families or clients.
    if !has_any_role(&mut tx, who.user_id, &["company_admin", "platform_admin"]).await? {
        return Err(FnError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            Some("Only organisation administrators can view integration health."),
        ));
    }
    let backlog: Result<(i64, i64), sqlx::Error> = sqlx::query_as(
        "select (select count(*) from public.email_send_log p \
                  where p.status = 'pending' and p.created_at < now() - interval '1 hour' \
                    and not exists (select 1 from public.email_send_log l \
                                     where l.message_id = p.message_id and l.status <> 'pending')), \
                (select count(*) from public.email_send_log \
                  where status = 'sent' and created_at >= now() - interval '7 days')",
    )
    .fetch_one(&mut *tx)
    .await;
    // Public, priced plans that cannot be bought online because no Stripe price is set.
    let plans: Result<Vec<(String,)>, sqlx::Error> = sqlx::query_as(
        "select display_name from public.subscription_plans \
          where is_public and monthly_price_cents is not null and stripe_price_monthly_id is null \
          order by display_name",
    )
    .fetch_all(&mut *tx)
    .await;
    let _ = tx.rollback().await;

    let (stuck, sent, backlog_error) = match backlog {
        Ok((stuck, sent)) => (json!(stuck), json!(sent), Value::Null),
        Err(e) => {
            tracing::error!(error = %e, "integration-health: email backlog not counted");
            (
                Value::Null,
                Value::Null,
                json!("The email backlog could not be counted."),
            )
        }
    };
    let plans_without_price = match plans {
        Ok(rows) => json!(rows.into_iter().map(|(name,)| name).collect::<Vec<_>>()),
        Err(e) => {
            tracing::error!(error = %e, "integration-health: plans not read");
            Value::Null
        }
    };
    Ok(Json(json!({
        "checked_at": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "email": {
            "configured": email_dispatch::configured(&state),
            "stuck_pending": stuck,
            "sent_last_7_days": sent,
            "backlog_error": backlog_error,
        },
        // Not part of this service: nothing here sends a text, takes a payment, reads a bank feed or connects to
        // an accounting system.
        "sms": { "configured": false },
        "stripe": { "configured": false, "webhook_configured": false, "plans_without_price": plans_without_price },
        "bank_feeds": { "configured": false },
        "accounting": { "xero": false, "quickbooks": false, "myob": false },
    })))
}

// ---- security-scan ------------------------------------------------------------------------------------------------

/// The most recent events a report reads, as before.
const SECURITY_EVENTS: i64 = 200;

/// `POST /functions/v1/security-scan`: the last week of an organisation's security events, summarised, for its
/// administrators. Read as the caller, so the schema's policies on `security_logs` decide what is counted.
pub(crate) async fn security_scan(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
) -> Result<Json<Value>, FnError> {
    let caller = caller.map_err(|_| FnError::unauthorized())?;
    if caller.signed_in.is_none() {
        return Err(FnError::unauthorized());
    }
    let mut tx = db::begin(&state.pool, &caller).await.map_err(|e| match e {
        ApiError::Database(e) => FnError::from(e),
        _ => FnError::unauthorized(),
    })?;
    let (admin, tenant): (bool, Option<uuid::Uuid>) = sqlx::query_as(
        "select public.has_role(auth.uid(), 'company_admin') or public.has_role(auth.uid(), 'platform_admin'), \
                public.get_user_tenant_id(auth.uid())",
    )
    .fetch_one(&mut *tx)
    .await?;
    if !admin {
        return Err(FnError::new(StatusCode::FORBIDDEN, "Forbidden — admin only", None));
    }
    let Some(tenant) = tenant else {
        return Err(FnError::new(StatusCode::INTERNAL_SERVER_ERROR, "No tenant", None));
    };
    let now = Utc::now();
    let week_ago = now - Duration::days(7);
    let events: Vec<(String, String, DateTime<Utc>)> = sqlx::query_as(
        "select risk_level::text, action, created_at from public.security_logs \
          where tenant_id = $1 and created_at >= $2 order by created_at desc limit $3",
    )
    .bind(tenant)
    .bind(week_ago)
    .bind(SECURITY_EVENTS)
    .fetch_all(&mut *tx)
    .await?;
    let _ = tx.rollback().await;
    Ok(Json(security_report(&events, now)))
}

fn security_report(events: &[(String, String, DateTime<Utc>)], now: DateTime<Utc>) -> Value {
    let day_ago = now - Duration::days(1);
    let week_ago = now - Duration::days(7);
    let last_day: Vec<_> = events.iter().filter(|(_, _, at)| *at >= day_ago).collect();
    let mut risk = [0u64; 4];
    for (level, _, _) in &last_day {
        if let Some(i) = ["low", "medium", "high", "critical"].iter().position(|l| l == level) {
            risk[i] += 1;
        }
    }
    let [low, medium, high, critical] = risk;
    // most frequent first; ties keep the order in which the actions were first seen (newest first)
    let mut actions: Vec<(&str, u64)> = Vec::new();
    for (_, action, _) in events {
        match actions.iter_mut().find(|(a, _)| a == action) {
            Some((_, n)) => *n += 1,
            None => actions.push((action, 1)),
        }
    }
    actions.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
    let mut recommendations = Vec::new();
    if critical > 0 {
        recommendations.push("CRITICAL alerts detected — review immediately");
    }
    if high > 5 {
        recommendations.push("High volume of high-risk events — investigate patterns");
    }
    if last_day.len() > 100 {
        recommendations.push("Unusual activity volume — check for automated abuse");
    }
    let at = |t: DateTime<Utc>| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    json!({
        "generated_at": at(now),
        "period": { "start": at(week_ago), "end": at(now) },
        "total_events_7d": events.len(),
        "events_24h": last_day.len(),
        "risk_breakdown_24h": { "low": low, "medium": medium, "high": high, "critical": critical },
        "top_actions": actions.iter().take(10).map(|(action, count)| json!({ "action": action, "count": count })).collect::<Vec<_>>(),
        "risk_score": critical * 50 + high * 15 + medium * 5 + low,
        "recommendations": recommendations,
    })
}

// ---- sitemap-xml --------------------------------------------------------------------------------------------------

const SITE: &str = "https://prtcas.com.au";
const ARTICLE_LIMIT: i64 = 5000;
const CHANGE_FREQUENCIES: [&str; 7] = ["always", "hourly", "daily", "weekly", "monthly", "yearly", "never"];

/// Every path is a live route of the app (`src/App.tsx`): a sitemap entry that answers 404 counts against the
/// site. Referral and intake, services, NDIS guides, participant pages, the feedback, complaints and incident
/// pathways (the NDIS Practice Standards expect these to be easy to find), and legal pages.
const CORE_PAGES: &[(&str, &str, &str)] = &[
    ("/", "1.0", "weekly"),
    ("/knowledge", "0.9", "weekly"),
    ("/pricing", "0.8", "monthly"),
    ("/refer", "0.9", "monthly"),
    ("/refer/intakes", "0.8", "monthly"),
    ("/services/support-coordination", "0.8", "monthly"),
    ("/services/plan-management", "0.8", "monthly"),
    ("/services/self-managed-support", "0.8", "monthly"),
    ("/ndis/getting-started", "0.7", "monthly"),
    ("/ndis/plan-management-types", "0.7", "monthly"),
    ("/ndis/support-categories", "0.7", "monthly"),
    ("/ndis/plan-budget-calculator", "0.7", "monthly"),
    ("/ndis/reviews-and-reassessments", "0.7", "monthly"),
    ("/about-us", "0.6", "monthly"),
    ("/our-team", "0.5", "monthly"),
    ("/our-partners", "0.6", "monthly"),
    ("/participants-hub", "0.6", "monthly"),
    ("/reimbursement", "0.6", "monthly"),
    ("/bills", "0.5", "monthly"),
    ("/plan-review", "0.5", "monthly"),
    ("/submit-a-provider", "0.5", "monthly"),
    ("/provider-resources", "0.5", "monthly"),
    ("/provider-invoice", "0.5", "monthly"),
    ("/faqs", "0.6", "monthly"),
    ("/careers", "0.5", "weekly"),
    ("/jobs/listings", "0.5", "weekly"),
    ("/events", "0.4", "weekly"),
    ("/feedback", "0.5", "yearly"),
    ("/complaints", "0.5", "yearly"),
    ("/incidents", "0.4", "yearly"),
    ("/whistleblower", "0.3", "yearly"),
    ("/privacy-complaints", "0.3", "yearly"),
    ("/conflict-of-interest", "0.5", "yearly"),
    ("/privacy", "0.3", "yearly"),
    ("/terms-and-conditions", "0.3", "yearly"),
    ("/contact", "0.6", "yearly"),
];

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // characters XML 1.0 does not allow at all
            c if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') => {}
            c => out.push(c),
        }
    }
    out
}

fn url_node(loc: &str, lastmod: Option<DateTime<Utc>>, changefreq: &str, priority: &str) -> String {
    let lastmod = lastmod
        .map(|at| format!("    <lastmod>{}</lastmod>\n", at.format("%Y-%m-%d")))
        .unwrap_or_default();
    format!(
        "  <url>\n    <loc>{}</loc>\n{lastmod}    <changefreq>{}</changefreq>\n    <priority>{}</priority>\n  </url>",
        xml_escape(loc),
        xml_escape(changefreq),
        xml_escape(priority)
    )
}

/// An article's own change frequency, if it is one the sitemap format has.
fn changefreq(meta: &Value) -> &str {
    meta.get("changefreq")
        .and_then(Value::as_str)
        .filter(|f| CHANGE_FREQUENCIES.contains(f))
        .unwrap_or("monthly")
}

/// An article's own priority, if it is a number from 0.0 to 1.0 written as text.
fn priority(meta: &Value) -> &str {
    meta.get("priority")
        .and_then(Value::as_str)
        .filter(|p| p.len() <= 4 && p.parse::<f64>().is_ok_and(|n| (0.0..=1.0).contains(&n)))
        .unwrap_or("0.7")
}

type Article = (
    String,
    Option<String>,
    Option<DateTime<Utc>>,
    Option<DateTime<Utc>>,
    Option<Value>,
);

fn sitemap(articles: &[Article]) -> String {
    let mut nodes: Vec<String> = CORE_PAGES
        .iter()
        .map(|(path, priority, changefreq)| url_node(&format!("{SITE}{path}"), None, changefreq, priority))
        .collect();
    for (slug, url_path, updated_at, published_at, meta) in articles {
        let meta = meta.clone().unwrap_or(Value::Null);
        let loc = match meta.get("canonical_url").and_then(Value::as_str) {
            Some(canonical) if !canonical.is_empty() => canonical.to_string(),
            _ => format!(
                "{SITE}{}",
                url_path.clone().unwrap_or_else(|| format!("/knowledge/{slug}"))
            ),
        };
        nodes.push(url_node(
            &loc,
            updated_at.or(*published_at),
            changefreq(&meta),
            priority(&meta),
        ));
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n{}\n</urlset>",
        nodes.join("\n")
    )
}

/// `GET /functions/v1/sitemap-xml`: the public pages and every published public knowledge article. No sign-in.
///
/// Different from the edge function, on purpose: an article's `changefreq` and `priority` are used only when
/// they are values the sitemap format allows (otherwise the defaults); the edge function wrote them into the XML
/// unescaped, so an article's metadata could break or add to the sitemap. On a database failure the answer is
/// still the core pages (the edge function answered an empty sitemap).
pub(crate) async fn sitemap_xml(State(state): State<AppState>) -> Response {
    // As the service: knowledge articles are kept per organisation, and only the public, published ones are
    // read, by the same conditions as before.
    let read = async {
        let mut tx = state.pool.begin().await?;
        sqlx::query(
            "select set_config('role', 'service_role', true), set_config('statement_timeout', '10s', true), \
                    set_config('jit', 'off', true)",
        )
        .execute(&mut *tx)
        .await?;
        let rows: Vec<Article> = sqlx::query_as(
            "select slug, url_path, updated_at, published_at, sitemap_metadata from public.knowledge_articles \
              where is_public and is_published and deleted_at is null \
              order by published_at desc limit $1",
        )
        .bind(ARTICLE_LIMIT)
        .fetch_all(&mut *tx)
        .await?;
        tx.rollback().await?;
        Ok::<_, sqlx::Error>(rows)
    };
    let articles = read.await.unwrap_or_else(|e| {
        tracing::error!(error = %e, "sitemap-xml: articles not read");
        Vec::new()
    });
    let mut response = sitemap(&articles).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/xml; charset=utf-8"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=3600"));
    response
}
