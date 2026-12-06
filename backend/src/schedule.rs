//! Cron schedules, as the schema writes them in `cron.job`: five fields (minute, hour, day of month, month, day of
//! week), each `*`, a number, a range `a-b`, a list `a,b,c`, or any of those with a step `/n`. Times are UTC.
//!
//! This is the subset the platform's jobs use. Forms it does not understand (month and weekday names, `@daily`,
//! intervals in seconds, `$` for the last day) are refused, so such a job is reported instead of silently run at
//! the wrong times.

use chrono::{DateTime, Datelike, Timelike, Utc};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Schedule {
    minutes: u64,
    hours: u32,
    days_of_month: u32,
    months: u16,
    days_of_week: u8,
    /// Whether the day-of-month and day-of-week fields were given as something other than `*`.
    day_of_month_restricted: bool,
    day_of_week_restricted: bool,
}

/// The values a field allows, as a bit set. `None` for anything not understood or out of range.
fn field(text: &str, low: u32, high: u32) -> Option<u64> {
    let mut allowed = 0u64;
    if text.is_empty() {
        return None;
    }
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            // a step is a small plain number like any other (and so can never run the count off the end)
            Some((range, step)) => (range, number(step).filter(|s| *s > 0)?),
            None => (part, 1),
        };
        let (from, to) = if range == "*" {
            (low, high)
        } else if let Some((from, to)) = range.split_once('-') {
            (number(from)?, number(to)?)
        } else {
            // a step needs a range or `*` to step through: "5/15" is not a form pg_cron takes
            if part.contains('/') {
                return None;
            }
            let value = number(range)?;
            (value, value)
        };
        if from < low || to > high || from > to {
            return None;
        }
        let mut value = from;
        while value <= to {
            allowed |= 1 << value;
            value += step;
        }
    }
    Some(allowed)
}

/// A plain decimal number: digits only (no sign, no spaces), and not absurdly long.
fn number(text: &str) -> Option<u32> {
    let ok = !text.is_empty() && text.len() <= 2 && text.bytes().all(|b| b.is_ascii_digit());
    ok.then(|| text.parse().ok()).flatten()
}

impl Schedule {
    pub fn parse(text: &str) -> Option<Self> {
        let fields: Vec<&str> = text.split_whitespace().collect();
        let [minute, hour, day_of_month, month, day_of_week] = fields.as_slice() else {
            return None;
        };
        // 7 is Sunday too
        let mut days_of_week = field(day_of_week, 0, 7)?;
        if days_of_week & (1 << 7) != 0 {
            days_of_week = (days_of_week | 1) & 0x7f;
        }
        Some(Self {
            minutes: field(minute, 0, 59)?,
            hours: field(hour, 0, 23)? as u32,
            days_of_month: field(day_of_month, 1, 31)? as u32,
            months: field(month, 1, 12)? as u16,
            days_of_week: days_of_week as u8,
            // as cron has it: a field that starts with `*` (`*`, `*/2`) is not a restriction for this purpose
            day_of_month_restricted: !day_of_month.starts_with('*'),
            day_of_week_restricted: !day_of_week.starts_with('*'),
        })
    }

    /// Whether the schedule fires in the minute that contains `at`.
    pub fn matches(&self, at: DateTime<Utc>) -> bool {
        let on = |set: u64, value: u32| set & (1 << value) != 0;
        let day_of_month = on(u64::from(self.days_of_month), at.day());
        let day_of_week = on(u64::from(self.days_of_week), at.weekday().num_days_from_sunday());
        // As cron has always had it: when both day fields are restricted, either one matching is enough.
        let day = if self.day_of_month_restricted && self.day_of_week_restricted {
            day_of_month || day_of_week
        } else {
            day_of_month && day_of_week
        };
        on(self.minutes, at.minute())
            && on(u64::from(self.hours), at.hour())
            && on(u64::from(self.months), at.month())
            && day
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn at(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, mo, d, h, mi, 30).unwrap()
    }

    fn fires(schedule: &str, when: DateTime<Utc>) -> bool {
        Schedule::parse(schedule)
            .unwrap_or_else(|| panic!("{schedule} should parse"))
            .matches(when)
    }

    #[test]
    fn every_schedule_the_platform_uses_is_understood() {
        for schedule in [
            "*/10 * * * *",
            "*/15 * * * *",
            "*/2 * * * *",
            "*/30 * * * *",
            "*/5 * * * *",
            "0 * * * *",
            "0 */6 * * *",
            "0 19 * * *",
            "0 2 * * *",
            "0 20 * * *",
            "0 3 * * 0",
            "0 3 1 * *",
            "0 4 1 */3 *",
            "0 4 1 1,4,7,10 *",
            "0 5 * * *",
            "0 5 3 * *",
            "0 6 * * *",
            "0 7 * * *",
            "0 8 * * *",
            "15 * * * *",
            "15 8 * * *",
            "17 * * * *",
            "17 1 * * *",
            "20 * * * *",
            "23 * * * *",
            "25 * * * *",
            "25 3 * * *",
            "30 18 * * *",
            "30 2 * * *",
            "30 20 * * *",
            "30 4 2 * *",
            "35 * * * *",
            "35 3 * * *",
            "40 * * * *",
            "40 20 * * *",
            "41 * * * *",
            "43 3 * * *",
            "5 * * * *",
            "50 * * * *",
            "7 * * * *",
        ] {
            assert!(Schedule::parse(schedule).is_some(), "{schedule}");
        }
    }

    #[test]
    fn fires_in_the_minutes_it_names_and_no_others() {
        // 2026-12-06 is a Sunday
        assert!(fires("*/15 * * * *", at(2026, 12, 6, 9, 45)));
        assert!(!fires("*/15 * * * *", at(2026, 12, 6, 9, 46)));
        assert!(fires("17 1 * * *", at(2026, 12, 6, 1, 17)));
        assert!(!fires("17 1 * * *", at(2026, 12, 6, 2, 17)));
        assert!(fires("0 */6 * * *", at(2026, 12, 6, 18, 0)));
        assert!(!fires("0 */6 * * *", at(2026, 12, 6, 19, 0)));
        // quarterly, on the first
        assert!(fires("0 4 1 1,4,7,10 *", at(2026, 10, 1, 4, 0)));
        assert!(!fires("0 4 1 1,4,7,10 *", at(2026, 11, 1, 4, 0)));
        assert!(fires("0 4 1 */3 *", at(2026, 7, 1, 4, 0)));
        assert!(!fires("0 4 1 */3 *", at(2026, 8, 1, 4, 0)));
        // Sundays, written as 0 or as 7
        assert!(fires("0 3 * * 0", at(2026, 12, 6, 3, 0)));
        assert!(fires("0 3 * * 7", at(2026, 12, 6, 3, 0)));
        assert!(!fires("0 3 * * 0", at(2026, 12, 7, 3, 0)));
        // ranges, lists and steps together
        assert!(fires("5-20/5,50 9-17 * * 1-5", at(2026, 12, 7, 9, 15)));
        assert!(fires("5-20/5,50 9-17 * * 1-5", at(2026, 12, 7, 17, 50)));
        assert!(!fires("5-20/5,50 9-17 * * 1-5", at(2026, 12, 7, 9, 25)));
        assert!(!fires("5-20/5,50 9-17 * * 1-5", at(2026, 12, 6, 9, 15)), "a Sunday");
        assert!(fires("10-59/20 * * * *", at(2026, 12, 6, 9, 50)));
        assert!(!fires("10-59/20 * * * *", at(2026, 12, 6, 9, 0)));
        // both day fields given: either is enough (the 13th, or any Friday)
        assert!(fires("0 0 13 * 5", at(2026, 12, 13, 0, 0)));
        assert!(fires("0 0 13 * 5", at(2026, 12, 11, 0, 0)));
        assert!(!fires("0 0 13 * 5", at(2026, 12, 12, 0, 0)));
        // but a stepped star is not a restriction: every other day AND a Monday, not every other day OR Mondays
        assert!(fires("0 0 */2 * 1", at(2026, 12, 7, 0, 0)), "the 7th, a Monday");
        assert!(!fires("0 0 */2 * 1", at(2026, 12, 9, 0, 0)), "the 9th, a Wednesday");
        assert!(!fires("0 0 */2 * 1", at(2026, 12, 14, 0, 0)), "a Monday, but the 14th");
        // a day that some months do not have simply does not come round in them
        assert!(!fires("0 0 31 * *", at(2026, 11, 30, 0, 0)));
        assert!(fires("0 0 31 * *", at(2026, 12, 31, 0, 0)));
    }

    #[test]
    fn what_it_does_not_understand_is_refused_not_guessed() {
        for bad in [
            "",
            "* * * *",
            "* * * * * *",
            "60 * * * *",
            "* 24 * * *",
            "* * 0 * *",
            "* * 32 * *",
            "* * * 13 *",
            "* * * * 8",
            "*/0 * * * *",
            "*/4294967295 * * * *",
            "1-59/100 * * * *",
            "5-1 * * * *",
            "5/15 * * * *",
            "a * * * *",
            "-1 * * * *",
            "+5 * * * *",
            "1,,2 * * * *",
            "1- * * * *",
            "* * * jan *",
            "* * * * mon",
            "@daily",
            "30 seconds",
            "0 0 $ * *",
            "*/5; drop table x * * * *",
        ] {
            assert_eq!(Schedule::parse(bad), None, "{bad:?}");
        }
    }
}
