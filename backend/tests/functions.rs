//! The ported server-side functions, end to end: sign in, then call `/functions/v1/<name>` as the app does.

mod common;

use axum::http::StatusCode;
use common::{Account, PASSWORD, account, admin, call, state};
use protectorcare_api::AppState;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

async fn token(state: &AppState, a: &Account) -> String {
    let body = json!({ "email": a.email, "password": PASSWORD });
    let (status, session) = call(state, "POST", "/auth/v1/token?grant_type=password", None, Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{session}");
    session["access_token"].as_str().unwrap().to_string()
}

async fn onboard(state: &AppState, bearer: Option<&str>, body: Value) -> (StatusCode, Value) {
    call(state, "POST", "/functions/v1/atomic-onboard", bearer, Some(body)).await
}

async fn count(admin: &PgPool, sql: &'static str, id: Uuid) -> i64 {
    let (n,): (i64,) = sqlx::query_as(sql).bind(id).fetch_one(admin).await.unwrap();
    n
}

fn unique(name: &str) -> String {
    format!("{name} {}", Uuid::new_v4().simple())
}

#[tokio::test]
async fn a_new_login_creates_its_organisation() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    let name = unique("Acme Care & Support");
    let body = json!({ "company_name": name, "full_name": "Ada Owner", "selected_capabilities": ["care.ndis", "care.childcare"] });
    let (status, out) = onboard(&state, Some(&bearer), body).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["success"], true);
    assert_eq!(out["plan"], "free");
    assert_eq!(out["plan_downgraded_from"], Value::Null);
    assert_eq!(
        out["capabilities_enabled"],
        json!(["care.ndis"]),
        "the free plan switches on one care segment"
    );
    assert_eq!(
        (&out["demo_seeded"], &out["seed_status"]),
        (&json!(false), &Value::Null)
    );
    assert!(
        out["slug"].as_str().unwrap().starts_with("acme-care-support-"),
        "{}",
        out["slug"]
    );
    let tenant: Uuid = out["tenant_id"].as_str().unwrap().parse().unwrap();

    // what exists afterwards
    let (plan, max_modules, trial_days): (String, i32, f64) = sqlx::query_as(
        "select plan::text, max_modules, extract(epoch from trial_ends_at - now())::float8 / 86400 from public.tenants where id = $1 and name = $2",
    )
    .bind(tenant)
    .bind(&name)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!((plan.as_str(), max_modules), ("free", 4));
    assert!((29.0..=30.1).contains(&trial_days), "a 30-day trial: {trial_days}");
    let (linked, full_name): (Option<Uuid>, Option<String>) =
        sqlx::query_as("select tenant_id, full_name from public.profiles where id = $1")
            .bind(a.id)
            .fetch_one(&admin)
            .await
            .unwrap();
    assert_eq!((linked, full_name.as_deref()), (Some(tenant), Some("Ada Owner")));
    let roles: Vec<(String,)> = sqlx::query_as("select role::text from public.user_roles where user_id = $1")
        .bind(a.id)
        .fetch_all(&admin)
        .await
        .unwrap();
    assert_eq!(roles, vec![("company_admin".to_string(),)]);

    // the modules are exactly the plan's own list from the schema, and the answer counts them
    let (same, enabled): (bool, i64) = sqlx::query_as(
        "select (select array_agg(module_id order by module_id) from public.tenant_modules where tenant_id = $1 and is_enabled) \
                = (select array_agg(m order by m) from unnest(public.plan_default_modules('free')) m), \
                (select count(*) from public.tenant_modules where tenant_id = $1 and is_enabled)",
    )
    .bind(tenant)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(same);
    assert_eq!((enabled, out["modules_enabled"].as_i64()), (9, Some(9)));

    let (status_, plan_code, platform, by): (String, Option<String>, bool, Option<Uuid>) = sqlx::query_as(
        "select status, plan_code, is_platform_billing, created_by from public.subscriptions where tenant_id = $1",
    )
    .bind(tenant)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(
        (status_.as_str(), plan_code, platform, by),
        ("trialing", None, true, Some(a.id))
    );
    let caps: Vec<(String, bool, bool)> = sqlx::query_as(
        "select capability, enabled, enabled_by is not null from public.tenant_capabilities where tenant_id = $1 order by capability",
    )
    .bind(tenant)
    .fetch_all(&admin)
    .await
    .unwrap();
    let expected = [
        ("care.aged_care", false, false),
        ("care.aged_care_residential", false, false),
        ("care.childcare", false, false),
        ("care.ndis", true, true),
    ];
    assert_eq!(caps, expected.map(|(c, e, b)| (c.to_string(), e, b)));

    // and through the app's own path the new admin now sees the organisation, and only it
    let (status, rows) = call(&state, "GET", "/rest/v1/tenants?select=id,name", Some(&bearer), None).await;
    assert_eq!(
        (status, &rows),
        (StatusCode::OK, &json!([{ "id": tenant, "name": name }]))
    );

    // a second attempt is told the organisation exists, and makes nothing new
    let (status, again) = onboard(&state, Some(&bearer), json!({ "company_name": unique("Second") })).await;
    assert_eq!(
        (status, again["tenant_id"].as_str()),
        (StatusCode::CONFLICT, Some(tenant.to_string().as_str()))
    );
    assert_eq!(again["error"], "User already has a workspace");
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.user_roles where user_id = $1",
            a.id
        )
        .await,
        1
    );
}

#[tokio::test]
async fn each_plan_gets_its_own_entitlements_and_enterprise_is_never_self_served() {
    let (state, admin) = (state(2).await, admin().await);
    // (asked for, tenant plan, module cap, modules, segments switched on of three asked, recorded plan code)
    let cases = [
        ("starter", "starter", 14, 19, 2, Some("starter")),
        ("professional", "professional", 24, 29, 2, Some("professional")),
        ("business", "business", -1, 41, 2, Some("business")),
        ("multi_segment", "business", -1, 41, 3, Some("multi_segment")),
        ("enterprise", "professional", 24, 29, 2, Some("professional")),
        ("platinum", "free", 4, 9, 3, None),
    ];
    for (asked, tenant_plan, cap, modules, segments, plan_code) in cases {
        let a = account(&admin).await;
        let bearer = token(&state, &a).await;
        let body = json!({
            "company_name": unique("Plan Test"),
            "plan": asked,
            "selected_capabilities": ["care.ndis", "care.aged_care", "care.childcare", "not.a.segment"],
        });
        let (status, out) = onboard(&state, Some(&bearer), body).await;
        assert_eq!(status, StatusCode::OK, "{asked}: {out}");
        let tenant: Uuid = out["tenant_id"].as_str().unwrap().parse().unwrap();
        assert_eq!(out["plan"], tenant_plan, "{asked}");
        assert_eq!(
            out["plan_downgraded_from"],
            if asked == "enterprise" {
                json!("enterprise")
            } else {
                Value::Null
            },
            "{asked}"
        );
        assert_eq!(out["modules_enabled"], modules, "{asked}");
        assert_eq!(
            out["capabilities_enabled"].as_array().unwrap().len(),
            segments,
            "{asked}"
        );
        let (plan, max_modules, same_modules, code): (String, i32, bool, Option<String>) = sqlx::query_as(
            "select t.plan::text, t.max_modules, \
                    (select array_agg(module_id order by module_id) from public.tenant_modules where tenant_id = t.id and is_enabled) \
                    = (select array_agg(m order by m) from unnest(public.plan_default_modules(t.plan::text)) m), \
                    (select plan_code from public.subscriptions where tenant_id = t.id) \
               from public.tenants t where t.id = $1",
        )
        .bind(tenant)
        .fetch_one(&admin)
        .await
        .unwrap();
        assert_eq!(
            (plan.as_str(), max_modules, same_modules, code.as_deref()),
            (tenant_plan, cap, true, plan_code),
            "{asked}"
        );
        let on = count(
            &admin,
            "select count(*) from public.tenant_capabilities where tenant_id = $1 and enabled",
            tenant,
        )
        .await;
        assert_eq!(on as usize, segments, "{asked}");
    }
}

#[tokio::test]
async fn requests_that_must_be_refused_create_nothing() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    let refused = [
        (
            "no name",
            json!({}),
            StatusCode::BAD_REQUEST,
            "Company name required (min 2 chars)",
        ),
        (
            "one-letter name",
            json!({ "company_name": "A" }),
            StatusCode::BAD_REQUEST,
            "Company name required (min 2 chars)",
        ),
        (
            "no known care segment",
            json!({ "company_name": "Acme", "selected_capabilities": ["nope", 7] }),
            StatusCode::BAD_REQUEST,
            "At least one valid capability required",
        ),
        (
            "an ABN that fails the checksum",
            json!({ "company_name": "Acme", "abn": "12 345 678 901" }),
            StatusCode::BAD_REQUEST,
            "invalid_abn",
        ),
        (
            "an ABN of the wrong length",
            json!({ "company_name": "Acme", "abn": "5182475355" }),
            StatusCode::BAD_REQUEST,
            "invalid_abn",
        ),
    ];
    for (name, body, status, error) in refused {
        let (got, out) = onboard(&state, Some(&bearer), body).await;
        assert_eq!((got, out["error"].as_str()), (status, Some(error)), "{name}");
    }
    let (status, out) = call(&state, "POST", "/functions/v1/atomic-onboard", Some(&bearer), None).await;
    assert_eq!(
        (status, out["error"].as_str()),
        (StatusCode::BAD_REQUEST, Some("invalid_request")),
        "no body"
    );

    // not signed in, a token that is not one, or a session that has ended
    let body = || json!({ "company_name": unique("Nobody") });
    for (name, bearer) in [
        ("no token", None),
        ("the public key", Some(common::ANON_KEY)),
        ("garbage", Some("abc")),
    ] {
        let (status, out) = onboard(&state, bearer, body()).await;
        assert_eq!(
            (status, out["error"].as_str()),
            (StatusCode::UNAUTHORIZED, Some("Unauthorized")),
            "{name}"
        );
    }
    assert_eq!(
        call(&state, "POST", "/auth/v1/logout", Some(&bearer), None).await.0,
        StatusCode::NO_CONTENT
    );
    let (status, _) = onboard(&state, Some(&bearer), body()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "signed out");

    // after all of that the login still has no organisation and no role
    let (tenant,): (Option<Uuid>,) = sqlx::query_as("select tenant_id from public.profiles where id = $1")
        .bind(a.id)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(tenant, None);
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.user_roles where user_id = $1",
            a.id
        )
        .await,
        0
    );

    // a login that already holds a role (a portal account) cannot make itself the admin of a new organisation
    let portal = account(&admin).await;
    sqlx::query("insert into public.user_roles (user_id, role) values ($1, 'viewer')")
        .bind(portal.id)
        .execute(&admin)
        .await
        .unwrap();
    let bearer = token(&state, &portal).await;
    let name = unique("Escape");
    let (status, out) = onboard(&state, Some(&bearer), json!({ "company_name": name })).await;
    assert_eq!(
        (status, out["error"].as_str()),
        (StatusCode::FORBIDDEN, Some("portal_account_cannot_onboard"))
    );
    let (made,): (i64,) = sqlx::query_as("select count(*) from public.tenants where name = $1")
        .bind(&name)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(made, 0);
    let roles: Vec<(String,)> = sqlx::query_as("select role::text from public.user_roles where user_id = $1")
        .bind(portal.id)
        .fetch_all(&admin)
        .await
        .unwrap();
    assert_eq!(roles, vec![("viewer".to_string(),)]);
}

#[tokio::test]
async fn a_valid_abn_is_stored_however_it_was_typed() {
    let (state, admin) = (state(2).await, admin().await);
    for typed in [
        json!("51 824 753 556"),
        json!("ABN 51-824-753-556"),
        json!(51824753556u64),
    ] {
        let a = account(&admin).await;
        let bearer = token(&state, &a).await;
        let (status, out) = onboard(
            &state,
            Some(&bearer),
            json!({ "company_name": unique("Abn Co"), "abn": typed }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{typed}: {out}");
        let tenant: Uuid = out["tenant_id"].as_str().unwrap().parse().unwrap();
        let (abn,): (Option<String>,) = sqlx::query_as("select abn from public.tenants where id = $1")
            .bind(tenant)
            .fetch_one(&admin)
            .await
            .unwrap();
        assert_eq!(abn.as_deref(), Some("51824753556"), "{typed}");
    }
}

#[tokio::test]
async fn onboarding_is_all_or_nothing() {
    let (state, admin) = (state(4).await, admin().await);

    // a failure after the organisation row is written leaves nothing behind
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    let fn_name = format!("fail_role_{}", a.id.simple());
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "create function public.{fn_name}() returns trigger language plpgsql as $$ begin \
           if new.user_id = '{}' then raise exception 'forced failure for a test'; end if; return new; end $$; \
         create trigger {fn_name} before insert on public.user_roles for each row execute function public.{fn_name}();",
        a.id
    )))
    .execute(&admin)
    .await
    .unwrap();
    let name = unique("Half Made");
    let (status, out) = onboard(&state, Some(&bearer), json!({ "company_name": name })).await;
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "drop trigger {fn_name} on public.user_roles; drop function public.{fn_name}();"
    )))
    .execute(&admin)
    .await
    .unwrap();
    assert_eq!(
        (status, &out),
        (StatusCode::INTERNAL_SERVER_ERROR, &json!({ "error": "internal_error" })),
        "no cause is told to the caller"
    );
    let (made,): (i64,) = sqlx::query_as("select count(*) from public.tenants where name = $1")
        .bind(&name)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(made, 0, "the organisation row was rolled back");
    let (tenant,): (Option<Uuid>,) = sqlx::query_as("select tenant_id from public.profiles where id = $1")
        .bind(a.id)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(tenant, None);
    // and the same login can then onboard normally
    assert_eq!(
        onboard(&state, Some(&bearer), json!({ "company_name": name })).await.0,
        StatusCode::OK
    );

    // the same login submitting twice at once gets exactly one organisation
    let b = account(&admin).await;
    let bearer = token(&state, &b).await;
    let mut tasks = Vec::new();
    for i in 0..6 {
        let (state, bearer) = (state.clone(), bearer.clone());
        tasks.push(tokio::spawn(async move {
            onboard(
                &state,
                Some(&bearer),
                json!({ "company_name": format!("Racer {i} {}", Uuid::new_v4().simple()) }),
            )
            .await
            .0
        }));
    }
    let mut statuses = Vec::new();
    for task in tasks {
        statuses.push(task.await.unwrap());
    }
    assert_eq!(
        statuses.iter().filter(|s| **s == StatusCode::OK).count(),
        1,
        "{statuses:?}"
    );
    assert_eq!(
        statuses.iter().filter(|s| **s == StatusCode::CONFLICT).count(),
        5,
        "{statuses:?}"
    );
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.user_roles where user_id = $1",
            b.id
        )
        .await,
        1
    );
    let (made,): (i64,) = sqlx::query_as("select count(*) from public.tenants where name like 'Racer %' and id in (select tenant_id from public.profiles where id = $1)")
        .bind(b.id)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(made, 1);
}

#[tokio::test]
async fn sample_data_is_reported_as_not_loaded() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    let (status, out) = onboard(
        &state,
        Some(&bearer),
        json!({ "company_name": unique("Demo Co"), "seed_demo_data": true }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        (&out["demo_seeded"], out["seed_status"].as_str()),
        (&json!(false), Some("failed"))
    );
    assert!(out["seed_error"].as_str().is_some_and(|m| !m.is_empty()));
}

#[tokio::test]
async fn the_rate_limit_check_counts_per_action_and_identifier() {
    let state = state(1).await;
    let who = format!("someone-{}@example.test", Uuid::new_v4());
    let ask = |action: &'static str, identifier: Option<String>| {
        let state = state.clone();
        async move {
            call(
                &state,
                "POST",
                "/functions/v1/rate-limit",
                None,
                Some(json!({ "action": action, "identifier": identifier })),
            )
            .await
        }
    };
    for n in 1..=20 {
        let (status, body) = ask("login", Some(who.clone())).await;
        assert_eq!(
            (status, &body),
            (StatusCode::OK, &json!({ "allowed": true, "remaining": 20 - n })),
            "attempt {n}"
        );
    }
    let (status, body) = ask("login", Some(who.clone())).await;
    assert_eq!(
        (status, &body),
        (
            StatusCode::TOO_MANY_REQUESTS,
            &json!({ "allowed": false, "remaining": 0 })
        )
    );
    // sign-up, password reset and demo requests share that allowance; another identifier and other actions do not
    assert_eq!(ask("signup", Some(who.clone())).await.0, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(ask("login", Some(format!("other-{who}"))).await.0, StatusCode::OK);
    let (status, body) = ask("search", Some(who.clone())).await;
    assert_eq!(
        (status, &body),
        (StatusCode::OK, &json!({ "allowed": true, "remaining": 99 }))
    );

    // a body it cannot read is let through: this check must never be what stops a form
    let (status, body) = call(&state, "POST", "/functions/v1/rate-limit", None, None).await;
    assert_eq!(
        (status, &body),
        (StatusCode::OK, &json!({ "allowed": true, "remaining": 100 }))
    );
    // a function that has not been ported answers 404 in the usual shape
    let (status, body) = call(&state, "POST", "/functions/v1/send-sms", None, Some(json!({}))).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::NOT_FOUND, Some("not_found"))
    );
}
