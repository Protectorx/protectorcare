//! The daily childcare compliance checks: for each organisation that runs childcare, mark educators'
//! qualifications that have lapsed, and raise an event for each thing that needs attention (a qualification
//! expiring within 90 days, an immunisation overdue, an asthma or anaphylaxis action plan expiring, an
//! improvement-plan action past its date), and one summarising the day.
//!
//! The events go into `system_events` in the shape the edge function gave them, for whatever acts on them.
//! Each is raised once a day for each thing: a second run on the same day raises nothing new.
//!
//! "Today" is the organisation's own day, by its time zone. (The edge function took the dates from UTC and the
//! day's label from Sydney, so for the first hours of an Australian morning it worked from yesterday's date.)
//!
//! One organisation's checks are one transaction, and one organisation failing is not the others' failure
//! (though it is the run's). Organisations that are not active are passed over, as are any that have had
//! childcare switched off by the time their turn comes.

use crate::AppState;
use chrono::{DateTime, Utc};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// What a day's checks found for one organisation.
#[derive(Debug, Default, PartialEq, Eq, Clone, Copy)]
pub struct Found {
    pub qualifications_lapsed: i64,
    pub qualifications_expiring: i64,
    pub immunisations_overdue: i64,
    pub action_plans_expiring: i64,
    pub qip_actions_overdue: i64,
    /// Events raised by this run (none on a second run the same day).
    pub events_raised: i64,
}

/// What a run did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Checked {
    pub organisations: usize,
    pub failed: usize,
    pub found: Vec<(Uuid, Found)>,
}

/// Raise one event for each row of `due` that has not had one today. `due` is a query giving `ident` (text) and
/// `payload` (jsonb) for the organisation `$1` on the day `$2`; the event carries the payload, the day
/// (`daily_run_id`) and the ident under `key`. Returns (how many are due, how many events were raised).
async fn raise(
    tx: &mut Transaction<'_, Postgres>,
    tenant: Uuid,
    today: chrono::NaiveDate,
    event: &'static str,
    key: &'static str,
    due: &'static str,
) -> Result<(i64, i64), sqlx::Error> {
    // `event`, `key` and `due` are fixed text of this module, never anything from a request or a row.
    let statement = format!(
        "with due as ({due}), \
              marked as (select payload || jsonb_build_object('daily_run_id', $2::date::text, $4::text, ident) as payload, \
                                jsonb_build_object('daily_run_id', $2::date::text, $4::text, ident) as mark from due), \
              raised as ( \
                insert into public.system_events (tenant_id, event_name, source_module, payload, status) \
                select $1, $3, 'childcare_compliance', m.payload, 'pending' from marked m \
                 where not exists (select 1 from public.system_events e \
                                    where e.tenant_id = $1 and e.event_name = $3 and e.payload @> m.mark \
                                      and e.created_at >= now() - interval '3 days') \
                returning 1) \
         select (select count(*) from due), (select count(*) from raised)"
    );
    sqlx::query_as(sqlx::AssertSqlSafe(statement))
        .bind(tenant)
        .bind(today)
        .bind(event)
        .bind(key)
        .fetch_one(&mut **tx)
        .await
}

/// `None` when the organisation no longer has childcare switched on.
async fn check(state: &AppState, tenant: Uuid, now: DateTime<Utc>) -> Result<Option<Found>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '60s', true), \
                set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    // Still switched on? (It may have been switched off since the list was made, and the schema refuses changes
    // to childcare records once it is.)
    let (enabled,): (bool,) = sqlx::query_as(
        "select exists (select 1 from public.tenant_capabilities c \
                         where c.tenant_id = $1 and c.capability = 'care.childcare' and c.enabled)",
    )
    .bind(tenant)
    .fetch_one(&mut *tx)
    .await?;
    if !enabled {
        return Ok(None);
    }
    let (today,): (chrono::NaiveDate,) = sqlx::query_as(
        "select ($2::timestamptz at time zone coalesce( \
                  (select t.timezone from public.tenants t join pg_timezone_names z on z.name = t.timezone where t.id = $1), \
                  'Australia/Sydney'))::date",
    )
    .bind(tenant)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;

    // a qualification past its date is no longer active
    let lapsed = sqlx::query(
        "update public.childcare_educator_qualifications set status = 'expired' \
          where tenant_id = $1 and status = 'active' and expiry_date < $2",
    )
    .bind(tenant)
    .bind(today)
    .execute(&mut *tx)
    .await?
    .rows_affected() as i64;
    let mut found = Found {
        qualifications_lapsed: lapsed,
        ..Found::default()
    };

    let mut raised = 0;
    let (due, new) = raise(
        &mut tx,
        tenant,
        today,
        "qualification_expiring",
        "qualification_id",
        "select q.id::text as ident, \
                jsonb_build_object('employee_id', q.employee_id, 'qualification_type', q.qualification_type, \
                                   'expiry_date', q.expiry_date, 'days_until', q.expiry_date - $2::date) as payload \
           from public.childcare_educator_qualifications q \
          where q.tenant_id = $1 and q.status = 'active' and q.deleted_at is null \
            and q.expiry_date between $2::date and $2::date + 90",
    )
    .await?;
    found.qualifications_expiring = due;
    raised += new;

    let (due, new) = raise(
        &mut tx,
        tenant,
        today,
        "immunisation_overdue",
        "enrolment_id",
        "select h.enrolment_id::text as ident, \
                jsonb_build_object('health_record_id', h.id, 'status', h.immunisation_status, \
                                   'next_due', h.immunisation_next_due) as payload \
           from public.childcare_child_health_records h \
          where h.tenant_id = $1 \
            and (h.immunisation_status in ('overdue', 'unknown') or h.immunisation_next_due < $2::date)",
    )
    .await?;
    found.immunisations_overdue = due;
    raised += new;

    for (key, plan) in [
        (
            "enrolment_id_asthma",
            "select h.enrolment_id::text as ident, \
                    jsonb_build_object('plan_type', 'asthma', 'expiry', h.asthma_action_plan_expiry) as payload \
               from public.childcare_child_health_records h \
              where h.tenant_id = $1 and h.asthma_action_plan_expiry <= $2::date + 90",
        ),
        (
            "enrolment_id_anaphylaxis",
            "select h.enrolment_id::text as ident, \
                    jsonb_build_object('plan_type', 'anaphylaxis', 'expiry', h.anaphylaxis_action_plan_expiry) as payload \
               from public.childcare_child_health_records h \
              where h.tenant_id = $1 and h.anaphylaxis_action_plan_expiry <= $2::date + 90",
        ),
    ] {
        let (due, new) = raise(&mut tx, tenant, today, "action_plan_expiring", key, plan).await?;
        found.action_plans_expiring += due;
        raised += new;
    }

    let (due, new) = raise(
        &mut tx,
        tenant,
        today,
        "qip_overdue",
        "qip_action_id",
        "select a.id::text as ident, \
                jsonb_build_object('centre_id', a.centre_id, 'owner_employee_id', a.owner_employee_id, \
                                   'due_date', a.due_date) as payload \
           from public.childcare_qip_actions a \
          where a.tenant_id = $1 and a.deleted_at is null and a.due_date < $2::date \
            and a.status is distinct from 'complete' and a.status is distinct from 'cancelled'",
    )
    .await?;
    found.qip_actions_overdue = due;
    raised += new;

    // the day's summary, once
    let (summarised,): (i64,) = sqlx::query_as(
        "with raised as ( \
           insert into public.system_events (tenant_id, event_name, source_module, payload, status) \
           select $1, 'childcare_compliance_snapshot', 'childcare_compliance', \
                  jsonb_build_object('daily_run_id', $2::date::text, 'snapshot_for', $2::date::text, \
                    'qualifications_expiring', $3::bigint, 'immunisations_overdue', $4::bigint, \
                    'action_plans_expiring', $5::bigint, 'qip_actions_overdue', $6::bigint, \
                    'computed_at', to_char($7::timestamptz at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')), \
                  'pending' \
            where not exists (select 1 from public.system_events e \
                               where e.tenant_id = $1 and e.event_name = 'childcare_compliance_snapshot' \
                                 and e.created_at >= now() - interval '3 days' \
                                 and e.payload @> jsonb_build_object('daily_run_id', $2::date::text, 'snapshot_for', $2::date::text)) \
           returning 1) \
         select count(*) from raised",
    )
    .bind(tenant)
    .bind(today)
    .bind(found.qualifications_expiring)
    .bind(found.immunisations_overdue)
    .bind(found.action_plans_expiring)
    .bind(found.qip_actions_overdue)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    found.events_raised = raised + summarised;
    tx.commit().await?;
    Ok(Some(found))
}

/// Run today's checks for every organisation that has childcare switched on.
pub async fn daily_checks(state: &AppState) -> Result<Checked, String> {
    run(state, Utc::now(), None).await
}

/// As `daily_checks`, at a given moment and for one organisation. For tests.
#[doc(hidden)]
pub async fn daily_checks_at(state: &AppState, now: DateTime<Utc>, tenant: Uuid) -> Result<Checked, String> {
    run(state, now, Some(tenant)).await
}

async fn run(state: &AppState, now: DateTime<Utc>, only_tenant: Option<Uuid>) -> Result<Checked, String> {
    let tenants = async {
        let mut tx = state.pool.begin().await?;
        sqlx::query("select set_config('role', 'service_role', true), set_config('jit', 'off', true)")
            .execute(&mut *tx)
            .await?;
        let tenants: Vec<(Uuid,)> = sqlx::query_as(
            "select distinct c.tenant_id from public.tenant_capabilities c \
               join public.tenants t on t.id = c.tenant_id and t.is_active \
              where c.capability = 'care.childcare' and c.enabled and ($1::uuid is null or c.tenant_id = $1) \
              order by c.tenant_id",
        )
        .bind(only_tenant)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(tenants)
    };
    let tenants = tenants.await.map_err(|e| e.to_string())?;
    let mut done = Checked::default();
    for (at, (tenant,)) in tenants.iter().enumerate() {
        if state.is_stopping() {
            return Err(format!(
                "stopped with the service after {at} of {} organisations; the next run does the rest",
                tenants.len()
            ));
        }
        match check(state, *tenant, now).await {
            Ok(Some(found)) => {
                done.organisations += 1;
                done.found.push((*tenant, found));
            }
            Ok(None) => {}
            Err(e) => {
                done.organisations += 1;
                done.failed += 1;
                tracing::error!(tenant = %tenant, error = %e, "childcare checks failed for an organisation");
            }
        }
    }
    tracing::info!(
        organisations = done.organisations,
        failed = done.failed,
        "childcare compliance checks"
    );
    if done.failed > 0 {
        return Err(format!(
            "the checks failed for {} of {} organisations",
            done.failed, done.organisations
        ));
    }
    Ok(done)
}
