//! `trial-set-plan`: switching plan during the no-card trial.

use crate::common;
use crate::forms_world;

use axum::body::{Body, Bytes};
use axum::http::{Request, StatusCode};
use common::*;
use forms_world::Arg;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tower::ServiceExt;
use uuid::Uuid;

const URI: &str = "/functions/v1/trial-set-plan";

struct World {
    w: forms_world::World,
}

impl std::ops::Deref for World {
    type Target = forms_world::World;
    fn deref(&self) -> &Self::Target {
        &self.w
    }
}

async fn world() -> World {
    World {
        w: forms_world::World::new(state(6).await, admin().await).await,
    }
}

/// A platform billing row: status, Stripe subscription, plan code, billing cycle.
type Billing = (String, Option<String>, Option<String>, Option<String>);

/// A request that says it carries 100 bytes and never sends them.
fn never_arriving(token: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(URI)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .header("content-length", "100")
        .body(Body::from_stream(futures_util::stream::pending::<
            Result<Bytes, std::io::Error>,
        >()))
        .unwrap()
}

async fn answer(res: axum::response::Response) -> (StatusCode, Value) {
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

impl World {
    /// An organisation on plan `starter` whose trial ends `trial` from now (`None`: no trial clock).
    async fn tenant(&self, trial: Option<&str>) -> Uuid {
        self.w
            .tenant_with(
                ", plan, trial_ends_at",
                ", 'starter', now() + $2::interval",
                vec![Arg::MaybeText(trial.map(str::to_string))],
            )
            .await
    }

    async fn member(&self, tenant: Option<Uuid>, roles: &[&str]) -> (String, Uuid) {
        let p = self.w.person(tenant, roles).await;
        (p.token, p.session)
    }

    async fn switch(&self, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(&self.state, "POST", URI, token, Some(body)).await
    }

    async fn plan(&self, tenant: Uuid) -> String {
        sqlx::query_scalar("select plan::text from public.tenants where id = $1")
            .bind(tenant)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    async fn billing(&self, tenant: Uuid) -> Vec<Billing> {
        sqlx::query_as(
            "select status, stripe_subscription_id, plan_code, billing_cycle from public.subscriptions \
              where tenant_id = $1 and is_platform_billing order by created_at, id",
        )
        .bind(tenant)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    async fn stripe_row(&self, tenant: Uuid, status: &str) {
        sqlx::query(
            "insert into public.subscriptions (tenant_id, is_platform_billing, stripe_subscription_id, status, plan_code) \
             values ($1, true, 'sub_test_' || $1::text, $2, 'starter')",
        )
        .bind(tenant)
        .bind(status)
        .execute(&self.admin)
        .await
        .unwrap();
    }

    /// The organisation's trial end, as JSON.
    async fn trial_end(&self, tenant: Uuid) -> Value {
        sqlx::query_scalar("select to_jsonb(trial_ends_at) from public.tenants where id = $1")
            .bind(tenant)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    /// The trial end of the organisation's billing row in `status`, as JSON.
    async fn row_end(&self, tenant: Uuid, status: &str) -> Option<Value> {
        sqlx::query_scalar(
            "select to_jsonb(trial_ends_at) from public.subscriptions where tenant_id = $1 and status = $2",
        )
        .bind(tenant)
        .bind(status)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    async fn done(self) {
        self.w.done().await;
    }
}

#[tokio::test]
async fn an_administrator_switches_plan_and_cycle_during_the_trial() {
    let w = world().await;
    let tenant = w.tenant(Some("10 days")).await;
    let (token, _) = w.member(Some(tenant), &["company_admin"]).await;
    let trial_ends_at: Value = sqlx::query_scalar("select to_jsonb(trial_ends_at) from public.tenants where id = $1")
        .bind(tenant)
        .fetch_one(&w.admin)
        .await
        .unwrap();

    let (status, out) = w
        .switch(
            Some(&token),
            json!({ "plan_code": "professional", "billing_cycle": "annual" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({ "ok": true, "plan": "professional", "plan_code": "professional", "trial_ends_at": trial_ends_at })
    );
    assert_eq!(w.plan(tenant).await, "professional");
    assert_eq!(
        w.billing(tenant).await,
        vec![(
            "trialing".into(),
            None,
            Some("professional".into()),
            Some("annual".into())
        )]
    );
    // the billing row carries the organisation's trial end, and the plan trigger gave it the plan's modules
    let (same_end, modules): (bool, i64) = sqlx::query_as(
        "select (select s.trial_ends_at = t.trial_ends_at from public.subscriptions s \
                  where s.tenant_id = t.id and s.is_platform_billing), \
                (select count(*) from public.tenant_modules m where m.tenant_id = t.id and m.is_enabled) \
           from public.tenants t where t.id = $1",
    )
    .bind(tenant)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert!(same_end);
    assert!(modules > 0);

    // to free: no plan code on the billing row; the cycle chosen before is kept; still one row
    let (status, out) = w.switch(Some(&token), json!({ "plan_code": "free" })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!((&out["plan"], &out["plan_code"]), (&json!("free"), &Value::Null));
    assert_eq!(w.plan(tenant).await, "free");
    assert_eq!(
        w.billing(tenant).await,
        vec![("trialing".into(), None, None, Some("annual".into()))]
    );
    // a platform administrator of the organisation may too; the cycle can be changed alone
    let (platform, _) = w.member(Some(tenant), &["platform_admin"]).await;
    let (status, _) = w
        .switch(
            Some(&platform),
            json!({ "plan_code": "free", "billing_cycle": "monthly" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(w.billing(tenant).await[0].3.as_deref(), Some("monthly"));
    w.done().await;
}

#[tokio::test]
async fn who_may_ask_and_what_they_may_ask_for() {
    let w = world().await;
    let tenant = w.tenant(Some("10 days")).await;
    let (admin_token, admin_session) = w.member(Some(tenant), &["company_admin"]).await;
    let (manager, _) = w.member(Some(tenant), &["manager"]).await;
    let (homeless, _) = w.member(None, &["company_admin"]).await;
    let good = json!({ "plan_code": "business" });

    for (token, status, error) in [
        (None, StatusCode::UNAUTHORIZED, "Authentication required"),
        (Some(ANON_KEY), StatusCode::UNAUTHORIZED, "Authentication required"),
        (Some("not-a-token"), StatusCode::UNAUTHORIZED, "Unauthorized"),
        (Some(manager.as_str()), StatusCode::FORBIDDEN, "Admin only"),
        (Some(homeless.as_str()), StatusCode::FORBIDDEN, "No tenant"),
    ] {
        let (got, out) = w.switch(token, good.clone()).await;
        assert_eq!((got, out), (status, json!({ "error": error })), "{token:?}");
    }
    for (body, error) in [
        (
            json!({ "plan_code": "business", "billing_cycle": "weekly" }),
            "invalid_billing_cycle",
        ),
        (
            json!({ "plan_code": "business", "billing_cycle": 12 }),
            "invalid_billing_cycle",
        ),
        (json!({ "plan_code": "enterprise" }), "plan_not_switchable"),
        (json!({ "plan_code": "multi_segment" }), "plan_not_switchable"),
        (json!({}), "plan_not_switchable"),
        (Value::Null, "plan_not_switchable"),
    ] {
        let (got, out) = w.switch(Some(&admin_token), body.clone()).await;
        assert_eq!((got, &out["error"]), (StatusCode::BAD_REQUEST, &json!(error)), "{body}");
        if error == "plan_not_switchable" {
            assert_eq!(out["detail"], "Enterprise is contact-sales; other codes are unknown.");
        }
    }
    let (got, out) = call(
        &w.state,
        "POST",
        URI,
        Some(&admin_token),
        None, // no body at all
    )
    .await;
    assert_eq!(
        (got, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "Invalid JSON" }))
    );
    assert_eq!(w.plan(tenant).await, "starter");
    assert!(w.billing(tenant).await.is_empty());

    // a session that has ended is refused like no session
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(admin_session)
        .execute(&w.admin)
        .await
        .unwrap();
    let (got, out) = w.switch(Some(&admin_token), good).await;
    assert_eq!(
        (got, out),
        (StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" }))
    );
    assert_eq!(w.plan(tenant).await, "starter");
    w.done().await;
}

#[tokio::test]
async fn only_during_the_trial() {
    let w = world().await;
    let expired = w.tenant(Some("-1 day")).await;
    let exempt = w.tenant(None).await;
    let paid = w.tenant(Some("10 days")).await;
    w.stripe_row(paid, "active").await;
    for (tenant, state, detail) in [
        (
            expired,
            "expired",
            "Your trial has ended — add payment details to change plans.",
        ),
        (exempt, "exempt", "This workspace is not on a trial."),
        (paid, "paid", "Plan changes on a paid subscription go through billing."),
    ] {
        let (token, _) = w.member(Some(tenant), &["company_admin"]).await;
        let (status, out) = w.switch(Some(&token), json!({ "plan_code": "business" })).await;
        assert_eq!(
            (status, out),
            (
                StatusCode::CONFLICT,
                json!({ "error": "trial_not_active", "state": state, "detail": detail })
            )
        );
        assert_eq!(w.plan(tenant).await, "starter", "{state}");
    }
    assert_eq!(w.billing(paid).await.len(), 1);
    assert!(w.billing(expired).await.is_empty());
    w.done().await;
}

#[tokio::test]
async fn a_billing_row_with_a_stripe_subscription_takes_the_plan_but_is_never_made_trialing() {
    // A Stripe subscription cancelled (or never completed) while the trial clock still runs: the organisation reads
    // as in its trial, and may switch plan. Making that row 'trialing' with its Stripe id would make the
    // organisation read as paid, for nothing: the row keeps its status, dates and ids as Stripe left them.
    let w = world().await;
    for stripe_status in ["canceled", "incomplete", "incomplete_expired"] {
        let tenant = w.tenant(Some("10 days")).await;
        w.stripe_row(tenant, stripe_status).await;
        sqlx::query("update public.subscriptions set updated_at = '2026-01-02 03:04:05+00' where tenant_id = $1")
            .bind(tenant)
            .execute(&w.admin)
            .await
            .unwrap();
        let (token, _) = w.member(Some(tenant), &["company_admin"]).await;
        let state = || async {
            sqlx::query_scalar::<_, String>("select public.tenant_trial_status($1) ->> 'state'")
                .bind(tenant)
                .fetch_one(&w.admin)
                .await
                .unwrap()
        };
        assert_eq!(state().await, "trial", "{stripe_status}");

        let (status, out) = w
            .switch(
                Some(&token),
                json!({ "plan_code": "business", "billing_cycle": "annual" }),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{stripe_status}: {out}");
        assert_eq!(
            (&out["ok"], &out["plan"], &out["plan_code"]),
            (&json!(true), &json!("business"), &json!("business"))
        );
        assert_eq!(w.plan(tenant).await, "business");
        assert_eq!(
            w.billing(tenant).await,
            vec![(
                stripe_status.to_string(),
                Some(format!("sub_test_{tenant}")),
                Some("business".into()),
                Some("annual".into())
            )]
        );
        let (trial_end, updated): (Option<chrono::DateTime<chrono::Utc>>, bool) = sqlx::query_as(
            "select trial_ends_at, updated_at = '2026-01-02 03:04:05+00'::timestamptz from public.subscriptions \
              where tenant_id = $1",
        )
        .bind(tenant)
        .fetch_one(&w.admin)
        .await
        .unwrap();
        assert_eq!(
            (trial_end, updated),
            (None, true),
            "{stripe_status}: dates as Stripe left them"
        );
        assert_eq!(state().await, "trial", "{stripe_status}: still not paid");
    }
    w.done().await;
}

#[tokio::test]
async fn the_oldest_billing_row_is_kept_and_made_trialing_with_the_trial_end() {
    let w = world().await;
    let tenant = w.tenant(Some("10 days")).await;
    let (token, _) = w.member(Some(tenant), &["company_admin"]).await;
    // two platform billing rows with no Stripe subscription, in states other than trialing
    for (age, status, cycle) in [("2 days", "canceled", "annual"), ("1 day", "past_due", "monthly")] {
        sqlx::query(
            "insert into public.subscriptions (tenant_id, is_platform_billing, status, plan_code, billing_cycle, \
                                               created_at) \
             values ($1, true, $2, 'starter', $3, now() - $4::interval)",
        )
        .bind(tenant)
        .bind(status)
        .bind(cycle)
        .bind(age)
        .execute(&w.admin)
        .await
        .unwrap();
    }

    let (status, out) = w.switch(Some(&token), json!({ "plan_code": "professional" })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    // the oldest row is the billing row: made trialing, the cycle it had kept; the other is left alone
    assert_eq!(
        w.billing(tenant).await,
        vec![
            (
                "trialing".into(),
                None,
                Some("professional".into()),
                Some("annual".into())
            ),
            ("past_due".into(), None, Some("starter".into()), Some("monthly".into())),
        ]
    );
    assert_eq!(w.row_end(tenant, "trialing").await, Some(w.trial_end(tenant).await));
    assert_eq!(w.row_end(tenant, "past_due").await, None);

    // the organisation's trial end moves (a trial extension): the next switch carries it to the billing row
    sqlx::query("update public.tenants set trial_ends_at = now() + interval '20 days' where id = $1")
        .bind(tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    let moved = w.trial_end(tenant).await;
    let (status, out) = w.switch(Some(&token), json!({ "plan_code": "business" })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["trial_ends_at"], moved);
    assert_eq!(w.row_end(tenant, "trialing").await, Some(moved));
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn nothing_is_held_while_a_request_arrives() {
    let w = world().await; // a pool of 6 connections
    let tenant = w.tenant(Some("10 days")).await;
    let (token, _) = w.member(Some(tenant), &["company_admin"]).await;
    let (manager, _) = w.member(Some(tenant), &["manager"]).await;

    // the caller is refused before the request is read
    let refused = tokio::time::timeout(
        Duration::from_secs(5),
        protectorcare_api::app(w.state.clone()).oneshot(never_arriving(&manager)),
    )
    .await
    .expect("answered without waiting for the request")
    .unwrap();
    assert_eq!(
        answer(refused).await,
        (StatusCode::FORBIDDEN, json!({ "error": "Admin only" }))
    );

    // more requests that never arrive than the pool has connections
    let started = Instant::now();
    let hanging: Vec<_> = (0..7)
        .map(|_| tokio::spawn(protectorcare_api::app(w.state.clone()).oneshot(never_arriving(&token))))
        .collect();
    tokio::time::sleep(Duration::from_millis(500)).await;
    // and a switch still goes through at once: none of them holds a connection or a transaction
    let (status, out) = tokio::time::timeout(
        Duration::from_secs(5),
        w.switch(Some(&token), json!({ "plan_code": "business" })),
    )
    .await
    .expect("not held up by requests still arriving");
    assert_eq!(status, StatusCode::OK, "{out}");
    // a request that does not arrive in time is refused
    let mut hanging = hanging.into_iter();
    let first = hanging.next().unwrap().await.unwrap().unwrap();
    assert_eq!(
        answer(first).await,
        (
            StatusCode::REQUEST_TIMEOUT,
            json!({ "error": "too_slow", "detail": "The request took too long to arrive." })
        )
    );
    assert!(started.elapsed() >= Duration::from_secs(10));
    for h in hanging {
        h.abort();
    }
    assert_eq!(w.plan(tenant).await, "business");
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn switches_at_the_same_moment_keep_one_billing_row() {
    let w = world().await;
    // a race is not lost every time: several rounds, each with a new organisation
    for _ in 0..4 {
        let tenant = w.tenant(Some("10 days")).await;
        let (token, _) = w.member(Some(tenant), &["company_admin"]).await;
        let plans = ["professional", "business", "free", "professional", "business", "free"];
        let start = std::sync::Arc::new(tokio::sync::Barrier::new(plans.len()));
        let answers = futures_util::future::join_all(plans.iter().map(|plan| {
            let (state, token, start) = (w.state.clone(), token.clone(), start.clone());
            let body = json!({ "plan_code": plan });
            tokio::spawn(async move {
                start.wait().await;
                call(&state, "POST", URI, Some(&token), Some(body)).await
            })
        }))
        .await;
        for answer in &answers {
            let (status, out) = answer.as_ref().unwrap();
            assert_eq!(*status, StatusCode::OK, "{out}");
        }
        let billing = w.billing(tenant).await;
        assert_eq!(billing.len(), 1, "{billing:?}");
        // the plan and the billing row agree: whichever switch came last set both
        let plan = w.plan(tenant).await;
        let expected = (plan != "free").then_some(plan);
        assert_eq!(billing[0].2, expected);
    }
    w.done().await;
}

#[tokio::test]
async fn the_plan_does_not_change_when_the_billing_row_cannot_be() {
    let w = world().await;
    let tenant = w.tenant(Some("10 days")).await;
    let (token, _) = w.member(Some(tenant), &["company_admin"]).await;
    let (status, _) = w.switch(Some(&token), json!({ "plan_code": "professional" })).await;
    assert_eq!(status, StatusCode::OK);

    // someone else holds the billing row: the switch gives up (its lock wait is limited) and changes nothing
    let mut holder = w.admin.begin().await.unwrap();
    sqlx::query("select 1 from public.subscriptions where tenant_id = $1 and is_platform_billing for update")
        .bind(tenant)
        .execute(&mut *holder)
        .await
        .unwrap();
    let (status, out) = w.switch(Some(&token), json!({ "plan_code": "business" })).await;
    assert_eq!(
        (status, out),
        (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "internal_error" }))
    );
    holder.rollback().await.unwrap();
    assert_eq!(w.plan(tenant).await, "professional");
    assert_eq!(w.billing(tenant).await[0].2.as_deref(), Some("professional"));
    w.done().await;
}
