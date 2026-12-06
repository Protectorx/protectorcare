//! Two scheduled jobs against the development database: the public-holiday loader (with a stand-in for the
//! published source) and the daily childcare compliance checks.

mod common;

use axum::extract::Path;
use axum::http::StatusCode;
use chrono::{Duration, NaiveDate, TimeZone, Utc};
use common::*;
use protectorcare_api::childcare::{Found, daily_checks_at};
use protectorcare_api::holidays::load_as_of;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

/// The source, standing in: for each year, a status and a body.
#[derive(Default)]
struct Source {
    /// (When a year has several answers they are given in turn, the last one from then on.)
    years: Mutex<HashMap<i32, Vec<(u16, String)>>>,
    asked: Mutex<Vec<String>>,
}

async fn source_stub(source: Arc<Source>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let router = axum::Router::new().route(
        "/api/v3/PublicHolidays/{year}/{country}",
        axum::routing::get(move |Path((year, country)): Path<(i32, String)>| {
            let source = source.clone();
            async move {
                source.asked.lock().unwrap().push(format!("{year}/{country}"));
                let (status, body) = source
                    .years
                    .lock()
                    .unwrap()
                    .get_mut(&year)
                    .map(|answers| {
                        if answers.len() > 1 {
                            answers.remove(0)
                        } else {
                            answers[0].clone()
                        }
                    })
                    .unwrap_or((404, String::new()));
                (StatusCode::from_u16(status).unwrap(), body)
            }
        }),
    );
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

struct Holidays {
    state: protectorcare_api::AppState,
    admin: PgPool,
    source: Arc<Source>,
    /// A year far from any real data: this test owns it and the three around it.
    year: i32,
}

impl Holidays {
    async fn new(year: i32) -> Self {
        let source = Arc::new(Source::default());
        let mut config = config();
        config.holidays_endpoint = Some(source_stub(source.clone()).await);
        let h = Self {
            state: state_with(config, 3).await,
            admin: admin().await,
            source,
            year,
        };
        h.clear().await;
        h
    }

    fn today(&self) -> NaiveDate {
        NaiveDate::from_ymd_opt(self.year, 6, 15).unwrap()
    }

    fn publish(&self, year: i32, holidays: Value) {
        self.source
            .years
            .lock()
            .unwrap()
            .insert(year, vec![(200, holidays.to_string())]);
    }

    fn answer(&self, year: i32, status: u16, body: &str) {
        self.source
            .years
            .lock()
            .unwrap()
            .insert(year, vec![(status, body.to_string())]);
    }

    /// The rows of this test's years: (jurisdiction, date, name, source).
    async fn rows(&self) -> Vec<(String, NaiveDate, String, String)> {
        sqlx::query_as(
            "select jurisdiction, holiday_date, name, source from public.public_holidays \
              where extract(year from holiday_date) between $1 and $2 order by holiday_date, jurisdiction",
        )
        .bind(self.year - 1)
        .bind(self.year + 2)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    async fn clear(&self) {
        sqlx::query("delete from public.public_holidays where extract(year from holiday_date) between $1 and $2")
            .bind(self.year - 1)
            .bind(self.year + 2)
            .execute(&self.admin)
            .await
            .unwrap();
    }
}

fn national(date: &str, name: &str) -> Value {
    json!({ "date": date, "name": name, "counties": null, "global": true })
}

fn in_states(date: &str, name: &str, states: &[&str]) -> Value {
    json!({ "date": date, "name": name, "counties": states, "global": false })
}

#[tokio::test]
async fn holidays_are_loaded_for_four_years_and_what_a_person_entered_is_left_alone() {
    let h = Holidays::new(2090).await;
    h.publish(2089, json!([national("2089-12-25", "Christmas Day")]));
    h.publish(
        2090,
        json!([
            national("2090-01-01", "New Year's Day"),
            in_states("2090-03-13", "Labour Day", &["AU-VIC", "AU-TAS"]),
            in_states("2090-06-12", "King's Birthday", &["AU-NSW"]),
            // not this year's, and not this country's: passed over
            national("2077-01-01", "Another year"),
            in_states("2090-07-01", "Elsewhere", &["NZ-AUK"]),
        ]),
    );
    h.publish(2091, json!([national("2091-01-01", "New Year's Day")]));
    // the year after next is not published yet (the source answers 404): normal, and not a failure
    // a holiday someone entered by hand, which the source names differently
    sqlx::query("insert into public.public_holidays (jurisdiction, holiday_date, name, source) values ('NSW', '2090-06-12', 'Sovereign''s Birthday (corrected)', 'manual_seed')")
        .execute(&h.admin)
        .await
        .unwrap();

    let done = load_as_of(&h.state, h.today()).await.unwrap();
    assert_eq!(done.written, 5);
    assert_eq!(done.year_errors.keys().copied().collect::<Vec<_>>(), [2092]);
    assert_eq!(
        h.source.asked.lock().unwrap().clone(),
        ["2089/AU", "2090/AU", "2091/AU", "2092/AU"]
    );
    let label = "nager.date (fetched 2090-06-15)";
    let day = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap();
    let row = |j: &str, date: NaiveDate, name: &str, source: &str| {
        (j.to_string(), date, name.to_string(), source.to_string())
    };
    assert_eq!(
        h.rows().await,
        [
            row("NATIONAL", day(2089, 12, 25), "Christmas Day", label),
            row("NATIONAL", day(2090, 1, 1), "New Year's Day", label),
            row("TAS", day(2090, 3, 13), "Labour Day", label),
            row("VIC", day(2090, 3, 13), "Labour Day", label),
            // the correction made by hand stands
            row(
                "NSW",
                day(2090, 6, 12),
                "Sovereign's Birthday (corrected)",
                "manual_seed"
            ),
            row("NATIONAL", day(2091, 1, 1), "New Year's Day", label),
        ]
    );

    // the same again: nothing to write
    assert_eq!(load_as_of(&h.state, h.today()).await.unwrap().written, 0);

    // Upstream renames one holiday and drops another: the rename is taken (this loader wrote that row); the
    // dropped one stays, because a payroll may already have planned on it.
    h.publish(
        2090,
        json!([
            national("2090-01-01", "New Year's Day"),
            in_states("2090-03-13", "Eight Hours Day", &["AU-TAS"]),
        ]),
    );
    let later = h.today() + Duration::days(1);
    let done = load_as_of(&h.state, later).await.unwrap();
    let rows = h.rows().await;
    assert_eq!(rows.len(), 6, "nothing was removed");
    let tas = rows.iter().find(|r| r.0 == "TAS").unwrap();
    assert_eq!(
        (tas.2.as_str(), tas.3.as_str()),
        ("Eight Hours Day", "nager.date (fetched 2090-06-16)")
    );
    let vic = rows.iter().find(|r| r.0 == "VIC").unwrap();
    assert_eq!(
        (vic.2.as_str(), vic.3.as_str()),
        ("Labour Day", label),
        "no longer listed, and left as it was"
    );
    assert!(rows.iter().any(|r| r.3 == "manual_seed"));
    // the renamed row, and the three others still listed, which are re-marked with the day they were fetched
    assert_eq!(done.written, 4);
    h.clear().await;
}

#[tokio::test]
async fn a_year_payroll_is_working_in_that_cannot_be_loaded_fails_the_run_and_a_bad_answer_is_not_used() {
    let h = Holidays::new(2190).await;
    h.publish(2189, json!([national("2189-12-25", "Christmas Day")]));
    h.publish(2191, json!([national("2191-01-01", "New Year's Day")]));
    // this year: the source is failing
    h.answer(2190, 500, "upstream error");
    let failed = load_as_of(&h.state, h.today()).await;
    assert_eq!(failed.err().as_deref(), Some("could not be loaded: 2190: HTTP 500"));
    // the years that could be had were still loaded
    assert_eq!(h.rows().await.len(), 2);

    // answers that are not the list expected, or too much of one, are not used
    for (body, why) in [
        ("<html>maintenance</html>".to_string(), "not the list expected"),
        (json!({ "error": "rate limited" }).to_string(), "not the list expected"),
        (format!("[{}]", "0,".repeat(400_000)), "answer too large"),
        (
            json!((0..401).map(|_| national("2190-01-01", "x")).collect::<Vec<_>>()).to_string(),
            "401 holidays in one year is not believable",
        ),
    ] {
        h.answer(2190, 200, &body);
        let failed = load_as_of(&h.state, h.today()).await;
        assert_eq!(
            failed.err(),
            Some(format!("could not be loaded: 2190: {why}")),
            "{}",
            &body[..body.len().min(40)]
        );
        assert_eq!(h.rows().await.len(), 2);
    }
    // Nothing at all for the year payroll is in (an empty list, or a list nothing in which can be used) is a
    // failure too...
    for nothing in [
        "[]".to_string(),
        json!([in_states("2190-01-01", "New Year", &["au-nsw", "AU-NSW "])]).to_string(),
    ] {
        h.answer(2190, 200, &nothing);
        assert_eq!(
            load_as_of(&h.state, h.today()).await.err().as_deref(),
            Some("could not be loaded: 2190: the source gave no holidays that could be used")
        );
    }
    // ...unless the year already has holidays (entered by hand, say): then an empty answer changes nothing
    sqlx::query("insert into public.public_holidays (jurisdiction, holiday_date, name, source) values ('NATIONAL', '2190-01-01', 'New Year''s Day', 'manual_seed')")
        .execute(&h.admin)
        .await
        .unwrap();
    assert!(load_as_of(&h.state, h.today()).await.is_ok());

    // Whatever the source says, it cannot make every day a holiday: more than a state could have is not used.
    let every_day: Vec<Value> = (1..=31)
        .map(|d| in_states(&format!("2190-07-{d:02}"), "Holiday", &["AU-NSW", "AU-VIC"]))
        .collect();
    h.answer(2190, 200, &json!(every_day).to_string());
    assert_eq!(
        load_as_of(&h.state, h.today()).await.err().as_deref(),
        Some("could not be loaded: 2190: 31 holidays in one year for NSW is not believable")
    );
    assert!(h.rows().await.iter().all(|r| r.0 != "NSW"));

    // A source that fails and then recovers is asked again within the run (the job runs once a quarter).
    let asked_before = h.source.asked.lock().unwrap().len();
    h.source.years.lock().unwrap().insert(
        2190,
        vec![
            (503, String::new()),
            (200, json!([national("2190-12-25", "Christmas Day")]).to_string()),
        ],
    );
    let done = load_as_of(&h.state, h.today()).await.unwrap();
    assert_eq!(done.written, 1);
    assert_eq!(
        h.source.asked.lock().unwrap().len() - asked_before,
        5,
        "four years, one of them asked twice"
    );
    // a plain "no" (not found) is not asked again
    h.answer(2190, 404, "");
    let asked_before = h.source.asked.lock().unwrap().len();
    assert!(load_as_of(&h.state, h.today()).await.is_err());
    assert_eq!(h.source.asked.lock().unwrap().len() - asked_before, 4);

    // a redirect is not followed: it is a failure
    h.answer(2190, 302, "");
    assert_eq!(
        load_as_of(&h.state, h.today()).await.err().as_deref(),
        Some("could not be loaded: 2190: HTTP 302")
    );

    // the service stopping ends the load
    let mut config = config();
    config.holidays_endpoint = h.state.config.holidays_endpoint.clone();
    let stopping = state_with(config, 2).await;
    stopping.begin_shutdown();
    assert!(
        load_as_of(&stopping, h.today())
            .await
            .is_err_and(|why| why.contains("stopped with the service"))
    );
    h.clear().await;
}

struct Centre {
    state: protectorcare_api::AppState,
    admin: PgPool,
    tenant: Uuid,
    centre: Uuid,
}

impl Centre {
    async fn new() -> Self {
        let admin = admin().await;
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Childcare Test', $2)")
            .bind(tenant)
            .bind(format!("cc-{tenant}"))
            .execute(&admin)
            .await
            .unwrap();
        // (the schema will not hold childcare records for an organisation without childcare switched on)
        sqlx::query("insert into public.tenant_capabilities (tenant_id, capability, enabled) values ($1, 'care.childcare', true)")
            .bind(tenant)
            .execute(&admin)
            .await
            .unwrap();
        let centre = Uuid::new_v4();
        sqlx::query("insert into public.childcare_centres (id, tenant_id, name) values ($1, $2, 'Little Gums')")
            .bind(centre)
            .bind(tenant)
            .execute(&admin)
            .await
            .unwrap();
        Self {
            state: state(3).await,
            admin,
            tenant,
            centre,
        }
    }

    async fn qualification(&self, kind: &str, expires: NaiveDate) -> (Uuid, Uuid) {
        let (id, employee) = (Uuid::new_v4(), Uuid::new_v4());
        sqlx::query(
            "insert into public.childcare_educator_qualifications (id, tenant_id, employee_id, qualification_type, expiry_date, status) \
             values ($1, $2, $3, $4, $5, 'active')",
        )
        .bind(id)
        .bind(self.tenant)
        .bind(employee)
        .bind(kind)
        .bind(expires)
        .execute(&self.admin)
        .await
        .unwrap();
        (id, employee)
    }

    /// A child's health record: immunisation status and next due date, asthma and anaphylaxis plan expiries.
    async fn child(
        &self,
        immunisation: &str,
        next_due: Option<NaiveDate>,
        asthma: Option<NaiveDate>,
        anaphylaxis: Option<NaiveDate>,
    ) -> Uuid {
        let enrolment = Uuid::new_v4();
        sqlx::query(
            "insert into public.childcare_enrolments (id, tenant_id, centre_id, child_first_name, child_last_name, child_date_of_birth, parent_name) \
             values ($1, $2, $3, 'Ada', 'Test', '2085-01-01', 'Parent Test')",
        )
        .bind(enrolment)
        .bind(self.tenant)
        .bind(self.centre)
        .execute(&self.admin)
        .await
        .unwrap();
        sqlx::query(
            "insert into public.childcare_child_health_records \
               (tenant_id, enrolment_id, immunisation_status, immunisation_next_due, asthma_action_plan_expiry, anaphylaxis_action_plan_expiry) \
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(self.tenant)
        .bind(enrolment)
        .bind(immunisation)
        .bind(next_due)
        .bind(asthma)
        .bind(anaphylaxis)
        .execute(&self.admin)
        .await
        .unwrap();
        enrolment
    }

    async fn qip(&self, due: NaiveDate, status: &str) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query(
            "insert into public.childcare_qip_actions (id, tenant_id, centre_id, area_number, title, due_date, status) \
             values ($1, $2, $3, 1, 'Improve something', $4, $5)",
        )
        .bind(id)
        .bind(self.tenant)
        .bind(self.centre)
        .bind(due)
        .bind(status)
        .execute(&self.admin)
        .await
        .unwrap();
        id
    }

    /// The events raised for this organisation: (name, payload), oldest first.
    async fn events(&self) -> Vec<(String, Value)> {
        sqlx::query_as(
            "select event_name, payload from public.system_events where tenant_id = $1 and source_module = 'childcare_compliance' \
              order by created_at, event_name, payload::text",
        )
        .bind(self.tenant)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    async fn done(self) {
        for statement in [
            // (the schema refuses changes to childcare records while childcare is switched off)
            "update public.tenant_capabilities set enabled = true where tenant_id = $1",
            "delete from public.system_events where tenant_id = $1",
            "delete from public.childcare_qip_actions where tenant_id = $1",
            "delete from public.childcare_child_health_records where tenant_id = $1",
            "delete from public.childcare_enrolments where tenant_id = $1",
            "delete from public.childcare_educator_qualifications where tenant_id = $1",
            "delete from public.childcare_centres where tenant_id = $1",
            "delete from public.tenant_capabilities where tenant_id = $1",
        ] {
            sqlx::query(statement)
                .bind(self.tenant)
                .execute(&self.admin)
                .await
                .unwrap();
        }
    }
}

#[tokio::test]
async fn the_daily_checks_raise_one_event_for_each_thing_that_needs_attention_once_a_day() {
    let c = Centre::new().await;
    // Seven in the evening UTC: already the next morning in Sydney, and that is the day the checks are for.
    let now = Utc.with_ymd_and_hms(2090, 3, 9, 19, 0, 0).unwrap();
    let today = NaiveDate::from_ymd_opt(2090, 3, 10).unwrap();
    let day = |n: i64| today + Duration::days(n);

    let (lapsed, _) = c.qualification("first_aid", day(-1)).await;
    let (expiring, educator) = c.qualification("cpr", day(30)).await;
    let (on_the_day, _) = c.qualification("wwcc", today).await;
    let (at_ninety, _) = c.qualification("diploma", day(90)).await;
    c.qualification("ect", day(91)).await;
    let (revoked, _) = c.qualification("asthma", day(10)).await;
    sqlx::query("update public.childcare_educator_qualifications set status = 'revoked' where id = $1")
        .bind(revoked)
        .execute(&c.admin)
        .await
        .unwrap();

    let overdue = c.child("overdue", None, None, None).await;
    let unknown = c.child("unknown", None, Some(day(20)), None).await;
    let past_due = c.child("up_to_date", Some(day(-3)), None, Some(day(-5))).await;
    c.child("up_to_date", Some(day(40)), Some(day(200)), Some(day(91)))
        .await;
    c.child("medical_exemption", None, None, None).await;

    // removed records are not raised; a plan expiring in exactly ninety days is
    let (removed, _) = c.qualification("anaphylaxis", day(15)).await;
    sqlx::query("update public.childcare_educator_qualifications set deleted_at = now() where id = $1")
        .bind(removed)
        .execute(&c.admin)
        .await
        .unwrap();
    let removed_action = c.qip(day(-20), "open").await;
    sqlx::query("update public.childcare_qip_actions set deleted_at = now() where id = $1")
        .bind(removed_action)
        .execute(&c.admin)
        .await
        .unwrap();
    let at_the_edge = c.child("up_to_date", Some(day(40)), Some(day(90)), None).await;

    let late = c.qip(day(-1), "in_progress").await;
    c.qip(day(-1), "complete").await;
    c.qip(day(-10), "cancelled").await;
    c.qip(today, "open").await;

    let done = daily_checks_at(&c.state, now, c.tenant).await.unwrap();
    assert_eq!((done.organisations, done.failed), (1, 0));
    let found = done.found[0].1;
    assert_eq!(
        found,
        Found {
            qualifications_lapsed: 1,
            qualifications_expiring: 3,
            immunisations_overdue: 3,
            action_plans_expiring: 3,
            qip_actions_overdue: 1,
            events_raised: 11,
        }
    );
    // the qualification past its date is no longer active
    let (status,): (String,) =
        sqlx::query_as("select status from public.childcare_educator_qualifications where id = $1")
            .bind(lapsed)
            .fetch_one(&c.admin)
            .await
            .unwrap();
    assert_eq!(status, "expired");

    let events = c.events().await;
    assert_eq!(events.len(), 11);
    assert!(
        events
            .iter()
            .all(|(_, payload)| payload["daily_run_id"] == "2090-03-10")
    );
    let named = |name: &str| -> Vec<&Value> { events.iter().filter(|(n, _)| n == name).map(|(_, p)| p).collect() };
    let expiring_events = named("qualification_expiring");
    let ids: Vec<&str> = expiring_events
        .iter()
        .map(|p| p["qualification_id"].as_str().unwrap())
        .collect();
    for id in [expiring, on_the_day, at_ninety] {
        assert!(ids.contains(&id.to_string().as_str()), "{id} among {ids:?}");
    }
    let one = expiring_events
        .iter()
        .find(|p| p["qualification_id"] == expiring.to_string())
        .unwrap();
    assert_eq!(
        **one,
        json!({
            "daily_run_id": "2090-03-10", "qualification_id": expiring, "employee_id": educator,
            "qualification_type": "cpr", "expiry_date": "2090-04-09", "days_until": 30
        })
    );
    let immunisations: Vec<&str> = named("immunisation_overdue")
        .iter()
        .map(|p| p["enrolment_id"].as_str().unwrap())
        .collect();
    for enrolment in [overdue, unknown, past_due] {
        assert!(immunisations.contains(&enrolment.to_string().as_str()));
    }
    let plans = named("action_plan_expiring");
    assert!(plans.iter().any(|p| p["plan_type"] == "asthma"
        && p["enrolment_id_asthma"] == unknown.to_string()
        && p["expiry"] == day(20).to_string()));
    assert!(
        plans
            .iter()
            .any(|p| p["plan_type"] == "anaphylaxis" && p["enrolment_id_anaphylaxis"] == past_due.to_string())
    );
    assert_eq!(named("qip_overdue")[0]["qip_action_id"], late.to_string());
    let snapshot = named("childcare_compliance_snapshot")[0];
    assert_eq!(
        (
            &snapshot["snapshot_for"],
            &snapshot["qualifications_expiring"],
            &snapshot["immunisations_overdue"],
            &snapshot["action_plans_expiring"],
            &snapshot["qip_actions_overdue"]
        ),
        (&json!("2090-03-10"), &json!(3), &json!(3), &json!(3), &json!(1))
    );
    // the moment it was computed, written as the edge function wrote it
    assert_eq!(snapshot["computed_at"], "2090-03-09T19:00:00.000Z");
    assert!(
        plans
            .iter()
            .any(|p| p["enrolment_id_asthma"] == at_the_edge.to_string())
    );
    assert!(
        !events.iter().any(|(_, p)| p.to_string().contains(&removed.to_string())
            || p.to_string().contains(&removed_action.to_string()))
    );
    let (pending,): (i64,) = sqlx::query_as(
        "select count(*) from public.system_events where tenant_id = $1 and status = 'pending' and source_module = 'childcare_compliance'",
    )
    .bind(c.tenant)
    .fetch_one(&c.admin)
    .await
    .unwrap();
    assert_eq!(pending, 11);

    // again the same day (an hour on): the same things are found, and nothing new is raised
    let again = daily_checks_at(&c.state, now + Duration::hours(1), c.tenant)
        .await
        .unwrap();
    assert_eq!(
        again.found[0].1,
        Found {
            qualifications_lapsed: 0,
            events_raised: 0,
            ..found
        }
    );
    assert_eq!(c.events().await.len(), 11);

    // the next day they are raised afresh, under the new day
    let tomorrow = daily_checks_at(&c.state, now + Duration::days(1), c.tenant)
        .await
        .unwrap();
    // a day on, some things have left the lists (the qualification due yesterday has lapsed) and others have
    // come onto them (a qualification and a plan now ninety days off, an action now a day late)
    assert_eq!(tomorrow.found[0].1.events_raised, 13);
    assert!(c.events().await.iter().any(|(_, p)| p["daily_run_id"] == "2090-03-11"));
    c.done().await;
}

#[tokio::test]
async fn only_organisations_with_childcare_are_checked_and_each_only_for_its_own() {
    let with = Centre::new().await;
    // (the schema will not hold childcare records for an organisation that has never had childcare: this one
    // had it, has records, and has had it switched off)
    let without = Centre::new().await;
    let now = Utc.with_ymd_and_hms(2090, 9, 1, 19, 0, 0).unwrap();
    let today = NaiveDate::from_ymd_opt(2090, 9, 2).unwrap();
    with.qualification("cpr", today + Duration::days(5)).await;
    let (theirs, _) = without.qualification("cpr", today - Duration::days(5)).await;
    without.qip(today - Duration::days(5), "open").await;
    sqlx::query("update public.tenant_capabilities set enabled = false where tenant_id = $1")
        .bind(without.tenant)
        .execute(&without.admin)
        .await
        .unwrap();

    // childcare is not switched on for it: not checked at all, and nothing of its own is touched
    let done = daily_checks_at(&without.state, now, without.tenant).await.unwrap();
    assert_eq!((done.organisations, done.found.len()), (0, 0));
    assert!(without.events().await.is_empty());
    let (status,): (String,) =
        sqlx::query_as("select status from public.childcare_educator_qualifications where id = $1")
            .bind(theirs)
            .fetch_one(&without.admin)
            .await
            .unwrap();
    assert_eq!(status, "active");

    // the one that has it is checked for its own things only
    let done = daily_checks_at(&with.state, now, with.tenant).await.unwrap();
    assert_eq!(done.found[0].0, with.tenant);
    assert_eq!(
        (
            done.found[0].1.qualifications_expiring,
            done.found[0].1.qip_actions_overdue
        ),
        (1, 0)
    );
    assert!(without.events().await.is_empty());

    // switched off again: no longer checked
    sqlx::query("update public.tenant_capabilities set enabled = false where tenant_id = $1")
        .bind(with.tenant)
        .execute(&with.admin)
        .await
        .unwrap();
    let done = daily_checks_at(&with.state, now + Duration::days(1), with.tenant)
        .await
        .unwrap();
    assert_eq!(done.organisations, 0);

    // an organisation that is not active is passed over; and one whose time zone the database does not know is
    // checked by Sydney's day, not failed
    sqlx::query("update public.tenant_capabilities set enabled = true where tenant_id = $1")
        .bind(with.tenant)
        .execute(&with.admin)
        .await
        .unwrap();
    sqlx::query("update public.tenants set is_active = false where id = $1")
        .bind(with.tenant)
        .execute(&with.admin)
        .await
        .unwrap();
    let done = daily_checks_at(&with.state, now + Duration::days(2), with.tenant)
        .await
        .unwrap();
    assert_eq!(done.organisations, 0);
    sqlx::query("update public.tenants set is_active = true, timezone = 'Mars/Olympus_Mons' where id = $1")
        .bind(with.tenant)
        .execute(&with.admin)
        .await
        .unwrap();
    let done = daily_checks_at(&with.state, now + Duration::days(2), with.tenant)
        .await
        .unwrap();
    assert_eq!((done.organisations, done.failed), (1, 0));
    assert!(
        with.events()
            .await
            .iter()
            .any(|(_, p)| p["daily_run_id"] == "2090-09-04")
    );
    // a real time zone on the other side of the day: at 19:00 UTC it is still the same day in Perth's morning
    // hours ahead, but in Honolulu it is the day before
    sqlx::query("update public.tenants set timezone = 'Pacific/Honolulu' where id = $1")
        .bind(with.tenant)
        .execute(&with.admin)
        .await
        .unwrap();
    daily_checks_at(&with.state, now + Duration::days(10), with.tenant)
        .await
        .unwrap();
    assert!(
        with.events()
            .await
            .iter()
            .any(|(_, p)| p["daily_run_id"] == "2090-09-11")
    );
    assert!(
        !with
            .events()
            .await
            .iter()
            .any(|(_, p)| p["daily_run_id"] == "2090-09-12")
    );

    // the service stopping ends the run with a failure that says so
    sqlx::query("update public.tenant_capabilities set enabled = true where tenant_id = $1")
        .bind(with.tenant)
        .execute(&with.admin)
        .await
        .unwrap();
    let stopping = state(2).await;
    stopping.begin_shutdown();
    assert!(
        daily_checks_at(&stopping, now, with.tenant)
            .await
            .is_err_and(|why| why.contains("stopped with the service"))
    );
    with.done().await;
    without.done().await;
}
