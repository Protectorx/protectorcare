//! `integration-health`, `security-scan` and `sitemap-xml`: the read-only reports, end to end.

use crate::common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

struct World {
    state: AppState,
    admin: PgPool,
}

async fn world() -> World {
    World {
        state: state(3).await,
        admin: admin().await,
    }
}

impl World {
    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Reports Test', $2)")
            .bind(tenant)
            .bind(format!("reports-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        tenant
    }

    /// A signed-in login in `tenant` holding `roles`; its token.
    async fn person(&self, tenant: Option<Uuid>, roles: &[&str]) -> (Uuid, String, Uuid) {
        let (account, session) = live_session(&self.admin).await;
        sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
            .bind(account.id)
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        for role in roles {
            sqlx::query("insert into public.user_roles (user_id, role) values ($1, $2::app_role)")
                .bind(account.id)
                .bind(role)
                .execute(&self.admin)
                .await
                .unwrap();
        }
        (account.id, sign(&claims(account.id, session), SECRET), session)
    }

    async fn health(&self, token: Option<&str>) -> (StatusCode, Value) {
        call(
            &self.state,
            "POST",
            "/functions/v1/integration-health",
            token,
            Some(json!({})),
        )
        .await
    }

    async fn scan(&self, token: Option<&str>) -> (StatusCode, Value) {
        call(
            &self.state,
            "POST",
            "/functions/v1/security-scan",
            token,
            Some(json!({})),
        )
        .await
    }
}

// ---- integration-health -------------------------------------------------------------------------------------------

#[tokio::test]
async fn integration_health_is_for_organisation_administrators() {
    let w = world().await;
    let tenant = w.tenant().await;
    let (status, out) = w.health(None).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::UNAUTHORIZED,
            json!({ "error": "not_authenticated", "detail": "Sign in to view integration status." })
        )
    );
    for roles in [&["employee"][..], &["manager"], &["family"], &[]] {
        let (_, token, _) = w.person(Some(tenant), roles).await;
        let (status, out) = w.health(Some(&token)).await;
        assert_eq!(
            (status, &out["error"]),
            (StatusCode::FORBIDDEN, &json!("forbidden")),
            "{roles:?}"
        );
    }
    let (_, token, session) = w.person(Some(tenant), &["company_admin"]).await;
    sqlx::query("update auth.sessions set expires_at = now() - interval '1 second' where id = $1")
        .bind(session)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w.health(Some(&token)).await;
    assert_eq!(
        (status, &out["detail"]),
        (
            StatusCode::UNAUTHORIZED,
            &json!("Your session has expired — sign in again.")
        )
    );
}

#[tokio::test]
async fn integration_health_reports_what_this_service_can_do() {
    let w = world().await;
    let tenant = w.tenant().await;
    let (_, token, _) = w.person(Some(tenant), &["company_admin"]).await;
    let (status, before) = w.health(Some(&token)).await;
    assert_eq!(status, StatusCode::OK, "{before}");

    // Each message's history. Stuck: waiting over an hour, still to be sent (pending, or failed or rate-limited
    // and to be tried again). Not stuck: sent, given up on, just queued, or queued over 30 days ago.
    let histories: [(&[(&str, i32)], bool); 7] = [
        (&[("pending", 120)], true),
        (&[("pending", 180), ("failed", 120)], true),
        (&[("pending", 180), ("rate_limited", 120)], true),
        (&[("pending", 120), ("sent", 60)], false),
        (&[("pending", 180), ("dlq", 120)], false),
        (&[("pending", 10)], false),
        (&[("pending", 31 * 24 * 60)], false),
    ];
    for (history, _) in histories {
        let message = Uuid::new_v4().to_string();
        for (status, minutes_ago) in history {
            sqlx::query(
                "insert into public.email_send_log (message_id, template_name, recipient_email, status, created_at) \
                 values ($1, 'report-test', 'r@example.test', $2, now() - make_interval(mins => $3))",
            )
            .bind(&message)
            .bind(status)
            .bind(minutes_ago)
            .execute(&w.admin)
            .await
            .unwrap();
        }
    }
    // a send more than a week ago is not "in the last 7 days"
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, created_at) \
         values ($1, 'report-test', 'old@example.test', 'sent', now() - interval '8 days')",
    )
    .bind(Uuid::new_v4().to_string())
    .execute(&w.admin)
    .await
    .unwrap();
    // one public priced plan given a Stripe price for the length of the call (and put back before anything is
    // asserted): it must not be listed. The plans are the platform's own, so none is added.
    let (priced,): (String,) = sqlx::query_as(
        "update public.subscription_plans set stripe_price_monthly_id = 'price_report_test' \
          where id = (select id from public.subscription_plans where is_public and monthly_price_cents is not null \
                       and stripe_price_monthly_id is null order by display_name limit 1) \
          returning display_name",
    )
    .fetch_one(&w.admin)
    .await
    .unwrap();
    let (status, after) = w.health(Some(&token)).await;
    sqlx::query("update public.subscription_plans set stripe_price_monthly_id = null where stripe_price_monthly_id = 'price_report_test'")
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(status, StatusCode::OK);
    let delta = |k: &str| after["email"][k].as_i64().unwrap() - before["email"][k].as_i64().unwrap();
    let expected_stuck = histories.iter().filter(|(_, stuck)| *stuck).count() as i64;
    assert_eq!(
        delta("stuck_pending"),
        expected_stuck,
        "only the messages still waiting: {after}"
    );
    assert_eq!(delta("sent_last_7_days"), 1);
    assert_eq!(after["email"]["configured"], false, "no SES credentials in the tests");
    assert_eq!(after["email"]["backlog_error"], Value::Null);

    // what is not part of this service is not configured on it
    assert_eq!(after["sms"], json!({ "configured": false }));
    assert_eq!(after["bank_feeds"], json!({ "configured": false }));
    assert_eq!(
        after["accounting"],
        json!({ "xero": false, "quickbooks": false, "myob": false })
    );
    assert_eq!(
        (&after["stripe"]["configured"], &after["stripe"]["webhook_configured"]),
        (&json!(false), &json!(false))
    );
    let listed: Vec<&str> = after["stripe"]["plans_without_price"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap())
        .collect();
    assert!(!listed.contains(&priced.as_str()), "{listed:?}");
    let (unpriced,): (Vec<String>,) = sqlx::query_as(
        "select coalesce(array_agg(display_name order by display_name), '{}') from public.subscription_plans \
          where is_public and monthly_price_cents is not null and stripe_price_monthly_id is null",
    )
    .fetch_one(&w.admin)
    .await
    .unwrap();
    let others: Vec<&str> = unpriced.iter().map(String::as_str).filter(|u| *u != priced).collect();
    assert!(!others.is_empty(), "there is still a plan to list");
    assert!(others.iter().all(|u| listed.contains(u)), "{listed:?}");
    assert!(listed.windows(2).all(|p| p[0] <= p[1]), "in order of name");
    assert!(after["checked_at"].as_str().unwrap().ends_with('Z'));

    // with SES credentials, email is configured
    let mut config = config();
    config.ses_access_key_id = Some("AKIDEXAMPLE".into());
    config.ses_secret_access_key = Some("secret".into());
    let with_ses = state_with(config, 1).await;
    let (status, out) = call(&with_ses, "GET", "/functions/v1/integration-health", Some(&token), None).await;
    assert_eq!((status, &out["email"]["configured"]), (StatusCode::OK, &json!(true)));

    // a platform administrator may look too
    let (_, platform, _) = w.person(None, &["platform_admin"]).await;
    assert_eq!(w.health(Some(&platform)).await.0, StatusCode::OK);
}

// ---- security-scan ------------------------------------------------------------------------------------------------

async fn log(admin: &PgPool, tenant: Uuid, level: &str, action: &str, hours_ago: i64) {
    sqlx::query(
        "insert into public.security_logs (tenant_id, action, risk_level, created_at) \
         values ($1, $2, $3::risk_level, now() - make_interval(hours => $4::int))",
    )
    .bind(tenant)
    .bind(action)
    .bind(level)
    .bind(hours_ago as i32)
    .execute(admin)
    .await
    .unwrap();
}

#[tokio::test]
async fn security_scan_summarises_an_organisations_last_week() {
    let w = world().await;
    let tenant = w.tenant().await;
    for (level, action, n, hours_ago) in [
        ("critical", "privilege_escalation", 1, 1),
        ("high", "login_failed", 6, 2),
        ("medium", "export", 2, 3),
        ("low", "login_failed", 3, 4),
        ("low", "export", 4, 60),          // this week, not today
        ("critical", "old_event", 1, 200), // over a week ago
    ] {
        for _ in 0..n {
            log(&w.admin, tenant, level, action, hours_ago).await;
        }
    }
    let other = w.tenant().await;
    log(&w.admin, other, "critical", "someone_elses", 1).await;

    let (_, token, _) = w.person(Some(tenant), &["company_admin"]).await;
    let (status, out) = w.scan(Some(&token)).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["total_events_7d"], 16);
    assert_eq!(out["events_24h"], 12);
    assert_eq!(
        out["risk_breakdown_24h"],
        json!({ "low": 3, "medium": 2, "high": 6, "critical": 1 })
    );
    assert_eq!(out["risk_score"], 50 + 6 * 15 + 2 * 5 + 3);
    assert_eq!(
        out["top_actions"],
        json!([
            { "action": "login_failed", "count": 9 },
            { "action": "export", "count": 6 },
            { "action": "privilege_escalation", "count": 1 },
        ])
    );
    assert_eq!(
        out["recommendations"],
        json!([
            "CRITICAL alerts detected — review immediately",
            "High volume of high-risk events — investigate patterns",
        ])
    );
    assert!(out["period"]["start"].as_str().unwrap() < out["period"]["end"].as_str().unwrap());
}

#[tokio::test]
async fn security_scan_is_for_administrators_of_an_organisation() {
    let w = world().await;
    let tenant = w.tenant().await;
    let (status, out) = w.scan(None).await;
    assert_eq!(
        (status, out),
        (StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" }))
    );
    let (status, _) = w.scan(Some(ANON_KEY)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    for roles in [&["employee"][..], &["manager"], &[]] {
        let (_, token, _) = w.person(Some(tenant), roles).await;
        let (status, out) = w.scan(Some(&token)).await;
        assert_eq!(
            (status, out),
            (StatusCode::FORBIDDEN, json!({ "error": "Forbidden — admin only" })),
            "{roles:?}"
        );
    }
    let (_, token, _) = w.person(None, &["company_admin"]).await;
    let (status, out) = w.scan(Some(&token)).await;
    assert_eq!(
        (status, out),
        (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "No tenant" }))
    );
    let (_, token, session) = w.person(Some(tenant), &["company_admin"]).await;
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.scan(Some(&token)).await.0, StatusCode::UNAUTHORIZED, "signed out");
}

#[tokio::test]
async fn a_quiet_week_has_no_recommendations() {
    let w = world().await;
    let tenant = w.tenant().await;
    for _ in 0..6 {
        log(&w.admin, tenant, "medium", "settings_changed", 1).await;
    }
    let (_, token, _) = w.person(Some(tenant), &["platform_admin"]).await;
    let (status, out) = w.scan(Some(&token)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(out["risk_score"], 30);
    assert_eq!(out["recommendations"], json!([]));
}

// ---- sitemap-xml --------------------------------------------------------------------------------------------------

async fn sitemap(state: &AppState) -> (StatusCode, String, String, String) {
    let req = Request::builder()
        .method("GET")
        .uri("/functions/v1/sitemap-xml")
        .body(Body::empty())
        .unwrap();
    let res = app(state.clone()).oneshot(req).await.unwrap();
    let header = |name: &str| {
        res.headers()
            .get(name)
            .map(|v| v.to_str().unwrap().to_string())
            .unwrap_or_default()
    };
    let (content_type, cache) = (header("content-type"), header("cache-control"));
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, content_type, cache, String::from_utf8(bytes.to_vec()).unwrap())
}

#[tokio::test]
async fn the_sitemap_lists_the_public_pages_and_published_articles() {
    let w = world().await;
    let tenant = w.tenant().await;
    let tag = Uuid::new_v4().simple().to_string();
    let article = |slug: &str, public: bool, published: bool, deleted: bool, meta: Value| {
        let (admin, slug) = (w.admin.clone(), format!("{slug}-{tag}"));
        async move {
            sqlx::query(
                "insert into public.knowledge_articles (tenant_id, title, slug, is_public, is_published, deleted_at, \
                    published_at, updated_at, sitemap_metadata) \
                 values ($1, 'Test', $2, $3, $4, case when $5 then now() end, '2026-03-01T00:00:00Z', \
                         '2026-04-02T23:30:00Z', $6)",
            )
            .bind(tenant)
            .bind(&slug)
            .bind(public)
            .bind(published)
            .bind(deleted)
            .bind(meta)
            .execute(&admin)
            .await
            .unwrap();
            slug
        }
    };
    let plain = article("plain", true, true, false, json!(null)).await;
    let canonical = article(
        "canonical",
        true,
        true,
        false,
        json!({ "canonical_url": "https://prtcas.com.au/guides/x?a=1&b=2", "changefreq": "daily", "priority": "0.9" }),
    )
    .await;
    let hostile = article(
        "hostile",
        true,
        true,
        false,
        json!({ "changefreq": "</changefreq><loc>https://evil.example</loc>", "priority": "2" }),
    )
    .await;
    let private = article("private", false, true, false, json!(null)).await;
    let draft = article("draft", true, false, false, json!(null)).await;
    let deleted = article("deleted", true, true, true, json!(null)).await;

    let (status, content_type, cache, xml) = sitemap(&w.state).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(content_type, "application/xml; charset=utf-8");
    assert_eq!(cache, "public, max-age=3600");
    assert!(xml.starts_with(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n"
    ));
    assert!(xml.ends_with("\n</urlset>"));
    assert!(xml.contains(
        "  <url>\n    <loc>https://prtcas.com.au/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>"
    ));
    assert!(xml.contains("<loc>https://prtcas.com.au/whistleblower</loc>"));

    let entry = |slug: &str| {
        let at = xml.find(slug)?;
        let start = xml[..at].rfind("  <url>")?;
        let end = start + xml[start..].find("</url>")? + "</url>".len();
        Some(xml[start..end].to_string())
    };
    assert_eq!(
        entry(&plain).unwrap(),
        format!(
            "  <url>\n    <loc>https://prtcas.com.au/knowledge/{plain}</loc>\n    <lastmod>2026-04-02</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>\n  </url>"
        )
    );
    assert!(xml.contains(
        "<loc>https://prtcas.com.au/guides/x?a=1&amp;b=2</loc>\n    <lastmod>2026-04-02</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.9</priority>"
    ));
    // metadata that is not a sitemap value is not written into the sitemap
    let hostile_entry = entry(&hostile).unwrap();
    assert!(
        hostile_entry.contains("<changefreq>monthly</changefreq>\n    <priority>0.7</priority>"),
        "{hostile_entry}"
    );
    assert!(!xml.contains("evil.example"));
    let _ = canonical;
    for unlisted in [&private, &draft, &deleted] {
        assert!(!xml.contains(unlisted.as_str()), "{unlisted}");
    }
}

#[tokio::test]
async fn equal_counts_keep_the_newest_action_first_and_a_week_is_read_up_to_200_events() {
    let w = world().await;
    let tenant = w.tenant().await;
    // ties: "b" was seen most recently, then "a", then "c"
    for (action, hours_ago) in [("c", 30), ("a", 20), ("b", 10), ("c", 31), ("a", 21), ("b", 11)] {
        log(&w.admin, tenant, "low", action, hours_ago).await;
    }
    let (_, token, _) = w.person(Some(tenant), &["company_admin"]).await;
    let (_, out) = w.scan(Some(&token)).await;
    assert_eq!(
        out["top_actions"],
        json!([{ "action": "b", "count": 2 }, { "action": "a", "count": 2 }, { "action": "c", "count": 2 }])
    );

    // a busy organisation: only the newest 200 events are read, and the volume is flagged
    let busy = w.tenant().await;
    sqlx::query(
        "insert into public.security_logs (tenant_id, action, risk_level, created_at) \
         select $1, 'api_call', 'low', now() - make_interval(mins => g) from generate_series(1, 205) g",
    )
    .bind(busy)
    .execute(&w.admin)
    .await
    .unwrap();
    let (_, token, _) = w.person(Some(busy), &["company_admin"]).await;
    let (status, out) = w.scan(Some(&token)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (&out["total_events_7d"], &out["events_24h"]),
        (&json!(200), &json!(200))
    );
    assert_eq!(
        out["recommendations"],
        json!(["Unusual activity volume — check for automated abuse"])
    );
}

#[tokio::test]
async fn the_sitemap_lists_only_addresses_on_the_site_and_is_built_once_in_a_while() {
    let w = world().await; // a service of its own, so nothing has built its sitemap yet
    let tenant = w.tenant().await;
    let tag = Uuid::new_v4().simple().to_string();
    let article = |slug: Option<String>, url_path: Option<&'static str>, meta: Value| {
        let admin = w.admin.clone();
        async move {
            sqlx::query(
                "insert into public.knowledge_articles (tenant_id, title, slug, url_path, is_public, is_published, \
                    published_at, sitemap_metadata) values ($1, 'Odd', $2, $3, true, true, now(), $4)",
            )
            .bind(tenant)
            .bind(slug)
            .bind(url_path)
            .bind(meta)
            .execute(&admin)
            .await
            .unwrap();
        }
    };
    // no slug, but a path; neither (left out, and nothing else with it)
    let path = format!("/guides/no-slug-{tag}");
    sqlx::query(
        "insert into public.knowledge_articles (tenant_id, title, url_path, is_public, is_published, published_at) \
         values ($1, 'Path only', $2, true, true, now())",
    )
    .bind(tenant)
    .bind(&path)
    .execute(&w.admin)
    .await
    .unwrap();
    article(None, None, json!({ "changefreq": "weekly" })).await;
    // a path that would change the host, and a canonical address elsewhere: the slug's own address instead
    article(
        Some(format!("hostile-path-{tag}")),
        Some("@evil.example/x"),
        json!(null),
    )
    .await;
    article(
        Some(format!("offsite-{tag}")),
        None,
        json!({ "canonical_url": "https://evil.example/x" }),
    )
    .await;
    // a canonical address on the site with characters XML must have escaped, and some it must not have at all
    article(
        Some(format!("canonical-{tag}")),
        None,
        json!({ "canonical_url": format!("https://prtcas.com.au/a\"b<c>{tag}\u{ffff}\u{1}"), "priority": 0.5 }),
    )
    .await;

    let (status, _, _, xml) = sitemap(&w.state).await;
    assert_eq!(status, StatusCode::OK);
    assert!(xml.contains(&format!("<loc>https://prtcas.com.au{path}</loc>")));
    assert!(
        !xml.contains("/knowledge/null") && !xml.contains("evil.example"),
        "{xml}"
    );
    assert!(xml.contains(&format!(
        "<loc>https://prtcas.com.au/knowledge/hostile-path-{tag}</loc>"
    )));
    assert!(xml.contains(&format!("<loc>https://prtcas.com.au/knowledge/offsite-{tag}</loc>")));
    let canonical = format!("<loc>https://prtcas.com.au/a&quot;b&lt;c&gt;{tag}</loc>");
    assert!(xml.contains(&canonical), "{xml}");
    // a priority written as a number, not text, is not the article's own (as before)
    let at = xml.find(&canonical).unwrap();
    assert!(xml[at..].starts_with(&format!("{canonical}\n")) && xml[at..at + 200].contains("<priority>0.7</priority>"));

    // built once: an article published now appears in the sitemap of a service started afterwards, not this one's
    article(Some(format!("later-{tag}")), None, json!(null)).await;
    let (_, _, _, again) = sitemap(&w.state).await;
    assert_eq!(again, xml, "served as built");
    let fresh = state(1).await;
    let (_, _, _, rebuilt) = sitemap(&fresh).await;
    assert!(rebuilt.contains(&format!("later-{tag}")));
}
