//! `seed-demo-data`: a company or platform administrator loads the sample data into their organisation
//! (`{ action: "load" }`, the default) or clears it (`{ action: "clear" }`).
//!
//! Ported from `supabase/functions/seed-demo-data`. Same requests and answers: the Settings page's Demo Data card
//! (load and clear) and the demo banner's "Clear demo data" read `success` and `error`.
//!
//! - Which action, and whether it is offered here, is decided first, before the caller: anything but `load` or
//!   `clear` is 400 `invalid_action`; `load` is 404 `not_found` in production unless `ALLOW_DEMO_SEED=true`
//!   (`Config::demo_seed_load_allowed`). `clear` is offered everywhere: onboarding fills a demo workspace in
//!   production too, and it must be possible to clear it there.
//! - Then the caller: signed in with a live session (the public key names nobody: 401), an organisation on their
//!   profile (400 `No tenant`), and `company_admin` or `platform_admin` (403 `forbidden`). The organisation is
//!   always the caller's own.
//! - `clear` asks `clear_demo_data` to remove every demo row of the organisation, the seed's notifications (by
//!   title) and the recorded outcome, in one transaction, or nothing and the reason: 200 `{ success, cleared }`,
//!   or 409 `{ success: false, error, reason, links, step, left }` (`error` is the sentence the app shows).
//! - `load` writes the sample set (`demo_seed`), all of it or none: 200 `{ success, demo_seeded, seed_status:
//!   "complete", inserted }`, or 500 `{ success: false, demo_seeded: false, seed_status: "failed", error,
//!   seed_failed, inserted }`, also when what failed was outside the seed itself (the checks, recording the
//!   outcome, the commit: `seed_failed` is then `{ _seed: reason }`).
//!
//! Different from the edge function, on purpose (see also `demo_seed`): a load is all or nothing (there is no
//! `partial` any more); a load into an organisation that already holds demo data, or while another load for it
//! is running, is refused with 409 and a sentence the app shows, and changes nothing; a refusal or failure never
//! carries the database's own words (they are logged); the request is read up to 4 KB (413 beyond); `POST` only.

use super::demo_seed::{self, Load};
use super::{FnError, SMALL_REQUEST_BYTES, has_any_role, read_body, service_transaction, signed_in, tenant_writable};
use crate::{AppState, auth::Caller, error::ApiError};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Action {
    Load,
    Clear,
}

/// The action a request body asks for: `load` when the body is not a JSON object or names none, `None` for
/// anything else (as `demoSeedRequestGate` read it).
fn action(body: &[u8]) -> Option<Action> {
    let parsed: Option<Value> = serde_json::from_slice(body).ok();
    match parsed.as_ref().and_then(Value::as_object).map(|o| o.get("action")) {
        None | Some(None) => Some(Action::Load),
        Some(Some(Value::String(a))) if a == "load" => Some(Action::Load),
        Some(Some(Value::String(a))) if a == "clear" => Some(Action::Clear),
        Some(Some(_)) => None,
    }
}

/// `POST /functions/v1/seed-demo-data`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    request: Request,
) -> Result<Json<Value>, FnError> {
    // ---- which action, and is it offered here -------------------------------------------------------------------
    let Some(body) = read_body(request, SMALL_REQUEST_BYTES).await else {
        return Err(FnError::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", None));
    };
    let Some(action) = action(&body) else {
        return Err(FnError::new(StatusCode::BAD_REQUEST, "invalid_action", None));
    };
    if action == Action::Load && !state.config.demo_seed_load_allowed() {
        return Err(FnError::new(StatusCode::NOT_FOUND, "not_found", None));
    }

    // ---- who is asking ------------------------------------------------------------------------------------------
    let who = signed_in(caller).ok_or_else(FnError::unauthorized)?;
    let mut tx = service_transaction(&state, who)
        .await?
        .ok_or_else(FnError::unauthorized)?;
    // The caller's organisation while their membership there is active (MPW1), not the bare profile column.
    let tenant: Option<Uuid> = sqlx::query_scalar("select public.get_user_tenant_id($1)")
        .bind(who.user_id)
        .fetch_one(&mut *tx)
        .await?;
    let Some(tenant) = tenant else {
        return Err(FnError::new(StatusCode::BAD_REQUEST, "No tenant", None));
    };
    // SEC6: not while the organisation's subscription has ended (read-only or closed), as the edge function
    tenant_writable(&mut tx, Some(tenant)).await?;
    // Loading and clearing are destructive enough to be an administrator's call, even outside production.
    if !has_any_role(&mut tx, who.user_id, &["company_admin", "platform_admin"]).await? {
        return Err(FnError::new(StatusCode::FORBIDDEN, "forbidden", None));
    }

    match action {
        Action::Clear => {
            let cleared: Result<Option<Value>, sqlx::Error> =
                sqlx::query_scalar("select public.clear_demo_data($1, $2, $3)")
                    .bind(tenant)
                    .bind(who.user_id)
                    .bind(demo_seed::notification_titles())
                    .fetch_one(&mut *tx)
                    .await;
            let result = match cleared {
                Ok(result) => result,
                Err(e) => {
                    tracing::error!(error = %e, tenant = %tenant, "seed-demo-data: clear failed");
                    return Err(FnError::with_body(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({ "success": false, "error": "Demo data couldn't be cleared: the request failed on the server." }),
                    ));
                }
            };
            if let Some(Value::Object(r)) = &result
                && r.get("success") == Some(&Value::Bool(false))
            {
                tracing::warn!(tenant = %tenant, reason = ?r.get("reason"), step = ?r.get("step"),
                               sqlstate = ?r.get("sqlstate"), error = ?r.get("error"), "seed-demo-data: clear refused");
            }
            tx.commit().await?;
            let (status, body) = describe_clear(result.as_ref());
            if status == StatusCode::OK {
                Ok(Json(body))
            } else {
                Err(FnError::with_body(status, body))
            }
        }
        // committed here when it all landed; any failure comes back as a failed load, worded plainly
        Action::Load => match demo_seed::load_committed(&state, tx, tenant, who.user_id).await {
            Load::Busy => Err(FnError::with_body(
                StatusCode::CONFLICT,
                json!({ "success": false, "demo_seeded": false, "reason": "already_running",
                        "error": "Demo data is already being loaded into this workspace. Wait a moment, then reload the page." }),
            )),
            Load::AlreadyLoaded => Err(FnError::with_body(
                StatusCode::CONFLICT,
                json!({ "success": false, "demo_seeded": false, "reason": "already_loaded",
                        "error": "This workspace already has demo data. Clear it first, then load it again." }),
            )),
            Load::Done(outcome) if outcome.complete => Ok(Json(json!({
                "success": true,
                "demo_seeded": true,
                "seed_status": "complete",
                "inserted": outcome.inserted,
            }))),
            Load::Done(outcome) => Err(FnError::with_body(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({
                    "success": false,
                    "demo_seeded": false,
                    "seed_status": outcome.status(),
                    "error": outcome.message,
                    "seed_failed": outcome.failed,
                    "inserted": outcome.inserted,
                }),
            )),
        },
    }
}

/// A number or text from `clear_demo_data`'s answer, as JavaScript would put it in a sentence.
fn shown(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => "undefined".into(),
        Some(v) => v.to_string(),
    }
}

/// Why `clear_demo_data` was refused a delete, in plain words from the SQLSTATE it reported. Its own message is the
/// database's and is logged, not shown.
fn refusal_reason(sqlstate: Option<&str>) -> &'static str {
    match sqlstate {
        Some("23503") => "other records still refer to them",
        Some("42501" | "P0001") => "refused by a data rule",
        Some("57014" | "55P03") => "the database took too long",
        _ => "the database refused it",
    }
}

/// The answer to a `clear_demo_data` result (`describeDemoClear` in the edge function): success only when the
/// database reports the organisation cleared; a refusal says what stopped it, and that nothing was removed (the
/// function rolls a refused clear back).
fn describe_clear(res: Option<&Value>) -> (StatusCode, Value) {
    let Some(res) = res
        .and_then(Value::as_object)
        .filter(|r| r.get("success").is_some_and(Value::is_boolean))
    else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "success": false, "error": "Demo data couldn't be cleared: the database gave no answer." }),
        );
    };
    let field = |k: &str| res.get(k).filter(|v| !v.is_null());
    if res.get("success") == Some(&Value::Bool(true)) {
        return (
            StatusCode::OK,
            json!({ "success": true, "cleared": field("deleted").cloned().unwrap_or_else(|| json!({})) }),
        );
    }
    let reason = field("reason").and_then(Value::as_str);
    let label = |v: Option<&Value>| demo_seed::label(&shown(v));
    let error = match reason {
        Some("real_records_linked") => {
            let parts: Vec<String> = field("links")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|l| {
                    let rows = l.get("rows");
                    let one = rows.and_then(Value::as_f64) == Some(1.0);
                    format!(
                        "{} {} not tagged DEMO {} linked to demo {}",
                        shown(rows),
                        label(l.get("table")),
                        if one { "is" } else { "are" },
                        label(l.get("references"))
                    )
                })
                .collect();
            let parts = if parts.is_empty() {
                "real records are linked to demo records".to_string()
            } else {
                parts.join("; ")
            };
            format!(
                "Demo data wasn't cleared: {parts}. Real records are never removed with the demo data: delete them or \
                 move them off the demo records, then clear again. Nothing was removed."
            )
        }
        Some("rows_left") => {
            let left: Vec<String> = field("left")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
                .map(|(t, n)| format!("{} {}", shown(Some(n)), demo_seed::label(t)))
                .collect();
            let left = if left.is_empty() {
                "unknown".to_string()
            } else {
                left.join(", ")
            };
            format!("Demo data wasn't cleared: some demo records couldn't be removed ({left}). Nothing was removed.")
        }
        _ => {
            let what = match field("step").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                Some(step) => demo_seed::label(step),
                None => "the demo data".to_string(),
            };
            let why = refusal_reason(field("sqlstate").and_then(Value::as_str));
            format!("Demo data wasn't cleared: removing {what} was refused ({why}). Nothing was removed.")
        }
    };
    (
        StatusCode::CONFLICT,
        json!({
            "success": false,
            "error": error,
            "reason": reason.unwrap_or("delete_refused"),
            "links": field("links").cloned().unwrap_or_else(|| json!([])),
            "step": field("step").cloned().unwrap_or(Value::Null),
            "left": field("left").cloned().unwrap_or_else(|| json!({})),
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn actions() {
        for (body, expected) in [
            (&b""[..], Some(Action::Load)),
            (b"not json", Some(Action::Load)),
            (b"[]", Some(Action::Load)),
            (b"{}", Some(Action::Load)),
            (br#"{"action":"load"}"#, Some(Action::Load)),
            (br#"{"action":"clear"}"#, Some(Action::Clear)),
            (br#"{"action":"Clear"}"#, None),
            (br#"{"action":null}"#, None),
            (br#"{"action":1}"#, None),
        ] {
            assert_eq!(action(body), expected, "{}", String::from_utf8_lossy(body));
        }
    }

    #[test]
    fn clear_answers() {
        let (status, body) = describe_clear(Some(&json!({ "success": true, "deleted": { "clients": 6 } })));
        assert_eq!(
            (status, body),
            (StatusCode::OK, json!({ "success": true, "cleared": { "clients": 6 } }))
        );
        let (status, body) = describe_clear(None);
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            body["error"],
            "Demo data couldn't be cleared: the database gave no answer."
        );
        assert_eq!(
            describe_clear(Some(&json!({ "deleted": {} }))).0,
            StatusCode::INTERNAL_SERVER_ERROR
        );

        let links = json!([{ "table": "client_shifts", "column": "client_id", "references": "clients", "rows": 1 },
                           { "table": "invoices", "column": "partner_id", "references": "partners", "rows": 3 }]);
        let (status, body) = describe_clear(Some(
            &json!({ "success": false, "reason": "real_records_linked", "links": links, "deleted": {} }),
        ));
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(
            body,
            json!({
                "success": false,
                "error": "Demo data wasn't cleared: 1 shifts not tagged DEMO is linked to demo clients; 3 invoices not tagged DEMO are linked to demo partners. Real records are never removed with the demo data: delete them or move them off the demo records, then clear again. Nothing was removed.",
                "reason": "real_records_linked",
                "links": links,
                "step": null,
                "left": {},
            })
        );

        let (_, body) = describe_clear(Some(
            &json!({ "success": false, "reason": "rows_left", "left": { "clients": 2 }, "step": "verify" }),
        ));
        assert_eq!(
            body["error"],
            "Demo data wasn't cleared: some demo records couldn't be removed (2 clients). Nothing was removed."
        );

        // the database's own words are not passed on
        let (status, body) = describe_clear(Some(&json!({
            "success": false, "reason": "delete_refused", "step": "clients",
            "error": "update or delete on table \"clients\" violates foreign key constraint \"x_fkey\" on table \"y\"",
            "sqlstate": "23503", "left": {}, "deleted": {}
        })));
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(
            body["error"],
            "Demo data wasn't cleared: removing clients was refused (other records still refer to them). Nothing was removed."
        );
        assert_eq!(body["step"], "clients");
        let (_, body) = describe_clear(Some(&json!({ "success": false, "error": "boom" })));
        assert_eq!(
            (body["reason"].as_str(), body["error"].as_str()),
            (
                Some("delete_refused"),
                Some(
                    "Demo data wasn't cleared: removing the demo data was refused (the database refused it). Nothing was removed."
                )
            )
        );
        let (_, body) = describe_clear(Some(
            &json!({ "success": false, "reason": "delete_refused", "step": "tenant_settings", "sqlstate": "42501" }),
        ));
        assert_eq!(
            body["error"],
            "Demo data wasn't cleared: removing the recorded seed outcome was refused (refused by a data rule). Nothing was removed."
        );
    }
}
