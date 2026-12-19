//! The ported server-side functions, end to end: sign in, then call `/functions/v1/<name>` as the app does.

use crate::common;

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

/// Run a test's change to a shared table's definition (its triggers) without holding up other tests: a DDL statement
/// waiting for a table's lock holds up every query on that table behind it, so each try waits at most 200 ms, and
/// it is tried again until it gets through.
async fn ddl(admin: &PgPool, sql: &str) {
    for attempt in 0.. {
        let mut tx = admin.begin().await.unwrap();
        sqlx::query("select set_config('lock_timeout', '200ms', true)")
            .execute(&mut *tx)
            .await
            .unwrap();
        match sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string()))
            .execute(&mut *tx)
            .await
        {
            Ok(_) => return tx.commit().await.unwrap(),
            Err(e) if e.as_database_error().and_then(|d| d.code()).as_deref() == Some("55P03") && attempt < 600 => {
                drop(tx);
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            Err(e) => panic!("{sql}: {e}"),
        }
    }
}

#[tokio::test]
async fn a_new_login_creates_its_organisation() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    let name = unique("Acme Care & Support");
    let body = json!({ "company_name": name, "full_name": "Ada Owner", "selected_capabilities": ["care.ndis", "care.childcare"] });
    // (childcare is no longer a segment: asking for it is asking for nothing)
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
        // (the plan allows three segments; the product has two an organisation can start with)
        ("multi_segment", "business", -1, 41, 2, Some("multi_segment")),
        ("enterprise", "professional", 24, 29, 2, Some("professional")),
        ("platinum", "free", 4, 9, 1, None),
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
    ddl(
        &admin,
        &format!(
            "create function public.{fn_name}() returns trigger language plpgsql as $$ begin \
           if new.user_id = '{}' then raise exception 'forced failure for a test'; end if; return new; end $$; \
         create trigger {fn_name} before insert on public.user_roles for each row execute function public.{fn_name}();",
            a.id
        ),
    )
    .await;
    let name = unique("Half Made");
    let (status, out) = onboard(&state, Some(&bearer), json!({ "company_name": name })).await;
    ddl(
        &admin,
        &format!("drop trigger {fn_name} on public.user_roles; drop function public.{fn_name}();"),
    )
    .await;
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

/// The titles of the sample notifications (the seed's own; "Clear demo data" removes them by title).
const SEED_TITLES: [&str; 3] = [
    "Welcome to your demo workspace",
    "Demo: 2 onboarding submissions awaiting review",
    "Demo: 1 invoice overdue",
];

/// A demo workspace's sample data, its recorded outcome, and the login that made it, removed. The organisation and
/// its audit trail stay, as for every onboarding test here.
async fn remove_demo_workspace(admin: &PgPool, tenant: Uuid, user: Uuid) {
    let cleared: Value = sqlx::query_scalar("select public.clear_demo_data($1, null, $2)")
        .bind(tenant)
        .bind(&SEED_TITLES[..])
        .fetch_one(admin)
        .await
        .unwrap();
    assert_eq!(cleared["success"], true, "{cleared}");
    for sql in [
        "delete from public.notifications where tenant_id = $1",
        "delete from public.tenant_settings where tenant_id = $1",
        "delete from public.subscriptions where tenant_id = $1",
        "delete from public.tenant_capabilities where tenant_id = $1",
    ] {
        sqlx::query(sql).bind(tenant).execute(admin).await.unwrap();
    }
    for sql in [
        "delete from public.user_roles where user_id = $1",
        "delete from auth.sessions where user_id = $1",
        "delete from auth.users where id = $1",
    ] {
        sqlx::query(sql).bind(user).execute(admin).await.unwrap();
    }
}

/// How many demo participants and invoices an organisation holds, and its recorded seed outcome's status.
async fn demo_state(admin: &PgPool, tenant: Uuid) -> (i64, i64, Option<String>) {
    sqlx::query_as(
        "select (select count(*) from public.clients where tenant_id = $1 and is_demo_data), \
                (select count(*) from public.invoices where tenant_id = $1 and is_demo_data), \
                (select settings -> 'demo_seed' ->> 'status' from public.tenant_settings where tenant_id = $1)",
    )
    .bind(tenant)
    .fetch_one(admin)
    .await
    .unwrap()
}

/// A trigger on `public.tenant_settings` that refuses to record a complete sample-data load for the organisation
/// named `company` (made by the onboarding about to run), with words that must not reach the caller. Returns its
/// name, for `drop_trigger`.
async fn refuse_complete_record(admin: &PgPool, company: &str) -> String {
    let name = format!("refuse_record_{}", Uuid::new_v4().simple());
    ddl(admin, &format!(
        "create function public.{name}() returns trigger language plpgsql as $$ begin \
           if new.settings -> 'demo_seed' ->> 'status' = 'complete' \
              and exists (select 1 from public.tenants t where t.id = new.tenant_id and t.name = '{company}') then \
             raise exception 'internal detail for a test'; end if; return new; end $$; \
         create trigger {name} before insert or update on public.tenant_settings for each row execute function public.{name}();"
    )).await;
    name
}

async fn drop_trigger(admin: &PgPool, table: &str, name: &str) {
    ddl(
        admin,
        &format!("drop trigger {name} on public.{table}; drop function public.{name}();"),
    )
    .await;
}

/// In production too (where `seed-demo-data` loads nothing unless `ALLOW_DEMO_SEED=true`): a new organisation that
/// asks for a demo workspace gets one, as the edge function gave it. On the free plan, with its one care programme,
/// the sample incidents are not reported to a regulator (migration 20261217120000), and "Clear demo data" works.
#[tokio::test]
async fn a_demo_workspace_gets_the_sample_data() {
    let mut config = common::config();
    config.environment = "production".into();
    assert!(!config.demo_seed_load_allowed());
    let (state, admin) = (common::state_with(config, 2).await, admin().await);
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    let (status, out) = onboard(
        &state,
        Some(&bearer),
        json!({ "company_name": unique("Demo Co"), "seed_demo_data": true }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["success"], true);
    assert_eq!(out["capabilities_enabled"], json!(["care.ndis"]));
    assert_eq!(
        (
            &out["demo_seeded"],
            &out["seed_status"],
            &out["seed_error"],
            &out["seed_failed"]
        ),
        (&json!(true), &json!("complete"), &Value::Null, &Value::Null)
    );
    let tenant: Uuid = out["tenant_id"].as_str().unwrap().parse().unwrap();
    assert_eq!(demo_state(&admin, tenant).await, (6, 8, Some("complete".into())));
    let (filed, alerts): (i64, i64) = sqlx::query_as(
        "select (select count(*) from public.regulatory_notifications where tenant_id = $1), \
                (select count(*) from public.notifications where tenant_id = $1 and title like 'Reportable incident%')",
    )
    .bind(tenant)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(
        (filed, alerts),
        (0, 0),
        "nothing is reported to a regulator for sample data"
    );

    // the new administrator can clear it there, through the app's own path
    let (status, cleared) = call(
        &state,
        "POST",
        "/functions/v1/seed-demo-data",
        Some(&bearer),
        Some(json!({ "action": "clear" })),
    )
    .await;
    assert_eq!(
        (status, &cleared["success"], &cleared["cleared"]["incidents"]),
        (StatusCode::OK, &json!(true), &json!(4)),
        "{cleared}"
    );
    assert_eq!(demo_state(&admin, tenant).await, (0, 0, None));
    remove_demo_workspace(&admin, tenant, a.id).await;
}

#[tokio::test]
async fn a_failed_sample_data_load_keeps_the_organisation() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    // invoices come late in the seed, after participants, workers and shifts
    let fn_name = format!("fail_invoice_{}", a.id.simple());
    ddl(
        &admin,
        &format!(
            "create function public.{fn_name}() returns trigger language plpgsql as $$ begin \
           if new.created_by = '{}' then raise exception 'internal detail for a test'; end if; return new; end $$; \
         create trigger {fn_name} before insert on public.invoices for each row execute function public.{fn_name}();",
            a.id
        ),
    )
    .await;
    let (status, out) = onboard(
        &state,
        Some(&bearer),
        json!({ "company_name": unique("Demo Co"), "seed_demo_data": true }),
    )
    .await;
    ddl(
        &admin,
        &format!("drop trigger {fn_name} on public.invoices; drop function public.{fn_name}();"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["success"], true, "the organisation is made");
    assert_eq!(
        (
            &out["demo_seeded"],
            &out["seed_status"],
            &out["seed_error"],
            &out["seed_failed"]
        ),
        (
            &json!(false),
            &json!("failed"),
            &json!("The sample data couldn't be loaded: invoices (refused by a data rule)"),
            &json!({ "invoices": "refused by a data rule" })
        )
    );
    assert!(!out.to_string().contains("internal detail"));
    let tenant: Uuid = out["tenant_id"].as_str().unwrap().parse().unwrap();
    assert_eq!(
        demo_state(&admin, tenant).await,
        (0, 0, Some("failed".into())),
        "none of the sample set is kept, and the failure is recorded for the demo banner"
    );
    let (linked,): (Option<Uuid>,) = sqlx::query_as("select tenant_id from public.profiles where id = $1")
        .bind(a.id)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(linked, Some(tenant));
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.user_roles where user_id = $1 and role = 'company_admin'",
            a.id
        )
        .await,
        1
    );
    remove_demo_workspace(&admin, tenant, a.id).await;
}

#[tokio::test]
async fn a_sample_data_failure_outside_the_seed_is_reported_and_recorded() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    // the whole set is written, then recording it as complete is refused (as a lock timeout or a guard would)
    let company = unique("Demo Co");
    let refusal = refuse_complete_record(&admin, &company).await;
    let (status, out) = onboard(
        &state,
        Some(&bearer),
        json!({ "company_name": company, "seed_demo_data": true }),
    )
    .await;
    drop_trigger(&admin, "tenant_settings", &refusal).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["success"], true, "the organisation is made");
    assert_eq!(
        (
            &out["demo_seeded"],
            &out["seed_status"],
            &out["seed_error"],
            &out["seed_failed"]
        ),
        (
            &json!(false),
            &json!("failed"),
            &json!("The sample data couldn't be loaded: seeding stopped (refused by a data rule)"),
            &json!({ "_seed": "refused by a data rule" })
        )
    );
    assert!(!out.to_string().contains("internal detail"));
    let tenant: Uuid = out["tenant_id"].as_str().unwrap().parse().unwrap();
    assert_eq!(
        demo_state(&admin, tenant).await,
        (0, 0, Some("failed".into())),
        "none of the sample set is kept, and the failure is recorded for the demo banner"
    );
    remove_demo_workspace(&admin, tenant, a.id).await;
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

#[tokio::test]
async fn every_kind_of_provisioned_login_is_refused() {
    let (state, admin) = (state(2).await, admin().await);
    // a member of a business (a subcontractor's or firm's login): written without its parent rows, then removed
    let member = account(&admin).await;
    let mut tx = admin.begin().await.unwrap();
    sqlx::query("set local session_replication_role = replica")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "insert into public.business_entity_members (entity_id, user_id, role) values (gen_random_uuid(), $1, 'owner')",
    )
    .bind(member.id)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    // a dedicated auditor login that holds no role row
    let auditor = account(&admin).await;
    sqlx::query("insert into public.auditor_accounts (user_id, source) values ($1, 'auditor_role')")
        .bind(auditor.id)
        .execute(&admin)
        .await
        .unwrap();

    for (name, who) in [("business member", &member), ("auditor login", &auditor)] {
        let bearer = token(&state, who).await;
        let company = unique("Escape");
        let (status, out) = onboard(&state, Some(&bearer), json!({ "company_name": company })).await;
        assert_eq!(
            (status, out["error"].as_str()),
            (StatusCode::FORBIDDEN, Some("portal_account_cannot_onboard")),
            "{name}"
        );
        // the wizard reloads when it sees these words in a refusal; this one must not trigger that
        let detail = out["detail"].as_str().unwrap().to_lowercase();
        assert!(
            !detail.contains("already") && !detail.contains("exists"),
            "{name}: {detail}"
        );
        let (made,): (i64,) = sqlx::query_as("select count(*) from public.tenants where name = $1")
            .bind(&company)
            .fetch_one(&admin)
            .await
            .unwrap();
        assert_eq!(made, 0, "{name}");
        assert_eq!(
            count(
                &admin,
                "select count(*) from public.user_roles where user_id = $1",
                who.id
            )
            .await,
            0,
            "{name}"
        );
    }
    sqlx::query("delete from public.business_entity_members where user_id = $1")
        .bind(member.id)
        .execute(&admin)
        .await
        .unwrap();
}

#[tokio::test]
async fn input_is_bounded_and_read_as_the_wizard_sends_it() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    let too_long = "x".repeat(201);
    let refused = [
        (
            "201 characters",
            json!({ "company_name": too_long }),
            "Company name is too long or has characters that can't be used",
        ),
        (
            "a control character",
            json!({ "company_name": "Acme\u{0}Care" }),
            "Company name is too long or has characters that can't be used",
        ),
        (
            "only spaces",
            json!({ "company_name": "     " }),
            "Company name required (min 2 chars)",
        ),
        (
            "one character of several bytes",
            json!({ "company_name": "日" }),
            "Company name required (min 2 chars)",
        ),
        (
            "one character after trimming",
            json!({ "company_name": "  A  " }),
            "Company name required (min 2 chars)",
        ),
        (
            "a fractional ABN",
            json!({ "company_name": "Acme", "abn": 5182475355.6 }),
            "invalid_abn",
        ),
        (
            "a negative ABN",
            json!({ "company_name": "Acme", "abn": -51824753556i64 }),
            "invalid_abn",
        ),
    ];
    for (name, body, error) in refused {
        let (status, out) = onboard(&state, Some(&bearer), body).await;
        assert_eq!(
            (status, out["error"].as_str()),
            (StatusCode::BAD_REQUEST, Some(error)),
            "{name}"
        );
    }
    // two characters that are several bytes each are two characters; the name is stored trimmed; a plan that is
    // not text is the free plan; a whole-number ABN written with a decimal point is that ABN; the residential
    // segment is never switched on at sign-up, even when asked for first
    let body = json!({
        "company_name": "  日本  ",
        "plan": 7,
        "abn": 51824753556.0,
        "selected_capabilities": ["care.aged_care_residential", "care.aged_care"],
    });
    let (status, out) = onboard(&state, Some(&bearer), body).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["plan"], "free");
    let tenant: Uuid = out["tenant_id"].as_str().unwrap().parse().unwrap();
    let (name, abn, trial_matches): (String, Option<String>, bool) = sqlx::query_as(
        "select t.name, t.abn, (select s.trial_ends_at = t.trial_ends_at from public.subscriptions s where s.tenant_id = t.id) \
           from public.tenants t where t.id = $1",
    )
    .bind(tenant)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(
        (name.as_str(), abn.as_deref(), trial_matches),
        ("日本", Some("51824753556"), true)
    );
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.tenant_capabilities where tenant_id = $1 and enabled",
            tenant
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.tenant_capabilities where tenant_id = $1",
            tenant
        )
        .await,
        3
    );
}

#[tokio::test]
async fn a_step_that_may_fail_does_not_undo_the_organisation_and_the_service_role_does_not_linger() {
    let (state, admin) = (state(1).await, admin().await); // one pooled connection: whatever is left on it would show
    let a = account(&admin).await;
    let bearer = token(&state, &a).await;
    let company = unique("No Subscription");
    let fn_name = format!("fail_sub_{}", a.id.simple());
    ddl(&admin, &format!(
        "create function public.{fn_name}() returns trigger language plpgsql as $$ begin \
           if new.created_by = '{}' then raise exception 'forced failure for a test'; end if; return new; end $$; \
         create trigger {fn_name} before insert on public.subscriptions for each row execute function public.{fn_name}();",
        a.id
    )).await;
    let (status, out) = onboard(&state, Some(&bearer), json!({ "company_name": company })).await;
    ddl(
        &admin,
        &format!("drop trigger {fn_name} on public.subscriptions; drop function public.{fn_name}();"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let tenant: Uuid = out["tenant_id"].as_str().unwrap().parse().unwrap();
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.subscriptions where tenant_id = $1",
            tenant
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.tenant_capabilities where tenant_id = $1",
            tenant
        )
        .await,
        3,
        "the next step still ran"
    );
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.user_roles where user_id = $1",
            a.id
        )
        .await,
        1
    );

    // the one connection the service has, after a success and after a refusal: plain login role, no limits left
    onboard(&state, Some(&bearer), json!({ "company_name": "A" })).await;
    onboard(&state, Some(&bearer), json!({ "company_name": unique("Again") })).await;
    let (role, user, lock_timeout): (String, String, String) =
        sqlx::query_as("select current_setting('role'), current_user::text, current_setting('lock_timeout')")
            .fetch_one(&state.pool)
            .await
            .unwrap();
    assert_eq!(
        (role.as_str(), user.as_str(), lock_timeout.as_str()),
        ("none", "authenticator", "8s")
    );
}

#[tokio::test]
async fn the_rate_limit_check_reads_its_input_leniently() {
    let state = state(1).await;
    let ask = |body: Value| {
        let state = state.clone();
        async move { call(&state, "POST", "/functions/v1/rate-limit", None, Some(body)).await }
    };
    // no identifier, an empty one and one of the wrong type are all counted together as "anonymous"
    let who = Uuid::new_v4();
    let first = ask(json!({ "action": "password_reset" })).await.1["remaining"]
        .as_i64()
        .unwrap();
    assert_eq!(
        ask(json!({ "action": "demo_request", "identifier": "" })).await.1["remaining"],
        first - 1
    );
    assert_eq!(
        ask(json!({ "action": "login", "identifier": 7 })).await.1["remaining"],
        first - 2
    );
    // an action of the wrong type is an ordinary action, still counted
    let (status, body) = ask(json!({ "action": ["login"], "identifier": format!("odd-{who}") })).await;
    assert_eq!(
        (status, &body),
        (StatusCode::OK, &json!({ "allowed": true, "remaining": 99 }))
    );
    // identifiers that differ only past the length limit share a count
    let long = format!("{who}{}", "x".repeat(400));
    assert_eq!(
        ask(json!({ "action": "login", "identifier": format!("{long}A") }))
            .await
            .1["remaining"],
        19
    );
    assert_eq!(
        ask(json!({ "action": "login", "identifier": format!("{long}B") }))
            .await
            .1["remaining"],
        18
    );
}
