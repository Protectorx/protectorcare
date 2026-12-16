//! The sample data a demo organisation is filled with, ported from `supabase/functions/_shared/demo-seed.ts`:
//! Australian partners, CRM contacts and deals, participants with their contacts, consents, plans, goals, supports,
//! funding and budget ledger, referrals, workers with labelled sample qualifications, a fortnight of shifts with
//! attendance and completion records, products, invoices, projects and tasks, incidents, knowledge articles, and
//! three notifications for the admin who asked for it. The same tables, rows and values as the edge function.
//! Every row is marked `is_demo_data` where the table has the column; worker qualifications and notifications do
//! not (they go with their demo worker, and by title, when `clear_demo_data` clears the organisation).
//!
//! Used by `seed-demo-data` (`load`) and `atomic-onboard` (`seed_demo_data`). Different from the edge function, on
//! purpose:
//!
//! - All or nothing. The whole set is written in one transaction: either all of it lands or none of it does. The
//!   edge function wrote table by table and kept whatever had landed before a failure.
//! - A load into an organisation that already holds demo data (a demo row in any table that carries the demo flag,
//!   or a recorded complete load) is refused, and so is a second load while one is running. The edge function
//!   loaded again: the participants and invoices then failed on their unique numbers while the partners, workers,
//!   products and the rest were written a second time.
//! - The outcome is written to `tenant_settings.settings.demo_seed` by one statement that changes only that key,
//!   under the row's lock. The edge function read the whole settings document and wrote it back, so a settings
//!   change saved meanwhile was lost.
//! - Dates and times are the organisation's local ones (`tenants.timezone`, Sydney when unset), worked out by
//!   Postgres (`at time zone`).
//! - A failure names the table and a plain reason; the database's own words go to the log only. A failure outside
//!   the seed itself (the checks, recording the outcome, the commit) undoes the load too, and is answered and
//!   recorded as the edge function recorded a seed that threw: `_seed` and a plain reason.
//!
//! The sample "behaviour" incident is high severity. Migration `20261217120000` keeps a demo incident from ever
//! being routed to a regulator (before it, an organisation with one care programme had a pending reportable-incident
//! notification filed for it, which also made every later "Clear demo data" fail).

use crate::AppState;
use chrono::{NaiveDate, SecondsFormat, TimeDelta, Utc};
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use std::collections::BTreeMap;
use uuid::Uuid;

/// The sample notifications the seed creates (title, message, type). `clear_demo_data` removes these titles.
pub(crate) const NOTIFICATIONS: [(&str, &str, &str); 3] = [
    (
        "Welcome to your demo workspace",
        "Explore every module — your data is pre-filled with realistic sample records tagged DEMO.",
        "info",
    ),
    (
        "Demo: 2 onboarding submissions awaiting review",
        "Two sample workers are waiting in HR → Onboarding Approvals.",
        "warning",
    ),
    (
        "Demo: 1 invoice overdue",
        "A sample invoice is overdue — check Finance → Invoices.",
        "warning",
    ),
];

/// The titles `clear_demo_data` removes notifications by.
pub(crate) fn notification_titles() -> Vec<&'static str> {
    NOTIFICATIONS.iter().map(|(title, _, _)| *title).collect()
}

/// Plain-language names for the tables the seed fills and `clear_demo_data` clears (used in messages).
const LABELS: [(&str, &str); 34] = [
    ("partners", "partners"),
    ("crm_contacts", "CRM contacts"),
    ("crm_deals", "deals"),
    ("clients", "clients"),
    ("client_contacts", "client contacts"),
    ("client_consents", "consents"),
    ("referrals", "referrals"),
    ("care_plans", "care plans"),
    ("care_plan_goals", "care plan goals"),
    ("care_plan_supports", "care plan supports"),
    ("funding_buckets", "funding"),
    ("budget_ledger", "budget ledger"),
    ("client_intake_progress", "intake progress"),
    ("employees", "workers"),
    ("employee_qualifications", "worker qualifications"),
    ("client_shifts", "shifts"),
    ("client_notes", "client notes"),
    ("client_attendance", "attendance"),
    ("shift_completion_steps", "shift completion records"),
    ("products", "products"),
    ("invoices", "invoices"),
    ("projects", "projects"),
    ("tasks", "tasks"),
    ("incidents", "incidents"),
    ("knowledge_articles", "knowledge articles"),
    ("notifications", "notifications"),
    // also removed by "Clear demo data" (clear_demo_data)
    ("shift_pay", "shift pay"),
    ("client_documents", "client documents"),
    ("invoice_line_items", "invoice lines"),
    ("payroll_entries", "payroll entries"),
    ("payroll_runs", "pay runs"),
    ("proda_claim_queue", "PRODA claims"),
    ("tenant_settings", "the recorded seed outcome"),
    ("audit", "the audit record"),
];

/// A table's plain name: its label, or its name with spaces for underscores.
pub(crate) fn label(table: &str) -> String {
    LABELS
        .iter()
        .find(|(t, _)| *t == table)
        .map(|(_, l)| (*l).to_string())
        .unwrap_or_else(|| table.replace('_', " "))
}

/// What a load came to, as recorded in `tenant_settings.settings.demo_seed` and reported to the caller.
#[derive(Debug)]
pub(crate) struct Outcome {
    /// The whole set landed. Otherwise none of it did.
    pub(crate) complete: bool,
    /// What stopped the load: the table (or `_seed`) and a plain reason.
    pub(crate) failed: BTreeMap<String, String>,
    /// Rows written, by table. Empty when the load failed: nothing was kept.
    pub(crate) inserted: BTreeMap<&'static str, i64>,
    /// The sentence the app shows when the load failed.
    pub(crate) message: Option<String>,
    at: String,
}

impl Outcome {
    fn complete(inserted: BTreeMap<&'static str, i64>) -> Self {
        Self {
            complete: true,
            failed: BTreeMap::new(),
            inserted,
            message: None,
            at: iso(Utc::now()),
        }
    }

    pub(crate) fn failed(at: &str, reason: &str) -> Self {
        let what = if at == "_seed" {
            "seeding stopped".to_string()
        } else {
            label(at)
        };
        Self {
            complete: false,
            failed: BTreeMap::from([(at.to_string(), reason.to_string())]),
            inserted: BTreeMap::new(),
            message: Some(format!("The sample data couldn't be loaded: {what} ({reason})")),
            at: iso(Utc::now()),
        }
    }

    /// `complete` or `failed` (`partial` can no longer happen).
    pub(crate) fn status(&self) -> &'static str {
        if self.complete { "complete" } else { "failed" }
    }

    /// The record kept in `tenant_settings.settings.demo_seed`, in the edge function's shape.
    fn record(&self) -> Value {
        json!({
            "status": self.status(),
            "failed": self.failed,
            "inserted": self.inserted,
            "message": self.message,
            "at": self.at,
        })
    }
}

/// What a request to load came to.
#[derive(Debug)]
pub(crate) enum Load {
    /// Loaded whole, or not at all; the outcome is recorded either way.
    Done(Outcome),
    /// Another load for this organisation is running.
    Busy,
    /// The organisation already holds demo data. Nothing was written.
    AlreadyLoaded,
}

/// Load the sample set into `tenant` for `user`, in `tx`, which must be the service's (`service_role`: only the
/// seed may create demo rows) and which the caller commits. Refused while another load for the organisation runs
/// and when it already holds demo data. Otherwise the set is written in a savepoint, all of it or (on any failure)
/// none of it, and the outcome recorded. An error is a failure outside the seed itself (the checks, or recording the
/// outcome): the caller's transaction is then unusable and nothing should be committed.
pub(crate) async fn load(tx: &mut Transaction<'_, Postgres>, tenant: Uuid, user: Uuid) -> Result<Load, sqlx::Error> {
    // One load at a time per organisation: two at once would each see no demo data and both write it.
    if !lock(tx, tenant).await? {
        return Ok(Load::Busy);
    }
    if holds_demo_data(tx, tenant).await? {
        return Ok(Load::AlreadyLoaded);
    }
    let mut savepoint = sqlx::Acquire::begin(&mut **tx).await?;
    let outcome = match seed(&mut savepoint, tenant, user).await {
        Ok(inserted) => {
            savepoint.commit().await?;
            Outcome::complete(inserted)
        }
        Err(Stopped { at, error }) => {
            tracing::error!(error = %error, tenant = %tenant, "demo seed: {at} not written, so nothing was loaded");
            savepoint.rollback().await?;
            Outcome::failed(at, seed_reason(&error))
        }
    };
    record(tx, tenant, &outcome).await?;
    Ok(Load::Done(outcome))
}

/// Load the sample set into `tenant` for `user` in a new transaction as the service, and commit it (see
/// `load_committed`).
pub(crate) async fn load_as_service(state: &AppState, tenant: Uuid, user: Uuid) -> Load {
    let begun = async {
        let mut tx = state.pool.begin().await?;
        super::as_service(&mut tx).await?;
        Ok::<_, sqlx::Error>(tx)
    };
    match begun.await {
        Ok(tx) => load_committed(state, tx, tenant, user).await,
        Err(error) => stopped(state, tenant, &error).await,
    }
}

/// `load` in `tx` (the service's), then commit. Never an error: a failure outside the seed itself (the checks,
/// recording the outcome, or the commit) rolls all of it back and comes back as a failed load, `_seed` and a plain
/// reason, recorded for the demo banner as the edge function recorded a seed that threw.
pub(crate) async fn load_committed(
    state: &AppState,
    mut tx: Transaction<'_, Postgres>,
    tenant: Uuid,
    user: Uuid,
) -> Load {
    let error = match load(&mut tx, tenant, user).await {
        Ok(Load::Done(outcome)) => match tx.commit().await {
            Ok(()) => return Load::Done(outcome),
            Err(error) => error,
        },
        // nothing was written; rolling back lets go of the seed lock at once
        Ok(refused @ (Load::Busy | Load::AlreadyLoaded)) => {
            if let Err(e) = tx.rollback().await {
                tracing::warn!(error = %e, tenant = %tenant, "demo seed: rollback failed");
            }
            return refused;
        }
        Err(error) => {
            if let Err(e) = tx.rollback().await {
                tracing::warn!(error = %e, tenant = %tenant, "demo seed: rollback failed");
            }
            error
        }
    };
    stopped(state, tenant, &error).await
}

/// A load that failed outside the seed: logged, and recorded (in a transaction of its own) unless another load is
/// under way or the organisation holds demo data after all, so a load that did land is never recorded as failed.
/// The answer is still a failure in that rare case (the commit landed but its acknowledgement was lost); the record
/// and the banner show the truth, and a retry is refused as already loaded.
async fn stopped(state: &AppState, tenant: Uuid, error: &sqlx::Error) -> Load {
    tracing::error!(error = %error, tenant = %tenant, "demo seed: stopped outside the seed, so nothing was loaded");
    let outcome = Outcome::failed("_seed", seed_reason(error));
    let recorded = async {
        let mut tx = state.pool.begin().await?;
        super::as_service(&mut tx).await?;
        if lock(&mut tx, tenant).await? && !holds_demo_data(&mut tx, tenant).await? {
            record(&mut tx, tenant, &outcome).await?;
        }
        tx.commit().await
    };
    if let Err(e) = recorded.await {
        tracing::error!(error = %e, tenant = %tenant, "demo seed: the failed load was not recorded");
    }
    Load::Done(outcome)
}

/// The organisation's seed lock, for the rest of `tx`: `false` while another load for it holds it.
async fn lock(tx: &mut Transaction<'_, Postgres>, tenant: Uuid) -> Result<bool, sqlx::Error> {
    let (ours,): (bool,) =
        sqlx::query_as("select pg_try_advisory_xact_lock(hashtextextended('demo-seed:' || $1::text, 0))")
            .bind(tenant)
            .fetch_one(&mut **tx)
            .await?;
    Ok(ours)
}

/// Whether the organisation holds demo data: a recorded complete load, or a demo row in any table that carries the
/// demo flag and an organisation (read from the catalog, as `clear_demo_data` finds what it must clear), so
/// exactly what "Clear demo data" would remove.
async fn holds_demo_data(tx: &mut Transaction<'_, Postgres>, tenant: Uuid) -> Result<bool, sqlx::Error> {
    let tables: Vec<String> = sqlx::query_scalar(
        "select c.relname::text from pg_catalog.pg_class c \
           join pg_catalog.pg_namespace n on n.oid = c.relnamespace \
          where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition \
            and exists (select 1 from pg_catalog.pg_attribute a \
                         where a.attrelid = c.oid and a.attname = 'is_demo_data' and not a.attisdropped) \
            and exists (select 1 from pg_catalog.pg_attribute a \
                         where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped) \
          order by 1",
    )
    .fetch_all(&mut **tx)
    .await?;
    let mut sql = String::from(
        "select exists (select 1 from public.tenant_settings \
                         where tenant_id = $1 and settings -> 'demo_seed' ->> 'status' = 'complete')",
    );
    for table in &tables {
        sql.push_str(&format!(
            " or exists (select 1 from public.{} where tenant_id = $1 and is_demo_data)",
            ident(table)
        ));
    }
    // the table names are the catalog's, quoted
    let (held,): (bool,) = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(tenant)
        .fetch_one(&mut **tx)
        .await?;
    Ok(held)
}

/// A name quoted as an SQL identifier.
fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// The quoted column list for `rows`: every key any of them has, in the order first seen.
fn column_list(rows: &[Value]) -> String {
    let mut columns: Vec<&String> = Vec::new();
    for key in rows.iter().filter_map(Value::as_object).flat_map(Map::keys) {
        if !columns.contains(&key) {
            columns.push(key);
        }
    }
    columns.iter().map(|c| ident(c)).collect::<Vec<_>>().join(", ")
}

/// Write the outcome to `tenant_settings.settings.demo_seed`: one statement that changes that key alone, under the
/// row's lock (`on conflict do update` locks it), so a settings change saved at the same moment is kept.
async fn record(tx: &mut Transaction<'_, Postgres>, tenant: Uuid, outcome: &Outcome) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into public.tenant_settings (tenant_id, settings) values ($1, jsonb_build_object('demo_seed', $2::jsonb)) \
         on conflict (tenant_id) do update \
            set settings = jsonb_set(public.tenant_settings.settings, '{demo_seed}', $2::jsonb, true), updated_at = now()",
    )
    .bind(tenant)
    .bind(outcome.record())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Why a write of the seed was refused, in plain words. The database's own words are logged, never shown.
fn seed_reason(e: &sqlx::Error) -> &'static str {
    let code = e.as_database_error().and_then(|d| d.code()).unwrap_or_default();
    match code.as_ref() {
        "23505" => "a record like it already exists",
        c if c.starts_with("23") => "a value was refused by a data rule",
        "42501" | "P0001" => "refused by a data rule",
        "57014" | "55P03" => "the database took too long",
        _ => "the database refused it",
    }
}

/// An instant as JavaScript's `toISOString` writes it.
fn iso(at: chrono::DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// A number as JSON writes it in JavaScript: whole numbers without a fraction.
fn num(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 1e15 {
        json!(x as i64)
    } else {
        json!(x)
    }
}

/// `Math.round(x * 100) / 100`.
fn cents(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// Where the seed stopped: the table being written (or `_seed`), and why.
struct Stopped {
    at: &'static str,
    error: sqlx::Error,
}

struct Seeder<'a, 'c> {
    tx: &'a mut Transaction<'c, Postgres>,
    tenant: Uuid,
    /// The organisation's time zone.
    tz: String,
    /// Today's date there.
    today: NaiveDate,
    inserted: BTreeMap<&'static str, i64>,
}

impl Seeder<'_, '_> {
    /// `{ tenant_id, is_demo_data: true, ...row }`.
    fn demo(&self, mut row: Value) -> Value {
        row["tenant_id"] = json!(self.tenant);
        row["is_demo_data"] = json!(true);
        row
    }

    /// Today's date in the organisation, `offset` days on (YYYY-MM-DD).
    fn date(&self, offset: i64) -> String {
        (self.today + TimeDelta::days(offset)).format("%Y-%m-%d").to_string()
    }

    /// The instant of wall-clock `date` and `time` in the organisation's time zone (Postgres does the zone rules).
    async fn instant(&mut self, date: &str, time: &str) -> Result<String, Stopped> {
        let (at,): (chrono::DateTime<Utc>,) = sqlx::query_as("select ($1::date + $2::time) at time zone $3")
            .bind(date)
            .bind(time)
            .bind(&self.tz)
            .fetch_one(&mut **self.tx)
            .await
            .map_err(|error| Stopped { at: "_seed", error })?;
        Ok(iso(at))
    }

    /// 09:00 in the organisation, `offset` days from today.
    async fn days_from_now(&mut self, offset: i64) -> Result<String, Stopped> {
        let date = self.date(offset);
        self.instant(&date, "09:00:00").await
    }

    /// Insert `rows` into `table` as the data API did for the edge function: the columns are every key any row
    /// has, and a row without one of them gets null there. Returns the rows written, in order.
    async fn insert(&mut self, table: &'static str, rows: Vec<Value>) -> Result<Vec<Map<String, Value>>, Stopped> {
        if rows.is_empty() {
            return Ok(Vec::new());
        }
        let columns = column_list(&rows);
        // the table and column names are this file's constants (the columns quoted all the same)
        let sql = format!(
            "insert into public.{table} as t ({columns}) \
             select {columns} from jsonb_populate_recordset(null::public.{table}, $1) returning to_jsonb(t)"
        );
        let written: Vec<Value> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
            .bind(Value::Array(rows))
            .fetch_all(&mut **self.tx)
            .await
            .map_err(|error| Stopped { at: table, error })?;
        *self.inserted.entry(table).or_default() += written.len() as i64;
        Ok(written
            .into_iter()
            .map(|row| match row {
                Value::Object(row) => row,
                _ => Map::new(),
            })
            .collect())
    }
}

/// A field of a written row, as text (`""` if it has none).
fn text(row: &Map<String, Value>, field: &str) -> String {
    row.get(field).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// The ids of written rows.
fn ids(rows: &[Map<String, Value>]) -> Vec<Value> {
    rows.iter()
        .map(|r| r.get("id").cloned().unwrap_or(Value::Null))
        .collect()
}

/// The seed itself, step for step as `seedDemoData` in the edge function.
async fn seed(
    tx: &mut Transaction<'_, Postgres>,
    tenant: Uuid,
    user: Uuid,
) -> Result<BTreeMap<&'static str, i64>, Stopped> {
    // Dates and times on the organisation's wall clock (tenant_tz() defaults to Australia/Sydney too).
    let (tz, today, now): (String, NaiveDate, chrono::DateTime<Utc>) = sqlx::query_as(
        "select z.tz, (now() at time zone z.tz)::date, now() \
           from (select coalesce((select nullif(timezone, '') from public.tenants where id = $1), \
                                 'Australia/Sydney') as tz) z",
    )
    .bind(tenant)
    .fetch_one(&mut **tx)
    .await
    .map_err(|error| Stopped { at: "_seed", error })?;
    let now = iso(now);
    let mut s = Seeder {
        tx,
        tenant,
        tz,
        today,
        inserted: BTreeMap::new(),
    };

    // ---------- Partners (customers + vendors) ----------
    let rows = vec![
        s.demo(
            json!({ "name": "Sunrise Aged Care", "email": "ops@sunrisecare.com.au", "phone": "+61 2 9555 1100", "partner_type": "customer", "is_customer": true, "is_vendor": false, "city": "Sydney", "state": "NSW", "country": "Australia" }),
        ),
        s.demo(
            json!({ "name": "Bayside Community Services", "email": "admin@bayside.org.au", "phone": "+61 3 9555 2200", "partner_type": "customer", "is_customer": true, "is_vendor": false, "city": "Melbourne", "state": "VIC", "country": "Australia" }),
        ),
        s.demo(
            json!({ "name": "NDIS Direct Pty Ltd", "email": "billing@ndisdirect.com.au", "phone": "+61 7 3555 3300", "partner_type": "customer", "is_customer": true, "is_vendor": false, "city": "Brisbane", "state": "QLD", "country": "Australia" }),
        ),
        s.demo(
            json!({ "name": "MedSupply Australia", "email": "sales@medsupply.com.au", "phone": "+61 8 8555 4400", "partner_type": "vendor", "is_customer": false, "is_vendor": true, "city": "Adelaide", "state": "SA", "country": "Australia" }),
        ),
        s.demo(
            json!({ "name": "CarePlus Equipment", "email": "orders@careplus.com.au", "phone": "+61 8 9555 5500", "partner_type": "vendor", "is_customer": false, "is_vendor": true, "city": "Perth", "state": "WA", "country": "Australia" }),
        ),
    ];
    let partners = s.insert("partners", rows).await?;
    let partner_ids = ids(&partners);

    // ---------- CRM contacts ----------
    let rows = vec![
        s.demo(
            json!({ "name": "Sarah Mitchell", "email": "sarah.mitchell@sunrisecare.com.au", "phone": "+61 412 555 101", "company": "Sunrise Aged Care", "lead_status": "qualified", "lead_source": "referral" }),
        ),
        s.demo(
            json!({ "name": "James Patel", "email": "j.patel@bayside.org.au", "phone": "+61 412 555 102", "company": "Bayside Community Services", "lead_status": "new", "lead_source": "website" }),
        ),
        s.demo(
            json!({ "name": "Emma Thompson", "email": "emma.t@ndisdirect.com.au", "phone": "+61 412 555 103", "company": "NDIS Direct", "lead_status": "qualified", "lead_source": "event" }),
        ),
        s.demo(
            json!({ "name": "Liam O'Brien", "email": "liam@medsupply.com.au", "phone": "+61 412 555 104", "company": "MedSupply Australia", "lead_status": "converted", "lead_source": "referral" }),
        ),
        s.demo(
            json!({ "name": "Ava Nguyen", "email": "ava.n@careplus.com.au", "phone": "+61 412 555 105", "company": "CarePlus Equipment", "lead_status": "high_intent", "lead_source": "cold_call" }),
        ),
    ];
    s.insert("crm_contacts", rows).await?;

    // ---------- CRM deals ----------
    if !partner_ids.is_empty() {
        let stages = ["new", "qualified", "proposal", "negotiation", "won", "lost"];
        let titles = [
            "NDIS rollout",
            "HCP package",
            "SIL property",
            "Group home",
            "Respite contract",
            "STA expansion",
        ];
        let values = [12500, 28000, 45000, 18750, 62000, 9500];
        let rows = stages
            .iter()
            .enumerate()
            .map(|(i, stage)| {
                s.demo(json!({
                    "title": titles[i],
                    "value": values[i],
                    "stage": stage,
                    "partner_id": partner_ids[i % partner_ids.len()],
                }))
            })
            .collect();
        s.insert("crm_deals", rows).await?;
    }

    // ---------- Clients (matches actual schema: name, segment, status) ----------
    let rows = vec![
        s.demo(
            json!({ "name": "Margaret Wilson", "email": "m.wilson@example.com.au", "phone": "+61 412 600 101", "segment": "ndis", "status": "active", "ndis_number": "430123456", "date_of_birth": "1968-04-12", "address": "12 Bondi Road", "city": "Bondi", "state": "NSW", "zip_code": "2026", "country": "Australia", "primary_disability": "Physical", "support_level": "high" }),
        ),
        s.demo(
            json!({ "name": "Robert Hayes", "email": "r.hayes@example.com.au", "phone": "+61 412 600 102", "segment": "ndis", "status": "active", "ndis_number": "430123457", "date_of_birth": "1985-09-23", "address": "47 Smith Street", "city": "Fitzroy", "state": "VIC", "zip_code": "3065", "country": "Australia", "primary_disability": "Cognitive", "support_level": "medium" }),
        ),
        s.demo(
            json!({ "name": "Patricia Lee", "email": "p.lee@example.com.au", "phone": "+61 412 600 103", "segment": "aged_care", "status": "active", "aged_care_number": "AC-2024-001", "date_of_birth": "1940-02-05", "address": "8 Queen Street", "city": "Brisbane", "state": "QLD", "zip_code": "4000", "country": "Australia", "support_level": "high" }),
        ),
        s.demo(
            json!({ "name": "Daniel Kowalski", "email": "d.kowalski@example.com.au", "phone": "+61 412 600 104", "segment": "ndis", "status": "pending", "ndis_number": "430123458", "date_of_birth": "1992-11-30", "address": "23 King William St", "city": "Adelaide", "state": "SA", "zip_code": "5000", "country": "Australia" }),
        ),
        s.demo(
            json!({ "name": "Helen Mahmoud", "email": "h.mahmoud@example.com.au", "phone": "+61 412 600 105", "segment": "aged_care", "status": "active", "aged_care_number": "AC-2024-002", "date_of_birth": "1945-07-18", "address": "104 St Georges Tce", "city": "Perth", "state": "WA", "zip_code": "6000", "country": "Australia" }),
        ),
        s.demo(
            json!({ "name": "Thomas Anderson", "email": "t.anderson@example.com.au", "phone": "+61 412 600 106", "segment": "ndis", "status": "active", "ndis_number": "430123459", "date_of_birth": "1978-12-01", "address": "55 Chapel Street", "city": "South Yarra", "state": "VIC", "zip_code": "3141", "country": "Australia" }),
        ),
    ];
    let clients = s.insert("clients", rows).await?;
    let client_ids = ids(&clients);

    // ---------- Client contacts (primary contact for each active client) ----------
    if !client_ids.is_empty() {
        let names = ["Linda Wilson", "Mary Hayes", "John Lee", "Anna Kowalski"];
        let relationships = ["Daughter", "Spouse", "Son", "Sister"];
        let rows = client_ids
            .iter()
            .take(4)
            .enumerate()
            .map(|(i, cid)| {
                s.demo(json!({
                    "client_id": cid,
                    "name": names[i],
                    "relationship": relationships[i],
                    "phone": format!("+61 412 700 {}", 200 + i),
                    "email": format!("family{i}@example.com.au"),
                    "is_primary": true,
                    "is_emergency": true,
                }))
            })
            .collect();
        s.insert("client_contacts", rows).await?;
    }

    // ---------- Client consents ----------
    if !client_ids.is_empty() {
        let granted_at = s.days_from_now(-30).await?;
        let expires_at = s.days_from_now(335).await?;
        let rows = client_ids
            .iter()
            .map(|cid| {
                s.demo(json!({
                    "client_id": cid,
                    "consent_type": "service_delivery",
                    "granted_by": "Client (verbal + written)",
                    "granted_at": granted_at,
                    "expires_at": expires_at,
                }))
            })
            .collect();
        s.insert("client_consents", rows).await?;
    }

    // ---------- Referrals (3: new, in-progress, converted) ----------
    let sla_due_at = s.days_from_now(2).await?;
    let rows = vec![
        s.demo(
            json!({ "candidate_name": "Jordan Reed", "candidate_email": "jordan.r@example.com.au", "candidate_phone": "+61 412 800 101", "referral_type": "client", "funding_type": "ndis", "urgency": "high", "presenting_needs": "Daily personal care, community access support", "ndis_number": "430999001", "status": "new", "pipeline_stage": "new", "requested_start_date": s.date(7), "sla_due_at": sla_due_at }),
        ),
        s.demo(
            json!({ "candidate_name": "Casey Morgan", "candidate_email": "casey.m@example.com.au", "candidate_phone": "+61 412 800 102", "referral_type": "client", "funding_type": "ndis", "urgency": "medium", "presenting_needs": "Weekly domestic assistance", "ndis_number": "430999002", "status": "in_progress", "pipeline_stage": "intake", "requested_start_date": s.date(14) }),
        ),
        s.demo(
            json!({ "candidate_name": "Pat Singh", "candidate_email": "pat.s@example.com.au", "candidate_phone": "+61 412 800 103", "referral_type": "client", "funding_type": "aged_care", "urgency": "low", "presenting_needs": "Social support, transport", "status": "converted", "pipeline_stage": "converted", "client_id": client_ids.first().cloned().unwrap_or(Value::Null) }),
        ),
    ];
    s.insert("referrals", rows).await?;

    // ---------- Care plans + goals + supports for first 2 clients ----------
    let mut care_plans = Vec::new();
    if client_ids.len() >= 2 {
        let extracted_at = s.days_from_now(-58).await?;
        let rows = client_ids
            .iter()
            .take(2)
            .enumerate()
            .map(|(i, cid)| {
                s.demo(json!({
                    "client_id": cid,
                    "plan_type": "ndis",
                    "segment": "ndis",
                    "ndis_number": if i == 0 { "430123456" } else { "430123457" },
                    "plan_start_date": s.date(-60),
                    "plan_end_date": s.date(305),
                    "status": "active",
                    "total_budget": if i == 0 { 85000 } else { 62000 },
                    "extraction_status": "confirmed",
                    "extraction_confidence": 0.95,
                    "extracted_at": extracted_at,
                    "plan_manager": "Self-managed",
                    // The plan says self-managed, so its engagement classification can be recorded (billing reads it).
                    "management_type": "self_managed",
                    "created_by": user,
                }))
            })
            .collect();
        let created = s.insert("care_plans", rows).await?;
        care_plans.clone_from(&created);

        if !created.is_empty() {
            let mut goals = Vec::new();
            let mut supports = Vec::new();
            for p in &created {
                let id = p.get("id").cloned().unwrap_or(Value::Null);
                goals.push(s.demo(json!({ "care_plan_id": id, "goal_text": "Maintain independence with daily living tasks", "category": "Daily Living", "status": "active", "target_date": s.date(180) })));
                goals.push(s.demo(json!({ "care_plan_id": id, "goal_text": "Increase community participation by 2 outings/week", "category": "Social", "status": "active", "target_date": s.date(90) })));
                supports.push(s.demo(json!({ "care_plan_id": id, "support_category": "Core - Daily Activities", "item_code": "01_011_0107_1_1", "description": "Assistance with self-care activities - standard", "allocated_amount": 24000, "allocated_hours": 360, "unit_price": 66.78 })));
                supports.push(s.demo(json!({ "care_plan_id": id, "support_category": "Core - Social/Community", "item_code": "04_104_0125_6_1", "description": "Access community, social and recreational activities", "allocated_amount": 12000, "allocated_hours": 180, "unit_price": 66.78 })));
            }
            s.insert("care_plan_goals", goals).await?;
            s.insert("care_plan_supports", supports).await?;
        }
    }

    // ---------- Funding buckets ----------
    let mut buckets_made = Vec::new();
    if !care_plans.is_empty() {
        let mut buckets = Vec::new();
        for p in &care_plans {
            let (client, plan) = (p.get("client_id").cloned(), p.get("id").cloned());
            buckets.push(s.demo(json!({ "client_id": client, "care_plan_id": plan, "segment": "ndis", "category_name": "Core - Daily Activities", "category_code": "core_daily", "allocated_amount": 24000, "spent_amount": 0, "committed_amount": 0, "effective_from": s.date(-60), "effective_until": s.date(305), "is_active": true })));
            buckets.push(s.demo(json!({ "client_id": client, "care_plan_id": plan, "segment": "ndis", "category_name": "Core - Social/Community", "category_code": "core_social", "allocated_amount": 12000, "spent_amount": 0, "committed_amount": 0, "effective_from": s.date(-60), "effective_until": s.date(305), "is_active": true })));
        }
        buckets_made = s.insert("funding_buckets", buckets).await?;

        // ---------- Budget ledger: opening allocation entries ----------
        if !buckets_made.is_empty() {
            let rows = buckets_made
                .iter()
                .enumerate()
                .map(|(i, b)| {
                    let amount = if i % 2 == 0 { 24000 } else { 12000 };
                    s.demo(json!({
                        "client_id": b.get("client_id"),
                        "funding_bucket_id": b.get("id"),
                        "entry_type": "allocation",
                        "amount": amount,
                        "balance_after": amount,
                        "source_type": "plan_start",
                        "description": "Opening allocation from approved NDIS plan",
                        "created_by": user,
                    }))
                })
                .collect();
            s.insert("budget_ledger", rows).await?;
        }
    }

    // ---------- Client intake progress (one fully-onboarded client) ----------
    if let Some(first) = client_ids.first() {
        let completed_at = s.days_from_now(-30).await?;
        let steps = [
            "identity",
            "contact",
            "consent",
            "care_plan",
            "budget",
            "agreement",
            "activation",
        ];
        let rows = steps
            .iter()
            .map(|step| {
                s.demo(json!({
                    "client_id": first,
                    "step": step,
                    "status": "completed",
                    "completed_at": completed_at,
                    "completed_by": user,
                }))
            })
            .collect();
        s.insert("client_intake_progress", rows).await?;
    }

    // ---------- Employees ----------
    let submitted_2 = s.days_from_now(-2).await?;
    let submitted_1 = s.days_from_now(-1).await?;
    let rows = vec![
        s.demo(
            json!({ "full_name": "Jessica Roberts", "email": "j.roberts@demo.local", "phone": "+61 412 700 101", "department": "Care Staff", "position": "Support Worker", "schads_level": 2, "schads_pay_point": 1, "is_active": true, "hire_date": s.date(-380), "onboarding_status": "approved", "super_fund_name": "AustralianSuper", "bank_bsb": "062-000", "bank_account_name": "J Roberts" }),
        ),
        s.demo(
            json!({ "full_name": "Michael Tran", "email": "m.tran@demo.local", "phone": "+61 412 700 102", "department": "Care Staff", "position": "Senior Support Worker", "schads_level": 3, "schads_pay_point": 2, "is_active": true, "hire_date": s.date(-720), "onboarding_status": "approved" }),
        ),
        s.demo(
            json!({ "full_name": "Sophia Russo", "email": "s.russo@demo.local", "phone": "+61 412 700 103", "department": "Coordination", "position": "Service Coordinator", "schads_level": 4, "schads_pay_point": 1, "is_active": true, "hire_date": s.date(-1100), "onboarding_status": "approved" }),
        ),
        s.demo(
            json!({ "full_name": "Ethan Khan", "email": "e.khan@demo.local", "phone": "+61 412 700 104", "department": "Care Staff", "position": "Support Worker", "schads_level": 2, "is_active": false, "onboarding_status": "submitted", "onboarding_submitted_at": submitted_2, "hire_date": s.date(-30) }),
        ),
        s.demo(
            json!({ "full_name": "Mia Stewart", "email": "m.stewart@demo.local", "phone": "+61 412 700 105", "department": "Care Staff", "position": "Disability Support Worker", "schads_level": 2, "is_active": false, "onboarding_status": "submitted", "onboarding_submitted_at": submitted_1, "hire_date": s.date(-14) }),
        ),
    ];
    let employees = s.insert("employees", rows).await?;
    // Only ACTIVE workers are rostered; the two pending-onboarding workers stay unrostered.
    let emp_ids: Vec<Value> = employees
        .iter()
        .filter(|e| e.get("is_active") == Some(&Value::Bool(true)))
        .map(|e| e.get("id").cloned().unwrap_or(Value::Null))
        .collect();

    // ---------- Demo qualifications (labelled, so the roster gate passes legitimately) ----------
    // The roster qualification gate requires first aid + police check (+ NDIS worker screening for an NDIS
    // provider). These rows are SAMPLE data: the number and note say so, and they are deleted with the demo worker
    // by "Clear demo data". The table has no is_demo_data column.
    if !emp_ids.is_empty() {
        let quals = [
            "first_aid",
            "cpr",
            "police_check",
            "manual_handling",
            "ndis_worker_screening",
        ];
        let mut rows = Vec::new();
        for (w, eid) in emp_ids.iter().enumerate() {
            for (k, q) in quals.iter().enumerate() {
                rows.push(json!({
                    "tenant_id": tenant,
                    "employee_id": eid,
                    "qualification_type": q,
                    "qualification_number": format!("DEMO-SAMPLE-{}{}", w + 1, k + 1),
                    "issue_date": s.date(-200),
                    "expiry_date": s.date(500),
                    "notes": "Demo sample data — not a real check. Removed with \"Clear demo data\".",
                    "created_by": user,
                }));
            }
        }
        s.insert("employee_qualifications", rows).await?;
    }

    // ---------- Shifts ----------
    let mut shifts_made = Vec::new();
    if !client_ids.is_empty() && !emp_ids.is_empty() {
        let titles = [
            "Morning personal care",
            "Community access",
            "Domestic assistance",
            "Social support",
        ];
        let offsets = [-7, -5, -3, -1, 0, 0, 1, 2, 3, 5, 7, 10];
        let mut rows = Vec::new();
        for (i, off) in offsets.iter().enumerate() {
            // Two shifts today: the second one in the afternoon so no worker is double-booked.
            let afternoon = *off == 0 && i % 2 == 1;
            rows.push(s.demo(json!({
                "title": titles[i % 4],
                "client_id": client_ids[i % client_ids.len()],
                "employee_id": emp_ids[i % emp_ids.len()],
                "shift_date": s.date(*off),
                "start_time": if afternoon { "14:00:00" } else { "09:00:00" },
                "end_time": if afternoon { "18:00:00" } else { "13:00:00" },
                "status": if *off < 0 { "completed" } else { "scheduled" },
                "segment": "ndis",
                "unit_price": 66.78,
                "schads_level": 2,
            })));
        }
        // 2 unassigned drafts
        for i in 0..2 {
            rows.push(s.demo(json!({
                "title": "Unassigned community access",
                "client_id": client_ids[i % client_ids.len()],
                "employee_id": null,
                "shift_date": s.date(4 + i as i64),
                "start_time": "14:00:00",
                "end_time": "17:00:00",
                "status": "draft",
                "segment": "ndis",
                "unit_price": 66.78,
            })));
        }
        shifts_made = s.insert("client_shifts", rows).await?;

        // ---------- Client notes (with required fields) ----------
        let notes = [
            "Client appeared in good spirits today, completed all ADLs independently with minimal prompting.",
            "Family meeting held — discussed updated goals for Q2. All parties aligned on focus areas.",
            "Medication review completed with GP. No changes required at this stage. Continuing current regime.",
            "New behaviour support strategy implemented; monitoring response across multiple shifts.",
        ];
        let rows = client_ids
            .iter()
            .take(4)
            .enumerate()
            .map(|(i, cid)| {
                s.demo(json!({
                    "client_id": cid,
                    "author_id": user,
                    "note_type": "progress",
                    "content": notes[i],
                }))
            })
            .collect();
        s.insert("client_notes", rows).await?;

        // ---------- Attendance for completed shifts ----------
        let completed: Vec<_> = shifts_made
            .iter()
            .filter(|sh| sh.get("status").and_then(Value::as_str) == Some("completed"))
            .cloned()
            .collect();
        if !completed.is_empty() {
            let mut rows = Vec::new();
            for sh in &completed {
                // The rostered instants in the organisation's time zone (the check-in window gate compares them).
                let date = text(sh, "shift_date");
                let check_in = s.instant(&date, &text(sh, "start_time")).await?;
                let check_out = s.instant(&date, &text(sh, "end_time")).await?;
                rows.push(json!({
                    "tenant_id": tenant,
                    "is_demo_data": true,
                    "client_id": sh.get("client_id"),
                    "employee_id": sh.get("employee_id"),
                    "shift_id": sh.get("id"),
                    "check_in": check_in,
                    "check_out": check_out,
                    "check_in_lat": -33.8915,
                    "check_in_lng": 151.2767,
                    "check_out_lat": -33.8915,
                    "check_out_lng": 151.2767,
                    "is_within_geofence": true,
                    "worked_hours": 4,
                }));
            }
            s.insert("client_attendance", rows).await?;

            // ---------- 7-step shift completion wizard for completed shifts ----------
            let step_names = [
                "Pre-shift check-in",
                "Tasks completed",
                "Medication (eMAR)",
                "Progress note",
                "Incidents recorded",
                "Receipts/expenses",
                "Sign-off",
            ];
            let mut rows = Vec::new();
            for sh in &completed {
                for (idx, name) in step_names.iter().enumerate() {
                    let step_number = idx + 1;
                    let data = match step_number {
                        1 => json!({ "lat": -33.8915, "lng": 151.2767, "on_time": true }),
                        3 => json!({ "medications": [], "emar_complete": true }),
                        5 => json!({ "incidents": 0 }),
                        7 => {
                            json!({ "worker_signature": "demo-sig-w", "client_signature": "demo-sig-c", "signed_at": now })
                        }
                        _ => json!({ "auto_seeded": true }),
                    };
                    rows.push(s.demo(json!({
                        "shift_id": sh.get("id"),
                        "step_number": step_number,
                        "step_name": name,
                        "completed": true,
                        "completed_at": now,
                        "completed_by": user,
                        "data": data,
                    })));
                }
            }
            s.insert("shift_completion_steps", rows).await?;
        }
    }

    // ---------- Products ----------
    let products = [
        ("Disposable gloves (box 100)", "PPE-GLV-100", 18.50, 9.20, 240, "PPE"),
        ("Surgical masks (box 50)", "PPE-MSK-50", 14.00, 6.50, 180, "PPE"),
        ("Hand sanitiser 500ml", "HYG-SAN-500", 8.95, 3.40, 95, "Hygiene"),
        (
            "Continence pads (pack 28)",
            "CON-PAD-28",
            32.00,
            14.80,
            60,
            "Continence",
        ),
        ("Wheelchair cushion", "MOB-CSH-01", 145.00, 78.00, 12, "Mobility"),
        ("Walking frame", "MOB-WLK-01", 220.00, 125.00, 8, "Mobility"),
        ("Blood pressure monitor", "MED-BPM-01", 89.00, 42.00, 15, "Medical"),
        ("Pulse oximeter", "MED-PLS-01", 45.00, 18.00, 22, "Medical"),
    ];
    let rows = products
        .iter()
        .map(|(name, sku, price, cost, stock, category)| {
            s.demo(json!({
                "name": name,
                "sku": sku,
                "price": num(*price),
                "cost": num(*cost),
                "stock_qty": stock,
                "category": category,
            }))
        })
        .collect();
    s.insert("products", rows).await?;

    // ---------- Invoices ----------
    // One per completed demo shift, priced from it (4 h × unit price, NDIS supports are GST-free); these may be
    // sent / overdue because they carry their source. The other samples are manual draft / paid invoices, the only
    // statuses an unsourced invoice may hold (invoices_source_required).
    if !partner_ids.is_empty() {
        let shift_statuses = ["paid", "sent", "paid", "overdue"];
        let manual_statuses = ["draft", "paid", "draft", "paid"];
        let mut rows: Vec<Value> = Vec::new();
        let completed = shifts_made
            .iter()
            .filter(|sh| sh.get("status").and_then(Value::as_str) == Some("completed"));
        for (i, shift) in completed.take(shift_statuses.len()).enumerate() {
            let status = shift_statuses[i];
            let subtotal = cents(4.0 * 66.78);
            let issued = s.date(-6 + i as i64);
            let due = s.date(if status == "overdue" { -1 } else { 14 + i as i64 });
            rows.push(s.demo(json!({
                "partner_id": partner_ids[i % partner_ids.len()],
                "invoice_number": format!("INV-DEMO-{}", 1000 + rows.len()),
                "subtotal": num(subtotal),
                "tax_amount": 0,
                "total": num(subtotal),
                "status": status,
                "issued_date": issued,
                "due_date": due,
                "created_by": user,
                "invoice_type": "customer_invoice",
                "funding_source": "ndis",
                "source_type": "client_shift",
                "source_id": shift.get("id"),
            })));
        }
        while rows.len() < 8 {
            let i = rows.len();
            let status = manual_statuses[i % manual_statuses.len()];
            let subtotal = 450.0 + i as f64 * 175.0;
            rows.push(s.demo(json!({
                "partner_id": partner_ids[i % partner_ids.len()],
                "invoice_number": format!("INV-DEMO-{}", 1000 + i),
                "subtotal": num(subtotal),
                "tax_amount": num(cents(subtotal * 0.10)),
                "total": num(cents(subtotal * 1.10)),
                "status": status,
                "issued_date": s.date(-30 + i as i64 * 3),
                "due_date": s.date(14 + i as i64),
                "created_by": user,
                "invoice_type": "customer_invoice",
                "funding_source": "private",
                "source_type": null,
                "source_id": null,
            })));
        }
        let invoices = s.insert("invoices", rows).await?;

        // ---------- Budget ledger debits for paid invoices linked to a shift ----------
        // Each participant's first demo bucket (the edge function read them back; these are the ones just written).
        if !invoices.is_empty() {
            let mut bucket_by_client: Vec<(Value, Value)> = Vec::new();
            for b in &buckets_made {
                let client = b.get("client_id").cloned().unwrap_or(Value::Null);
                if !bucket_by_client.iter().any(|(c, _)| *c == client) {
                    bucket_by_client.push((client, b.get("id").cloned().unwrap_or(Value::Null)));
                }
            }
            let mut debits = Vec::new();
            for inv in &invoices {
                let source = inv.get("source_id").cloned().unwrap_or(Value::Null);
                if inv.get("status").and_then(Value::as_str) != Some("paid") || source.is_null() {
                    continue;
                }
                let Some(sh) = shifts_made.iter().find(|sh| sh.get("id") == Some(&source)) else {
                    continue;
                };
                let client = sh.get("client_id").cloned().unwrap_or(Value::Null);
                let Some((_, bucket)) = bucket_by_client.iter().find(|(c, _)| *c == client) else {
                    continue;
                };
                let id = text(inv, "id");
                let total = inv.get("total").and_then(Value::as_f64).unwrap_or_default();
                debits.push(s.demo(json!({
                    "client_id": client,
                    "funding_bucket_id": bucket,
                    "entry_type": "debit",
                    "amount": num(total),
                    "balance_after": 0, // recalculated by trigger
                    "source_type": "invoice",
                    "source_id": inv.get("id"),
                    "description": format!("Service delivery — invoice {}", &id[..id.len().min(8)]),
                    "created_by": user,
                })));
            }
            if !debits.is_empty() {
                s.insert("budget_ledger", debits).await?;
            }
        }
    }

    // ---------- Projects + tasks ----------
    let rows = vec![
        s.demo(
            json!({ "name": "Q2 Compliance Audit Prep", "status": "active", "description": "Prepare documentation and shift notes for upcoming NDIS quality audit." }),
        ),
        s.demo(
            json!({ "name": "Worker Onboarding Refresh", "status": "active", "description": "Update induction modules and certification tracking." }),
        ),
        s.demo(
            json!({ "name": "New Brisbane SIL Property", "status": "planning", "description": "Set up rostering and budgets for new shared living property." }),
        ),
    ];
    let projects = s.insert("projects", rows).await?;
    let project_ids = ids(&projects);

    if !project_ids.is_empty() {
        let titles = [
            "Collect 30 days of shift notes",
            "Review medication charts",
            "Update client care plans",
            "Refresh first-aid certifications",
            "Run worker compliance report",
            "Schedule team meeting",
            "Draft new induction module",
            "Order welcome packs",
            "Approve new shift templates",
            "Site inspection checklist",
            "Confirm furniture delivery",
            "Roster staff for opening week",
        ];
        let rows = titles
            .iter()
            .enumerate()
            .map(|(i, title)| {
                let status = ["todo", "in_progress", "done"][i % 3];
                let priority = ["low", "medium", "high"][i % 3];
                s.demo(json!({
                    "project_id": project_ids[i % project_ids.len()],
                    "title": title,
                    "status": status,
                    "priority": priority,
                    "due_date": s.date(7 + i as i64),
                    "assigned_to": null,
                }))
            })
            .collect();
        s.insert("tasks", rows).await?;
    }

    // ---------- Incidents (correct schema: incident_type, description, reported_at) ----------
    if !client_ids.is_empty() {
        let client = |i: usize| client_ids.get(i).cloned().unwrap_or(Value::Null);
        let reported = [
            s.days_from_now(-12).await?,
            s.days_from_now(-8).await?,
            s.days_from_now(-3).await?,
            s.days_from_now(-1).await?,
        ];
        let rows = vec![
            s.demo(
                json!({ "client_id": client(0), "incident_type": "fall", "description": "Client slipped while transferring from chair. No injury sustained. Reviewed transfer technique with worker.", "severity": "low", "status": "resolved", "reported_at": reported[0], "resolution_notes": "Reviewed transfer technique with worker. Updated risk assessment in care plan to include transfer protocol.", "immediate_action_taken": "Assisted client back to chair, performed welfare check, documented vitals." }),
            ),
            s.demo(
                json!({ "client_id": client(1), "incident_type": "medication", "description": "Evening medication was not administered due to worker handover error. GP notified, no clinical impact recorded.", "severity": "medium", "status": "resolved", "reported_at": reported[1], "resolution_notes": "Implemented updated handover checklist requiring sign-off. GP notified. No clinical impact.", "immediate_action_taken": "Notified GP, contacted next shift worker, reviewed handover process." }),
            ),
            s.demo(
                json!({ "client_id": client(2), "incident_type": "behaviour", "description": "Client became distressed during community outing. De-escalation strategies applied successfully.", "severity": "high", "status": "open", "reported_at": reported[2], "immediate_action_taken": "Removed client from triggering environment, applied positive behaviour support plan." }),
            ),
            s.demo(
                json!({ "client_id": client(3), "incident_type": "equipment", "description": "Hoist alarm sounded mid-transfer; client safely lowered. Equipment removed from service for inspection.", "severity": "medium", "status": "open", "reported_at": reported[3], "immediate_action_taken": "Lowered client safely, removed hoist from service, contacted maintenance." }),
            ),
        ];
        s.insert("incidents", rows).await?;
    }

    // ---------- Knowledge articles ----------
    let rows = vec![
        s.demo(
            json!({ "title": "Welcome to ProtectorCare", "category": "Getting Started", "body": "This is your operations hub. Use the sidebar to navigate between Clients, Rostering, Finance, and HR." }),
        ),
        s.demo(
            json!({ "title": "Completing a shift the right way", "category": "Workforce", "body": "The 7-step shift completion wizard ensures every shift meets NDIS quality standards." }),
        ),
        s.demo(
            json!({ "title": "Raising an incident report", "category": "Compliance", "body": "Incidents must be raised within 24 hours. Critical incidents auto-flag for review." }),
        ),
        s.demo(
            json!({ "title": "Generating an NDIS claim", "category": "Finance", "body": "Claims are generated automatically when a shift is completed and approved." }),
        ),
        s.demo(
            json!({ "title": "Inviting your team", "category": "Admin", "body": "Use the invitation system in HR to onboard new workers — they receive a secure setup link by email." }),
        ),
    ];
    s.insert("knowledge_articles", rows).await?;

    // ---------- Notifications ----------
    // For the admin who asked for the sample set. They describe the demo rows above (two onboarding submissions,
    // one overdue invoice) and say so. "Clear demo data" deletes them by these exact titles (notifications carry
    // no is_demo_data flag).
    let rows = NOTIFICATIONS
        .iter()
        .map(|(title, message, kind)| {
            json!({ "tenant_id": tenant, "user_id": user, "title": title, "message": message, "type": kind })
        })
        .collect();
    s.insert("notifications", rows).await?;

    Ok(s.inserted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_as_javascript_writes_them() {
        assert_eq!(num(cents(4.0 * 66.78)).to_string(), "267.12");
        assert_eq!(num(cents(1150.0 * 0.10)).to_string(), "115");
        assert_eq!(num(cents(1150.0 * 1.10)).to_string(), "1265");
        assert_eq!(num(cents(1325.0 * 1.10)).to_string(), "1457.5");
        assert_eq!(num(18.5).to_string(), "18.5");
    }

    #[test]
    fn failures_are_worded_without_the_database() {
        let o = Outcome::failed("clients", "a record like it already exists");
        assert_eq!(o.status(), "failed");
        assert_eq!(
            o.message.as_deref(),
            Some("The sample data couldn't be loaded: clients (a record like it already exists)")
        );
        let o = Outcome::failed("_seed", "the database refused it");
        assert_eq!(
            o.message.as_deref(),
            Some("The sample data couldn't be loaded: seeding stopped (the database refused it)")
        );
        assert_eq!(label("employees"), "workers");
        assert_eq!(label("some_table"), "some table");
        assert_eq!(seed_reason(&sqlx::Error::RowNotFound), "the database refused it");
    }

    #[test]
    fn column_lists() {
        // every key any row has, once, in the order first seen; each quoted, a quote in a name doubled
        let rows = [
            json!({ "name": "a", "tenant_id": 1 }),
            json!({ "name": "b", "odd\"col": 2 }),
            json!("not a row"),
        ];
        assert_eq!(column_list(&rows), r#""name", "tenant_id", "odd""col""#);
        assert_eq!(column_list(&[]), "");
        assert_eq!(ident("x\"; drop table t; --"), r#""x""; drop table t; --""#);
    }
}
