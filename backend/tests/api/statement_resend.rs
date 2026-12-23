//! `mportal-statement-resend`: a participant or full-access family member asks for a month's statement by email.

use crate::common;

use axum::http::StatusCode;
use chrono::NaiveDate;
use common::*;
use protectorcare_api::AppState;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

struct World {
    state: AppState,
    admin: PgPool,
}

struct Participant {
    tenant: Uuid,
    client: Uuid,
    email: String,
    token: String,
    session: Uuid,
    /// The first of this month, in the organisation's own time.
    month: NaiveDate,
}

async fn world() -> World {
    World {
        state: state(3).await,
        admin: admin().await,
    }
}

impl World {
    /// An organisation, a participant with a portal login, and a completed shift this month and last.
    async fn participant(&self) -> Participant {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug, plan) values ($1, 'Harbour Care', $2, 'business')")
            .bind(tenant)
            .bind(format!("stmt-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        let (account, session) = live_session(&self.admin).await;
        let client: Uuid = sqlx::query_scalar(
            "insert into public.clients (tenant_id, name, segment, status, plan_management_type, user_id) \
             values ($1, 'Sarah O''Neil & Sons', 'ndis', 'active', 'self_managed', $2) returning id",
        )
        .bind(tenant)
        .bind(account.id)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        let month: NaiveDate =
            sqlx::query_scalar("select date_trunc('month', (now() at time zone public.tenant_tz($1))::date)::date")
                .bind(tenant)
                .fetch_one(&self.admin)
                .await
                .unwrap();
        sqlx::query(
            "insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, service_type) \
             values ($1, $2, $3, '09:00', '12:00', 'completed', 'Community access'), \
                    ($1, $2, ($3 - interval '1 month')::date, '09:00', '11:00', 'completed', 'Community access')",
        )
        .bind(tenant)
        .bind(client)
        .bind(month)
        .execute(&self.admin)
        .await
        .unwrap();
        Participant {
            tenant,
            client,
            email: account.email,
            token: sign(&claims(account.id, session), SECRET),
            session,
            month,
        }
    }

    async fn ask(&self, state: &AppState, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(
            state,
            "POST",
            "/functions/v1/mportal-statement-resend",
            token,
            Some(body),
        )
        .await
    }

    async fn request(&self, id: &str) -> (String, Value) {
        sqlx::query_as("select status, payload from public.portal_requests where id = $1::uuid")
            .bind(id)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    async fn queued(&self, request: &str) -> Vec<Value> {
        sqlx::query_scalar(
            "select q.message from public.email_send_log l \
               join pgmq.q_transactional_emails q on q.message ->> 'message_id' = l.message_id \
              where l.status = 'pending' and l.metadata ->> 'ref_id' = $1",
        )
        .bind(request)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }
}

#[tokio::test]
async fn a_participant_gets_this_months_statement_by_email() {
    let w = world().await;
    let p = w.participant().await;
    let (status, out) = w
        .ask(
            &w.state,
            Some(&p.token),
            json!({ "month": p.month.format("%Y-%m-%d").to_string() }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let request = out["request_id"].as_str().unwrap().to_string();
    assert_eq!(
        out,
        json!({ "ok": true, "request_id": request, "status": "queued", "emailed_to": p.email,
                "delivery_configured": false, "request_status": "pending" })
    );
    // queued, but sending is not set up here: the request stays with the care team, who are told why
    let (state, payload) = w.request(&request).await;
    assert_eq!(state, "pending");
    assert_eq!(payload["email_problem"], "email_delivery_not_configured");
    let queued = w.queued(&request).await;
    assert_eq!(queued.len(), 1);
    let message = &queued[0];
    assert_eq!(message["message_id"], payload["message_id"]);
    assert_eq!(message["to"], json!(p.email));
    let label = p.month.format("%B %Y").to_string();
    let (provider,): (String,) =
        sqlx::query_as("select coalesce(public._mportal_brand($1) ->> 'provider_name', 'Your provider')")
            .bind(p.tenant)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(message["subject"], format!("{provider} — {label} statement"));
    assert_eq!(message["from"], format!("{provider} <noreply@notify.prtcas.com.au>"));
    assert_eq!(
        (&message["tenant_id"], &message["label"]),
        (&json!(p.tenant), &json!("statement-resend"))
    );
    let html = message["html"].as_str().unwrap();
    assert!(
        html.contains(&format!("{label} statement")) && html.contains("Sarah O&#39;Neil &amp; Sons"),
        "{html}"
    );
    assert!(html.contains("Community access"));
    let _ = p.client;

    // the same month again within ten minutes is refused by the database, as before
    let (status, out) = w
        .ask(
            &w.state,
            Some(&p.token),
            json!({ "month": p.month.format("%Y-%m-%d").to_string() }),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "request_already_open" }))
    );
}

#[tokio::test]
async fn where_sending_is_set_up_the_request_is_completed() {
    let w = world().await;
    let p = w.participant().await;
    let mut config = config();
    config.ses_access_key_id = Some("AKIDEXAMPLE".into());
    config.ses_secret_access_key = Some("secret".into());
    let with_ses = state_with(config, 2).await;
    let last_month = (p.month - chrono::Months::new(1)).format("%Y-%m-%d").to_string();
    let (status, out) = w.ask(&with_ses, Some(&p.token), json!({ "month": last_month })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        (&out["delivery_configured"], &out["request_status"]),
        (&json!(true), &json!("actioned"))
    );
    let (state, payload) = w.request(out["request_id"].as_str().unwrap()).await;
    assert_eq!((state.as_str(), &payload["auto_completed"]), ("actioned", &json!(true)));
}

#[tokio::test]
async fn the_month_is_checked() {
    let w = world().await;
    let p = w.participant().await;
    let token = Some(p.token.as_str());
    for month in [
        json!("2026-02-30"),
        json!("July 2026"),
        json!("2026-7-1"),
        json!(20260701),
        Value::Null,
    ] {
        let (status, out) = w.ask(&w.state, token, json!({ "month": month })).await;
        assert_eq!(
            (status, out),
            (StatusCode::BAD_REQUEST, json!({ "error": "invalid_month" })),
            "{month}"
        );
    }
    let next = (p.month + chrono::Months::new(1)).format("%Y-%m-%d").to_string();
    let (status, out) = w.ask(&w.state, token, json!({ "month": next })).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "invalid_month" })),
        "a future month"
    );
    let old = (p.month - chrono::Months::new(25)).format("%Y-%m-%d").to_string();
    let (status, out) = w.ask(&w.state, token, json!({ "month": old })).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "invalid_month" })),
        "over two years ago"
    );
    let empty = (p.month - chrono::Months::new(5)).format("%Y-%m-%d").to_string();
    let (status, out) = w.ask(&w.state, token, json!({ "month": empty })).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "no_statement_for_month" }))
    );
    let (status, out) = call(&w.state, "POST", "/functions/v1/mportal-statement-resend", token, None).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "invalid_json" }))
    );
}

#[tokio::test]
async fn only_a_portal_user_with_a_live_session_may_ask() {
    let w = world().await;
    let p = w.participant().await;
    let body = json!({ "month": p.month.format("%Y-%m-%d").to_string() });
    for token in [None, Some(ANON_KEY), Some("not-a-token")] {
        let (status, out) = w.ask(&w.state, token, body.clone()).await;
        assert_eq!(
            (status, out),
            (StatusCode::UNAUTHORIZED, json!({ "error": "unauthenticated" })),
            "{token:?}"
        );
    }
    // a member of staff is not a portal user
    let (staff, session) = live_session(&w.admin).await;
    sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
        .bind(staff.id)
        .bind(p.tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    let staff_token = sign(&claims(staff.id, session), SECRET);
    let (status, out) = w.ask(&w.state, Some(&staff_token), body.clone()).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "not_a_portal_user" }))
    );
    // signed out
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(p.session)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w.ask(&w.state, Some(&p.token), body).await;
    assert_eq!(
        (status, out),
        (StatusCode::UNAUTHORIZED, json!({ "error": "unauthenticated" }))
    );
    let (n,): (i64,) = sqlx::query_as("select count(*) from public.portal_requests where client_id = $1")
        .bind(p.client)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(n, 0, "nothing was filed");
}

#[tokio::test]
async fn a_statement_that_cannot_be_queued_is_left_with_the_care_team() {
    let w = world().await;
    let p = w.participant().await;
    let function = format!("refuse_{}", Uuid::new_v4().simple());
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "create function public.{function}() returns trigger language plpgsql as $$ begin \
           if new.message ->> 'to' = '{}' then raise exception 'queue refused for a test'; end if; return new; end $$; \
         create trigger {function} before insert on pgmq.q_transactional_emails for each row execute function public.{function}();",
        p.email
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, out) = w
        .ask(
            &w.state,
            Some(&p.token),
            json!({ "month": p.month.format("%Y-%m-%d").to_string() }),
        )
        .await;
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "drop trigger {function} on pgmq.q_transactional_emails; drop function public.{function}();"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{out}");
    let request = out["request_id"].as_str().unwrap().to_string();
    assert_eq!(
        out,
        json!({ "ok": false, "request_id": request, "error": "email_not_queued", "request_status": "pending" })
    );
    let (state, payload) = w.request(&request).await;
    assert_eq!(
        (state.as_str(), &payload["email_problem"]),
        ("pending", &json!("enqueue_failed"))
    );
    assert!(w.queued(&request).await.is_empty());
    let (status,): (String,) = sqlx::query_as(
        "select status from public.email_send_log where metadata ->> 'ref_id' = $1 order by created_at desc, (status = 'pending') limit 1",
    )
    .bind(&request)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(status, "dlq");
}

#[tokio::test]
async fn family_members_need_full_access() {
    let w = world().await;
    let p = w.participant().await;
    let body = json!({ "month": p.month.format("%Y-%m-%d").to_string() });
    let mut tokens = Vec::new();
    for scope in ["care", "full"] {
        let (account, session) = live_session(&w.admin).await;
        let family: Uuid = sqlx::query_scalar(
            "insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id) \
             values ($1, $2, $3, 'Karen', 'Mother', true, $4) returning id",
        )
        .bind(p.tenant)
        .bind(p.client)
        .bind(&account.email)
        .bind(account.id)
        .fetch_one(&w.admin)
        .await
        .unwrap();
        if scope == "full" {
            // the participant grants it, as in the app
            let (status, out) = call(
                &w.state,
                "POST",
                "/rest/v1/rpc/mportal_set_family_access",
                Some(&p.token),
                Some(json!({ "_family_id": family, "_scope": "full" })),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{out}");
        }
        tokens.push((scope, account.email, sign(&claims(account.id, session), SECRET)));
    }
    let (_, _, care) = &tokens[0];
    let (status, out) = w.ask(&w.state, Some(care), body.clone()).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "family_access_care_only" }))
    );
    let (filed,): (i64,) = sqlx::query_as("select count(*) from public.portal_requests where client_id = $1")
        .bind(p.client)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(filed, 0, "a refusal files nothing");
    let (_, email, full) = &tokens[1];
    let (status, out) = w.ask(&w.state, Some(full), body).await;
    assert_eq!((status, &out["emailed_to"]), (StatusCode::OK, &json!(email)), "{out}");
}

#[tokio::test]
async fn a_plan_managed_statement_carries_no_amounts() {
    let w = world().await;
    let p = w.participant().await;
    sqlx::query("update public.clients set plan_management_type = 'plan_managed' where id = $1")
        .bind(p.client)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w
        .ask(
            &w.state,
            Some(&p.token),
            json!({ "month": p.month.format("%Y-%m-%d").to_string() }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let queued = w.queued(out["request_id"].as_str().unwrap()).await;
    let (html, text) = (queued[0]["html"].as_str().unwrap(), queued[0]["text"].as_str().unwrap());
    assert!(
        html.contains("Invoices for these services go to your plan manager."),
        "{html}"
    );
    assert!(
        !html.contains("Amount") && !html.contains('$') && !text.contains('$'),
        "{html}"
    );
}

#[tokio::test]
async fn a_refusal_the_app_does_not_know_is_not_passed_on() {
    let w = world().await;
    let p = w.participant().await;
    // the database refuses with a reason of its own, not one of those the app words
    let function = format!("refuse_{}", Uuid::new_v4().simple());
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "create function public.{function}() returns trigger language plpgsql as $$ begin \
           if new.client_id = '{}' then raise exception 'internal detail: table x, row y'; end if; return new; end $$; \
         create trigger {function} before insert on public.portal_requests for each row execute function public.{function}();",
        p.client
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, out) = w
        .ask(
            &w.state,
            Some(&p.token),
            json!({ "month": p.month.format("%Y-%m-%d").to_string() }),
        )
        .await;
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "drop trigger {function} on public.portal_requests; drop function public.{function}();"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        (status, out),
        (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "request_failed" }))
    );
}
