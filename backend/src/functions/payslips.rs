//! `generate-payslip` (a payslip to view or print) and `deliver-payslips` (payslips emailed to employees).
//!
//! Ported from the edge functions of the same names; the slip itself is `crate::payslip`, the email
//! `crate::tracked_email`. Same requests and answers, except as listed.
//!
//! Who may have a payslip. Pay is sensitive, so belonging to the organisation is not enough (a support worker
//! could otherwise read colleagues' pay by trying entry ids):
//!
//! - `generate-payslip`: an administrator or manager (`platform_admin`, `company_admin`, `manager`) of the
//!   entry's organisation, or the employee whose payslip it is, signed in on the web or through the mobile app's
//!   PIN session (`worker_session_token`, checked by `worker_mobile_validate_session`).
//! - `deliver-payslips`: an administrator or manager, for a run of their own organisation.
//!
//! Neither gives a payslip for a run whose figures can still change: only `approved`, `paid` or `finalised`
//! runs (and, for email, only once approved).
//!
//! Different from the edge functions, on purpose:
//!
//! - Both need payroll switched on and in the organisation's plan, 403 `module_not_enabled` otherwise (SEC6).
//!   Emailing payslips is an action, so `deliver-payslips` also needs the subscription open
//!   (`module_active_for_tenant`). Opening one is a read, so `generate-payslip` still works in the 30-day read-only
//!   window after the subscription ends (`module_readable_for_tenant`), and stops once that window has closed.
//! - `generate-payslip` works for administrators and managers again. The edge function read a `tenant_id`
//!   column that `user_roles` does not have, so its role check always failed and only an employee's own payslip
//!   could be generated (the Payroll page's "Print payslip" answered 403).
//! - `generate-payslip` checks who is asking before anything else, and answers an entry the caller may not have
//!   exactly as one that does not exist (404 `Payroll entry not found`; the edge function said 403 `Access
//!   denied`). The edge function looked the entry up first, so anyone could learn whether an entry id existed
//!   and whether its run was finalised. An invalid mobile session is still 403 `Access denied`.
//! - The view is recorded in `audit_logs` in the same transaction, and no slip is given if it cannot be. The
//!   edge function ignored a failure to record it.
//! - "Issued on" is the date in the organisation's own time zone (it was the date in UTC).
//! - For email, the check for an earlier send and the queueing are one transaction under a lock on the entry
//!   (see `tracked_email`), so two deliveries at the same moment, automatic or Resend, do not both queue a
//!   payslip; and an automatic delivery moments after a Resend to the same address reports it instead of
//!   sending again. A Resend to a corrected address goes at once.
//!
//! As before, the payment date on a slip is the UTC date of the run's approval (a run approved before about 10
//! or 11 in the morning in Sydney shows the day before). It is kept so the slip matches the edge function's.

use super::{FnError, has_any_role, service_transaction, signed_in};
use crate::payslip::{build_html, data_from_entry};
use crate::tracked_email::{self, Prior, TrackedEmail};
use crate::{AppState, auth::Caller, email_dispatch, error::ApiError};
use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use chrono::NaiveDate;
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

const SENDER_DOMAIN: &str = "notify.prtcas.com.au";
const PAYROLL_ROLES: [&str; 3] = ["platform_admin", "company_admin", "manager"];
const FINALISED: [&str; 3] = ["approved", "paid", "finalised"];
/// The most entries one request may name.
const MAX_ENTRIES: usize = 500;
/// A re-send this soon after another request for the same entry reports that request instead.
const RESEND_WINDOW_SECONDS: i64 = 60;

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

fn internal(what: &'static str) -> impl Fn(sqlx::Error) -> FnError {
    move |e| {
        tracing::error!(error = %e, "{what} failed on a database error");
        error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
    }
}

/// The entry, its run, its employee and its organisation, each as the JSON of its row.
struct Entry {
    id: Uuid,
    tenant_id: Uuid,
    employee_id: Option<Uuid>,
    run_status: Option<String>,
    entry: Value,
    run: Value,
    employee: Value,
}

/// Everything a slip needs from the organisation: its name and ABN, its branding, and today's date there.
async fn organisation(
    tx: &mut Transaction<'_, Postgres>,
    tenant: Uuid,
) -> Result<(Value, Option<Value>, NaiveDate), sqlx::Error> {
    let (organisation, today): (Value, NaiveDate) = sqlx::query_as(
        "select coalesce((select jsonb_build_object('name', t.name, 'legal_name', t.legal_name, 'abn', t.abn) \
                            from public.tenants t where t.id = $1), 'null'::jsonb), \
                coalesce((select (now() at time zone z.name)::date from public.tenants t \
                            join pg_timezone_names z on z.name = t.timezone where t.id = $1), \
                         (now() at time zone 'Australia/Sydney')::date)",
    )
    .bind(tenant)
    .fetch_one(&mut **tx)
    .await?;
    // The logo is decoration: if branding cannot be read the slip has none (and says nothing false).
    let mut savepoint = sqlx::Acquire::begin(&mut **tx).await?;
    let branding = match sqlx::query_as::<_, (Option<Value>,)>("select public._tenant_branding($1)")
        .bind(tenant)
        .fetch_one(&mut *savepoint)
        .await
    {
        Ok((branding,)) => {
            savepoint.commit().await?;
            branding
        }
        Err(e) => {
            tracing::error!(error = %e, "payslip branding unavailable");
            savepoint.rollback().await?;
            None
        }
    };
    Ok((organisation, branding, today))
}

// ---- generate-payslip -------------------------------------------------------------------------------------------

/// `POST /functions/v1/generate-payslip` with `{ payroll_entry_id, worker_session_token? }`: `{ html,
/// employee_name, run_number }`.
pub(crate) async fn generate(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    body: Bytes,
) -> Result<Json<Value>, FnError> {
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let Some(entry_id) = body
        .get("payroll_entry_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return Err(error(StatusCode::BAD_REQUEST, "payroll_entry_id required"));
    };
    let mobile = body
        .get("worker_session_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let db = internal("generate-payslip");

    // Who is asking, before anything about the entry is looked at.
    enum Asker {
        Web(Uuid),
        Mobile { tenant: Uuid, employee: Uuid },
    }
    let (asker, mut tx) = match mobile {
        Some(token) => {
            let mut tx = state.pool.begin().await.map_err(&db)?;
            as_service(&mut tx).await.map_err(&db)?;
            let session: Option<(Uuid, Uuid)> = sqlx::query_as(
                "select tenant_id, employee_id from public.worker_mobile_validate_session($1) \
                  where tenant_id is not null and employee_id is not null",
            )
            .bind(token)
            .fetch_optional(&mut *tx)
            .await
            .map_err(&db)?;
            let Some((tenant, employee)) = session else {
                return Err(error(StatusCode::FORBIDDEN, "Access denied"));
            };
            // the session's use is recorded even when the request goes no further (as the database function does)
            tx.commit().await.map_err(&db)?;
            let mut tx = state.pool.begin().await.map_err(&db)?;
            as_service(&mut tx).await.map_err(&db)?;
            (Asker::Mobile { tenant, employee }, tx)
        }
        None => {
            let Ok(caller) = caller else {
                return Err(error(StatusCode::UNAUTHORIZED, "Invalid token"));
            };
            let Some(who) = caller.signed_in else {
                return Err(error(StatusCode::UNAUTHORIZED, "Unauthorized"));
            };
            let tx = service_transaction(&state, who)
                .await
                .map_err(&db)?
                .ok_or_else(|| error(StatusCode::UNAUTHORIZED, "Invalid token"))?;
            (Asker::Web(who.user_id), tx)
        }
    };

    // An entry the caller may not have is answered as one that does not exist, so nobody learns which ids are real.
    let not_found = || error(StatusCode::NOT_FOUND, "Payroll entry not found");
    let Some(found) = entry(&mut tx, entry_id).await.map_err(&db)? else {
        return Err(not_found());
    };
    let audit_user: Option<Uuid> = match asker {
        Asker::Mobile { tenant, employee } => {
            if tenant != found.tenant_id || Some(employee) != found.employee_id {
                return Err(not_found());
            }
            sqlx::query_scalar("select user_id from public.employees where id = $1")
                .bind(employee)
                .fetch_optional(&mut *tx)
                .await
                .map_err(&db)?
                .flatten()
        }
        Asker::Web(user) => {
            let (same_tenant, own): (bool, bool) = sqlx::query_as(
                "select coalesce((select p.tenant_id = $2 from public.profiles p where p.id = $1), false), \
                        exists (select 1 from public.employees e where e.id = $3 and e.user_id = $1 and e.tenant_id = $2)",
            )
            .bind(user)
            .bind(found.tenant_id)
            .bind(found.employee_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(&db)?;
            if !same_tenant {
                return Err(not_found());
            }
            let payroll = has_any_role(&mut tx, user, &PAYROLL_ROLES).await.map_err(&db)?;
            if !payroll && !own {
                return Err(not_found());
            }
            Some(user)
        }
    };
    // SEC6: payslips come from the payroll module, only while the organisation's payroll records are readable
    // (switched on, in its plan, and not past the read-only window after its subscription ended), as the payroll
    // tables themselves require.
    if !payroll_readable(&mut tx, found.tenant_id).await.map_err(&db)? {
        return Err(error(StatusCode::FORBIDDEN, "module_not_enabled"));
    }
    // a draft payslip is a preview: handing one out leaves a record of figures that may still change
    if !found.run_status.as_deref().is_some_and(|s| FINALISED.contains(&s)) {
        return Err(error(StatusCode::CONFLICT, "payroll_run_not_finalised"));
    }

    let (tenant, branding, today) = organisation(&mut tx, found.tenant_id).await.map_err(&db)?;
    let data = data_from_entry(
        &found.entry,
        &found.run,
        &tenant,
        &found.employee,
        branding.as_ref(),
        today,
    );
    let html = build_html(&data);
    sqlx::query(
        "insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id) \
         values ($1, $2, 'payslip_generated', 'payroll_entry', $3)",
    )
    .bind(found.tenant_id)
    .bind(audit_user)
    .bind(found.id)
    .execute(&mut *tx)
    .await
    .map_err(&db)?;
    tx.commit().await.map_err(&db)?;
    Ok(Json(json!({
        "html": html,
        "employee_name": data.emp_name,
        "run_number": found.run.get("run_number").cloned().unwrap_or(Value::Null),
    })))
}

async fn as_service(tx: &mut Transaction<'_, Postgres>) -> Result<(), sqlx::Error> {
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '15s', true), \
                set_config('lock_timeout', '5s', true), set_config('jit', 'off', true)",
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn entry(tx: &mut Transaction<'_, Postgres>, id: &str) -> Result<Option<Entry>, sqlx::Error> {
    let Ok(id) = Uuid::parse_str(id) else { return Ok(None) };
    type Row = (Uuid, Option<Uuid>, Option<String>, Value, Value, Value);
    let row: Option<Row> = sqlx::query_as(
        "select e.tenant_id, e.employee_id, r.status, to_jsonb(e), \
                coalesce(jsonb_build_object('run_number', r.run_number, 'period_start', r.period_start, \
                         'period_end', r.period_end, 'status', r.status, 'approved_at', r.approved_at, \
                         'payment_date', r.payment_date), 'null'::jsonb), \
                coalesce(jsonb_build_object('full_name', m.full_name, 'department', m.department, \
                         'schads_level', m.schads_level, 'super_fund_name', m.super_fund_name), 'null'::jsonb) \
           from public.payroll_entries e \
           left join public.payroll_runs r on r.id = e.payroll_run_id \
           left join public.employees m on m.id = e.employee_id \
          where e.id = $1",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(
        row.map(|(tenant_id, employee_id, run_status, entry, run, employee)| Entry {
            id,
            tenant_id,
            employee_id,
            run_status,
            entry,
            run,
            employee,
        }),
    )
}

// ---- deliver-payslips -------------------------------------------------------------------------------------------

/// What happened to one entry's payslip.
fn outcome(entry: Uuid, status: &str, message_id: Option<Option<String>>, error: Option<&str>) -> Value {
    let mut o = Map::new();
    o.insert("entry_id".into(), json!(entry));
    o.insert("status".into(), json!(status));
    if let Some(id) = message_id {
        o.insert("message_id".into(), json!(id));
    }
    if let Some(e) = error {
        o.insert("error".into(), json!(e));
    }
    Value::Object(o)
}

/// `POST /functions/v1/deliver-payslips` with `{ run_id }` (automatic, when a run is paid: one email per entry,
/// ever) or `{ run_id, entry_ids, resend: true }` (the per-entry Resend: a deliberate new email each).
/// The organisation may use payroll now: switched on, in its plan (the platform organisation is exempt) and not expired
/// (`module_active_for_tenant`, migration 20261226060300, SEC6). The transaction runs as the service.
async fn payroll_active(tx: &mut Transaction<'_, Postgres>, tenant: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("select public.module_active_for_tenant($1, 'payroll')")
        .bind(tenant)
        .fetch_one(&mut **tx)
        .await
}

/// `generate-payslip` only reads: payroll switched on and in the plan, and the organisation not past its read-only
/// window (`module_readable_for_tenant`, migration 20261226060300, SEC6).
async fn payroll_readable(tx: &mut Transaction<'_, Postgres>, tenant: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("select public.module_readable_for_tenant($1, 'payroll')")
        .bind(tenant)
        .fetch_one(&mut **tx)
        .await
}

pub(crate) async fn deliver(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), FnError> {
    let db = internal("deliver-payslips");
    let caller = caller.map_err(|_| error(StatusCode::UNAUTHORIZED, "Unauthorized"))?;
    let who = signed_in(Ok(caller)).ok_or_else(|| error(StatusCode::UNAUTHORIZED, "Authentication required"))?;
    let mut tx = service_transaction(&state, who)
        .await
        .map_err(&db)?
        .ok_or_else(|| error(StatusCode::UNAUTHORIZED, "Unauthorized"))?;
    if !has_any_role(&mut tx, who.user_id, &PAYROLL_ROLES).await.map_err(&db)? {
        return Err(error(StatusCode::FORBIDDEN, "Admin/manager only"));
    }
    let tenant: Option<Uuid> = sqlx::query_scalar("select public.get_user_tenant_id($1)")
        .bind(who.user_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(&db)?;
    let Some(tenant) = tenant else {
        return Err(error(StatusCode::FORBIDDEN, "No tenant"));
    };
    // SEC6: as in generate.
    if !payroll_active(&mut tx, tenant).await.map_err(&db)? {
        return Err(error(StatusCode::FORBIDDEN, "module_not_enabled"));
    }

    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid JSON"));
    };
    let run_id = match body.get("run_id") {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        _ => return Err(error(StatusCode::BAD_REQUEST, "run_id required")),
    };
    let resend = body.get("resend") == Some(&Value::Bool(true));
    let entry_ids: Option<Vec<Uuid>> = match body.get("entry_ids") {
        None => None,
        Some(Value::Array(ids)) if !ids.is_empty() && ids.len() <= MAX_ENTRIES => {
            let mut parsed = Vec::with_capacity(ids.len());
            for id in ids {
                match id
                    .as_str()
                    .and_then(|s| Uuid::parse_str(s).ok())
                    .filter(|_| id.as_str().is_some_and(|s| s.len() == 36))
                {
                    Some(u) if !parsed.contains(&u) => parsed.push(u),
                    Some(_) => {}
                    None => {
                        return Err(error(
                            StatusCode::BAD_REQUEST,
                            "entry_ids must be 1–500 payroll entry ids",
                        ));
                    }
                }
            }
            Some(parsed)
        }
        Some(_) => {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "entry_ids must be 1–500 payroll entry ids",
            ));
        }
    };
    // a re-send always says who gets it
    if resend && entry_ids.is_none() {
        return Err(error(StatusCode::BAD_REQUEST, "entry_ids required to resend"));
    }

    let run: Option<(Value, String, bool)> = match Uuid::parse_str(&run_id) {
        Ok(run) => sqlx::query_as(
            "select jsonb_build_object('id', r.id, 'tenant_id', r.tenant_id, 'run_number', r.run_number, \
                    'period_start', r.period_start, 'period_end', r.period_end, 'status', r.status, \
                    'approved_at', r.approved_at, 'payment_date', r.payment_date), coalesce(r.status, ''), \
                    r.approved_at is not null \
               from public.payroll_runs r where r.id = $1 and r.tenant_id = $2",
        )
        .bind(run)
        .bind(tenant)
        .fetch_optional(&mut *tx)
        .await
        .map_err(&db)?,
        Err(_) => None,
    };
    let Some((run, run_status, approved)) = run else {
        return Err(error(StatusCode::NOT_FOUND, "run_not_found"));
    };
    // the same rule as generate-payslip: never a payslip for figures that can still change
    if !FINALISED.contains(&run_status.as_str()) || !approved {
        return Err(error(StatusCode::CONFLICT, "payroll_run_not_finalised"));
    }
    let (organisation, branding, today) = organisation(&mut tx, tenant).await.map_err(&db)?;
    let entries: Vec<(Uuid, Value, Value, Option<String>)> = sqlx::query_as(
        "select e.id, \
                jsonb_build_object('id', e.id, 'total_hours', e.total_hours, 'overtime_hours', e.overtime_hours, \
                    'gross_pay', e.gross_pay, 'tax_amount', e.tax_amount, 'super_amount', e.super_amount, \
                    'net_pay', e.net_pay, 'breakdown_json', e.breakdown_json), \
                coalesce(jsonb_build_object('full_name', m.full_name, 'email', m.email, 'department', m.department, \
                    'schads_level', m.schads_level, 'super_fund_name', m.super_fund_name), 'null'::jsonb), \
                nullif(m.email, '') \
           from public.payroll_entries e left join public.employees m on m.id = e.employee_id \
          where e.payroll_run_id = $1 and e.tenant_id = $2 and ($3::uuid[] is null or e.id = any($3)) \
          order by e.id",
    )
    .bind(Uuid::parse_str(&run_id).ok())
    .bind(tenant)
    .bind(entry_ids.as_deref())
    .fetch_all(&mut *tx)
    .await
    .map_err(&db)?;
    tx.commit().await.map_err(&db)?;
    if entry_ids.as_ref().is_some_and(|ids| ids.len() != entries.len()) {
        return Err(error(StatusCode::NOT_FOUND, "entry_not_in_run"));
    }

    let tenant_name = organisation
        .get("name")
        .and_then(Value::as_str)
        .filter(|n| !n.is_empty())
        .unwrap_or("ProtectorCare")
        .to_string();
    let field = |k: &str| {
        run.get(k)
            .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
            .unwrap_or_default()
    };
    let (run_number, period_start, period_end) = (field("run_number"), field("period_start"), field("period_end"));
    // Once started, a delivery runs to the end even if the caller hangs up (a closed tab, a dropped connection):
    // each entry is decided and recorded on its own, so a delivery cut short would leave some payslips sent and
    // others not, with nobody told.
    let (sender, run_for_task, run_id_for_task) = (who.user_id, run.clone(), run_id.clone());
    let task_state = state.clone();
    let delivery = tokio::spawn(async move {
        let (state, run, run_id, who_id) = (task_state, run_for_task, run_id_for_task, sender);
        let mut results = Vec::with_capacity(entries.len());
        for (entry_id, entry, employee, email) in entries {
            let Some(email) = email else {
                results.push(outcome(entry_id, "no_email", None, None));
                continue;
            };
            let data = data_from_entry(&entry, &run, &organisation, &employee, branding.as_ref(), today);
            let net = crate::payslip::to_fixed(data.net_pay, 2);
            let base_key = format!("payslip-{entry_id}");
            let mail = TrackedEmail {
                to: email,
                from: format!("{tenant_name} <noreply@{SENDER_DOMAIN}>"),
                sender_domain: SENDER_DOMAIN.into(),
                subject: format!("Your payslip — {run_number} ({period_start} to {period_end})"),
                html: build_html(&data),
                text: format!("Your payslip for {run_number} is attached. Net pay: ${net}."),
                label: "payslip".into(),
                idempotency_key: tracked_email::key(&base_key, resend.then(|| Uuid::new_v4().to_string()).as_deref()),
                ref_type: "payroll_entry",
                ref_id: entry_id,
                tenant_id: tenant,
                resend,
                requested_by: who_id,
                extra: Map::from_iter([("run_id".to_string(), json!(run_id))]),
            };
            results.push(send_one(&state, &mail, &base_key).await);
        }

        results
    });
    let results = delivery.await.map_err(|e| {
        tracing::error!(error = %e, "deliver-payslips: the delivery task failed");
        error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
    })?;

    let count = |status: &str| results.iter().filter(|r| r["status"] == status).count();
    let failed = count("failed");
    let mut answer = json!({
        "ok": failed == 0,
        "run_id": run_id,
        "resend": resend,
        "enqueued": count("queued"),
        "already_sent": count("already_sent"),
        "already_queued": count("already_queued"),
        "skipped_no_email": count("no_email"),
        "failed": failed,
        // queued mail leaves only where sending is set up: the screens must not call it sent
        "delivery_configured": email_dispatch::configured(&state),
        "results": results,
    });
    if failed > 0 {
        answer["error"] = json!(format!("{failed} payslip email(s) could not be queued"));
        return Ok((StatusCode::BAD_GATEWAY, Json(answer)));
    }
    Ok((StatusCode::OK, Json(answer)))
}

/// How one entry's email went.
enum Sent {
    /// Already sent or on its way: reported, not queued again.
    Before(Value),
    Queued(String),
    /// Could not be queued (recorded as such).
    NotQueued(sqlx::Error),
}

/// One entry: under a lock on the entry, check what has already happened, then record and queue, all in one
/// transaction. Automatic: one email per entry, ever (its key), and not one moments after another request for
/// it to the same address. Re-send: a new email, unless another request for it went to the same address moments
/// ago.
async fn send_one(state: &AppState, mail: &TrackedEmail, base_key: &str) -> Value {
    let attempt = async {
        let mut tx = state.pool.begin().await?;
        as_service(&mut tx).await?;
        tracked_email::lock(&mut tx, &format!("payroll_entry:{}", mail.ref_id)).await?;
        let prior = match mail.resend {
            true => Prior::Nothing,
            false => tracked_email::prior_by_key(&mut tx, base_key).await?,
        };
        let prior = match prior {
            Prior::Nothing => {
                tracked_email::recent_request(
                    &mut tx,
                    "payroll_entry",
                    mail.ref_id,
                    mail.tenant_id,
                    &mail.to,
                    RESEND_WINDOW_SECONDS,
                )
                .await?
            }
            known => known,
        };
        Ok::<_, sqlx::Error>(match prior {
            Prior::Sent(id) => Sent::Before(outcome(mail.ref_id, "already_sent", Some(id), None)),
            Prior::InFlight(id) => Sent::Before(outcome(mail.ref_id, "already_queued", Some(id), None)),
            Prior::Nothing => match tracked_email::enqueue(&mut tx, mail).await {
                Ok(id) => match tx.commit().await {
                    Ok(()) => Sent::Queued(id),
                    Err(e) => Sent::NotQueued(e),
                },
                Err(e) => Sent::NotQueued(e),
            },
        })
    };
    match attempt.await {
        Ok(Sent::Before(answer)) => answer,
        Ok(Sent::Queued(id)) => outcome(mail.ref_id, "queued", Some(Some(id)), None),
        Ok(Sent::NotQueued(e)) => {
            tracing::error!(error = %e, entry = %mail.ref_id, "payslip not queued");
            tracked_email::record_not_queued(state, mail, "the payslip could not be queued").await;
            outcome(mail.ref_id, "failed", None, Some("the payslip could not be queued"))
        }
        Err(e) => {
            tracing::error!(error = %e, entry = %mail.ref_id, "payslip: earlier sends not checked");
            outcome(mail.ref_id, "failed", None, Some("could not check for an earlier send"))
        }
    }
}
