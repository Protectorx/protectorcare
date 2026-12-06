//! Public holidays, loaded from a published source: payroll's penalty rates turn on them, so they are loaded,
//! never typed from memory.
//!
//! The source is Nager.Date (`date.nager.at`), which lists Australian holidays by state. Four years are asked
//! for each time (last year to two years ahead) and written to `public_holidays`, one row for each
//! jurisdiction and date.
//!
//! What is taken from the source is treated as a stranger's word:
//! - only a date in the year that was asked for, a name of reasonable length without control characters, and a
//!   jurisdiction this country has; anything else in an answer is passed over, and an answer too large or with
//!   absurdly many holidays is not used at all;
//! - **nothing is ever removed**: a holiday vanishing upstream must not strip penalty rates from a payroll that
//!   already planned on it;
//! - **a row a person entered is never overwritten**: only rows this loader wrote are updated. (The edge
//!   function overwrote the name and source of whatever row was there.) That is as far as it goes: a holiday
//!   the source lists that an administrator *deleted* is put back by the next load, because nothing records
//!   that it was removed on purpose.
//!
//! A year that cannot be had is passed over, not the end of the load; but if this year or next cannot be loaded
//! the run is a failure, because those are the years payroll is working in.

use crate::AppState;
use chrono::{Datelike, NaiveDate, Utc};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::time::Duration;

pub const SOURCE: &str = "https://date.nager.at";
/// How the rows this loader writes are marked, and known again.
const SOURCE_LABEL: &str = "nager.date";
const JURISDICTIONS: [&str; 8] = ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"];
const MAX_ANSWER_BYTES: usize = 512 * 1024;
/// More entries than this in one year's answer is not an answer to trust.
const MAX_HOLIDAYS_IN_A_YEAR: usize = 400;
/// Nor is one that gives any one jurisdiction more holidays than this in a year (a state has ten to fifteen):
/// whatever the source says, it cannot make every day a holiday.
const MAX_FOR_ONE_JURISDICTION: usize = 30;
/// A source that fails is asked again this many times in all, a few seconds apart: the job runs once a quarter.
const ATTEMPTS: u32 = 3;

#[derive(Deserialize)]
struct Listed {
    date: Option<String>,
    name: Option<String>,
    counties: Option<Vec<String>>,
    global: Option<bool>,
}

/// What one load did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Loaded {
    /// Rows written or brought up to date.
    pub written: u64,
    /// Years that could not be loaded, with why.
    pub year_errors: BTreeMap<i32, String>,
    /// Jurisdictions and years with fewer holidays than a year should have, this year and next.
    pub thin: Vec<(String, i32, i64)>,
}

/// The rows one year's answer gives: (jurisdiction, date, name), one for each jurisdiction and date.
fn rows_of(answer: &[u8], year: i32) -> Result<Vec<(String, NaiveDate, String)>, String> {
    let listed: Vec<Listed> = serde_json::from_slice(answer).map_err(|_| "not the list expected".to_string())?;
    if listed.len() > MAX_HOLIDAYS_IN_A_YEAR {
        return Err(format!("{} holidays in one year is not believable", listed.len()));
    }
    // the last name given for a jurisdiction and date wins: the dates are what payroll uses
    let mut rows: BTreeMap<(String, NaiveDate), String> = BTreeMap::new();
    for holiday in listed {
        let (Some(date), Some(name)) = (holiday.date, holiday.name) else {
            continue;
        };
        let Ok(date) = NaiveDate::parse_from_str(&date, "%Y-%m-%d") else {
            continue;
        };
        if date.year() != year {
            continue;
        }
        let name: String = name.chars().filter(|c| !c.is_control()).take(200).collect();
        let name = name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        if holiday.global == Some(true) {
            rows.insert(("NATIONAL".into(), date), name);
        } else {
            for county in holiday.counties.unwrap_or_default() {
                let jurisdiction = county.strip_prefix("AU-").unwrap_or(&county);
                if JURISDICTIONS.contains(&jurisdiction) {
                    rows.insert((jurisdiction.to_string(), date), name.clone());
                }
            }
        }
    }
    let mut for_each: BTreeMap<&str, usize> = BTreeMap::new();
    for (jurisdiction, _) in rows.keys() {
        *for_each.entry(jurisdiction.as_str()).or_default() += 1;
    }
    if let Some((jurisdiction, count)) = for_each
        .into_iter()
        .find(|(_, count)| *count > MAX_FOR_ONE_JURISDICTION)
    {
        return Err(format!(
            "{count} holidays in one year for {jurisdiction} is not believable"
        ));
    }
    Ok(rows
        .into_iter()
        .map(|((jurisdiction, date), name)| (jurisdiction, date, name))
        .collect())
}

/// One year's answer from the source. A failure that may pass (the source not reached, or failing on its side)
/// is tried again a few seconds later; an answer that is simply "no" (not found, say) is not.
async fn fetch(state: &AppState, year: i32) -> Result<Vec<u8>, String> {
    let mut attempt = 1;
    loop {
        match fetch_once(state, year).await {
            Ok(answer) => return Ok(answer),
            Err((why, may_pass)) if may_pass && attempt < ATTEMPTS && !state.is_stopping() => {
                tracing::warn!(year, why, attempt, "public holidays: the source failed; trying again");
                tokio::time::sleep(Duration::from_secs(2 * u64::from(attempt))).await;
                attempt += 1;
            }
            Err((why, _)) => return Err(why),
        }
    }
}

/// `Err` carries the reason and whether trying again might help.
async fn fetch_once(state: &AppState, year: i32) -> Result<Vec<u8>, (String, bool)> {
    let base = state.config.holidays_endpoint.as_deref().unwrap_or(SOURCE);
    let mut response = state
        .outbound
        .get(format!("{base}/api/v3/PublicHolidays/{year}/AU"))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| (format!("source not reached: {}", e.without_url()), true))?;
    let status = response.status().as_u16();
    if status != 200 {
        return Err((format!("HTTP {status}"), status == 429 || status >= 500));
    }
    if response.content_length().is_some_and(|n| n > MAX_ANSWER_BYTES as u64) {
        return Err(("answer too large".into(), false));
    }
    // read piece by piece, so that an answer with no stated length cannot be larger than is allowed either
    let mut answer = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(piece)) => {
                if answer.len() + piece.len() > MAX_ANSWER_BYTES {
                    return Err(("answer too large".into(), false));
                }
                answer.extend_from_slice(&piece);
            }
            Ok(None) => return Ok(answer),
            Err(e) => return Err((format!("answer cut off: {}", e.without_url()), true)),
        }
    }
}

async fn write(state: &AppState, rows: &[(String, NaiveDate, String)], label: &str) -> Result<u64, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '30s', true), \
                set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    let jurisdictions: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
    let dates: Vec<NaiveDate> = rows.iter().map(|r| r.1).collect();
    let names: Vec<&str> = rows.iter().map(|r| r.2.as_str()).collect();
    // New dates are added. A date already there is brought up to date only if this loader wrote it: what a
    // person entered or corrected stands.
    let written = sqlx::query(
        "insert into public.public_holidays as h (jurisdiction, holiday_date, name, source) \
         select j, d, n, $4 from unnest($1::text[], $2::date[], $3::text[]) as listed (j, d, n) \
         on conflict (jurisdiction, holiday_date) do update set name = excluded.name, source = excluded.source \
          where h.source like $5 || '%' and (h.name is distinct from excluded.name or h.source is distinct from excluded.source)",
    )
    .bind(&jurisdictions)
    .bind(&dates)
    .bind(&names)
    .bind(label)
    .bind(SOURCE_LABEL)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(written.rows_affected())
}

/// Load last year, this year and the two after.
pub async fn load(state: &AppState) -> Result<Loaded, String> {
    load_as_of(state, Utc::now().date_naive()).await
}

/// As `load`, with "today" given. For tests.
#[doc(hidden)]
pub async fn load_as_of(state: &AppState, today: NaiveDate) -> Result<Loaded, String> {
    let this_year = today.year();
    let label = format!("{SOURCE_LABEL} (fetched {today})");
    let mut done = Loaded::default();
    for year in this_year - 1..=this_year + 2 {
        if state.is_stopping() {
            return Err("stopped with the service; the next run loads the rest".into());
        }
        let loaded = async {
            let answer = fetch(state, year).await?;
            let rows = rows_of(&answer, year)?;
            if rows.is_empty() {
                // nothing published for that year yet
                return Ok(0);
            }
            write(state, &rows, &label).await.map_err(|e| e.to_string())
        };
        match loaded.await {
            Ok(written) => done.written += written,
            Err(why) => {
                tracing::warn!(year, why, "public holidays: a year could not be loaded");
                done.year_errors.insert(year, why);
            }
        }
    }

    // How well each jurisdiction is covered now. A thin year this year or next is payroll's problem today.
    let gaps = async {
        let mut tx = state.pool.begin().await?;
        sqlx::query("select set_config('role', 'service_role', true), set_config('jit', 'off', true)")
            .execute(&mut *tx)
            .await?;
        // (the function reports on the year given and the one after)
        let gaps: Vec<(String, i32, i64)> = sqlx::query_as(
            "select jurisdiction, yr, holidays from public.holiday_coverage_gaps($1) order by yr, jurisdiction",
        )
        .bind(this_year)
        .fetch_all(&mut *tx)
        .await?;
        // and whether this year and next have anything at all
        let empty: Vec<(i32,)> = sqlx::query_as(
            "select y from unnest(array[$1::int, $1::int + 1]) y \
              where not exists (select 1 from public.public_holidays h where extract(year from h.holiday_date)::int = y) \
              order by y",
        )
        .bind(this_year)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>((gaps, empty))
    };
    let mut nothing_for: Vec<i32> = Vec::new();
    match gaps.await {
        Ok((gaps, empty)) => {
            nothing_for = empty.into_iter().map(|(year,)| year).collect();
            done.thin = gaps;
            if !done.thin.is_empty() {
                tracing::error!(thin = ?done.thin, "public holidays: some jurisdictions have too few holidays loaded");
            }
        }
        Err(e) => tracing::error!(error = %e, "public holidays: coverage could not be checked"),
    }
    tracing::info!(written = done.written, failed_years = ?done.year_errors.keys().collect::<Vec<_>>(), "public holidays loaded");

    // This year and next are the years payroll is working in: one of them not loaded, or with no holidays at
    // all after the load (the source gave an empty answer, or nothing in it could be used), is a failure.
    let needed: Vec<String> = [this_year, this_year + 1]
        .iter()
        .filter_map(|year| match done.year_errors.get(year) {
            Some(why) => Some(format!("{year}: {why}")),
            None if nothing_for.contains(year) => {
                Some(format!("{year}: the source gave no holidays that could be used"))
            }
            None => None,
        })
        .collect();
    if !needed.is_empty() {
        return Err(format!("could not be loaded: {}", needed.join("; ")));
    }
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    #[test]
    fn an_answer_gives_one_row_for_each_jurisdiction_and_date() {
        let answer = br#"[
          {"date":"2027-01-01","name":"New Year's Day","counties":null,"global":true},
          {"date":"2027-03-08","name":"Labour Day","counties":["AU-VIC","AU-TAS"],"global":false},
          {"date":"2027-03-08","name":"Eight Hours Day","counties":["AU-TAS"],"global":false},
          {"date":"2027-06-14","name":"King's Birthday","counties":["AU-NSW","AU-XX","NZ-AUK","VIC"],"global":false}
        ]"#;
        let rows = rows_of(answer, 2027).unwrap();
        assert_eq!(
            rows,
            [
                ("NATIONAL".to_string(), day(2027, 1, 1), "New Year's Day".to_string()),
                ("NSW".to_string(), day(2027, 6, 14), "King's Birthday".to_string()),
                // two names for one jurisdiction and date: one row, the later name
                ("TAS".to_string(), day(2027, 3, 8), "Eight Hours Day".to_string()),
                ("VIC".to_string(), day(2027, 3, 8), "Labour Day".to_string()),
                ("VIC".to_string(), day(2027, 6, 14), "King's Birthday".to_string()),
            ]
        );
    }

    #[test]
    fn what_is_not_a_holiday_of_the_year_asked_for_is_passed_over() {
        let answer = br#"[
          {"date":"2026-12-25","name":"Christmas Day","global":true},
          {"date":"2028-01-01","name":"New Year's Day","global":true},
          {"date":"27-01-26","name":"Australia Day","global":true},
          {"date":"2027-02-30","name":"No such day","global":true},
          {"date":"2027-01-26","name":"","global":true},
          {"date":"2027-01-26","name":"  \u0007 ","global":true},
          {"date":"2027-01-26","global":true},
          {"name":"No date","global":true},
          {"date":"2027-04-25","name":"Anzac\u0000 Day\r\n","global":true},
          {"date":"2027-05-01","name":"Nowhere's Day","counties":["AU-XYZ"],"global":false},
          {"date":"2027-05-02","name":"Nobody's Day","global":false},
          {"date":"2027-05-03","name":"Unknown","counties":null}
        ]"#;
        assert_eq!(
            rows_of(answer, 2027).unwrap(),
            [("NATIONAL".to_string(), day(2027, 4, 25), "Anzac Day".to_string())]
        );
        // a long name is cut, not refused
        let long = format!(
            r#"[{{"date":"2027-01-01","name":"{}","global":true}}]"#,
            "n".repeat(500)
        );
        assert_eq!(rows_of(long.as_bytes(), 2027).unwrap()[0].2.len(), 200);
    }

    #[test]
    fn an_answer_that_is_not_the_list_expected_is_not_used() {
        for junk in [
            &b""[..],
            b"<html>",
            b"{}",
            br#"{"error":"x"}"#,
            b"null",
            br#"["2027-01-01"]"#,
        ] {
            assert!(rows_of(junk, 2027).is_err(), "{}", String::from_utf8_lossy(junk));
        }
        assert_eq!(rows_of(b"[]", 2027).unwrap(), []);
        let many = format!(
            "[{}]",
            vec![r#"{"date":"2027-01-01","name":"x","global":true}"#; MAX_HOLIDAYS_IN_A_YEAR + 1].join(",")
        );
        assert!(rows_of(many.as_bytes(), 2027).is_err());
    }
}
