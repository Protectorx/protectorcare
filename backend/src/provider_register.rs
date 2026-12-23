//! The official provider registers (NDIS Commission, ACQSC / GEN), loaded into `provider_register`, which
//! registration verification (`validate_provider_registration`, `auto_validate_provider_registrations`) and
//! subcontractor screening check against. Ported from `supabase/functions/refresh-provider-register`.
//!
//! Each active row of `provider_register_sources` names a file a platform administrator pointed it at. The file
//! is fetched, read as CSV or XLSX, its columns found by header name (as `scripts/load-provider-register.mjs` does),
//! staged and swapped into the live register in one transaction through the schema's `provider_register_swap`,
//! and every declaration is then re-validated. A source that fails keeps its previous rows, records why on its
//! row and tells the platform's administrators.
//!
//! What is taken from the file decides which providers verify as registered across every organisation, so:
//! - **a status counts only if it is one of the words below**; a blank or unknown status never becomes
//!   `registered` (the edge function made anything it did not recognise, blank included, `registered`). Such a
//!   row is left out of the register, and counted;
//! - **a date that is there but cannot be read leaves the row out**, also counted: a registration whose end
//!   could not be read must not become open-ended (the edge function read only `yyyy-mm-dd` and `d/m/yyyy`, so
//!   an XLSX date, which arrives as a serial number, became "no end date");
//! - a file without a registration-status column is refused as a whole;
//! - **nothing of the file is repeated** in the answer, on the source's row or in a notification (the edge
//!   function quoted the first 200 characters of its header row in all three);
//! - XLSX is told from CSV by the file's own bytes, never by the source's `format` (the admin screen saves `csv`
//!   for every source), and read here (calamine), with its unpacked size measured before it is read; the edge
//!   function imported a spreadsheet library from a CDN at run time;
//! - the file is fetched as a webhook is sent (`webhooks::fetch_public`): `https` only, public addresses only,
//!   pinned, redirects re-checked, at most 32 MB, within two minutes.

use crate::AppState;
use crate::webhooks::{self, Outbound};
use chrono::{Duration as Days, NaiveDate, Utc};
use serde_json::{Value as Json, json};
use sqlx::{Postgres, Transaction};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read as _};
use std::time::Duration;
use uuid::Uuid;

/// The largest file fetched.
pub const MAX_FILE_BYTES: usize = 32 * 1024 * 1024;
/// The most an XLSX's parts may hold once unpacked, together.
const MAX_UNPACKED_BYTES: u64 = 256 * 1024 * 1024;
const MAX_ZIP_ENTRIES: usize = 2_000;
/// Data rows read from a file; more is refused, not cut off.
pub const MAX_ROWS: usize = 100_000;
/// Columns read; anything to their right is not looked at.
const MAX_COLUMNS: usize = 40;
/// The header is looked for among the first rows (a spreadsheet may open with a title).
const HEADER_SEARCH_ROWS: usize = 10;
const FETCH_TIMEOUT: Duration = Duration::from_secs(120);
const STAGE_CHUNK: usize = 2_000;
/// The register sites refuse agents that do not look like a browser (as the edge function found).
const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
const ACCEPT: &str =
    "text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/octet-stream,*/*";
/// Where a platform administrator looks after the registers.
const ADMIN_LINK: &str = "/admin/ndis-providers";

/// A cell as read: text, a number (an XLSX number or date), or nothing.
#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    Empty,
    Text(String),
    Number(f64),
}

impl Cell {
    fn is_blank(&self) -> bool {
        match self {
            Cell::Empty => true,
            Cell::Text(t) => t.trim().is_empty(),
            Cell::Number(_) => false,
        }
    }

    /// As text, the way the spreadsheet shows a plain number (`12345678901`, not `12345678901.0`).
    fn text(&self) -> String {
        match self {
            Cell::Empty => String::new(),
            Cell::Text(t) => t.trim().to_string(),
            Cell::Number(n) if n.fract() == 0.0 && n.abs() < 1e15 => format!("{}", *n as i64),
            Cell::Number(n) => n.to_string(),
        }
    }
}

/// One provider's entry, as it goes into `provider_register_staging`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub registration_number: String,
    pub legal_name: Option<String>,
    pub abn: Option<String>,
    pub status: &'static str,
    pub state: Option<String>,
    pub effective_from: Option<NaiveDate>,
    pub effective_to: Option<NaiveDate>,
}

/// What a file gave.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Parsed {
    pub entries: Vec<Entry>,
    /// Rows left out because their status was blank or not one this reads. Another row of the same number is
    /// then loaded as `expired` at most, never as registered.
    pub unknown_status: usize,
    /// Rows left out because a date was there but could not be read; as above for the number's other rows.
    pub unreadable_date: usize,
    /// Rows whose registration number came earlier in the file: merged into the first, which takes the most
    /// restrictive status and the earliest end of them all.
    pub duplicates: usize,
}

fn norm(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// The schema's status for a register's word for it, or `None` for anything else, blank included. Only these
/// words are read; nothing is guessed from part of a word ("Deregistered" and "Not registered" contain
/// "registered").
pub fn status_of(raw: &str) -> Option<&'static str> {
    Some(match norm(raw).as_str() {
        "registered" | "registeredprovider" | "active" | "current" | "approved" | "approvedprovider" => "registered",
        "suspended" | "registrationsuspended" | "approvalsuspended" => "suspended",
        "revoked"
        | "registrationrevoked"
        | "approvalrevoked"
        | "cancelled"
        | "canceled"
        | "deregistered"
        | "banned" => "revoked",
        // no longer registered, by its own end rather than the regulator's act
        "expired"
        | "registrationexpired"
        | "lapsed"
        | "ceased"
        | "withdrawn"
        | "inactive"
        | "notregistered"
        | "unregistered" => "expired",
        _ => return None,
    })
}

/// How restrictive a status is, for a number listed more than once: revoked, then suspended, then expired, then
/// registered.
fn restriction(status: &str) -> u8 {
    match status {
        "revoked" => 3,
        "suspended" => 2,
        "expired" => 1,
        _ => 0,
    }
}

/// A plausible registration date: nothing a register means falls outside these years.
fn plausible(date: NaiveDate) -> Option<NaiveDate> {
    (1950..=2150).contains(&chrono::Datelike::year(&date)).then_some(date)
}

/// A spreadsheet's serial day number as a date: days from 1899-12-30 (Excel's 1900 system, which counts a 29
/// February 1900 that never was, serial 60), or from 1904-01-01 in the 1904 system. The time of day is dropped.
pub fn from_serial(serial: f64, is_1904: bool) -> Option<NaiveDate> {
    if !serial.is_finite() || !(1.0..3_000_000.0).contains(&serial) {
        return None;
    }
    let days = serial.floor() as i64;
    let date = if is_1904 {
        NaiveDate::from_ymd_opt(1904, 1, 1)? + Days::days(days)
    } else if days >= 61 {
        NaiveDate::from_ymd_opt(1899, 12, 30)? + Days::days(days)
    } else if days != 60 {
        NaiveDate::from_ymd_opt(1899, 12, 31)? + Days::days(days)
    } else {
        return None;
    };
    plausible(date)
}

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

fn month_named(word: &str) -> Option<u32> {
    let word = word.to_ascii_lowercase();
    let word = word.trim_end_matches('.');
    if word.len() < 3 {
        return None;
    }
    let full = [
        "january",
        "february",
        "march",
        "april",
        "may",
        "june",
        "july",
        "august",
        "september",
        "october",
        "november",
        "december",
    ];
    MONTHS
        .iter()
        .zip(full)
        .position(|(short, long)| word == *short || word == long || (word == "sept" && *short == "sep"))
        .map(|i| i as u32 + 1)
}

/// A year as written: four digits, or two (`26` is 2026, `85` is 1985).
fn year_of(text: &str) -> Option<i32> {
    match text.len() {
        4 => text.parse().ok(),
        2 => text
            .parse::<i32>()
            .ok()
            .map(|y| if y < 70 { 2000 + y } else { 1900 + y }),
        _ => None,
    }
}

/// A date written as text, in the forms registers and spreadsheets write them: `2026-07-01` (with a time after
/// it or not), `2026/07/01`, `20260701`; day first as Australia writes it, `1/07/2026`, `01-07-2026`,
/// `1.7.2026`, `1/7/26`, with a time after it or not; `1 July 2026`, `1-Jul-2026`, `01-Jul-26`; or a
/// spreadsheet's serial day number written out (`46204`). `None`: not a date this can read.
pub fn date_from_text(text: &str) -> Option<NaiveDate> {
    let text = text.trim();
    // a time after the date ("2026-07-01T00:00:00", "1/07/2026 12:00:00 AM") says nothing more about the day
    let mut first = text.split_whitespace().next().unwrap_or("");
    if first.len() > 10 && first.as_bytes()[10] == b'T' && first.is_char_boundary(10) {
        first = &first[..10];
    }
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let ymd = |y: i32, m: u32, d: u32| NaiveDate::from_ymd_opt(y, m, d).and_then(plausible);

    // a serial day number, as a CSV saved from a spreadsheet's raw values has it
    let (whole, fraction) = text.split_once('.').unwrap_or((text, "0"));
    if whole.len() == 5 && digits(whole) && digits(fraction) {
        return text.parse::<f64>().ok().and_then(|n| from_serial(n, false));
    }
    if first.len() == 8 && digits(first) {
        return ymd(
            first[..4].parse().ok()?,
            first[4..6].parse().ok()?,
            first[6..].parse().ok()?,
        );
    }
    let parts: Vec<&str> = first.split(['-', '/', '.']).collect();
    if let [a, b, c] = parts.as_slice() {
        if a.len() == 4 && digits(a) && digits(b) && digits(c) {
            return ymd(a.parse().ok()?, b.parse().ok()?, c.parse().ok()?);
        }
        if digits(a) && a.len() <= 2 && digits(c) {
            let day = a.parse().ok()?;
            let month = if digits(b) && b.len() <= 2 {
                b.parse().ok()?
            } else {
                month_named(b)?
            };
            return ymd(year_of(c)?, month, day);
        }
        return None;
    }
    // "1 July 2026", "1 Jul. 2026"
    let words: Vec<&str> = text.split_whitespace().collect();
    if let [day, month, year] = words.as_slice() {
        let day = day.trim_end_matches(',');
        if digits(day) && day.len() <= 2 && digits(year) {
            return ymd(
                year_of(year)?,
                month_named(month.trim_end_matches(','))?,
                day.parse().ok()?,
            );
        }
    }
    None
}

/// A date cell: `Ok(None)` when it is blank, `Err` when something is there that cannot be read as a date.
fn date_in(cell: &Cell, is_1904: bool) -> Result<Option<NaiveDate>, ()> {
    match cell {
        Cell::Empty => Ok(None),
        Cell::Number(n) => from_serial(*n, is_1904).map(Some).ok_or(()),
        Cell::Text(t) if t.trim().is_empty() => Ok(None),
        Cell::Text(t) => date_from_text(t).map(Some).ok_or(()),
    }
}

type Matcher = fn(&str) -> bool;

/// How each field's column is found, by its header (lower case, letters and digits only), in order of preference.
const REGISTRATION_NUMBER: &[Matcher] = &[
    |h| h.contains("registrationnumber"),
    |h| h.contains("providerregistration"),
    |h| h.contains("approvedprovider") && h.contains("number"),
    |h| h.contains("providernumber"),
    |h| h.contains("napsid"),
    |h| h.contains("providerid"),
];
const LEGAL_NAME: &[Matcher] = &[
    |h| h.contains("legalname"),
    |h| h.contains("entityname"),
    |h| h.contains("providername") || h.contains("organisationname") || h.contains("organizationname"),
    |h| h == "name",
];
const ABN: &[Matcher] = &[|h| h.contains("abn")];
const STATUS: &[Matcher] = &[
    |h| h.contains("registrationstatus"),
    |h| h.contains("approvalstatus"),
    |h| h == "status",
    // "Provider status" and the like, but never a business number's or tax status
    |h| h.ends_with("status") && !h.contains("abn") && !h.contains("gst"),
];
const STATE: &[Matcher] = &[|h| h.contains("stateterritory"), |h| h.contains("state")];
const EFFECTIVE_FROM: &[Matcher] = &[|h| {
    h.contains("effectivefrom")
        || h.contains("registrationstart")
        || h.contains("startdate")
        || h.contains("dateofeffect")
}];
const EFFECTIVE_TO: &[Matcher] =
    &[|h| h.contains("effectiveto") || h.contains("registrationend") || h.contains("enddate") || h.contains("expiry")];

fn column(headers: &[String], matchers: &[Matcher]) -> Option<usize> {
    matchers
        .iter()
        .find_map(|matches| headers.iter().position(|h| matches(h)))
}

/// Text from a cell, without control characters, at most `limit` characters; `None` when blank.
fn text_in(cell: Option<&Cell>, limit: usize) -> Option<String> {
    let text: String = cell
        .map(Cell::text)
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(limit)
        .collect();
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// The entries a sheet holds. `Err` is why the file as a whole cannot be used, in words that repeat nothing of it.
pub fn entries_of(rows: &[Vec<Cell>], is_1904: bool) -> Result<Parsed, String> {
    let rows: Vec<&Vec<Cell>> = rows.iter().filter(|r| r.iter().any(|c| !c.is_blank())).collect();
    if rows.len() < 2 {
        return Err("the file has no data rows".into());
    }
    // The header is the first row (of the first few) that has a registration-number column.
    let found = rows.iter().take(HEADER_SEARCH_ROWS).enumerate().find_map(|(at, row)| {
        let headers: Vec<String> = row.iter().map(|c| norm(&c.text())).collect();
        column(&headers, REGISTRATION_NUMBER).map(|number| (at, headers, number))
    });
    let Some((header_at, headers, number_col)) = found else {
        return Err("no registration-number column was found".into());
    };
    let Some(status_col) = column(&headers, STATUS) else {
        return Err("no registration-status column was found, so no row's status could be known".into());
    };
    let name_col = column(&headers, LEGAL_NAME);
    let abn_col = column(&headers, ABN);
    let state_col = column(&headers, STATE);
    let from_col = column(&headers, EFFECTIVE_FROM);
    let to_col = column(&headers, EFFECTIVE_TO);

    let data = &rows[header_at + 1..];
    if data.len() > MAX_ROWS {
        return Err(format!("the file has more than {MAX_ROWS} rows"));
    }
    let mut read = Parsed::default();
    let mut seen: HashMap<String, usize> = HashMap::new();
    // Numbers with a row that could not be read: whatever that row said is unknown, so none of them is loaded as
    // registered, whichever of its rows came first.
    let mut doubtful: HashSet<String> = HashSet::new();
    let blank = Cell::Empty;
    for row in data {
        let cell = |col: Option<usize>| col.and_then(|c| row.get(c));
        let Some(number) = text_in(cell(Some(number_col)), 100) else {
            continue;
        };
        let key = norm(&number);
        if key.is_empty() {
            continue;
        }
        let Some(status) = status_of(&cell(Some(status_col)).map(Cell::text).unwrap_or_default()) else {
            read.unknown_status += 1;
            doubtful.insert(key);
            continue;
        };
        let (Ok(effective_from), Ok(effective_to)) = (
            date_in(cell(from_col).unwrap_or(&blank), is_1904),
            date_in(cell(to_col).unwrap_or(&blank), is_1904),
        ) else {
            read.unreadable_date += 1;
            doubtful.insert(key);
            continue;
        };
        // A number listed again (an outlet, a registration group) takes the most restrictive status of its rows
        // and the earliest end any of them gives, so a revoked row after a registered one is never lost.
        if let Some(&at) = seen.get(&key) {
            read.duplicates += 1;
            let kept: &mut Entry = &mut read.entries[at];
            if restriction(status) > restriction(kept.status) {
                kept.status = status;
            }
            kept.effective_to = match (kept.effective_to, effective_to) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
            continue;
        }
        seen.insert(key, read.entries.len());
        read.entries.push(Entry {
            registration_number: number,
            legal_name: text_in(cell(name_col), 300),
            abn: text_in(cell(abn_col), 50),
            status,
            state: text_in(cell(state_col), 50),
            effective_from,
            effective_to,
        });
    }
    // a number one of whose rows could not be read is loaded as no longer registered, unless a row it can read
    // already says something more restrictive
    for entry in &mut read.entries {
        if restriction(entry.status) < restriction("expired") && doubtful.contains(&norm(&entry.registration_number)) {
            entry.status = "expired";
        }
    }
    if read.entries.is_empty() {
        if read.unknown_status + read.unreadable_date == 0 {
            return Err("no rows with a registration number".into());
        }
        return Err(format!(
            "no rows that could be used: {} with a status that is not recognised, {} with a date that could not be read",
            read.unknown_status, read.unreadable_date
        ));
    }
    Ok(read)
}

/// What kind of file this is, by its own bytes.
enum Kind {
    Xlsx,
    OldExcel,
    WebPage,
    Text,
}

fn kind_of(bytes: &[u8]) -> Kind {
    if bytes.starts_with(b"PK\x03\x04") {
        return Kind::Xlsx;
    }
    if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
        return Kind::OldExcel;
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(1024)]).to_ascii_lowercase();
    let head = head.trim_start_matches('\u{feff}').trim_start();
    if head.starts_with("<!doctype html")
        || head.starts_with("<html")
        || (head.starts_with("<?xml") && head.contains("<html"))
    {
        return Kind::WebPage;
    }
    Kind::Text
}

/// CSV as the edge function read it: quoted fields, doubled quotes, CRLF or LF; blank rows left out. UTF-8, or
/// Latin-1 when it is not UTF-8.
fn csv_rows(bytes: &[u8]) -> Result<Vec<Vec<Cell>>, String> {
    let text = match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    };
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    fn push_row(row: &mut Vec<Cell>, rows: &mut Vec<Vec<Cell>>) -> Result<(), String> {
        let done = std::mem::take(row);
        if done.iter().any(|c| !c.is_blank()) {
            if rows.len() > MAX_ROWS + HEADER_SEARCH_ROWS {
                return Err(format!("the file has more than {MAX_ROWS} rows"));
            }
            rows.push(done);
        }
        Ok(())
    }
    fn push_field(row: &mut Vec<Cell>, field: &mut String) {
        let value = std::mem::take(field);
        if row.len() < MAX_COLUMNS {
            row.push(Cell::Text(value));
        }
    }
    let mut rows: Vec<Vec<Cell>> = Vec::new();
    let mut row: Vec<Cell> = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                field.push(c);
            }
            continue;
        }
        match c {
            '"' => quoted = true,
            ',' => push_field(&mut row, &mut field),
            '\n' => {
                push_field(&mut row, &mut field);
                push_row(&mut row, &mut rows)?;
            }
            '\r' => {}
            _ => field.push(c),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        push_field(&mut row, &mut field);
        push_row(&mut row, &mut rows)?;
    }
    Ok(rows)
}

const UNREADABLE_XLSX: &str = "the XLSX file could not be read";

/// Every part of the workbook unpacked and measured (what it really unpacks to, not what it says it does), so
/// that a file which would unpack to far more than it weighs is refused before it is read.
fn check_unpacked(bytes: &[u8]) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| UNREADABLE_XLSX.to_string())?;
    if zip.len() > MAX_ZIP_ENTRIES {
        return Err(UNREADABLE_XLSX.into());
    }
    let mut total: u64 = 0;
    for i in 0..zip.len() {
        let mut part = zip.by_index(i).map_err(|_| UNREADABLE_XLSX.to_string())?;
        let mut limited = (&mut part).take(MAX_UNPACKED_BYTES - total + 1);
        total += std::io::copy(&mut limited, &mut std::io::sink()).map_err(|_| UNREADABLE_XLSX.to_string())?;
        if total > MAX_UNPACKED_BYTES {
            return Err(format!(
                "the XLSX file unpacks to more than {} MB",
                MAX_UNPACKED_BYTES / (1024 * 1024)
            ));
        }
    }
    Ok(())
}

/// The most of one cell's text that is kept: more than any field of a register needs (the longest kept is 300).
const MAX_CELL_CHARS: usize = 1_000;
/// The most text all the cells read may hold together. A shared string is held once by the reader but would be
/// copied into every cell that refers to it, so a small file can otherwise ask for far more memory than it unpacks
/// to.
const MAX_TEXT_BYTES: usize = 64 * 1024 * 1024;

/// The first sheet of a workbook, cell by cell (never as one block the size of the area the sheet claims).
fn xlsx_rows(bytes: &[u8]) -> Result<(Vec<Vec<Cell>>, bool), String> {
    xlsx_rows_within(bytes, MAX_TEXT_BYTES)
}

fn xlsx_rows_within(bytes: &[u8], text_budget: usize) -> Result<(Vec<Vec<Cell>>, bool), String> {
    use calamine::{DataRef, Reader, Xlsx};
    let mut held: usize = 0;
    let mut capped = |s: &str| -> Result<Cell, String> {
        let text: String = s.chars().take(MAX_CELL_CHARS).collect();
        held += text.len();
        if held > text_budget {
            return Err(format!(
                "the XLSX file holds more than {} MB of text",
                text_budget.div_ceil(1024 * 1024)
            ));
        }
        Ok(Cell::Text(text))
    };
    check_unpacked(bytes)?;
    let mut book: Xlsx<_> = Xlsx::new(Cursor::new(bytes)).map_err(|_| UNREADABLE_XLSX.to_string())?;
    let is_1904 = book.has_1904_epoch();
    let first = book
        .sheet_names()
        .first()
        .cloned()
        .ok_or_else(|| UNREADABLE_XLSX.to_string())?;
    let mut cells = book
        .worksheet_cells_reader(&first)
        .map_err(|_| UNREADABLE_XLSX.to_string())?;
    let mut rows: Vec<Vec<Cell>> = Vec::new();
    while let Some(cell) = cells.next_cell().map_err(|_| UNREADABLE_XLSX.to_string())? {
        let (r, c) = cell.get_position();
        let (r, c) = (r as usize, c as usize);
        if c >= MAX_COLUMNS {
            continue;
        }
        if r > MAX_ROWS + HEADER_SEARCH_ROWS {
            return Err(format!("the file has more than {MAX_ROWS} rows"));
        }
        let value = match cell.get_value() {
            DataRef::Empty => Cell::Empty,
            DataRef::Int(i) => Cell::Number(*i as f64),
            DataRef::Float(f) => Cell::Number(*f),
            DataRef::DateTime(d) => Cell::Number(d.as_f64()),
            DataRef::String(s) => capped(s)?,
            DataRef::SharedString(s) => capped(s)?,
            DataRef::DateTimeIso(s) | DataRef::DurationIso(s) => capped(s)?,
            DataRef::Bool(b) => Cell::Text(if *b { "TRUE" } else { "FALSE" }.into()),
            DataRef::Error(e) => capped(&e.to_string())?,
        };
        if rows.len() <= r {
            rows.resize_with(r + 1, Vec::new);
        }
        let row = &mut rows[r];
        if row.len() <= c {
            row.resize(c + 1, Cell::Empty);
        }
        row[c] = value;
    }
    Ok((rows, is_1904))
}

/// The entries in a fetched file, whichever kind it is. `Err` repeats nothing of the file.
pub fn read_file(bytes: &[u8]) -> Result<Parsed, String> {
    if bytes.is_empty() {
        return Err("the file is empty".into());
    }
    let (rows, is_1904) = match kind_of(bytes) {
        Kind::Xlsx => xlsx_rows(bytes)?,
        Kind::OldExcel => {
            return Err("the file is an old Excel workbook (.xls), which is not read: save it as .xlsx or CSV".into());
        }
        Kind::WebPage => return Err("the address gave a web page, not a CSV or XLSX file".into()),
        Kind::Text => (csv_rows(bytes)?, false),
    };
    entries_of(&rows, is_1904)
}

async fn as_service(state: &AppState, statement_seconds: u32) -> Result<Transaction<'_, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', $1, true), \
                set_config('lock_timeout', '30s', true), set_config('jit', 'off', true)",
    )
    .bind(format!("{statement_seconds}s"))
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

/// Tell every platform administrator, in the platform organisation (the oldest one flagged `is_platform`), as
/// the edge functions did. Returns how many were told: none when there is no platform organisation, which is
/// logged, since then nobody hears of it.
pub(crate) async fn notify_platform_admins(
    state: &AppState,
    title: &str,
    message: &str,
    link: &str,
) -> Result<u64, sqlx::Error> {
    let mut tx = as_service(state, 30).await?;
    let told = sqlx::query(
        "insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link) \
         select p.id, a.user_id, $1, $2, 'warning', false, $3 \
           from (select id from public.tenants where is_platform order by created_at limit 1) p \
          cross join (select distinct user_id from public.user_roles where role = 'platform_admin') a",
    )
    .bind(title)
    .bind(message)
    .bind(link)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    if told == 0 {
        tracing::error!(
            title,
            "no platform organisation or no platform administrator: nobody could be told"
        );
    }
    Ok(told)
}

#[derive(sqlx::FromRow)]
struct Source {
    id: Uuid,
    program: String,
    source_label: String,
    url: String,
}

/// Stage the entries and swap them into the live register, in one transaction: all of them or none.
async fn load(state: &AppState, source: &Source, entries: &[Entry]) -> Result<i64, sqlx::Error> {
    let run = Uuid::new_v4();
    let version = Utc::now().date_naive().to_string();
    let mut tx = as_service(state, 120).await?;
    for chunk in entries.chunks(STAGE_CHUNK) {
        let column = |f: fn(&Entry) -> Option<String>| chunk.iter().map(f).collect::<Vec<_>>();
        let dates = |f: fn(&Entry) -> Option<NaiveDate>| chunk.iter().map(f).collect::<Vec<_>>();
        sqlx::query(
            "insert into public.provider_register_staging \
               (run_id, program, source, registration_number, legal_name, abn, status, state, source_version, \
                effective_from, effective_to) \
             select $1, $2, $3, n, l, a, s, st, $4, f, t \
               from unnest($5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::date[], $11::date[]) \
                    as r (n, l, a, s, st, f, t)",
        )
        .bind(run)
        .bind(&source.program)
        .bind(&source.source_label)
        .bind(&version)
        .bind(column(|e| Some(e.registration_number.clone())))
        .bind(column(|e| e.legal_name.clone()))
        .bind(column(|e| e.abn.clone()))
        .bind(column(|e| Some(e.status.to_string())))
        .bind(column(|e| e.state.clone()))
        .bind(dates(|e| e.effective_from))
        .bind(dates(|e| e.effective_to))
        .execute(&mut *tx)
        .await?;
    }
    let (loaded,): (Option<i32>,) = sqlx::query_as("select public.provider_register_swap($1, $2, $3, $4)")
        .bind(run)
        .bind(&source.program)
        .bind(&source.source_label)
        .bind(i32::try_from(entries.len()).unwrap_or(i32::MAX))
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(i64::from(loaded.unwrap_or(0)))
}

/// What one source's refresh did: rows loaded and what was left out, or why it failed (in words that repeat
/// nothing of the file or the database).
async fn refresh_one(state: &AppState, source: &Source) -> Result<(i64, Parsed), String> {
    if source.url.trim().is_empty() {
        return Err("no url configured".into());
    }
    let network = state.config.test_network.as_ref();
    let headers = [("user-agent", BROWSER_UA), ("accept", ACCEPT)];
    let bytes = match webhooks::fetch_public(&source.url, network, &headers, MAX_FILE_BYTES, FETCH_TIMEOUT).await {
        Ok(bytes) => bytes,
        Err(Outbound::Blocked(why)) => {
            tracing::warn!(source = %source.id, why, "provider register: the source's address is not allowed");
            return Err("the address is not allowed: only public https:// addresses are fetched".into());
        }
        Err(Outbound::Unresolved) => return Err("fetch failed: the address's host name did not resolve".into()),
        Err(Outbound::Failed(why)) if why == "answer too large" => {
            return Err(format!(
                "fetch failed: the file is larger than {} MB",
                MAX_FILE_BYTES / (1024 * 1024)
            ));
        }
        Err(Outbound::Failed(why)) => return Err(format!("fetch failed: {why}")),
    };
    // reading a large workbook is work for a thread of its own, not for the one answering requests
    let read = tokio::task::spawn_blocking(move || read_file(&bytes))
        .await
        .map_err(|_| "the file could not be read".to_string())??;
    let loaded = load(state, source, &read.entries).await.map_err(|e| {
        tracing::error!(source = %source.id, error = %e, "provider register: the register could not be updated");
        "the register could not be updated".to_string()
    })?;
    Ok((loaded, read))
}

/// What a refresh of every active source did: the answer for the admin screen, and whether anything failed.
pub struct Refreshed {
    pub answer: Json,
    /// A source failed, re-validation failed, or a source's outcome could not be recorded.
    pub partial: bool,
    /// For the job's record: each failure, in the service's own words.
    pub failures: Vec<String>,
}

/// Taken for the whole of a refresh, by the quarterly job and the Admin page's button alike, so that two refreshes
/// never swap the same register at once.
const REFRESH_LOCK: &str = "provider-register:refresh";

/// A refresh, or why none ran.
pub enum Refresh {
    Ran(Refreshed),
    /// Another refresh (the job's, or another press of the button) is still going.
    Busy,
}

/// Refresh every active source, one refresh at a time across every instance, in a task of its own: whoever asked
/// may stop waiting (a browser closed, a proxy's time-out, the job runner's limit) and the refresh still finishes,
/// records its outcome and re-validates.
pub async fn refresh(state: &AppState) -> Result<Refresh, sqlx::Error> {
    let state = state.clone();
    match tokio::spawn(async move { refresh_alone(&state).await }).await {
        Ok(outcome) => outcome,
        Err(e) => Err(sqlx::Error::Protocol(format!("the refresh stopped: {e}"))),
    }
}

async fn refresh_alone(state: &AppState) -> Result<Refresh, sqlx::Error> {
    use sqlx::Connection as _;
    let mut conn = state.pool.acquire().await?;
    let (locked,): (bool,) = sqlx::query_as("select pg_try_advisory_lock(hashtextextended($1, 0))")
        .bind(REFRESH_LOCK)
        .fetch_one(&mut *conn)
        .await?;
    if !locked {
        return Ok(Refresh::Busy);
    }
    // in a task of its own, so that a panic in it cannot send this connection back to the pool still holding
    // the lock (every later refresh would then be "already running")
    let inner = state.clone();
    let outcome = match tokio::spawn(async move { refresh_all(&inner).await }).await {
        Ok(outcome) => outcome,
        Err(e) => {
            let _ = conn.detach().close_hard().await;
            return Err(sqlx::Error::Protocol(format!("the refresh stopped: {e}")));
        }
    };
    let unlocked: Result<(bool,), _> = sqlx::query_as("select pg_advisory_unlock(hashtextextended($1, 0))")
        .bind(REFRESH_LOCK)
        .fetch_one(&mut *conn)
        .await;
    if !matches!(unlocked, Ok((true,))) {
        // never back to the pool holding the lock: closing the connection lets it go
        let _ = conn.detach().close_hard().await;
    }
    outcome.map(Refresh::Ran)
}

/// Refresh every active source, then re-validate every declaration if any source loaded.
async fn refresh_all(state: &AppState) -> Result<Refreshed, sqlx::Error> {
    let sources: Vec<Source> = {
        let mut tx = as_service(state, 30).await?;
        let sources = sqlx::query_as(
            "select id, program, source_label, url from public.provider_register_sources \
              where is_active order by program, source_label, id",
        )
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        sources
    };
    // Nothing configured: said so (the quarterly job would otherwise "succeed" doing nothing).
    if sources.is_empty() {
        return Ok(Refreshed {
            answer: json!({
                "ran": 0, "results": [], "revalidated": false, "status": "skipped", "reason": "no_active_source",
                "detail": "No official register source is active. Configure one with set_provider_register_source (Admin → Registration workflow).",
            }),
            partial: false,
            failures: Vec::new(),
        });
    }

    let mut results = Vec::new();
    let mut failures = Vec::new();
    let mut any_loaded = false;
    for source in &sources {
        if state.is_stopping() {
            failures.push("stopped with the service before every source was refreshed".to_string());
            break;
        }
        let outcome = refresh_one(state, source).await;
        let recorded = async {
            let mut tx = as_service(state, 30).await?;
            match &outcome {
                Ok((rows, _)) => {
                    sqlx::query(
                        "update public.provider_register_sources set last_run_at = now(), last_status = 'ok', \
                                last_error = null, last_rows = $2, updated_at = now() where id = $1",
                    )
                    .bind(source.id)
                    .bind(i32::try_from(*rows).unwrap_or(i32::MAX))
                    .execute(&mut *tx)
                    .await?
                }
                Err(why) => {
                    sqlx::query(
                        "update public.provider_register_sources set last_run_at = now(), last_status = 'error', \
                                last_error = $2, updated_at = now() where id = $1",
                    )
                    .bind(source.id)
                    .bind(why)
                    .execute(&mut *tx)
                    .await?
                }
            };
            tx.commit().await
        };
        if let Err(e) = recorded.await {
            tracing::error!(source = %source.id, error = %e, "provider register: the source's outcome could not be recorded");
            failures.push(format!("the outcome for {} could not be recorded", source.program));
        }
        match outcome {
            Ok((rows, read)) => {
                any_loaded = true;
                tracing::info!(source = %source.id, rows, unknown_status = read.unknown_status, unreadable_date = read.unreadable_date, "provider register refreshed");
                results.push(json!({
                    "program": source.program, "source": source.source_label, "ok": true, "rows": rows,
                    "skipped": {
                        "unknown_status": read.unknown_status,
                        "unreadable_date": read.unreadable_date,
                        "duplicate": read.duplicates,
                    },
                }));
            }
            Err(why) => {
                failures.push(format!("{}: {why}", source.program));
                let told = notify_platform_admins(
                    state,
                    &format!("Provider register refresh failed ({})", source.program),
                    &format!(
                        "Could not refresh the {} register from {}: {why}. The previous register data is unchanged.",
                        source.program, source.source_label
                    ),
                    ADMIN_LINK,
                )
                .await;
                if let Err(e) = told {
                    tracing::error!(source = %source.id, error = %e, "provider register: platform administrators could not be told of a failure");
                }
                results.push(json!({
                    "program": source.program, "source": source.source_label, "ok": false, "error": why,
                }));
            }
        }
    }

    let mut revalidated = false;
    let mut revalidate_error = Json::Null;
    if any_loaded {
        let run = async {
            let mut tx = as_service(state, 300).await?;
            sqlx::query("select public.auto_validate_provider_registrations()")
                .execute(&mut *tx)
                .await?;
            tx.commit().await
        };
        match run.await {
            Ok(()) => revalidated = true,
            Err(e) => {
                tracing::error!(error = %e, "provider register: declarations could not be re-validated");
                revalidate_error = json!("the declarations could not be re-validated against the register");
                failures.push("re-validation failed".into());
            }
        }
    }
    let any_failure = results.iter().any(|r| r["ok"] == json!(false));
    let partial = !failures.is_empty();
    Ok(Refreshed {
        answer: json!({
            "ran": sources.len(),
            "results": results,
            "revalidated": revalidated,
            "revalidate_error": revalidate_error,
            "status": if !any_loaded { "failed" } else if partial || any_failure { "partial" } else { "ran" },
        }),
        partial,
        failures,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    fn text(cells: &[&str]) -> Vec<Cell> {
        cells.iter().map(|c| Cell::Text(c.to_string())).collect()
    }

    #[test]
    fn only_the_words_listed_are_a_status_and_nothing_unknown_is_registered() {
        for (word, status) in [
            ("Registered", "registered"),
            (" ACTIVE ", "registered"),
            ("Approved Provider", "registered"),
            ("Suspended", "suspended"),
            ("Registration revoked", "revoked"),
            ("Cancelled", "revoked"),
            ("Deregistered", "revoked"),
            ("Banned", "revoked"),
            ("Expired", "expired"),
            ("Lapsed", "expired"),
            ("Withdrawn", "expired"),
            ("Inactive", "expired"),
            ("Not registered", "expired"),
            // punctuation is not a word: a footnote mark does not change the status
            ("Registered*", "registered"),
        ] {
            assert_eq!(status_of(word), Some(status), "{word}");
        }
        for unknown in [
            "",
            "   ",
            "Pending",
            "Under review",
            "registered (conditions)",
            "Provisional",
            "Yes",
            "1",
        ] {
            assert_eq!(status_of(unknown), None, "{unknown:?}");
        }
    }

    #[test]
    fn spreadsheet_serial_dates_are_read_in_both_systems() {
        // 45839 is 2025-07-01 in the 1900 system; 44377 the same day in the 1904 system
        assert_eq!(from_serial(45839.0, false), Some(day(2025, 7, 1)));
        assert_eq!(from_serial(45839.75, false), Some(day(2025, 7, 1)));
        assert_eq!(from_serial(44377.0, true), Some(day(2025, 7, 1)));
        assert_eq!(from_serial(45292.0, false), Some(day(2024, 1, 1)));
        // nothing a register means (1900), and the day that never was
        assert_eq!(from_serial(61.0, false), None);
        assert_eq!(from_serial(60.0, false), None);
        assert_eq!(from_serial(0.0, false), None);
        assert_eq!(from_serial(-5.0, false), None);
        assert_eq!(from_serial(f64::NAN, false), None);
        assert_eq!(from_serial(1.0e9, false), None);
    }

    #[test]
    fn the_common_ways_of_writing_a_date_are_read() {
        for (written, date) in [
            ("2026-07-01", day(2026, 7, 1)),
            ("2026-07-01T00:00:00Z", day(2026, 7, 1)),
            ("2026-07-01 00:00:00", day(2026, 7, 1)),
            ("2026/07/01", day(2026, 7, 1)),
            ("20260701", day(2026, 7, 1)),
            ("1/07/2026", day(2026, 7, 1)),
            ("01/07/2026", day(2026, 7, 1)),
            ("1/7/2026 12:00:00 AM", day(2026, 7, 1)),
            ("01-07-2026", day(2026, 7, 1)),
            ("1.7.2026", day(2026, 7, 1)),
            ("1/7/26", day(2026, 7, 1)),
            ("31/12/99", day(1999, 12, 31)),
            ("1 July 2026", day(2026, 7, 1)),
            ("1 Jul 2026", day(2026, 7, 1)),
            ("1 Sept 2026", day(2026, 9, 1)),
            ("1-Jul-2026", day(2026, 7, 1)),
            ("1-OCT-2026", day(2026, 10, 1)),
            ("01-Jul-26", day(2026, 7, 1)),
            ("46204", day(2026, 7, 1)),
            ("46204.0", day(2026, 7, 1)),
        ] {
            assert_eq!(date_from_text(written), Some(date), "{written}");
        }
        for unreadable in [
            "31/02/2026",
            "2026-13-01",
            "July 2026",
            "soon",
            "TBC",
            "n/a",
            "#N/A",
            "1/7",
            "7/1/2026/1",
            "1 Smarch 2026",
            "123",
            "1/1/0001",
        ] {
            assert_eq!(date_from_text(unreadable), None, "{unreadable}");
        }
    }

    #[test]
    fn a_status_column_is_required_and_rows_that_cannot_be_trusted_are_left_out() {
        let rows = vec![
            text(&[
                "Registration Number",
                "Legal Name",
                "ABN",
                "Registration Status",
                "State",
                "Registration End Date",
            ]),
            text(&[
                "4050000001",
                "Good Care",
                "11 111 111 111",
                "Registered",
                "NSW",
                "30/06/2027",
            ]),
            text(&["4050000002", "Blank Status", "", "", "VIC", ""]),
            text(&["4050000003", "Odd Status", "", "Pending review", "VIC", ""]),
            text(&["4050000004", "Bad End", "", "Registered", "QLD", "sometime"]),
            text(&["4050000005", "Lapsed Care", "", "Lapsed", "WA", ""]),
            text(&["40500-00001", "Repeat", "", "Registered", "SA", ""]),
            text(&["", "No Number", "", "Registered", "SA", ""]),
        ];
        let read = entries_of(&rows, false).unwrap();
        assert_eq!(
            read.entries
                .iter()
                .map(|e| (e.registration_number.as_str(), e.status))
                .collect::<Vec<_>>(),
            [("4050000001", "registered"), ("4050000005", "expired")]
        );
        assert_eq!(read.entries[0].effective_to, Some(day(2027, 6, 30)));
        assert_eq!(read.entries[0].abn.as_deref(), Some("11 111 111 111"));
        assert_eq!((read.unknown_status, read.unreadable_date, read.duplicates), (2, 1, 1));

        // without a status column the file is refused, whatever its rows say
        let no_status = vec![
            text(&["Registration Number", "Legal Name"]),
            text(&["4050000001", "Good Care"]),
        ];
        assert!(
            entries_of(&no_status, false)
                .unwrap_err()
                .contains("no registration-status column")
        );
        // a business number's status is not a registration's
        let abn_status = vec![
            text(&["Registration Number", "ABN Status"]),
            text(&["4050000001", "Active"]),
        ];
        assert!(entries_of(&abn_status, false).is_err());
    }

    #[test]
    fn a_number_with_a_row_that_cannot_be_read_is_never_loaded_as_registered() {
        let header = text(&["Registration Number", "Registration Status", "Registration End Date"]);
        let cases: [(&[[&str; 3]], &str); 6] = [
            // a status this does not read, after a registered row and before one
            (
                &[
                    ["4050012345", "Registered", ""],
                    ["4050012345", "Revoked (banning order)", ""],
                ],
                "expired",
            ),
            (
                &[
                    ["4050012345", "Revoked (banning order)", ""],
                    ["4050012345", "Registered", ""],
                ],
                "expired",
            ),
            // a date that cannot be read, either way round
            (
                &[["4050012345", "Registered", ""], ["4050012345", "Suspended", "TBC"]],
                "expired",
            ),
            (
                &[["4050012345", "Suspended", "TBC"], ["405-0012345", "Registered", ""]],
                "expired",
            ),
            // a row that can be read and says more still wins
            (
                &[["4050012345", "Revoked", ""], ["4050012345", "Pending", ""]],
                "revoked",
            ),
            (
                &[["4050012345", "Suspended", ""], ["4050012345", "Suspended", "TBC"]],
                "suspended",
            ),
        ];
        for (at, (lines, status)) in cases.iter().enumerate() {
            let mut rows = vec![header.clone()];
            rows.extend(lines.iter().map(|l| text(l)));
            // a number of its own, read in full, is not touched
            rows.push(text(&["4050099999", "Registered", ""]));
            let read = entries_of(&rows, false).unwrap();
            assert_eq!(
                read.entries.iter().map(|e| e.status).collect::<Vec<_>>(),
                [*status, "registered"],
                "case {at}"
            );
        }
    }

    #[test]
    fn the_header_may_follow_a_title_and_numbers_read_as_the_sheet_shows_them() {
        let rows = vec![
            text(&["Provider register as at 1 July 2026"]),
            vec![],
            text(&[
                "Provider ID",
                "Provider Name",
                "ABN",
                "Status",
                "Registration Start Date",
                "Expiry Date",
            ]),
            vec![
                Cell::Number(4050000001.0),
                Cell::Text("Good Care".into()),
                Cell::Number(11111111111.0),
                Cell::Text("Active".into()),
                Cell::Number(45474.0),
                Cell::Number(46203.0),
            ],
        ];
        let read = entries_of(&rows, false).unwrap();
        assert_eq!(
            read.entries,
            [Entry {
                registration_number: "4050000001".into(),
                legal_name: Some("Good Care".into()),
                abn: Some("11111111111".into()),
                status: "registered",
                state: None,
                effective_from: Some(day(2024, 7, 1)),
                effective_to: Some(day(2026, 6, 30)),
            }]
        );
    }

    #[test]
    fn nothing_of_the_file_is_repeated_in_why_it_was_refused() {
        let secret = "SECRET-HEADER-zq81";
        let rows = vec![text(&[secret, "x"]), text(&["1", "2"])];
        let why = entries_of(&rows, false).unwrap_err();
        assert!(!why.contains(secret) && !why.contains("SECRET"), "{why}");
        for bytes in [
            format!("<!DOCTYPE html><title>{secret}</title>").into_bytes(),
            format!("{secret}\n").into_bytes(),
            b"PK\x03\x04garbage".to_vec(),
            vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0],
            Vec::new(),
        ] {
            let why = read_file(&bytes).unwrap_err();
            assert!(!why.contains("SECRET"), "{why}");
        }
    }

    #[test]
    fn a_file_with_more_rows_than_a_register_has_is_refused_not_cut_off() {
        let mut csv = String::from("Registration Number,Status\n");
        for i in 0..MAX_ROWS + HEADER_SEARCH_ROWS + 2 {
            csv.push_str(&format!("{i},Registered\n"));
        }
        let why = read_file(csv.as_bytes()).unwrap_err();
        assert_eq!(why, format!("the file has more than {MAX_ROWS} rows"));
    }

    #[test]
    fn csv_is_read_with_quotes_line_breaks_and_either_encoding() {
        let csv = "\u{feff}Registration Number,Name,Status\r\n\"405,1\",\"Care \"\"A\"\"\nLtd\",Registered\r\n\r\n4052,Caf\u{e9},Registered";
        let rows = csv_rows(csv.as_bytes()).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1], text(&["405,1", "Care \"A\"\nLtd", "Registered"]));
        // Latin-1, as some exports are
        let latin = b"Registration Number,Name,Status\n4052,Caf\xe9,Registered\n";
        assert_eq!(csv_rows(latin).unwrap()[1][1], Cell::Text("Caf\u{e9}".into()));
    }

    #[test]
    fn a_number_listed_again_keeps_its_most_restrictive_status_and_earliest_end() {
        let rows = vec![
            text(&["Registration Number", "Registration Status", "Registration End Date"]),
            text(&["4050000001", "Registered", "30/06/2027"]),
            text(&["40500-00001", "Revoked", "31/12/2026"]),
            text(&["4050000001", "Registered", ""]),
            text(&["4050000002", "Suspended", ""]),
            text(&["4050000002", "Expired", "01/01/2026"]),
        ];
        let read = entries_of(&rows, false).unwrap();
        assert_eq!(
            read.entries
                .iter()
                .map(|e| (e.registration_number.as_str(), e.status, e.effective_to))
                .collect::<Vec<_>>(),
            [
                ("4050000001", "revoked", Some(day(2026, 12, 31))),
                ("4050000002", "suspended", Some(day(2026, 1, 1))),
            ]
        );
        assert_eq!(read.duplicates, 3);
    }

    /// A workbook whose first sheet refers, in every cell, to one shared string.
    fn shared_string_workbook(shared: &str, cells: usize) -> Vec<u8> {
        use std::io::Write;
        let mut sheet = String::from(
            r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
        );
        for r in 1..=cells {
            sheet.push_str(&format!(r#"<row r="{r}"><c r="A{r}" t="s"><v>0</v></c></row>"#));
        }
        sheet.push_str("</sheetData></worksheet>");
        let parts = [
            ("[Content_Types].xml", r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>"#.to_string()),
            ("_rels/.rels", r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#.to_string()),
            ("xl/workbook.xml", r#"<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Register" sheetId="1" r:id="rId1"/></sheets></workbook>"#.to_string()),
            ("xl/_rels/workbook.xml.rels", r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>"#.to_string()),
            ("xl/sharedStrings.xml", format!(r#"<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><t>{shared}</t></si></sst>"#)),
            ("xl/worksheets/sheet1.xml", sheet),
        ];
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, content) in parts {
            zip.start_file(name, options).unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn a_shared_string_is_not_copied_whole_into_every_cell_that_refers_to_it() {
        let long = "x".repeat(5 * MAX_CELL_CHARS);
        let book = shared_string_workbook(&long, 3);
        let (rows, _) = xlsx_rows(&book).unwrap();
        assert_eq!(rows.len(), 3);
        for row in &rows {
            match &row[0] {
                Cell::Text(t) => assert_eq!(t.len(), MAX_CELL_CHARS),
                other => panic!("{other:?}"),
            }
        }
        // and all the cells together may hold only so much text: the file is refused, not read on
        let why = xlsx_rows_within(&book, 2 * MAX_CELL_CHARS + 1).unwrap_err();
        assert!(why.contains("holds more than"), "{why}");
    }
}
