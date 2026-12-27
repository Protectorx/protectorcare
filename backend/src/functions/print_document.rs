//! `print-document`: the Print buttons on the Finance, Care Plans, Clients, Incidents, Schedule, Documents,
//! Compliance and Employee Documents screens, and the Auditor Portal's worker documents.
//!
//! Ported from `supabase/functions/print-document`. Same request (`{ type, id }`) and answers: for `invoice`,
//! `care_plan`, `incident_report`, `shift_report` and `client_profile` an A4 page, `{ html, title }`
//! (`crate::print_html`, the edge function's own HTML, pinned by golden output from it); for `client_document` and
//! `document_compliance` a ten-minute link to the stored file, `{ url, title }`. Refusals are `{ error }` (some with
//! a `detail` sentence the app shows), with the edge function's words where it had them.
//!
//! Everything is one transaction, as the caller (`db::begin`), so the schema's own policies decide what each person
//! may print, exactly as they decide what each screen lists:
//!
//! - The caller's organisation is their profile's (403 `no_tenant` without one: portal and family logins, as
//!   before), and only its records are printed.
//! - Each record and its related rows are read under the row-level policies: staff (`manager`, `company_admin`,
//!   `platform_admin`) and other members of the organisation read invoices, client profiles and client documents;
//!   a care plan only whoever may read its participant (since Q72, `care_plans_select`: staff, office readers,
//!   auditors, the participant's coordinator, a worker who cares for them); a support worker (a member with an employee record) only the incidents they reported or are
//!   assigned to, their own shifts (with their own attendance) and their own compliance rows, and (since Q23,
//!   `clients_select`) only the participants they care for: a record of another participant prints without the
//!   participant block. Staff, office readers and auditors read every participant, a coordinator their own. The
//!   other policies narrow only members with an employee record: one without (a `viewer`) reads every incident,
//!   shift and compliance row.
//!   A shift report printed by someone the `employees` policies show no worker's record (auditors, members without
//!   an employee record) says "Unassigned". A record the caller cannot read is 404 `not_found`, as one that does
//!   not exist.
//! - A participant the organisation has removed (`clients.deleted_at`) is hidden by `clients_select` from everyone;
//!   their care plans, incidents and shifts still name them, as the edge function's pages did: for a record the
//!   caller can read, and only when the caller could read that participant were they not removed
//!   (`_can_read_client`), the participant is read as the service, in the organisation alone. A coordinator's
//!   link ends with the removal (`_is_client_coordinator` counts live clients only), so a coordinator who is not
//!   staff prints such a record without them. A removed participant's own profile is 404 `not_found` (no screen
//!   lists them).
//! - NDIS and aged-care numbers are decrypted by `decrypt_client_pii`, as the caller: it decrypts only for staff of
//!   the participant's organisation and records the decryption against the person. Anyone else gets the masked
//!   number the rest of the app shows (`ndis_number_mask`, `•••• 456`).
//! - A Tier 1 auditor (`current_user_is_auditor`, asked once) prints only while their assignment with the
//!   organisation is live (`_auditor_live_assignment`: active or result submitted, both modules on), for every
//!   type (403 `forbidden` otherwise). An ended assignment can leave the auditor's profile stamped with the
//!   organisation until they next open the portal, and the policies read that stamp, so this is checked here. The
//!   print is an export: it is recorded in `audit_logs` (`auditor_export`) in the transaction, before the answer,
//!   and the page is watermarked; nothing is given if it cannot be recorded (500 `export_not_recorded`).
//! - The organisation's logo comes from `get_document_branding`, as the caller; if it cannot be read the page
//!   carries the name alone.
//! - Dates and times are the organisation's (`tenants.timezone`, Australia/Sydney if unset or unknown), written by
//!   the database as `toLocaleString("en-AU")` and `toLocaleDateString("en-AU")` wrote them, the "Printed" date too.
//!   The zone names the database knows are read once per process (`pg_timezone_names` reads the whole time-zone
//!   database each time); a zone added to the server's time-zone data later is known after a restart.
//! - A stored file opens only if the caller can read its row (`client_documents`, `document_compliance`), and only
//!   a file the caller may read, since a member can write a row naming any path in the organisation's folders:
//!   - a client document's file must be in the organisation's part of the files bucket and pass that bucket's own
//!     read rule, as the caller (`file_belongs_to_my_tenant`: a worker's `{tenant}/employee-docs/{employee}/`
//!     folder is staff's and that worker's alone);
//!   - a compliance document's file (either bucket) opens for staff and for a live auditor anywhere in the
//!     organisation's folder, for the worker the row belongs to only in their own folder (`{tenant}/{employee}/`,
//!     where their uploads are), and for no one else: the rule of `worker_documents_read`; the compliance-docs
//!     bucket gives members no read of worker files (only of the purchased templates, which this never serves). An auditor's open goes through `auditor_open_worker_document`, which
//!     checks the assignment and records the open.
//!
//!   A file outside those folders is 404 `file_not_found`; a caller none of these allow is 404 `not_found`. The
//!   link is made by `crate::storage`, which refuses a file the upload scan holds back (409 `file_unavailable`),
//!   and checks again when the link is used.
//!
//! Different from the edge function, on purpose:
//!
//! - Every read was made with the service's rights and filtered by organisation alone, so any member (a support
//!   worker included) could print any record of the organisation, and have any client or compliance document
//!   linked, including a row they wrote themselves naming a colleague's file; now the policies and the buckets'
//!   own read rules decide, as above. A member without an employee record (a `viewer`) no longer opens compliance
//!   files (no screen offered them one).
//! - NDIS and aged-care numbers were decrypted with the service's rights (`svc_client_pii`) for anyone who asked,
//!   auditors included, and the decryption was recorded without the person. Now only staff get them in full, and
//!   the decryption's audit entry is `decrypt_client_pii`'s: `entity_type` `clients`, no `entity_id`, the
//!   participant in `new_data.client_id` (`svc_client_pii` wrote the participant as `entity_id`, with
//!   `new_data.via`).
//! - An auditor's live assignment was checked only for compliance documents. An auditor is whoever
//!   `current_user_is_auditor` says (the `auditor` role, or a login in `auditor_accounts`), asked once; the edge
//!   function asked `user_roles` alone, twice. The watermark's "Exported at" is its audit entry's time (the
//!   transaction's start), and its email the one in the caller's token (the edge function read `auth.users`).
//! - Times were written in UTC (the edge runtime's zone), 10 or 11 hours off, and sometimes on the wrong day.
//! - The shift report's "Progress Note" is the latest note recorded for that shift (`client_notes.shift_id`); it
//!   was the participant's latest note from any shift. With no note for the shift there is no Progress Note.
//!   When a shift has more than one attendance record the latest check-in is shown (the edge function showed none).
//! - Each HTML print is recorded in `print_jobs` in the same transaction, and nothing is printed if it cannot be
//!   (500 `print_not_recorded`): the edge function meant to "record EVERY print", and the app promises it, but
//!   ignored a failed write. An auditor's print is recorded by its `auditor_export` entry instead, because the
//!   schema refuses an auditor's write to `print_jobs` (the edge function wrote it with the service's rights).
//!   Stored files are never in `print_jobs` (its `document_type` check allows only the HTML types; every such write
//!   failed before), so their opens are recorded in `audit_logs` (`print_document_opened`, an action only the
//!   server may write: migration `20261217100000`), with the link.
//! - A record that cannot be found or read is 404 `not_found`, a stored file that is missing or outside the
//!   caller's folders 404 `file_not_found`, a file the scan holds back 409 `file_unavailable` (all were 500
//!   `internal_error`), and an id that is not an id is 404 (it was 500).
//! - The request is checked before the caller's organisation is looked up: an unknown type is 400 and an id that
//!   is not one 404 even for a login with no organisation (the edge function answered 403 `no_tenant` first). A
//!   method other than POST is a bare 405 (it was `{ error: "method_not_allowed" }`). The app sends neither.
//! - Rows the edge function listed in no particular order are in a fixed one: line items by their sort order,
//!   goals, supports, contacts and plans by when they were added.
//! - The request is read only once the caller has been checked, and may be at most 4 KB (413 `payload_too_large`);
//!   browsers on other origins are not served (the service's `ALLOWED_ORIGINS`; the edge function allowed any).
//!   The link is at `SITE_URL` (see `crate::storage`).
//!
//! Kept: the HTML; the watermark's lines; a login with no organisation is 403 `no_tenant`; an unknown type is
//! 400 `unknown document type: <type>`. No screen offers auditors (or members without an employee record) a shift
//! report, whose worker they would see as "Unassigned".

use super::{FnError, SMALL_REQUEST_BYTES, as_caller, as_service, hyphenated_uuid, read_body};
use crate::print_html::{self, Brand, Kind, Numbers, Page};
use crate::storage::{self, FileError};
use crate::{AppState, auth::Caller, db, error::ApiError, storage_path};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use std::collections::HashSet;
use std::sync::OnceLock;
use uuid::Uuid;

/// How long a link to a stored file lasts: ten minutes, as before.
const LINK_SECONDS: i64 = 600;

/// A moment as `toLocaleString("en-AU")` writes it ("18/12/2026, 1:05:09 am"), in the organisation's zone (`$3`).
macro_rules! local {
    ($at:literal) => {
        concat!("to_char(", $at, " at time zone $3, 'DD/MM/YYYY, FMHH12:MI:SS am')")
    };
}

/// Today in the organisation's zone (`$3`), as `toLocaleDateString("en-AU", long month)` wrote it for the page's
/// "Printed" line.
macro_rules! printed {
    () => {
        "to_char(now() at time zone $3, 'DD FMMonth YYYY')"
    };
}

/// The end of a record's query: the participant if the caller can see them (their id and masked numbers), the
/// record's own participant (`$client`, whether or not the caller can see them), and the "Printed" date.
macro_rules! tail {
    ($client:literal) => {
        concat!(
            "c.id, c.ndis_number_mask, c.aged_care_number_mask, ",
            $client,
            ", ",
            printed!()
        )
    };
}

/// What each page shows of its participant (`c`).
macro_rules! care_plan_participant {
    () => {
        "jsonb_build_object('name', c.name, 'date_of_birth', c.date_of_birth, 'segment', c.segment, \
                            'address', c.address, 'city', c.city, 'state', c.state, 'phone', c.phone, \
                            'email', c.email)"
    };
}
macro_rules! incident_participant {
    () => {
        "jsonb_build_object('name', c.name, 'date_of_birth', c.date_of_birth)"
    };
}
macro_rules! shift_participant {
    () => {
        "jsonb_build_object('name', c.name)"
    };
}

/// A participant the organisation has removed (`clients.deleted_at`), for a record of theirs the caller can read:
/// what the page shows of them, their id and their masked numbers. Read as the service, in the organisation alone,
/// and only after `_can_read_client` (as the caller) says the caller could read them were they not removed, so this
/// passes over the removal and nothing else.
macro_rules! removed_participant {
    ($json:expr) => {
        concat!(
            "select ",
            $json,
            ", c.id, c.ndis_number_mask, c.aged_care_number_mask from public.clients c \
              where c.id = $1 and c.tenant_id = $2 and c.deleted_at is not null"
        )
    };
}

const INVOICE: &str = concat!(
    "select jsonb_build_object( \
       'invoice_number', i.invoice_number, 'status', i.status, 'issued_date', i.issued_date, 'due_date', i.due_date, \
       'funding_source', i.funding_source, 'subtotal', i.subtotal, 'tax_amount', i.tax_amount, 'total', i.total, \
       'notes', i.notes, \
       'partners', (select jsonb_build_object('name', p.name, 'email', p.email, 'phone', p.phone, 'city', p.city, \
                                              'state', p.state) \
                      from public.partners p where p.id = i.partner_id), \
       'items', coalesce((select jsonb_agg(jsonb_build_object('description', l.description, 'quantity', l.quantity, \
                                                              'unit_price', l.unit_price, 'subtotal', l.subtotal) \
                                           order by l.sort_order nulls last, l.created_at, l.id) \
                            from public.invoice_line_items l where l.invoice_id = i.id), '[]'::jsonb)), \
     null::uuid, null::text, null::text, null::uuid, ",
    printed!(),
    " from public.invoices i where i.id = $1 and i.tenant_id = $2"
);

const CARE_PLAN: &str = concat!(
    "select jsonb_build_object( \
       'plan_type', cp.plan_type, 'status', cp.status, 'plan_start_date', cp.plan_start_date, \
       'plan_end_date', cp.plan_end_date, 'total_budget', cp.total_budget, 'plan_manager', cp.plan_manager, \
       'clients', case when c.id is null then null else ",
    care_plan_participant!(),
    " end, \
       'care_plan_goals', coalesce((select jsonb_agg(jsonb_build_object('goal_text', g.goal_text, \
                                     'category', g.category, 'status', g.status, 'target_date', g.target_date) \
                                     order by g.created_at, g.id) \
                                      from public.care_plan_goals g where g.care_plan_id = cp.id), '[]'::jsonb), \
       'care_plan_supports', coalesce((select jsonb_agg(jsonb_build_object('support_category', s.support_category, \
                                        'item_code', s.item_code, 'description', s.description, \
                                        'allocated_amount', s.allocated_amount, 'allocated_hours', s.allocated_hours) \
                                        order by s.created_at, s.id) \
                                         from public.care_plan_supports s where s.care_plan_id = cp.id), '[]'::jsonb)), ",
    tail!("cp.client_id"),
    " from public.care_plans cp left join public.clients c on c.id = cp.client_id \
     where cp.id = $1 and cp.tenant_id = $2"
);

const INCIDENT: &str = concat!(
    "select jsonb_build_object( \
       'incident_type', i.incident_type, 'severity', i.severity, 'status', i.status, \
       'reported_at_local', ",
    local!("i.reported_at"),
    ", 'description', i.description, 'immediate_action_taken', i.immediate_action_taken, \
       'resolution_notes', i.resolution_notes, \
       'clients', case when c.id is null then null else ",
    incident_participant!(),
    " end), ",
    tail!("i.client_id"),
    " from public.incidents i left join public.clients c on c.id = i.client_id \
     where i.id = $1 and i.tenant_id = $2"
);

const SHIFT: &str = concat!(
    "select jsonb_build_object( \
       'title', s.title, 'shift_date', s.shift_date, 'start_time', s.start_time, 'end_time', s.end_time, \
       'status', s.status, 'segment', s.segment, 'unit_price', s.unit_price, \
       'clients', case when c.id is null then null else ",
    shift_participant!(),
    " end, \
       'employees', (select jsonb_build_object('full_name', e.full_name, 'position', e.position, \
                                               'schads_level', e.schads_level) \
                       from public.employees e where e.id = s.employee_id), \
       'steps', coalesce((select jsonb_agg(jsonb_build_object('step_number', st.step_number, \
                            'step_name', st.step_name, 'completed', st.completed, 'completed_at_local', ",
    local!("st.completed_at"),
    ") order by st.step_number, st.id) \
                            from public.shift_completion_steps st where st.shift_id = s.id), '[]'::jsonb), \
       'attendance', (select jsonb_build_object('check_in_local', ",
    local!("a.check_in"),
    ", 'check_out_local', ",
    local!("a.check_out"),
    ", 'worked_hours', a.worked_hours, 'is_within_geofence', a.is_within_geofence) \
                        from public.client_attendance a where a.shift_id = s.id \
                       order by a.check_in desc, a.id desc limit 1), \
       'note', (select jsonb_build_object('content', n.content) from public.client_notes n \
                 where n.shift_id = s.id and n.client_id = s.client_id and n.tenant_id = s.tenant_id \
                 order by n.created_at desc, n.id desc limit 1)), ",
    tail!("s.client_id"),
    " from public.client_shifts s left join public.clients c on c.id = s.client_id \
     where s.id = $1 and s.tenant_id = $2"
);

const CLIENT_PROFILE: &str = concat!(
    "select jsonb_build_object( \
       'name', c.name, 'date_of_birth', c.date_of_birth, 'status', c.status, 'segment', c.segment, \
       'email', c.email, 'phone', c.phone, 'address', c.address, 'city', c.city, 'state', c.state, \
       'zip_code', c.zip_code, 'primary_disability', c.primary_disability, 'support_level', c.support_level, \
       'client_contacts', coalesce((select jsonb_agg(jsonb_build_object('name', cc.name, \
                                     'relationship', cc.relationship, 'phone', cc.phone, 'email', cc.email, \
                                     'is_emergency', cc.is_emergency) order by cc.created_at, cc.id) \
                                      from public.client_contacts cc where cc.client_id = c.id), '[]'::jsonb), \
       'care_plans', coalesce((select jsonb_agg(jsonb_build_object('plan_type', p.plan_type, 'status', p.status, \
                                'plan_start_date', p.plan_start_date, 'plan_end_date', p.plan_end_date, \
                                'total_budget', p.total_budget) order by p.created_at, p.id) \
                                 from public.care_plans p where p.client_id = c.id), '[]'::jsonb)), ",
    tail!("c.id"),
    " from public.clients c where c.id = $1 and c.tenant_id = $2"
);

const REMOVED_CARE_PLAN_PARTICIPANT: &str = removed_participant!(care_plan_participant!());
const REMOVED_INCIDENT_PARTICIPANT: &str = removed_participant!(incident_participant!());
const REMOVED_SHIFT_PARTICIPANT: &str = removed_participant!(shift_participant!());

/// What may be printed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Printable {
    Html(Kind),
    ClientDocument,
    DocumentCompliance,
}

impl Printable {
    fn from_type(t: &str) -> Option<Self> {
        match t {
            "client_document" => Some(Self::ClientDocument),
            "document_compliance" => Some(Self::DocumentCompliance),
            other => Kind::from_type(other).map(Self::Html),
        }
    }
}

/// Who is printing: their organisation (its name and zone), their name, and whether they are an auditor.
struct Who {
    user: Uuid,
    email: Option<String>,
    full_name: Option<String>,
    tenant: Uuid,
    tenant_name: String,
    zone: String,
    auditor: bool,
}

/// A record as the caller reads it: the JSON its page is built from; its participant if the caller can see them,
/// with their masked numbers; the record's own participant (`client_id`); and the "Printed" date.
struct Record {
    doc: Value,
    client: Option<Uuid>,
    masked: Numbers,
    of_client: Option<Uuid>,
    printed: String,
}

/// The zone an organisation's times are written in when it has none the database knows.
const DEFAULT_ZONE: &str = "Australia/Sydney";

/// The zone names the database knows (`pg_timezone_names`), read once per process: that view reads the whole
/// time-zone database on every use (milliseconds), too much to pay on every print.
static ZONE_NAMES: OnceLock<HashSet<String>> = OnceLock::new();

fn error(status: StatusCode, code: &str) -> FnError {
    FnError::new(status, code, None)
}

fn explained(status: StatusCode, code: &str, detail: &str) -> FnError {
    FnError::new(status, code, Some(detail))
}

fn unauthorized() -> FnError {
    error(StatusCode::UNAUTHORIZED, "unauthorized")
}

fn not_found() -> FnError {
    explained(
        StatusCode::NOT_FOUND,
        "not_found",
        "That record could not be found, or you do not have access to it.",
    )
}

fn file_not_found() -> FnError {
    explained(
        StatusCode::NOT_FOUND,
        "file_not_found",
        "The stored file for this document could not be found.",
    )
}

fn internal(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "print-document: database error");
    error(StatusCode::INTERNAL_SERVER_ERROR, "internal_error")
}

fn not_recorded(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "print-document: the print could not be recorded");
    explained(
        StatusCode::INTERNAL_SERVER_ERROR,
        "print_not_recorded",
        "The print could not be recorded, so it was not made. Try again.",
    )
}

fn export_not_recorded(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "print-document: an auditor export could not be recorded");
    error(StatusCode::INTERNAL_SERVER_ERROR, "export_not_recorded")
}

/// `POST /functions/v1/print-document`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    request: Request,
) -> Result<Json<Value>, FnError> {
    let Some((caller, user)) = caller.ok().and_then(|c| c.signed_in.map(|s| (c, s.user_id))) else {
        return Err(unauthorized());
    };
    let Some(body) = read_body(request, SMALL_REQUEST_BYTES).await else {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"));
    };
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_json"));
    };
    let text = |k: &str| body.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
    let (Some(kind), Some(id)) = (text("type"), text("id")) else {
        return Err(error(StatusCode::BAD_REQUEST, "type and id are required"));
    };
    let Some(document) = Printable::from_type(kind) else {
        return Err(error(
            StatusCode::BAD_REQUEST,
            &format!("unknown document type: {kind}"),
        ));
    };
    let Some(id) = hyphenated_uuid(id) else {
        return Err(not_found());
    };

    let mut tx = db::begin(&state.pool, &caller).await.map_err(|e| match e {
        ApiError::Database(e) => internal(e),
        _ => unauthorized(),
    })?;
    let email = caller.claims.get("email").and_then(Value::as_str).map(str::to_string);
    let Some(who) = who(&mut tx, user, email).await.map_err(internal)? else {
        return Err(error(StatusCode::FORBIDDEN, "no_tenant"));
    };
    // An auditor prints only under a live assignment with this organisation, whatever the document.
    let assignment = if who.auditor {
        as_service(&mut tx).await.map_err(internal)?;
        let (assignment, tenant): (Option<Uuid>, Option<Uuid>) =
            sqlx::query_as("select a.id, a.tenant_id from public._auditor_live_assignment() a")
                .fetch_one(&mut *tx)
                .await
                .map_err(internal)?;
        as_caller(&mut tx, &caller).await.map_err(internal)?;
        match assignment.filter(|_| tenant == Some(who.tenant)) {
            Some(assignment) => Some(assignment),
            None => {
                return Err(explained(
                    StatusCode::FORBIDDEN,
                    "forbidden",
                    "Your audit assignment with this organisation is not active, so its records cannot be printed.",
                ));
            }
        }
    } else {
        None
    };

    match document {
        Printable::Html(kind) => print_page(tx, &caller, &who, assignment, kind, id).await,
        stored => open_stored(&state, tx, &who, assignment, stored, id).await,
    }
}

/// The caller's organisation, as the caller reads it; `None` without one.
async fn who(
    tx: &mut Transaction<'_, Postgres>,
    user: Uuid,
    email: Option<String>,
) -> Result<Option<Who>, sqlx::Error> {
    type Row = (Option<Uuid>, Option<String>, Option<String>, Option<String>, bool);
    let (tenant, tenant_name, full_name, timezone, auditor): Row = sqlx::query_as(
        // The caller's organisation while their membership there is active (MPW1), not the bare profile column.
        "select g.tenant_id, t.name, p.full_name, t.timezone, public.current_user_is_auditor() \
           from (select auth.uid() as uid) me \
           cross join lateral (select public.get_user_tenant_id(me.uid) as tenant_id) g \
           left join public.profiles p on p.id = me.uid \
           left join public.tenants t on t.id = g.tenant_id",
    )
    .fetch_one(&mut **tx)
    .await?;
    let Some(tenant) = tenant else {
        return Ok(None);
    };
    Ok(Some(Who {
        user,
        email,
        full_name,
        tenant,
        tenant_name: tenant_name
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "ProtectorCare".into()),
        zone: zone(tx, timezone).await?,
        auditor,
    }))
}

/// The organisation's own zone (`tenants.timezone`) when the database knows it, else Australia/Sydney.
async fn zone(tx: &mut Transaction<'_, Postgres>, timezone: Option<String>) -> Result<String, sqlx::Error> {
    let Some(timezone) = timezone.filter(|z| !z.is_empty()) else {
        return Ok(DEFAULT_ZONE.into());
    };
    let names = match ZONE_NAMES.get() {
        Some(names) => names,
        None => {
            let names: Vec<String> = sqlx::query_scalar("select name from pg_catalog.pg_timezone_names")
                .fetch_all(&mut **tx)
                .await?;
            ZONE_NAMES.get_or_init(|| names.into_iter().collect())
        }
    };
    Ok(if names.contains(&timezone) {
        timezone
    } else {
        DEFAULT_ZONE.into()
    })
}

/// The organisation's name and, once verified, its logo, from `get_document_branding` as the caller. The logo is
/// decoration: if it cannot be read the page carries the name alone (never another organisation's logo).
async fn brand(tx: &mut Transaction<'_, Postgres>, who: &Who) -> Result<Brand, sqlx::Error> {
    let mut savepoint = sqlx::Acquire::begin(&mut **tx).await?;
    let branding = match sqlx::query_as::<_, (Option<Value>,)>("select public.get_document_branding()")
        .fetch_one(&mut *savepoint)
        .await
    {
        Ok((branding,)) => {
            savepoint.commit().await?;
            branding
        }
        Err(e) => {
            tracing::warn!(error = %e, "print-document: branding unavailable, printing the name only");
            savepoint.rollback().await?;
            None
        }
    };
    Ok(print_html::doc_brand(&who.tenant_name, branding.as_ref()))
}

/// A record, read as the caller (`None` if they cannot read it). A participant the organisation has removed is
/// hidden from everyone by `clients_select`; the record still names them, as it did on the edge function's page,
/// so, when `_can_read_client` (as the caller) allows it, they are read as the service (`removed_participant!`) and
/// the caller's role is given back.
async fn record(
    tx: &mut Transaction<'_, Postgres>,
    caller: &Caller,
    kind: Kind,
    id: Uuid,
    who: &Who,
) -> Result<Option<Record>, sqlx::Error> {
    type Row = (
        Value,
        Option<Uuid>,
        Option<String>,
        Option<String>,
        Option<Uuid>,
        String,
    );
    let (sql, removed) = match kind {
        Kind::Invoice => (INVOICE, None),
        Kind::CarePlan => (CARE_PLAN, Some(REMOVED_CARE_PLAN_PARTICIPANT)),
        Kind::Incident => (INCIDENT, Some(REMOVED_INCIDENT_PARTICIPANT)),
        Kind::Shift => (SHIFT, Some(REMOVED_SHIFT_PARTICIPANT)),
        Kind::ClientProfile => (CLIENT_PROFILE, None),
    };
    let Some((doc, client, ndis, aged_care, of_client, printed)) = sqlx::query_as::<_, Row>(sql)
        .bind(id)
        .bind(who.tenant)
        .bind(&who.zone)
        .fetch_optional(&mut **tx)
        .await?
    else {
        return Ok(None);
    };
    let mut record = Record {
        doc,
        client,
        masked: Numbers { ndis, aged_care },
        of_client,
        printed,
    };
    if let (None, Some(of_client), Some(removed)) = (record.client, record.of_client, removed) {
        // only someone who could read this participant were they not removed (staff, office readers, auditors, a
        // worker who cared for them; not their coordinator, whose link ends with the removal); anyone else prints
        // the record without them
        let may_read: bool = sqlx::query_scalar("select public._can_read_client($1)")
            .bind(of_client)
            .fetch_one(&mut **tx)
            .await?;
        if !may_read {
            return Ok(Some(record));
        }
        as_service(tx).await?;
        let found: Option<(Value, Uuid, Option<String>, Option<String>)> = sqlx::query_as(removed)
            .bind(of_client)
            .bind(who.tenant)
            .fetch_optional(&mut **tx)
            .await?;
        as_caller(tx, caller).await?;
        if let Some((participant, client, ndis, aged_care)) = found {
            record.doc["clients"] = participant;
            record.client = Some(client);
            record.masked = Numbers { ndis, aged_care };
        }
    }
    Ok(Some(record))
}

/// The participant's numbers as this caller may see them: `decrypt_client_pii`, as the caller, decrypts them for
/// staff of the participant's organisation (and records that it did, against the caller); anyone else, or a number
/// with nothing to decrypt, gets the mask.
async fn numbers(tx: &mut Transaction<'_, Postgres>, client: Uuid, masked: Numbers) -> Result<Numbers, sqlx::Error> {
    let decrypted: Option<(Option<String>, Option<String>)> =
        sqlx::query_as("select d.ndis_number, d.aged_care_number from public.decrypt_client_pii($1) d")
            .bind(client)
            .fetch_optional(&mut **tx)
            .await?;
    Ok(match decrypted {
        Some((ndis, aged_care)) => Numbers {
            ndis: ndis.or(masked.ndis),
            aged_care: aged_care.or(masked.aged_care),
        },
        None => masked,
    })
}

/// Record an auditor's print as an export (as the service: the schema keeps `auditor_export` entries to the
/// server), and answer when it was made, as the watermark shows it.
async fn record_export(
    tx: &mut Transaction<'_, Postgres>,
    who: &Who,
    reference: Uuid,
    kind: &str,
    id: Uuid,
    watermarked: bool,
    assignment: Uuid,
) -> Result<String, sqlx::Error> {
    as_service(tx).await?;
    let (at,): (String,) = sqlx::query_as(
        "insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data) \
         values ($1, $2, 'auditor_export', 'auditor_export', $3, \
                 jsonb_build_object('kind', $4::text, 'document_id', $5::uuid, 'watermarked', $6::boolean, \
                                    'assignment_id', $7::uuid)) \
         returning to_char(created_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')",
    )
    .bind(who.tenant)
    .bind(who.user)
    .bind(reference)
    .bind(format!("print_{kind}"))
    .bind(id)
    .bind(watermarked)
    .bind(assignment)
    .fetch_one(&mut **tx)
    .await?;
    Ok(at)
}

fn type_name(document: Printable) -> &'static str {
    match document {
        Printable::Html(Kind::Invoice) => "invoice",
        Printable::Html(Kind::CarePlan) => "care_plan",
        Printable::Html(Kind::Incident) => "incident_report",
        Printable::Html(Kind::Shift) => "shift_report",
        Printable::Html(Kind::ClientProfile) => "client_profile",
        Printable::ClientDocument => "client_document",
        Printable::DocumentCompliance => "document_compliance",
    }
}

/// `invoice`, `care_plan`, `incident_report`, `shift_report`, `client_profile`: `{ html, title }`.
async fn print_page(
    mut tx: Transaction<'_, Postgres>,
    caller: &Caller,
    who: &Who,
    assignment: Option<Uuid>,
    kind: Kind,
    id: Uuid,
) -> Result<Json<Value>, FnError> {
    let Some(record) = record(&mut tx, caller, kind, id, who).await.map_err(internal)? else {
        return Err(not_found());
    };
    let brand = brand(&mut tx, who).await.map_err(internal)?;
    let numbers = match record.client {
        Some(client) => numbers(&mut tx, client, record.masked).await.map_err(internal)?,
        None => Numbers::default(),
    };
    let page = Page {
        brand: &brand,
        printed: &record.printed,
    };
    let mut printed = print_html::render(kind, &record.doc, &numbers, &page);
    let type_name = type_name(Printable::Html(kind));

    match assignment {
        // A Tier 1 auditor's print is an export: recorded first (no record, no export), then watermarked.
        Some(assignment) => {
            let reference = Uuid::new_v4();
            let at = record_export(&mut tx, who, reference, type_name, id, true, assignment)
                .await
                .map_err(export_not_recorded)?;
            let name = auditor_name(who);
            let lines = [
                "CONFIDENTIAL — TIER 1 AUDITOR EXPORT (READ-ONLY)".to_string(),
                format!(
                    "Exported by: {name}{}",
                    who.email
                        .as_deref()
                        .filter(|e| !e.is_empty())
                        .map(|e| format!(" <{e}>"))
                        .unwrap_or_default()
                ),
                format!("Organisation audited: {}", who.tenant_name),
                format!("Exported at: {at}"),
                format!("Export reference: {reference} (recorded in the audit log)"),
            ];
            let tag = format!("{name}\n{}\n{at}", who.tenant_name);
            printed.html = print_html::auditor_watermark(&printed.html, &lines, &tag);
        }
        // Every other print is recorded in print_jobs, as the caller, with the page: no record, no page.
        None => {
            sqlx::query(
                "insert into public.print_jobs (tenant_id, user_id, document_type, document_id, document_title, status) \
                 values ($1, $2, $3, $4, $5, 'sent')",
            )
            .bind(who.tenant)
            .bind(who.user)
            .bind(type_name)
            .bind(id)
            .bind(&printed.title)
            .execute(&mut *tx)
            .await
            .map_err(not_recorded)?;
        }
    }
    tx.commit().await.map_err(internal)?;
    Ok(Json(json!({ "html": printed.html, "title": printed.title })))
}

/// The auditor as the watermark names them: their profile's name, else their email's first part, else "Auditor".
fn auditor_name(who: &Who) -> String {
    let trimmed = |s: &str| s.trim_matches(print_html::js_space).to_string();
    who.full_name
        .as_deref()
        .map(trimmed)
        .filter(|n| !n.is_empty())
        .or_else(|| {
            who.email
                .as_deref()
                .map(|e| e.split('@').next().unwrap_or("").to_string())
                .filter(|n| !n.is_empty())
        })
        .unwrap_or_else(|| "Auditor".into())
}

/// The bucket a `document_compliance` row's file is in (`file_bucket`); anything unexpected is refused.
fn compliance_bucket(file_bucket: Option<&str>) -> Option<&'static str> {
    match file_bucket {
        None | Some("") | Some("compliance-docs") => Some("compliance-docs"),
        Some("worker-documents") => Some("worker-documents"),
        Some(_) => None,
    }
}

/// Where a stored file the caller opens may be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Folder {
    /// The organisation's part of the files bucket (`files_path_in_tenant`).
    Files,
    /// The organisation's folder of a compliance bucket: `{tenant}/...`.
    Organisation,
    /// This worker's own folder of a compliance bucket: `{tenant}/{employee}/...`.
    Worker(Uuid),
}

/// `client_document`, `document_compliance`: `{ url, title }`, a ten-minute link to the stored file.
async fn open_stored(
    state: &AppState,
    mut tx: Transaction<'_, Postgres>,
    who: &Who,
    assignment: Option<Uuid>,
    document: Printable,
    id: Uuid,
) -> Result<Json<Value>, FnError> {
    type Row = (Option<String>, Option<String>, Option<String>, Option<Uuid>);
    let sql = if document == Printable::ClientDocument {
        "select d.file_path, d.file_name, null::text, null::uuid from public.client_documents d \
          where d.id = $1 and d.tenant_id = $2"
    } else {
        "select d.file_path, d.document_name, d.file_bucket, d.employee_id from public.document_compliance d \
          where d.id = $1 and d.tenant_id = $2"
    };
    let Some((path, name, file_bucket, employee)) = sqlx::query_as::<_, Row>(sql)
        .bind(id)
        .bind(who.tenant)
        .fetch_optional(&mut *tx)
        .await
        .map_err(internal)?
    else {
        return Err(not_found());
    };
    let bucket = if document == Printable::ClientDocument {
        "files"
    } else {
        compliance_bucket(file_bucket.as_deref()).ok_or_else(not_found)?
    };

    // Where the file may be. A client document: the organisation's part of the files bucket. A compliance document:
    // for staff, and for an auditor (only through their live assignment: `auditor_open_worker_document`, as the
    // caller, checks it and records the open), the organisation's folder; for the worker the row belongs to, their
    // own folder alone (`{tenant}/{employee}/...`), as the worker-documents bucket's own rule has it
    // (`worker_documents_read`: staff, or the worker whose folder it is). Nobody else: the compliance-docs bucket
    // gives members no read of worker files (only of purchased templates), and a member without an employee record,
    // whom the row's policies let read every row, is
    // not that worker. A row names its file, and a worker may write their own rows, so the file must be theirs too.
    let folder = if document == Printable::ClientDocument {
        Folder::Files
    } else if assignment.is_some() {
        let (opened,): (Value,) = sqlx::query_as("select public.auditor_open_worker_document($1)")
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| match e.as_database_error().and_then(|d| d.code()).as_deref() {
                // not found (PT404 since Q59; P0002 before it) or not theirs
                Some("PT404") | Some("P0002") | Some("42501") => not_found(),
                _ => internal(e),
            })?;
        if opened.get("tenant_id").and_then(Value::as_str) != Some(who.tenant.to_string().as_str()) {
            return Err(not_found());
        }
        Folder::Organisation
    } else {
        let (staff, mine): (bool, Option<Uuid>) =
            sqlx::query_as("select coalesce(public.is_tenant_staff(auth.uid()), false), public.my_employee_id()")
                .fetch_one(&mut *tx)
                .await
                .map_err(internal)?;
        match mine {
            _ if staff => Folder::Organisation,
            Some(mine) if Some(mine) == employee => Folder::Worker(mine),
            _ => return Err(not_found()),
        }
    };

    let Some(path) = path.filter(|p| !p.is_empty()) else {
        return Err(file_not_found());
    };
    let in_folder = match folder {
        Folder::Files => storage_path::files_path_in_tenant(&path, who.tenant),
        Folder::Organisation => storage_path::tenant_folder_path_ok(&path, who.tenant),
        Folder::Worker(employee) => storage_path::employee_folder_path_ok(&path, who.tenant, employee),
    };
    if !in_folder {
        tracing::warn!(%id, bucket, "print-document: a stored path outside the caller's folders");
        return Err(file_not_found());
    }
    // A client document's file is read by the files bucket's own rule too, as the caller
    // (`file_belongs_to_my_tenant`): a worker's folder there (`{tenant}/employee-docs/{employee}/...`) is staff's and
    // that worker's alone, and any member may write a client document's path.
    if folder == Folder::Files {
        let (readable,): (bool,) = sqlx::query_as("select coalesce(public.file_belongs_to_my_tenant($1), false)")
            .bind(&path)
            .fetch_one(&mut *tx)
            .await
            .map_err(internal)?;
        if !readable {
            tracing::warn!(%id, "print-document: a client document names a file the caller may not read");
            return Err(file_not_found());
        }
    }

    // The link, and the record of the open, as the service: the caller has been found to be allowed this file.
    as_service(&mut tx).await.map_err(internal)?;
    let url = match storage::sign_link_in(&mut tx, state, bucket, &path, LINK_SECONDS, None).await {
        Ok(url) => url,
        Err(FileError::NotFound) => return Err(file_not_found()),
        Err(FileError::HeldBack) => {
            return Err(explained(
                StatusCode::CONFLICT,
                "file_unavailable",
                "This file cannot be opened: the upload scan has not cleared it.",
            ));
        }
        Err(e) => {
            // the transaction is dropped unfinished: nothing is recorded
            tracing::error!(error = %e, %id, "print-document: no link made");
            return Err(error(StatusCode::INTERNAL_SERVER_ERROR, "internal_error"));
        }
    };
    let type_name = type_name(document);
    match assignment {
        Some(assignment) => {
            record_export(&mut tx, who, Uuid::new_v4(), type_name, id, false, assignment)
                .await
                .map_err(export_not_recorded)?;
        }
        None => {
            sqlx::query(
                "insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data) \
                 values ($1, $2, 'print_document_opened', $3, $4, \
                         jsonb_build_object('bucket', $5::text, 'expires_in', $6::int))",
            )
            .bind(who.tenant)
            .bind(who.user)
            .bind(type_name)
            .bind(id)
            .bind(bucket)
            .bind(LINK_SECONDS as i32)
            .execute(&mut *tx)
            .await
            .map_err(not_recorded)?;
        }
    }
    tx.commit().await.map_err(internal)?;
    let title = name.filter(|n| !n.is_empty()).unwrap_or_else(|| "Document".into());
    Ok(Json(json!({ "url": url, "title": title })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_type_the_app_prints_and_no_other() {
        for t in [
            "invoice",
            "care_plan",
            "incident_report",
            "shift_report",
            "client_profile",
            "client_document",
            "document_compliance",
        ] {
            assert_eq!(Printable::from_type(t).map(type_name), Some(t));
        }
        for t in ["payslip", "Invoice", "", "client_documents"] {
            assert_eq!(Printable::from_type(t), None, "{t}");
        }
    }

    #[test]
    fn a_compliance_file_only_from_its_two_buckets() {
        assert_eq!(compliance_bucket(None), Some("compliance-docs"));
        assert_eq!(compliance_bucket(Some("")), Some("compliance-docs"));
        assert_eq!(compliance_bucket(Some("compliance-docs")), Some("compliance-docs"));
        assert_eq!(compliance_bucket(Some("worker-documents")), Some("worker-documents"));
        for other in [
            "files",
            "qualification-documents",
            "Worker-Documents",
            "worker-documents/..",
        ] {
            assert_eq!(compliance_bucket(Some(other)), None, "{other}");
        }
    }

    #[test]
    fn the_auditor_is_named_as_before() {
        let who = |full_name: Option<&str>, email: Option<&str>| Who {
            user: Uuid::nil(),
            email: email.map(str::to_string),
            full_name: full_name.map(str::to_string),
            tenant: Uuid::nil(),
            tenant_name: "Org".into(),
            zone: DEFAULT_ZONE.into(),
            auditor: true,
        };
        assert_eq!(
            auditor_name(&who(Some("  Avery Audit\u{a0}"), Some("a@x.test"))),
            "Avery Audit"
        );
        assert_eq!(auditor_name(&who(Some(" \n"), Some("avery@x.test"))), "avery");
        assert_eq!(auditor_name(&who(None, Some("@x.test"))), "Auditor");
        assert_eq!(auditor_name(&who(None, None)), "Auditor");
    }
}
