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
use sqlx::{Postgres, Transaction};
use std::time::{Duration as Elapsed, Instant};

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
/// - `stuck_pending` counts messages still waiting: queued over an hour ago (and within the last 30 days) and
///   still to be sent, that is, whose newest entry in the send log is `pending`, or `failed` or `rate_limited`
///   (both tried again). The send log is a history (one row per change), so the edge function, which counted
///   every `pending` row over an hour old, also counted every message that had since been sent or given up on.
/// - The two counts and the plans are read independently: one failing does not take the others with it.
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
    let backlog = independently(&mut tx, async |t| {
        sqlx::query_as::<_, (i64, i64)>(
            "with queued as (select distinct message_id from public.email_send_log \
                              where status = 'pending' and message_id is not null \
                                and created_at < now() - interval '1 hour' \
                                and created_at >= now() - interval '30 days'), \
                  latest as (select distinct on (l.message_id) l.message_id, l.status from public.email_send_log l \
                              where l.message_id in (select message_id from queued) \
                              order by l.message_id, l.created_at desc, (l.status = 'pending')) \
             select (select count(*) from latest where status in ('pending', 'failed', 'rate_limited')), \
                    (select count(*) from public.email_send_log \
                      where status = 'sent' and created_at >= now() - interval '7 days')",
        )
        .fetch_one(&mut **t)
        .await
    })
    .await?;
    // Public, priced plans that cannot be bought online because no Stripe price is set.
    let plans = independently(&mut tx, async |t| {
        sqlx::query_as::<_, (String,)>(
            "select display_name from public.subscription_plans \
              where is_public and monthly_price_cents is not null and stripe_price_monthly_id is null \
              order by display_name",
        )
        .fetch_all(&mut **t)
        .await
    })
    .await?;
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

/// One read in a savepoint of its own, so that its failure is its own and the transaction carries on. The outer
/// `Err` is the savepoint itself failing.
async fn independently<T>(
    tx: &mut Transaction<'_, Postgres>,
    read: impl AsyncFnOnce(&mut Transaction<'_, Postgres>) -> Result<T, sqlx::Error>,
) -> Result<Result<T, sqlx::Error>, sqlx::Error> {
    let mut savepoint = sqlx::Acquire::begin(&mut **tx).await?;
    let result = read(&mut savepoint).await;
    savepoint.rollback().await?;
    Ok(result)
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
/// How long a sitemap that was built is served before it is built again.
const SITEMAP_FRESH: Elapsed = Elapsed::from_secs(600);
/// After a failed build, how long the public pages alone are served before it is tried again.
const SITEMAP_RETRY: Elapsed = Elapsed::from_secs(60);
/// The longest a canonical address may be.
const MAX_URL: i32 = 2048;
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
    ("/ndis/price-search", "0.7", "monthly"),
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
            '\u{fffe}' | '\u{ffff}' => {}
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
fn changefreq(asked: Option<&str>) -> &str {
    asked.filter(|f| CHANGE_FREQUENCIES.contains(f)).unwrap_or("monthly")
}

/// An article's own priority, if it is 0 to 1 written plainly (`0`, `0.5`, `0.75`, `1.0`).
fn priority(asked: Option<&str>) -> &str {
    let plain = |p: &str| match p.split_once('.') {
        None => p == "0" || p == "1",
        Some(("0", decimals)) => (1..=2).contains(&decimals.len()) && decimals.bytes().all(|b| b.is_ascii_digit()),
        Some(("1", decimals)) => (1..=2).contains(&decimals.len()) && decimals.bytes().all(|b| b == b'0'),
        Some(_) => false,
    };
    asked.filter(|p| plain(p)).unwrap_or("0.7")
}

/// What the sitemap needs of an article: slug, path, when it changed and was published, and from its metadata
/// (each only where it is a string) the canonical address, change frequency and priority.
type Article = (
    Option<String>,
    Option<String>,
    Option<DateTime<Utc>>,
    Option<DateTime<Utc>>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// Where an article lives on the site. Only addresses on the site itself are listed: a canonical address
/// elsewhere, or a path that does not begin with `/` (which would change the host), is not used.
fn location(slug: Option<&str>, url_path: Option<&str>, canonical: Option<&str>) -> Option<String> {
    if let Some(canonical) = canonical.filter(|c| c.starts_with(&format!("{SITE}/"))) {
        return Some(canonical.to_string());
    }
    if let Some(path) = url_path.filter(|p| p.starts_with('/')) {
        return Some(format!("{SITE}{path}"));
    }
    slug.filter(|s| !s.is_empty()).map(|s| format!("{SITE}/knowledge/{s}"))
}

fn sitemap(articles: &[Article]) -> String {
    let mut nodes: Vec<String> = CORE_PAGES
        .iter()
        .map(|(path, priority, changefreq)| url_node(&format!("{SITE}{path}"), None, changefreq, priority))
        .collect();
    for (slug, url_path, updated_at, published_at, canonical, frequency, rank) in articles {
        // an article with no address of its own on the site is left out, and only it
        let Some(loc) = location(slug.as_deref(), url_path.as_deref(), canonical.as_deref()) else {
            continue;
        };
        nodes.push(url_node(
            &loc,
            updated_at.or(*published_at),
            changefreq(frequency.as_deref()),
            priority(rank.as_deref()),
        ));
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n{}\n</urlset>",
        nodes.join("\n")
    )
}

/// `GET /functions/v1/sitemap-xml`: the public pages and every published public knowledge article. No sign-in.
///
/// Different from the edge function, on purpose:
///
/// - An article's `changefreq` and `priority` are used only when they are values the sitemap format allows
///   (otherwise the defaults): the edge function wrote them into the XML unescaped, so an article's metadata
///   could break or add to the sitemap. Only a canonical address on the site itself is used, and a path must
///   begin with `/`. Characters XML does not allow are left out.
/// - An article with neither a slug nor a path is left out; the edge function listed `/knowledge/null`.
/// - The sitemap is built at most once every ten minutes, by one request at a time; the others are served the one
///   built. (The edge function read every article for every request.) After a failure the public pages alone are
///   served for a minute, then it is tried again.
pub(crate) async fn sitemap_xml(State(state): State<AppState>) -> Response {
    let xml = {
        let mut cached = state.sitemap.lock().await;
        match cached.as_ref() {
            Some((until, xml)) if Instant::now() < *until => xml.clone(),
            _ => {
                let (xml, fresh_for) = match read_articles(&state).await {
                    Ok(articles) => (sitemap(&articles), SITEMAP_FRESH),
                    Err(e) => {
                        tracing::error!(error = %e, "sitemap-xml: articles not read");
                        (sitemap(&[]), SITEMAP_RETRY)
                    }
                };
                *cached = Some((Instant::now() + fresh_for, xml.clone()));
                xml
            }
        }
    };
    let mut response = xml.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/xml; charset=utf-8"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=3600"));
    response
}

/// As the service: knowledge articles are kept per organisation, and only the public, published ones are read,
/// by the same conditions as before. Short time limits: this is read for anonymous visitors.
async fn read_articles(state: &AppState) -> Result<Vec<Article>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '5s', true), \
                set_config('lock_timeout', '1s', true), set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    let text = |field: &str| {
        format!(
            "case when jsonb_typeof(sitemap_metadata -> '{field}') = 'string' \
                  then left(sitemap_metadata ->> '{field}', $2) end"
        )
    };
    let sql = format!(
        "select slug, url_path, updated_at, published_at, {}, {}, {} from public.knowledge_articles \
          where is_public and is_published and deleted_at is null and (slug is not null or url_path is not null) \
          order by published_at desc limit $1",
        text("canonical_url"),
        text("changefreq"),
        text("priority")
    );
    let rows: Vec<Article> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(ARTICLE_LIMIT)
        .bind(MAX_URL)
        .fetch_all(&mut *tx)
        .await?;
    tx.rollback().await?;
    Ok(rows)
}
