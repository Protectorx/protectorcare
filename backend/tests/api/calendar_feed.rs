//! `calendar-feed`: a private calendar at `/functions/v1/calendar-feed/<token>.ics`, end to end. What a feed holds is
//! the database's (`calendar_feed_ics`, pinned in calendar_feeds_regression.sql and
//! closed_org_api_and_feeds_regression.sql); here, that the route serves it as such for an organisation whose
//! subscription has ended (SEC6, Q57).

use crate::common;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

struct Fetched {
    status: StatusCode,
    content_type: String,
    body: String,
}

async fn fetch(state: &AppState, token: &str) -> Fetched {
    let req = Request::builder()
        .uri(format!("/functions/v1/calendar-feed/{token}.ics"))
        .body(Body::empty())
        .unwrap();
    let res = app(state.clone()).oneshot(req).await.unwrap();
    let status = res.status();
    let content_type = res
        .headers()
        .get(header::CONTENT_TYPE)
        .map(|v| v.to_str().unwrap().to_string())
        .unwrap_or_default();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    Fetched {
        status,
        content_type,
        body: String::from_utf8(bytes.to_vec()).unwrap(),
    }
}

async fn exec(admin: &PgPool, sql: &str, tenant: Uuid) {
    sqlx::query(sqlx::AssertSqlSafe(sql.to_string()))
        .bind(tenant)
        .execute(admin)
        .await
        .unwrap();
}

async fn access(admin: &PgPool, tenant: Uuid) -> String {
    sqlx::query_scalar("select public.tenant_access_state($1)")
        .bind(tenant)
        .fetch_one(admin)
        .await
        .unwrap()
}

/// A worker's live feed of their own shifts, with one shift tomorrow (with Robin). Returns the organisation and the
/// feed's token.
async fn worker_feed(admin: &PgPool) -> (Uuid, String) {
    let tenant = Uuid::new_v4();
    sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Harbour Care', $2)")
        .bind(tenant)
        .bind(format!("feed-{tenant}"))
        .execute(admin)
        .await
        .unwrap();
    let worker = account(admin).await;
    sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
        .bind(worker.id)
        .bind(tenant)
        .execute(admin)
        .await
        .unwrap();
    let employee: Uuid = sqlx::query_scalar(
        "insert into public.employees (tenant_id, full_name, user_id) values ($1, 'Wendy Worker', $2) returning id",
    )
    .bind(tenant)
    .bind(worker.id)
    .fetch_one(admin)
    .await
    .unwrap();
    let client: Uuid = sqlx::query_scalar(
        "insert into public.clients (tenant_id, name, city) values ($1, 'Robin Example', 'Newtown') returning id",
    )
    .bind(tenant)
    .fetch_one(admin)
    .await
    .unwrap();
    // the shift with the schema's triggers off, as other fixtures are (its gates want a whole roster set up)
    let mut tx = admin.begin().await.unwrap();
    sqlx::query("set local session_replication_role = replica")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) \
         values ($1, $2, $3, current_date + 1, '09:00', '11:00', 'scheduled')",
    )
    .bind(tenant)
    .bind(client)
    .bind(employee)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let token = format!(
        "pcf_{}{}",
        Uuid::new_v4().simple(),
        &Uuid::new_v4().simple().to_string()[..11]
    );
    sqlx::query(
        "insert into public.calendar_feeds (tenant_id, kind, employee_id, token_hash, token_hint, created_by) \
         values ($1, 'worker', $2, encode(digest($3, 'sha256'), 'hex'), right($3, 4), $4)",
    )
    .bind(tenant)
    .bind(employee)
    .bind(&token)
    .bind(worker.id)
    .execute(admin)
    .await
    .unwrap();
    (tenant, token)
}

#[tokio::test]
async fn a_closed_organisations_feed_shows_a_notice_instead_of_its_shifts() {
    let state = state(4).await;
    let admin = admin().await;
    let (tenant, token) = worker_feed(&admin).await;
    let shows_shift = |f: &Fetched| f.body.contains("\r\nSUMMARY:Shift with Robin\r\n");
    let shows_notice = |f: &Fetched| f.body.contains("\r\nSUMMARY:ProtectorCare calendar stopped\r\n");

    let open = fetch(&state, &token).await;
    assert_eq!(open.status, StatusCode::OK, "{}", open.body);
    assert_eq!(open.content_type, "text/calendar; charset=utf-8");
    assert!(shows_shift(&open) && !shows_notice(&open), "{}", open.body);

    // read-only: reads go on, so the feed does too
    exec(
        &admin,
        "update public.tenants set plan = 'professional', trial_ends_at = now() - interval '40 days' where id = $1",
        tenant,
    )
    .await;
    assert_eq!(access(&admin, tenant).await, "read_only");
    let read_only = fetch(&state, &token).await;
    assert_eq!(read_only.status, StatusCode::OK);
    assert!(shows_shift(&read_only) && !shows_notice(&read_only), "{}", read_only.body);

    // closed: still a calendar (an error would leave the last events on the phone), with only the notice
    exec(
        &admin,
        "insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at) \
         values ($1, 'trial_ended', now() - interval '39 days', now() - interval '9 days')",
        tenant,
    )
    .await;
    assert_eq!(access(&admin, tenant).await, "closed");
    let closed = fetch(&state, &token).await;
    assert_eq!(closed.status, StatusCode::OK, "{}", closed.body);
    assert_eq!(closed.content_type, "text/calendar; charset=utf-8");
    assert!(closed.body.starts_with("BEGIN:VCALENDAR\r\n") && closed.body.ends_with("END:VCALENDAR\r\n"));
    assert!(shows_notice(&closed) && !shows_shift(&closed), "{}", closed.body);
    assert_eq!(closed.body.matches("BEGIN:VEVENT").count(), 1, "{}", closed.body);
    assert!(!closed.body.contains("Robin") && !closed.body.contains("Newtown"), "{}", closed.body);
    // the feed is not stopped: renewed before the purge, the shifts come back
    let revoked: bool = sqlx::query_scalar(
        "select revoked_at is not null from public.calendar_feeds where token_hash = encode(digest($1, 'sha256'), 'hex')",
    )
    .bind(&token)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(!revoked);
    exec(&admin, "delete from public.tenant_lapse_windows where tenant_id = $1", tenant).await;
    exec(
        &admin,
        "update public.tenants set trial_ends_at = now() + interval '30 days' where id = $1",
        tenant,
    )
    .await;
    let renewed = fetch(&state, &token).await;
    assert!(shows_shift(&renewed) && !shows_notice(&renewed), "{}", renewed.body);

    // a token that opens no feed is the same not-found, closed or not
    let unknown = fetch(&state, &format!("pcf_{}", "A".repeat(43))).await;
    assert_eq!(unknown.status, StatusCode::NOT_FOUND);
}
