//! `atomic-onboard`: a newly signed-up login creates its organisation.
//!
//! Ported from `supabase/functions/atomic-onboard`. Same request, same answers. Two things are different by
//! design:
//!
//! - It is one database transaction. The organisation, the profile link, the admin role and everything a trigger
//!   seeds either all exist afterwards or none do; nothing is undone by hand.
//! - It holds no list of modules and no module caps. `tenants.plan` decides them: the schema seeds
//!   `plan_default_modules(plan)` by trigger and `plan_max_modules(plan)` gives the cap, so there is one list, in
//!   the database.
//!
//! Sample data (`seed_demo_data`) is loaded once the organisation exists and is committed, in a transaction of its
//! own (`demo_seed::load_as_service`: all of it or none). Its outcome is reported in the edge function's fields
//! (`demo_seeded`, `seed_status`, `seed_error`, `seed_failed`) and recorded on the organisation; a seed that fails
//! never undoes the organisation. Different: `seed_status` is never `partial`, and `seed_error` and `seed_failed`
//! are in plain words (`{ table: reason }`, or `{ _seed: reason }` when what failed was outside the seed itself),
//! never the database's. As before, this is not subject to `seed-demo-data`'s production setting: a new
//! organisation that asks for a demo workspace gets one.

use super::FnError;
use super::demo_seed::{self, Load};
use crate::{AppState, auth::Caller};
use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// Care segments an organisation can have. `care.aged_care_residential` always starts switched off: a home-care
/// provider must never be handed residential obligations at sign-up.
const ALL_CAPABILITIES: [&str; 3] = ["care.ndis", "care.aged_care", "care.aged_care_residential"];
const STARTS_DISABLED: &str = "care.aged_care_residential";
const DEFAULT_CAPABILITIES: [&str; 2] = ["care.ndis", "care.aged_care"];
const MAX_COMPANY_NAME_CHARS: usize = 200;

#[derive(Deserialize)]
pub(crate) struct Body {
    company_name: Option<String>,
    full_name: Option<String>,
    plan: Option<Value>,
    #[serde(default)]
    seed_demo_data: bool,
    selected_capabilities: Option<Vec<Value>>,
    abn: Option<Value>,
}

/// The entitlement plan (`tenants.plan`) for a billing plan code. `multi_segment` is retired and resolves to
/// Business. The other place this mapping lives is the payments webhook; change both together.
fn tenant_plan_for(code: &str) -> Option<&'static str> {
    Some(match code {
        "free" => "free",
        "starter" => "starter",
        "professional" => "professional",
        "business" | "multi_segment" => "business",
        "enterprise" => "enterprise",
        _ => return None,
    })
}

/// How many care segments a billing plan code may switch on. `None` is no limit.
fn capability_limit(code: &str) -> Option<usize> {
    match code {
        "free" => Some(1),
        "starter" | "professional" | "business" => Some(2),
        "multi_segment" => Some(3),
        _ => None,
    }
}

struct Plan {
    /// What goes in `tenants.plan`.
    tenant_plan: &'static str,
    /// The billing code recorded on the trial subscription and used for the segment limit.
    billing_code: String,
    /// Enterprise was asked for and refused: it is sold, never self-provisioned.
    clamped_from_enterprise: bool,
}

fn resolve_plan(requested: &str) -> Plan {
    let mapped = tenant_plan_for(requested);
    if mapped == Some("enterprise") {
        return Plan {
            tenant_plan: "professional",
            billing_code: "professional".into(),
            clamped_from_enterprise: true,
        };
    }
    // an unknown code is the free plan in every respect, its one-segment limit included
    Plan {
        tenant_plan: mapped.unwrap_or("free"),
        billing_code: if mapped.is_some() {
            requested.to_string()
        } else {
            "free".into()
        },
        clamped_from_enterprise: false,
    }
}

fn claim_refusal(reason: &str) -> &'static str {
    match reason {
        "email_not_confirmed" => {
            "Confirm your email address first, using the link we sent you, then finish setting up."
        }
        "not_prtcas_email" => {
            "That ABN belongs to Protector & Care Advocacy Services. Only its support login can join it this way. Check the ABN, or leave it blank to set up your own organisation."
        }
        "invite_required" => {
            "Protector & Care Advocacy Services is on ProtectorCare. Ask support@prtcas.com.au to add you from Team instead of setting up a new organisation."
        }
        "already_member" => {
            "This login belongs to an organisation or portal, so it can't join Protector & Care Advocacy Services this way."
        }
        _ => "This ABN can't be used to set up an organisation here.",
    }
}

/// `acme-care-1a2b3c4d`: the name in lower case with runs of anything else as single hyphens, at most 50
/// characters, then eight random hex digits.
fn slug_for(company_name: &str) -> String {
    let mut slug = String::new();
    for c in company_name.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            slug.push(c);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug: String = slug.trim_matches('-').chars().take(50).collect();
    format!("{slug}-{}", &Uuid::new_v4().simple().to_string()[..8])
}

pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, crate::error::ApiError>,
    body: Result<Json<Body>, JsonRejection>,
) -> Result<Json<Value>, FnError> {
    let Some(who) = caller.ok().and_then(|c| c.signed_in) else {
        return Err(FnError::unauthorized());
    };
    let Ok(Json(body)) = body else {
        return Err(FnError::new(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            Some("The request body must be JSON."),
        ));
    };

    // ---- what was asked for ----------------------------------------------------------------------------------
    let selected: Vec<&'static str> = match body.selected_capabilities.as_deref() {
        Some(list) if !list.is_empty() => {
            let known: Vec<&'static str> = list
                .iter()
                .filter_map(|v| v.as_str())
                .filter_map(|asked| ALL_CAPABILITIES.iter().copied().find(|known| *known == asked))
                .collect();
            if known.is_empty() {
                return Err(FnError::new(
                    StatusCode::BAD_REQUEST,
                    "At least one valid capability required",
                    None,
                ));
            }
            known
        }
        _ => DEFAULT_CAPABILITIES.to_vec(),
    };
    let company_name = body.company_name.unwrap_or_default().trim().to_string();
    if company_name.chars().count() > MAX_COMPANY_NAME_CHARS || company_name.chars().any(char::is_control) {
        return Err(FnError::new(
            StatusCode::BAD_REQUEST,
            "Company name is too long or has characters that can't be used",
            None,
        ));
    }
    if company_name.chars().count() < 2 {
        return Err(FnError::new(
            StatusCode::BAD_REQUEST,
            "Company name required (min 2 chars)",
            None,
        ));
    }
    let full_name = body.full_name.filter(|n| !n.is_empty());
    let plan = resolve_plan(body.plan.as_ref().and_then(Value::as_str).unwrap_or("free"));
    let enabled: Vec<&'static str> = match capability_limit(&plan.billing_code) {
        Some(limit) => selected.iter().copied().take(limit).collect(),
        None => selected.clone(),
    };
    // digits only: people paste "51 824 753 556" and "ABN 51824753556"
    let abn: String = match &body.abn {
        Some(Value::String(s)) => s.chars().filter(char::is_ascii_digit).collect(),
        // a whole number however the client wrote it (51824753556 or 51824753556.0); anything else is not an ABN
        Some(Value::Number(n)) => n
            .as_u64()
            .map(|v| v.to_string())
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.fract() == 0.0 && *f >= 0.0)
                    .map(|f| format!("{f:.0}"))
            })
            .unwrap_or_else(|| "0".into()),
        _ => String::new(),
    };

    // ---- everything below is one transaction, as the service ---------------------------------------------------
    // As the service, with its own time limits, once the session is confirmed live.
    let mut tx = super::service_transaction(&state, who)
        .await?
        .ok_or_else(FnError::unauthorized)?;

    // The profile row is locked: two onboarding requests for one login are decided one after the other.
    let profile: Option<(Option<Uuid>,)> =
        sqlx::query_as("select tenant_id from public.profiles where id = $1 for update")
            .bind(who.user_id)
            .fetch_optional(&mut *tx)
            .await?;
    match profile {
        None => {
            return Err(FnError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Onboarding failed",
                Some("This login has no profile."),
            ));
        }
        Some((Some(tenant_id),)) => {
            return Err(FnError::with_body(
                StatusCode::CONFLICT,
                json!({ "error": "User already has a workspace", "tenant_id": tenant_id }),
            ));
        }
        Some((None,)) => {}
    }

    // A login that already holds a role, or belongs to a business, is a provisioned account (a family, client,
    // partner or provider portal login, or a subcontractor's member). It must not be able to make itself the
    // admin of a new organisation. A genuinely new sign-up has neither yet. (Roles in any organisation: MPW1's
    // user_roles view shows only the roles that apply now, so the table itself is read.)
    let (provisioned,): (bool,) = sqlx::query_as(
        "select exists (select 1 from public.user_role_grants where user_id = $1) \
             or exists (select 1 from public.business_entity_members where user_id = $1) \
             or public._is_auditor_account($1)",
    )
    .bind(who.user_id)
    .fetch_one(&mut *tx)
    .await?;
    if provisioned {
        return Err(FnError::new(
            StatusCode::FORBIDDEN,
            "portal_account_cannot_onboard",
            // worded without "already" or "exists": the wizard reads those words as "your workspace is ready" and reloads
            Some("This account belongs to a business or portal and can't create a new workspace."),
        ));
    }

    // An ABN is optional. The platform operator's own ABN is a claim on its existing organisation, never a second
    // one, and the schema decides who may join it; any other valid ABN is stored on the new organisation.
    if !abn.is_empty() {
        let (valid,): (bool,) = sqlx::query_as("select public.is_valid_abn($1)")
            .bind(&abn)
            .fetch_one(&mut *tx)
            .await?;
        if !valid {
            return Err(FnError::new(
                StatusCode::BAD_REQUEST,
                "invalid_abn",
                Some("That ABN fails the ATO checksum. Check for a mistyped or swapped digit."),
            ));
        }
        let (claim,): (Value,) = sqlx::query_as("select public.svc_platform_claim($1, $2, $3)")
            .bind(who.user_id)
            .bind(&abn)
            .bind(&full_name)
            .fetch_one(&mut *tx)
            .await?;
        match claim["claim"].as_str() {
            Some("joined") => {
                tx.commit().await?;
                return Ok(Json(json!({
                    "success": true,
                    "tenant_id": claim["tenant_id"],
                    "joined_platform": true,
                    "tenant_name": claim["tenant_name"],
                    "role": claim["role"],
                })));
            }
            Some("refused") => {
                let reason = claim["reason"].as_str().unwrap_or_default();
                return Err(FnError::new(
                    StatusCode::FORBIDDEN,
                    &format!("platform_claim_{reason}"),
                    Some(claim_refusal(reason)),
                ));
            }
            _ => {}
        }
    }

    // The organisation. Its trial end, module cap and default modules all come from the schema (a column default,
    // `plan_max_modules`, and the trigger that seeds `plan_default_modules`), so they cannot drift from what the
    // pricing page and the in-app gating use. The cap is set here because the schema's own cap trigger only fires
    // when a plan changes, not when an organisation is first made.
    let slug = slug_for(&company_name);
    let (tenant_id, trial_ends_at): (Uuid, Option<chrono::DateTime<chrono::Utc>>) = sqlx::query_as(
        "insert into public.tenants (name, slug, plan, max_modules, abn) \
         values ($1, $2, $3::public.subscription_plan, public.plan_max_modules($3), $4) \
         returning id, trial_ends_at",
    )
    .bind(&company_name)
    .bind(&slug)
    .bind(plan.tenant_plan)
    .bind((!abn.is_empty()).then_some(&abn))
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("update public.profiles set tenant_id = $2, full_name = $3 where id = $1")
        .bind(who.user_id)
        .bind(tenant_id)
        .bind(&full_name)
        .execute(&mut *tx)
        .await?;
    // The role belongs to the new organisation (MPW1).
    sqlx::query("insert into public.user_roles (user_id, role, tenant_id) values ($1, 'company_admin', $2)")
        .bind(who.user_id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await?;

    // These two may fail without undoing the organisation (the admin can put them right in Settings), so each
    // runs in its own savepoint.
    let free = plan.tenant_plan == "free";
    optional(&mut tx, "trial subscription", async |sp| {
        sqlx::query(
            "insert into public.subscriptions (tenant_id, is_platform_billing, plan_code, status, billing_cycle, trial_ends_at, created_by) \
             values ($1, true, $2, 'trialing', 'monthly', $3, $4)",
        )
        .bind(tenant_id)
        .bind((!free).then_some(&plan.billing_code))
        .bind(trial_ends_at)
        .bind(who.user_id)
        .execute(&mut **sp)
        .await
        .map(|_| ())
    })
    .await?;
    let on: Vec<&str> = enabled.iter().copied().filter(|c| *c != STARTS_DISABLED).collect();
    optional(&mut tx, "care segments", async |sp| {
        sqlx::query(
            "insert into public.tenant_capabilities (tenant_id, capability, enabled, enabled_at, enabled_by) \
             select $1, c, c = any($3), case when c = any($3) then now() end, case when c = any($3) then $2 end \
               from unnest($4::text[]) as c",
        )
        .bind(tenant_id)
        .bind(who.user_id)
        .bind(&on)
        .bind(ALL_CAPABILITIES.as_slice())
        .execute(&mut **sp)
        .await
        .map(|_| ())
    })
    .await?;

    let (modules_enabled,): (i64,) =
        sqlx::query_as("select count(*) from public.tenant_modules where tenant_id = $1 and is_enabled")
            .bind(tenant_id)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;

    // Demo workspace: the sample set, once the organisation exists. "demo_seeded" is true only when all of it landed.
    let seed = if body.seed_demo_data {
        sample_data(&state, tenant_id, who.user_id).await
    } else {
        Seeded::default()
    };
    Ok(Json(json!({
        "success": true,
        "tenant_id": tenant_id,
        "slug": slug,
        "plan": plan.tenant_plan,
        "plan_downgraded_from": plan.clamped_from_enterprise.then_some("enterprise"),
        "modules_enabled": modules_enabled,
        "capabilities_enabled": enabled,
        "demo_seeded": seed.complete,
        "seed_status": seed.status,
        "seed_error": seed.error,
        "seed_failed": seed.failed,
    })))
}

/// What became of a new organisation's sample data, in the answer's terms.
#[derive(Default)]
struct Seeded {
    complete: bool,
    status: Option<&'static str>,
    error: Option<String>,
    failed: Option<Value>,
}

/// Load the sample set into a new organisation, in its own transaction as the service. A failure is reported,
/// never raised: the organisation is already made.
async fn sample_data(state: &AppState, tenant: Uuid, user: Uuid) -> Seeded {
    seeded(demo_seed::load_as_service(state, tenant, user).await)
}

/// A load's outcome in the answer's terms. A failure, wherever it happened, is `failed` with the sentence and the
/// `{ table or _seed: reason }` recorded for the demo banner.
fn seeded(load: Load) -> Seeded {
    let refused = |error: &str| Seeded {
        complete: false,
        status: Some("failed"),
        error: Some(error.to_string()),
        failed: None,
    };
    match load {
        Load::Done(outcome) => Seeded {
            complete: outcome.complete,
            status: Some(outcome.status()),
            failed: (!outcome.failed.is_empty()).then(|| json!(outcome.failed)),
            error: outcome.message,
        },
        // a brand-new organisation holds no demo data and has no other load running; said plainly if it ever does
        Load::Busy => refused("The sample data couldn't be loaded: another load for this workspace was under way."),
        Load::AlreadyLoaded => refused("The sample data couldn't be loaded: the workspace already has demo data."),
    }
}

/// Run a step that is allowed to fail: in a savepoint, so a failure is logged and rolled back on its own and the
/// surrounding transaction carries on.
async fn optional(
    tx: &mut Transaction<'_, Postgres>,
    what: &str,
    step: impl AsyncFnOnce(&mut Transaction<'_, Postgres>) -> Result<(), sqlx::Error>,
) -> Result<(), sqlx::Error> {
    let mut savepoint = sqlx::Acquire::begin(&mut **tx).await?;
    match step(&mut savepoint).await {
        Ok(()) => savepoint.commit().await,
        Err(e) => {
            tracing::error!(error = %e, "onboarding: {what} not written");
            savepoint.rollback().await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans() {
        let cases = [
            ("free", "free", "free", false),
            ("starter", "starter", "starter", false),
            ("professional", "professional", "professional", false),
            ("business", "business", "business", false),
            ("multi_segment", "business", "multi_segment", false),
            ("enterprise", "professional", "professional", true),
            ("platinum", "free", "free", false),
            ("", "free", "free", false),
        ];
        for (asked, tenant_plan, billing_code, clamped) in cases {
            let plan = resolve_plan(asked);
            assert_eq!(
                (
                    plan.tenant_plan,
                    plan.billing_code.as_str(),
                    plan.clamped_from_enterprise
                ),
                (tenant_plan, billing_code, clamped),
                "{asked}"
            );
        }
        let limits = [
            ("free", Some(1)),
            ("starter", Some(2)),
            ("professional", Some(2)),
            ("business", Some(2)),
        ];
        for (code, limit) in limits {
            assert_eq!(capability_limit(code), limit, "{code}");
        }
        assert_eq!(capability_limit("multi_segment"), Some(3));
        assert_eq!(
            capability_limit(&resolve_plan("platinum").billing_code),
            Some(1),
            "an unknown code has the free limit"
        );
    }

    #[test]
    fn slugs() {
        let slug = slug_for("  Acme Care & Support Pty. Ltd.  ");
        assert!(slug.starts_with("acme-care-support-pty-ltd-"), "{slug}");
        assert_eq!(slug.len(), "acme-care-support-pty-ltd-".len() + 8);
        assert!(
            slug.chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        );
        assert_ne!(slug_for("Acme"), slug_for("Acme"), "the suffix is random");
        let long = slug_for(&"x".repeat(200));
        assert_eq!(long.len(), 50 + 1 + 8);
        assert!(
            slug_for("日本語").len() == 9,
            "nothing usable in the name leaves just the suffix"
        );
    }

    #[test]
    fn sample_data_answers() {
        let fields = |s: Seeded| (s.complete, s.status, s.error, s.failed);
        assert_eq!(
            fields(seeded(Load::Busy)),
            (
                false,
                Some("failed"),
                Some("The sample data couldn't be loaded: another load for this workspace was under way.".into()),
                None
            )
        );
        assert_eq!(
            fields(seeded(Load::AlreadyLoaded)),
            (
                false,
                Some("failed"),
                Some("The sample data couldn't be loaded: the workspace already has demo data.".into()),
                None
            )
        );
        assert_eq!(
            fields(seeded(Load::Done(demo_seed::Outcome::failed(
                "_seed",
                "the database took too long"
            )))),
            (
                false,
                Some("failed"),
                Some("The sample data couldn't be loaded: seeding stopped (the database took too long)".into()),
                Some(json!({ "_seed": "the database took too long" }))
            )
        );
    }

    #[test]
    fn refusals_have_words() {
        for reason in [
            "email_not_confirmed",
            "not_prtcas_email",
            "invite_required",
            "already_member",
            "anything else",
        ] {
            assert!(claim_refusal(reason).len() > 20, "{reason}");
        }
    }
}
