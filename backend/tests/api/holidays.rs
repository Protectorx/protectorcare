//! The public-holiday loader against the development database, with a stand-in for the published source.

use crate::common;

use axum::extract::Path;
use axum::http::StatusCode;
use chrono::{Duration, NaiveDate};
use common::*;
use protectorcare_api::holidays::load_as_of;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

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
