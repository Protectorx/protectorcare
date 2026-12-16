//! `fetch-ndis-price-guide`: an organisation's managers and administrators import the NDIS Support Catalogue
//! (as CSV; the screen turns an XLSX into CSV first) into the organisation's own price guide
//! (`ndis_price_guide`).
//!
//! Ported from `supabase/functions/fetch-ndis-price-guide`. Same request (`{ csv_data }`) and answers: with no
//! CSV ("Sync from NDIA" sends `{}`) the same 200 `{ error, fallback: true, download_url }` telling the user to
//! download the catalogue and upload it, since the NDIA publishes no API; nothing is fetched from anywhere. With a
//! CSV, `{ success, total_items, message }`, plus `inserted`, `updated`, `unchanged`, `skipped` and `skipped_rows`
//! (new, the screen shows `message`). Columns are found by their header names exactly as before; an item listed
//! twice takes its last row.
//!
//! Different from the edge function, on purpose:
//!
//! - Managers and administrators only (`is_tenant_staff`), never an auditor (403 `auditor_read_only`), checked
//!   before the request is read; and the import is written as the caller, so the schema's restrictive
//!   `staff_write_*` and `auditor_no_*` policies on the table apply. The edge function let any member of the
//!   organisation (a support worker, a Tier 1 auditor) overwrite the price guide with the service key.
//! - The CSV is read properly: a quoted field may hold commas, doubled quotes and line breaks. The edge function
//!   split the file into lines first, so one quoted line break broke every row after it. A quote never closed is
//!   refused (400). A file with a NUL character is not text and is refused (400).
//! - A price cell that is not a number (`N/A`, `-5`, `'-`, `12abc`) skips its row, counted in `skipped` and listed
//!   (first 50) in `skipped_rows`; it is never stored as 0. A blank price cell is 0, as before, and so is a bare
//!   `-` or `$ -` (how a spreadsheet's accounting format writes 0), which the edge function also read as 0.
//! - Rows whose first cell starts with `#` are left out, as the repository's own import template
//!   (`supabase/seed-templates/ndis_price_guide_template.csv`) says; the edge function imported its comment lines as
//!   items priced 0. The header row is never taken for one.
//! - Formula characters (`=`, `+`, `-`, `@`) at the start of a name, registration group or unit are removed, so a
//!   cell cannot become a spreadsheet formula when the guide is exported; an item number that starts with one
//!   skips its row. The edge function stored such cells with an apostrophe in front.
//! - A blank unit leaves an existing item's unit as it is (a new item is `Hour`, as before). The edge function
//!   wrote `Hour`, which changed `Each` or `Day` items and so reset their staged claim legs.
//! - A new item is effective from today (UTC) and its `source` is `csv_import`. The edge function left
//!   `effective_from` empty, and the bulk claim file (`loadCurrentPriceGuide`) and SIL claims only read items with
//!   `effective_from` on or before the day, so imported items had no price cap there. An existing item keeps its
//!   dates (one with none is given today, which, like a change of unit, makes the schema's claim-legs trigger reset
//!   that item's staged claim legs); one the import changes is marked `csv_import`, so it no longer reads as an
//!   untouched copy of the published catalogue (`papl_catalogue`).
//! - `total_items` is the number of items written (new or changed); the edge function counted the file's rows,
//!   duplicates included. Items already as the file has them are `unchanged` and are not rewritten, and a file
//!   that changes nothing says so (`message`: "The NDIS price guide is already up to date ...").
//! - One transaction: all of the file or none of it (the edge function wrote batches of 500 one by one, and a
//!   failure left part of a file in place). One import at a time per organisation (409 `import_in_progress`).
//! - The 5 MB limit is in bytes (it was in UTF-16 units), and the request may be at most twice that plus 64 KB
//!   (the CSV inside JSON, where a quote or line break takes two bytes); larger is 413 before it is read. A request
//!   that may be large takes one of its user's two shares of large requests (shared with participant reports; a
//!   third is 429 `too_many_uploads`) and waits for one of the upload places it shares with storage (503 `busy`),
//!   and must arrive within a minute (408). Both are given back once the file is read, before anything is written.
//! - The file is read one row at a time, keeping only the items it gives; a row may have at most 256 columns with
//!   anything in them (400). Of the request only `csv_data` is kept: every other field, and a `csv_data` that is a
//!   list or an object (400 as before), is skipped as it is read and never built in memory.
//! - A database failure is not described to the caller.
//!
//! Kept as it was: the unit is stored as the file gives it (the NDIA's own file says `H`, `E`, `D`, where the
//! guide's seeded copies say `Hour`, `Each`, `Day`); a blank registration group clears the item's group; an
//! existing item's prices are replaced in place, for every date (there is one row per item: no new version, no
//! `pending_review` step), and its `review_status` and `effective_to` are left as they are.

use super::participant_reports::UserShare;
use super::{FnError, Unread, receive};
use crate::{AppState, auth::Caller, db, error::ApiError, storage};
use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use serde::Deserialize;
use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::marker::PhantomData;
use std::time::Duration;
use uuid::Uuid;

/// The largest CSV accepted, in bytes. The NDIA's whole catalogue is about 3 MB.
pub(crate) const MAX_CSV_BYTES: usize = 5 * 1024 * 1024;
/// The largest request read: the CSV as a JSON string, where a quote or line break takes two bytes.
pub(crate) const MAX_REQUEST_BYTES: usize = 2 * MAX_CSV_BYTES + 64 * 1024;
/// Rows in the file, the header included.
const MAX_CSV_ROWS: usize = 50_000;
/// Columns with anything in them, in any row. The NDIA's catalogue has about 30.
const MAX_CSV_COLUMNS: usize = 256;
/// Items written per statement. Each statement runs under the caller's own time limit, and the schema's claim-legs
/// trigger does its work for every item added or given a new unit or date, so the batches are kept small.
const BATCH: usize = 200;
/// Rows listed in `skipped_rows`; all are counted in `skipped`.
const MAX_LISTED_SKIPS: usize = 50;
/// A request no larger than this (by its stated length) is read without taking a place among the uploads held in
/// memory: "Sync from NDIA" sends `{}`.
const SMALL_REQUEST_BYTES: usize = 64 * 1024;
/// How long the request may take to arrive.
const RECEIVE_LIMIT: Duration = Duration::from_secs(60);
const SOURCE: &str = "csv_import";
const DOWNLOAD_URL: &str = "https://www.ndis.gov.au/providers/pricing-arrangements";

// ---- reading the CSV -----------------------------------------------------------------------------------------------

/// One record of the file: the line it starts on (from 1) and its fields.
#[derive(Debug, PartialEq, Eq)]
struct Record {
    line: usize,
    fields: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum CsvError {
    TooManyRows,
    /// A record that starts on this line has something in a column past `MAX_CSV_COLUMNS`.
    TooManyColumns(usize),
    /// A quoted field that starts on this line is never closed.
    OpenQuote(usize),
}

/// CSV text read one record at a time (RFC 4180, leniently): fields are separated by commas and records by a line
/// break (`\n`, `\r\n` or `\r`); a field that starts with `"` (after any spaces) is quoted, and may then hold
/// commas, line breaks and `""` for a quote; text after its closing quote is kept. A quote anywhere else in an
/// unquoted field is an ordinary character.
/// Records with nothing but blanks are left out; more than `max_rows` others is an error. Fields past
/// `max_columns` are not kept: blank ones are dropped, and one with anything in it is an error. After an error
/// the reader gives nothing more.
struct Csv<'a> {
    chars: std::iter::Peekable<std::str::Chars<'a>>,
    line: usize,
    rows: usize,
    max_rows: usize,
    max_columns: usize,
    failed: bool,
}

impl<'a> Csv<'a> {
    fn new(text: &'a str, max_rows: usize, max_columns: usize) -> Self {
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        Self {
            chars: text.chars().peekable(),
            line: 1,
            rows: 0,
            max_rows,
            max_columns,
            failed: false,
        }
    }

    /// The next record with anything but blanks in it; `None` at the end of the text.
    fn next_record(&mut self) -> Result<Option<Record>, CsvError> {
        while self.chars.peek().is_some() {
            let line = self.line;
            let fields = self.record()?;
            if fields.iter().any(|f| !f.trim().is_empty()) {
                if self.rows == self.max_rows {
                    return Err(CsvError::TooManyRows);
                }
                self.rows += 1;
                return Ok(Some(Record { line, fields }));
            }
        }
        Ok(None)
    }

    /// The fields of the record that starts here, its line break (or the end of the text) included.
    fn record(&mut self) -> Result<Vec<String>, CsvError> {
        let (start, max_columns) = (self.line, self.max_columns);
        let mut fields: Vec<String> = Vec::new();
        let mut field = String::new();
        let mut quoted_from: Option<usize> = None;
        let mut at_field_start = true;
        let keep = |fields: &mut Vec<String>, field: &mut String| {
            if fields.len() < max_columns {
                fields.push(std::mem::take(field));
                Ok(())
            } else if field.trim().is_empty() {
                field.clear();
                Ok(())
            } else {
                Err(CsvError::TooManyColumns(start))
            }
        };
        while let Some(c) = self.chars.next() {
            if quoted_from.is_some() {
                match c {
                    '"' if self.chars.peek() == Some(&'"') => {
                        self.chars.next();
                        field.push('"');
                    }
                    '"' => quoted_from = None,
                    _ => {
                        if c == '\n' || (c == '\r' && self.chars.peek() != Some(&'\n')) {
                            self.line += 1;
                        }
                        field.push(c);
                    }
                }
                continue;
            }
            match c {
                // a quote after nothing but blanks opens a quoted field (the blanks are dropped)
                '"' if at_field_start => {
                    quoted_from = Some(self.line);
                    at_field_start = false;
                    field.clear();
                }
                ',' => {
                    keep(&mut fields, &mut field)?;
                    at_field_start = true;
                }
                '\r' | '\n' => {
                    if c == '\r' && self.chars.peek() == Some(&'\n') {
                        self.chars.next();
                    }
                    keep(&mut fields, &mut field)?;
                    self.line += 1;
                    return Ok(fields);
                }
                _ => {
                    field.push(c);
                    at_field_start = at_field_start && (c == ' ' || c == '\t');
                }
            }
        }
        if let Some(from) = quoted_from {
            return Err(CsvError::OpenQuote(from));
        }
        keep(&mut fields, &mut field)?;
        Ok(fields)
    }
}

impl Iterator for Csv<'_> {
    type Item = Result<Record, CsvError>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.failed {
            return None;
        }
        let next = self.next_record().transpose();
        self.failed = matches!(next, Some(Err(_)));
        next
    }
}

/// The whole of a CSV text's records.
#[cfg(test)]
fn parse_csv(text: &str, max_rows: usize) -> Result<Vec<Record>, CsvError> {
    Csv::new(text, max_rows, MAX_CSV_COLUMNS).collect()
}

/// A header as the edge function compared it: lower case, every other character `_`.
fn header_key(h: &str) -> String {
    h.trim()
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_lowercase() || c.is_ascii_digit() {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// Which column holds what, found by header exactly as the edge function found them.
#[derive(Debug, Default, PartialEq, Eq)]
struct Columns {
    item_number: Option<usize>,
    item_name: Option<usize>,
    reg_group: Option<usize>,
    unit: Option<usize>,
    national: Option<usize>,
    remote: Option<usize>,
    very_remote: Option<usize>,
}

impl Columns {
    fn find(headers: &[String]) -> Self {
        let first = |test: &dyn Fn(&str) -> bool| headers.iter().position(|h| test(h));
        let mut cols = Columns {
            item_number: first(&|h| {
                h.contains("support_item_number")
                    || (h.contains("item_number") && !h.contains("name"))
                    || h.contains("support_item_ref")
            }),
            item_name: first(&|h| {
                h.contains("support_item_name")
                    || h.contains("support_category_name")
                    || (h.contains("item_name") && !h.contains("number"))
            }),
            reg_group: first(&|h| {
                h.contains("registration_group_name")
                    || h.contains("reg_group")
                    || (h.contains("registration_group") && !h.contains("number"))
            }),
            unit: first(&|h| h == "unit" || h.contains("unit_of_measure")),
            national: first(&|h| {
                (h.contains("national") && (h.contains("price") || h.contains("limit")))
                    || h == "act"
                    || h == "nsw"
                    || h == "act_nsw"
                    || (h.contains("act_nsw") && !h.contains("remote"))
            }),
            remote: first(&|h| {
                (h.contains("remote") && !h.contains("very") && (h.contains("price") || h.contains("limit")))
                    || h == "remote"
            }),
            very_remote: first(&|h| {
                (h.contains("very_remote") && (h.contains("price") || h.contains("limit"))) || h == "very_remote"
            }),
        };
        // no national price column by name: the price-like columns, in order
        if cols.national.is_none() {
            let prices: Vec<usize> = headers
                .iter()
                .enumerate()
                .filter(|(_, h)| h.contains("price") || h.contains("limit") || *h == "act" || *h == "nsw")
                .map(|(i, _)| i)
                .collect();
            if let Some(&i) = prices.first() {
                cols.national = Some(i);
            }
            if let Some(&i) = prices.get(1) {
                cols.remote = Some(i);
            }
            if let Some(&i) = prices.get(2) {
                cols.very_remote = Some(i);
            }
        }
        // the number and the name must be different columns
        if cols.item_number.is_some() && cols.item_number == cols.item_name {
            cols.item_name = headers.iter().enumerate().position(|(i, h)| {
                Some(i) != cols.item_number
                    && (h.contains("name") || h.contains("description") || h.contains("category_name"))
            });
        }
        cols
    }

    fn to_json(&self) -> Value {
        let at = |c: Option<usize>| c.map_or(json!(-1), |i| json!(i));
        json!({
            "item_number": at(self.item_number),
            "item_name": at(self.item_name),
            "reg_group": at(self.reg_group),
            "unit": at(self.unit),
            "price_national": at(self.national),
            "price_remote": at(self.remote),
            "price_very_remote": at(self.very_remote),
        })
    }
}

const FORMULA_START: [char; 4] = ['=', '+', '-', '@'];

/// A text cell with any formula characters (and blanks) at its start removed.
fn inert(cell: &str) -> &str {
    cell.trim_start_matches(|c: char| FORMULA_START.contains(&c) || c.is_whitespace())
        .trim_end()
}

/// A price as written in the catalogue (`193.99`, `$1,234.50`): digits with an optional decimal point, once `$`,
/// commas and blanks are taken out. A cell with nothing else, or only `-` (a spreadsheet's accounting format writes
/// 0 as `$ -`), is 0. Anything else is not a price.
fn price(cell: &str) -> Option<String> {
    let cleaned: String = cell
        .chars()
        .filter(|c| *c != '$' && *c != ',' && !c.is_whitespace())
        .collect();
    if cleaned.is_empty() || cleaned == "-" {
        return Some("0".into());
    }
    let (whole, fraction) = cleaned.split_once('.').unwrap_or((&cleaned, ""));
    let digits = |s: &str| s.chars().all(|c| c.is_ascii_digit());
    let ok = cleaned.len() <= 20 && digits(whole) && digits(fraction) && !(whole.is_empty() && fraction.is_empty());
    ok.then_some(cleaned)
}

/// One item as the file gives it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Item {
    number: String,
    name: String,
    group: Option<String>,
    /// `None`: the file gives no unit for it.
    unit: Option<String>,
    national: String,
    remote: String,
    very_remote: String,
}

#[derive(Debug, PartialEq, Eq)]
struct Skip {
    line: usize,
    reason: &'static str,
    column: Option<&'static str>,
}

/// The items of the file's rows after its header (by item number, the last row of each) and the rows skipped.
/// A row whose first cell starts with `#` is a comment, and is left out.
type Found = (BTreeMap<String, Item>, Vec<Skip>);

fn items(records: impl Iterator<Item = Result<Record, CsvError>>, cols: &Columns) -> Result<Found, CsvError> {
    let mut found = BTreeMap::new();
    let mut skipped = Vec::new();
    let (Some(number_at), Some(name_at)) = (cols.item_number, cols.item_name) else {
        return Ok((found, skipped));
    };
    for record in records {
        let record = record?;
        if record.fields.first().is_some_and(|f| f.trim_start().starts_with('#')) {
            continue;
        }
        let cell = |at: Option<usize>| at.and_then(|i| record.fields.get(i)).map_or("", |s| s.trim());
        let number = cell(Some(number_at));
        let name = inert(cell(Some(name_at)));
        if number.is_empty() || name.is_empty() {
            continue;
        }
        if number.starts_with(FORMULA_START) {
            skipped.push(Skip {
                line: record.line,
                reason: "formula_in_item_number",
                column: None,
            });
            continue;
        }
        let mut prices = Vec::with_capacity(3);
        for (at, column) in [
            (cols.national, "price_national"),
            (cols.remote, "price_remote"),
            (cols.very_remote, "price_very_remote"),
        ] {
            match price(cell(at)) {
                Some(p) => prices.push(p),
                None => {
                    skipped.push(Skip {
                        line: record.line,
                        reason: "price_not_a_number",
                        column: Some(column),
                    });
                    break;
                }
            }
        }
        let [national, remote, very_remote]: [String; 3] = match prices.try_into() {
            Ok(p) => p,
            Err(_) => continue,
        };
        let text = |at: Option<usize>| Some(inert(cell(at))).filter(|s| !s.is_empty()).map(str::to_string);
        found.insert(
            number.to_string(),
            Item {
                number: number.to_string(),
                name: name.to_string(),
                group: text(cols.reg_group),
                unit: text(cols.unit),
                national,
                remote,
                very_remote,
            },
        );
    }
    Ok((found, skipped))
}

// ---- the function --------------------------------------------------------------------------------------------------

fn refuse(status: StatusCode, body: Value) -> FnError {
    FnError::with_body(status, body)
}

fn too_large() -> FnError {
    refuse(
        StatusCode::PAYLOAD_TOO_LARGE,
        json!({ "error": "csv_too_large", "max_bytes": MAX_CSV_BYTES }),
    )
}

fn internal(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "fetch-ndis-price-guide failed on a database error");
    FnError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error", None)
}

/// The request's `csv_data`, judged as the edge function's `if (!body.csv_data)` and its string check judged it.
/// A request may be 10 MB, and that much list or object built as JSON values would take hundreds of megabytes,
/// so nothing but the text is kept: a list or object is skipped as it is read, as is every other field.
#[derive(Debug, Default, PartialEq)]
enum CsvData<'a> {
    /// Missing, or falsy in JavaScript (`null`, `false`, `0`, `""`); also a request that is not a JSON object.
    #[default]
    Absent,
    /// The file, borrowed from the request where it can be.
    Text(Cow<'a, str>),
    /// Anything else: `true`, another number, a list, an object.
    Invalid,
}

impl<'de: 'a, 'a> Deserialize<'de> for CsvData<'a> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(CsvDataVisitor(PhantomData))
    }
}

struct CsvDataVisitor<'a>(PhantomData<&'a ()>);

impl<'de: 'a, 'a> Visitor<'de> for CsvDataVisitor<'a> {
    type Value = CsvData<'a>;

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("any JSON value")
    }
    fn visit_borrowed_str<E: de::Error>(self, v: &'de str) -> Result<CsvData<'a>, E> {
        Ok(if v.is_empty() {
            CsvData::Absent
        } else {
            CsvData::Text(Cow::Borrowed(v))
        })
    }
    fn visit_str<E: de::Error>(self, v: &str) -> Result<CsvData<'a>, E> {
        Ok(if v.is_empty() {
            CsvData::Absent
        } else {
            CsvData::Text(Cow::Owned(v.to_owned()))
        })
    }
    fn visit_string<E: de::Error>(self, v: String) -> Result<CsvData<'a>, E> {
        Ok(if v.is_empty() {
            CsvData::Absent
        } else {
            CsvData::Text(Cow::Owned(v))
        })
    }
    fn visit_bool<E: de::Error>(self, v: bool) -> Result<CsvData<'a>, E> {
        Ok(if v { CsvData::Invalid } else { CsvData::Absent })
    }
    fn visit_i64<E: de::Error>(self, v: i64) -> Result<CsvData<'a>, E> {
        Ok(if v == 0 { CsvData::Absent } else { CsvData::Invalid })
    }
    fn visit_u64<E: de::Error>(self, v: u64) -> Result<CsvData<'a>, E> {
        Ok(if v == 0 { CsvData::Absent } else { CsvData::Invalid })
    }
    fn visit_f64<E: de::Error>(self, v: f64) -> Result<CsvData<'a>, E> {
        // -0 too, as in JavaScript
        Ok(if v == 0.0 { CsvData::Absent } else { CsvData::Invalid })
    }
    fn visit_unit<E: de::Error>(self) -> Result<CsvData<'a>, E> {
        Ok(CsvData::Absent)
    }
    fn visit_none<E: de::Error>(self) -> Result<CsvData<'a>, E> {
        Ok(CsvData::Absent)
    }
    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<CsvData<'a>, D::Error> {
        CsvData::deserialize(deserializer)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<CsvData<'a>, A::Error> {
        while items.next_element::<IgnoredAny>()?.is_some() {}
        Ok(CsvData::Invalid)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<CsvData<'a>, A::Error> {
        while entries.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        Ok(CsvData::Invalid)
    }
}

/// Whether a key of the request is `csv_data`, however it is written (with a character as a JSON escape, too).
struct IsCsvData(bool);

impl<'de> Deserialize<'de> for IsCsvData {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct KeyVisitor;
        impl Visitor<'_> for KeyVisitor {
            type Value = IsCsvData;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a key")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<IsCsvData, E> {
                Ok(IsCsvData(v == "csv_data"))
            }
        }
        deserializer.deserialize_str(KeyVisitor)
    }
}

/// The request's `csv_data`: every other field is skipped as it is read, never built. A field written twice is
/// read as JSON.parse reads it, the last one counting. A request that is not a JSON object is an error here.
struct Envelope<'a>(CsvData<'a>);

impl<'de: 'a, 'a> Deserialize<'de> for Envelope<'a> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct EnvelopeVisitor<'a>(PhantomData<&'a ()>);
        impl<'de: 'a, 'a> Visitor<'de> for EnvelopeVisitor<'a> {
            type Value = Envelope<'a>;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Envelope<'a>, A::Error> {
                let mut csv = CsvData::Absent;
                while let Some(IsCsvData(wanted)) = entries.next_key()? {
                    if wanted {
                        csv = entries.next_value()?;
                    } else {
                        entries.next_value::<IgnoredAny>()?;
                    }
                }
                Ok(Envelope(csv))
            }
        }
        deserializer.deserialize_map(EnvelopeVisitor(PhantomData))
    }
}

/// What the request's `csv_data` is. As before, a request that is not JSON, or not an object, has none.
fn csv_data(body: &[u8]) -> CsvData<'_> {
    serde_json::from_slice::<Envelope>(body).map_or(CsvData::Absent, |Envelope(csv)| csv)
}

/// What a CSV refusal says.
fn unreadable(e: CsvError) -> FnError {
    match e {
        CsvError::TooManyRows => refuse(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "error": "csv_too_many_rows", "max_rows": MAX_CSV_ROWS }),
        ),
        CsvError::TooManyColumns(line) => refuse(
            StatusCode::BAD_REQUEST,
            json!({ "error": format!("The CSV has more than {MAX_CSV_COLUMNS} columns (on line {line}).") }),
        ),
        CsvError::OpenQuote(line) => refuse(
            StatusCode::BAD_REQUEST,
            json!({ "error": format!("The CSV has a quoted field that is never closed (it starts on line {line}).") }),
        ),
    }
}

/// The items a CSV gives, read one row at a time; or why it is refused.
fn read_csv(csv: &str) -> Result<Found, FnError> {
    let mut rows = Csv::new(csv, MAX_CSV_ROWS, MAX_CSV_COLUMNS);
    let header = rows.next_record().map_err(unreadable)?;
    let first = rows.next_record().map_err(unreadable)?;
    let (Some(header), Some(first)) = (header, first) else {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            json!({ "error": "CSV file appears empty or invalid" }),
        ));
    };
    let headers: Vec<String> = header.fields.iter().map(|h| header_key(h)).collect();
    let cols = Columns::find(&headers);
    if cols.item_number.is_none() || cols.item_name.is_none() {
        // the file's own headers, cut short: the caller sent them
        let shown: Vec<String> = headers
            .iter()
            .take(100)
            .map(|h| h.chars().take(100).collect())
            .collect();
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            json!({
                "error": format!("Could not identify required columns (Support Item Number, Support Item Name) in \
                                  the CSV. Found headers: {}", shown.join(", ")),
                "headers_found": shown,
                "mapped": cols.to_json(),
            }),
        ));
    }
    items(std::iter::once(Ok(first)).chain(rows), &cols).map_err(unreadable)
}

/// What the request asks for: the catalogue's download address (no CSV), or a file's items.
enum Asked {
    Fallback,
    File(Found),
}

/// Read the request and the file in it. A request that may be large holds one of its user's shares and an upload
/// place while it is in memory, and gives both back here, once only the items are kept.
async fn read_request(state: &AppState, user: Uuid, headers: &HeaderMap, body: Body) -> Result<Asked, FnError> {
    let announced = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok());
    if announced.is_some_and(|n| n > MAX_REQUEST_BYTES) {
        return Err(too_large());
    }
    let _held = if announced.is_some_and(|n| n <= SMALL_REQUEST_BYTES) {
        None
    } else {
        let Some(share) = UserShare::take(state, user) else {
            return Err(FnError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "too_many_uploads",
                Some("You have too many uploads in progress, try again shortly."),
            ));
        };
        let Some(place) = storage::upload_place(state).await else {
            return Err(FnError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "busy",
                Some("Too many uploads in progress, try again shortly."),
            ));
        };
        Some((share, place))
    };
    let body = match receive(body, MAX_REQUEST_BYTES, RECEIVE_LIMIT).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => return Err(too_large()),
        Err(Unread::TooSlow) => {
            return Err(FnError::new(
                StatusCode::REQUEST_TIMEOUT,
                "too_slow",
                Some("The file took too long to arrive."),
            ));
        }
    };
    let csv = match csv_data(&body) {
        CsvData::Absent => return Ok(Asked::Fallback),
        CsvData::Invalid => return Err(refuse(StatusCode::BAD_REQUEST, json!({ "error": "Invalid csv_data" }))),
        CsvData::Text(csv) => csv,
    };
    if csv.len() > MAX_CSV_BYTES {
        return Err(too_large());
    }
    if csv.contains('\0') {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            json!({ "error": "The file is not a CSV text file." }),
        ));
    }
    read_csv(&csv).map(Asked::File)
}

/// `POST /functions/v1/fetch-ndis-price-guide`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    headers: HeaderMap,
    body: Body,
) -> Result<Json<Value>, FnError> {
    let unauthorized = || refuse(StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" }));
    let caller = caller.map_err(|_| unauthorized())?;
    let Some(who) = caller.signed_in else {
        return Err(unauthorized());
    };
    // Who is asking, before anything is read; nothing is kept open while the request arrives.
    let tenant = {
        let mut tx = db::begin(&state.pool, &caller).await.map_err(|e| match e {
            ApiError::Database(e) => internal(e),
            _ => unauthorized(),
        })?;
        let (tenant, auditor, staff): (Option<Uuid>, bool, bool) = sqlx::query_as(
            "select public.get_user_tenant_id(auth.uid()), public.current_user_is_auditor(), \
                    public.is_tenant_staff(auth.uid())",
        )
        .fetch_one(&mut *tx)
        .await
        .map_err(internal)?;
        tx.rollback().await.map_err(internal)?;
        let Some(tenant) = tenant else {
            return Err(refuse(StatusCode::BAD_REQUEST, json!({ "error": "No tenant found" })));
        };
        if auditor {
            return Err(refuse(
                StatusCode::FORBIDDEN,
                json!({ "error": "auditor_read_only",
                        "message": "Tier 1 auditor access is read-only — this action cannot be performed." }),
            ));
        }
        if !staff {
            return Err(FnError::new(
                StatusCode::FORBIDDEN,
                "forbidden",
                Some("Only managers and administrators can import the NDIS price guide."),
            ));
        }
        tenant
    };

    let (found, skipped) = match read_request(&state, who.user_id, &headers, body).await? {
        // No CSV: the NDIA publishes no API, so the user is told where to download the catalogue.
        Asked::Fallback => {
            return Ok(Json(json!({
                "error": "The NDIA does not provide a public API. Please download the NDIS Support Catalogue CSV \
                          from ndis.gov.au/providers/pricing-arrangements and use the 'Upload CSV' button to import \
                          it.",
                "fallback": true,
                "download_url": DOWNLOAD_URL,
            })));
        }
        Asked::File(file) => file,
    };
    let skipped_rows: Vec<Value> = skipped
        .iter()
        .take(MAX_LISTED_SKIPS)
        .map(|s| {
            let mut row = json!({ "row": s.line, "reason": s.reason });
            if let Some(column) = s.column {
                row["column"] = json!(column);
            }
            row
        })
        .collect();
    if found.is_empty() {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            json!({ "error": "No valid rows found in the CSV", "skipped": skipped.len(), "skipped_rows": skipped_rows }),
        ));
    }

    // ---- written, as the caller, all or nothing ----
    let mut tx = db::begin(&state.pool, &caller).await.map_err(|e| match e {
        ApiError::Database(e) => internal(e),
        _ => unauthorized(),
    })?;
    let (ours,): (bool,) =
        sqlx::query_as("select pg_try_advisory_xact_lock(hashtextextended('ndis-price-import:' || $1::text, 0))")
            .bind(tenant)
            .fetch_one(&mut *tx)
            .await
            .map_err(internal)?;
    if !ours {
        return Err(FnError::new(
            StatusCode::CONFLICT,
            "import_in_progress",
            Some("A price guide import for this organisation is already under way."),
        ));
    }
    let items: Vec<&Item> = found.values().collect();
    let (mut inserted, mut updated) = (0usize, 0usize);
    for batch in items.chunks(BATCH) {
        let column = |f: fn(&Item) -> Option<String>| batch.iter().map(|i| f(i)).collect::<Vec<Option<String>>>();
        let written: Vec<(bool,)> = sqlx::query_as(UPSERT)
            .bind(tenant)
            .bind(column(|i| Some(i.number.clone())))
            .bind(column(|i| Some(i.name.clone())))
            .bind(column(|i| i.group.clone()))
            .bind(column(|i| i.unit.clone()))
            .bind(column(|i| Some(i.national.clone())))
            .bind(column(|i| Some(i.remote.clone())))
            .bind(column(|i| Some(i.very_remote.clone())))
            .bind(SOURCE)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| match e.as_database_error().and_then(|d| d.code()).as_deref() {
                Some("42501") => FnError::new(
                    StatusCode::FORBIDDEN,
                    "forbidden",
                    Some("Your access does not allow changing the NDIS price guide."),
                ),
                _ => internal(e),
            })?;
        let new = written.iter().filter(|(new,)| *new).count();
        inserted += new;
        updated += written.len() - new;
    }
    tx.commit().await.map_err(internal)?;

    let total = inserted + updated;
    let unchanged = items.len() - total;
    let mut message = if total == 0 {
        format!("The NDIS price guide is already up to date: all {unchanged} items match the file")
    } else {
        let mut m = format!("Successfully imported {total} NDIS price guide items ({inserted} new, {updated} updated)");
        if unchanged > 0 {
            m.push_str(&format!("; {unchanged} already up to date"));
        }
        m
    };
    if !skipped.is_empty() {
        message.push_str(&format!(
            "; {} rows skipped (a price that is not a number, or an item number starting with =, +, - or @)",
            skipped.len()
        ));
    }
    Ok(Json(json!({
        "success": true,
        "total_items": total,
        "message": message,
        "inserted": inserted,
        "updated": updated,
        "unchanged": unchanged,
        "skipped": skipped.len(),
        "skipped_rows": skipped_rows,
    })))
}

/// One batch of items, new or changed. `$5` (unit) is null where the file gives none: a new item is then `Hour`
/// and an existing one keeps its unit. An item already as the file has it is not rewritten. Answers, for each
/// row written, whether it is new.
const UPSERT: &str = "\
with listed as (
  select * from unnest($2::text[], $3::text[], $4::text[], $5::text[],
                       $6::text[]::numeric[], $7::text[]::numeric[], $8::text[]::numeric[])
           as l (item, name, grp, unit, national, remote, very_remote)
)
insert into public.ndis_price_guide as g
  (tenant_id, support_item_number, support_item_name, registration_group, unit,
   price_national, price_remote, price_very_remote, effective_from, source)
select $1, l.item, l.name, l.grp, coalesce(l.unit, 'Hour'), l.national, l.remote, l.very_remote,
       (now() at time zone 'UTC')::date, $9
  from listed l
on conflict (tenant_id, support_item_number) do update set
  support_item_name = excluded.support_item_name,
  registration_group = excluded.registration_group,
  unit = coalesce((select l.unit from listed l where l.item = excluded.support_item_number), g.unit),
  price_national = excluded.price_national,
  price_remote = excluded.price_remote,
  price_very_remote = excluded.price_very_remote,
  effective_from = coalesce(g.effective_from, excluded.effective_from),
  source = excluded.source
where g.effective_from is null
   or (g.support_item_name, g.registration_group, g.unit, g.price_national, g.price_remote, g.price_very_remote)
      is distinct from
      (excluded.support_item_name, excluded.registration_group,
       coalesce((select l.unit from listed l where l.item = excluded.support_item_number), g.unit),
       excluded.price_national, excluded.price_remote, excluded.price_very_remote)
returning (xmax = 0)";

#[cfg(test)]
mod tests {
    use super::*;

    /// `key` with its first character written as a JSON unicode escape (backslash, `u`, four hex digits): the same key.
    fn escaped(key: &str) -> String {
        let mut chars = key.chars();
        let first = chars.next().unwrap();
        format!("{}u{:04x}{}", char::from(92u8), u32::from(first), chars.as_str())
    }

    fn rows(text: &str) -> Vec<(usize, Vec<&str>)> {
        // (leaked for brevity in tests)
        let records = parse_csv(text, 100).unwrap();
        records
            .into_iter()
            .map(|r| {
                (
                    r.line,
                    r.fields.into_iter().map(|f| &*Box::leak(f.into_boxed_str())).collect(),
                )
            })
            .collect()
    }

    #[test]
    fn quoted_fields_hold_commas_quotes_and_line_breaks() {
        assert_eq!(
            rows("a,b,c\r\n1,\"x, y\",\"say \"\"hi\"\"\"\n2,\"two\nlines\",z\n"),
            vec![
                (1, vec!["a", "b", "c"]),
                (2, vec!["1", "x, y", "say \"hi\""]),
                (3, vec!["2", "two\nlines", "z"]),
            ]
        );
        // a line break inside quotes does not end the record; the next record's line is counted on
        assert_eq!(
            rows("h\n\"a\r\nb\"\nc"),
            vec![(1, vec!["h"]), (2, vec!["a\r\nb"]), (4, vec!["c"])]
        );
        // a quote inside an unquoted field is just a character; text after a closing quote is kept
        assert_eq!(rows("5\" screen,\"ab\"c"), vec![(1, vec!["5\" screen", "abc"])]);
        // spaces before an opening quote are dropped
        assert_eq!(rows("a,  \"b, c\" "), vec![(1, vec!["a", "b, c "])]);
        // a lone CR ends a record too, blank records are left out, and a BOM is not part of the first header
        assert_eq!(
            rows("\u{feff}h1,h2\r\r\n , \n1,2"),
            vec![(1, vec!["h1", "h2"]), (4, vec!["1", "2"])]
        );
        assert_eq!(rows("a,"), vec![(1, vec!["a", ""])]);
        assert_eq!(rows(""), Vec::<(usize, Vec<&str>)>::new());
    }

    #[test]
    fn an_open_quote_and_too_many_rows_are_refused() {
        assert_eq!(parse_csv("a\nb,\"open\nmore", 10), Err(CsvError::OpenQuote(2)));
        assert_eq!(parse_csv("1\n2\n3", 2), Err(CsvError::TooManyRows));
        assert_eq!(parse_csv("1\n\n2\n", 2).unwrap().len(), 2);
        // after an error the reader gives nothing more
        let mut rows = Csv::new("a\n\"open", 10, 10);
        assert!(matches!(rows.next(), Some(Ok(_))));
        assert_eq!(rows.next(), Some(Err(CsvError::OpenQuote(2))));
        assert_eq!(rows.next(), None);
    }

    #[test]
    fn columns_past_the_limit_are_dropped_when_blank_and_refused_otherwise() {
        let mut rows = Csv::new("a,b,c\n1,2,,, ,\"\",\n", 10, 3);
        assert_eq!(
            rows.next(),
            Some(Ok(Record {
                line: 1,
                fields: vec!["a".into(), "b".into(), "c".into()]
            }))
        );
        // a row of empty cells far past the limit keeps only the first three
        assert_eq!(
            rows.next(),
            Some(Ok(Record {
                line: 2,
                fields: vec!["1".into(), "2".into(), "".into()]
            }))
        );
        assert_eq!(rows.next(), None);
        assert_eq!(
            Csv::new("h\na,b,c,d", 10, 3).collect::<Result<Vec<_>, _>>(),
            Err(CsvError::TooManyColumns(2))
        );
        // a line of nothing but commas never holds more than the limit in memory, and is a blank record
        let commas = ",".repeat(100_000);
        assert_eq!(parse_csv(&format!("h\n{commas}\nx"), 10).unwrap().len(), 2);
    }

    #[test]
    fn prices_are_numbers_or_the_row_is_skipped() {
        for (cell, want) in [
            ("193.99", Some("193.99")),
            ("$1,234.50", Some("1234.50")),
            (" 12 ", Some("12")),
            ("12.", Some("12.")),
            (".5", Some(".5")),
            ("", Some("0")),
            ("   ", Some("0")),
            ("N/A", None),
            ("-5", None),
            ("'-", None),
            ("12abc", None),
            ("$", Some("0")),
            // how a spreadsheet's accounting format writes 0
            ("-", Some("0")),
            (" $ -   ", Some("0")),
            ("--", None),
            ("1.2.3", None),
            ("1e3", None),
            ("+5", None),
            ("123456789012345678901", None),
        ] {
            assert_eq!(price(cell).as_deref(), want, "{cell:?}");
        }
    }

    #[test]
    fn formula_characters_are_taken_off_the_front_of_text() {
        assert_eq!(inert("=HYPERLINK(\"x\")"), "HYPERLINK(\"x\")");
        assert_eq!(inert("@SUM(A1)"), "SUM(A1)");
        assert_eq!(inert(" =-+@ cmd "), "cmd");
        assert_eq!(inert("Self-Care"), "Self-Care");
        assert_eq!(inert("-"), "");
    }

    fn keys(hs: &[&str]) -> Vec<String> {
        hs.iter().map(|h| header_key(h)).collect()
    }

    #[test]
    fn columns_are_found_by_header_as_before() {
        // the NDIA catalogue's own headers
        let ndia = keys(&[
            "Support Item Number",
            "Support Item Name",
            "Registration Group Number",
            "Registration Group Name",
            "Support Category Number",
            "Support Category Name",
            "Unit",
            "Quote",
            "Start date",
            "End Date",
            "ACT",
            "NSW",
            "NT",
            "Remote",
            "Very Remote",
        ]);
        assert_eq!(
            Columns::find(&ndia),
            Columns {
                item_number: Some(0),
                item_name: Some(1),
                reg_group: Some(3),
                unit: Some(6),
                national: Some(10),
                remote: Some(13),
                very_remote: Some(14),
            }
        );
        // the generic price columns, in order, when none is named national
        let generic = keys(&["Item Number", "Item Name", "Price A", "Price Limit B", "price c"]);
        assert_eq!(
            Columns::find(&generic),
            Columns {
                item_number: Some(0),
                item_name: Some(1),
                national: Some(2),
                remote: Some(3),
                very_remote: Some(4),
                ..Columns::default()
            }
        );
        assert_eq!(Columns::find(&keys(&["Name", "Price"])).item_number, None);
        assert_eq!(
            Columns::find(&keys(&["Name", "Price"])).to_json()["item_number"],
            json!(-1)
        );
    }

    fn found(csv: &str) -> (Vec<Item>, Vec<Skip>) {
        let records = parse_csv(csv, 100).unwrap();
        let headers: Vec<String> = records[0].fields.iter().map(|h| header_key(h)).collect();
        let (items, skips) = items(records.into_iter().skip(1).map(Ok), &Columns::find(&headers)).unwrap();
        (items.into_values().collect(), skips)
    }

    #[test]
    fn rows_starting_with_a_hash_are_comments_as_the_template_says() {
        let (items, skips) = found(
            "Support Item Number,Support Item Name,National Price\n\
             #   Optional: Registration Group Name, Unit, Price National (or ACT/NSW),\n\
             \x20 # indented, Still a comment,1\n\
             01_001,A #1 item,5\n",
        );
        assert_eq!(skips, vec![]);
        assert_eq!(
            items
                .iter()
                .map(|i| (i.number.as_str(), i.name.as_str()))
                .collect::<Vec<_>>(),
            vec![("01_001", "A #1 item")]
        );
        // the header is never taken for a comment
        let (items, _) = found("#,Support Item Number,Support Item Name\n1,01_002,B\n");
        assert_eq!(items.len(), 1);
    }

    #[test]
    fn rows_become_items_the_last_row_of_an_item_winning() {
        let (items, skips) = found(
            "Support Item Number,Support Item Name,Registration Group Name,Unit,National Price,Remote Price,Very Remote Price\n\
             01_002,Old name,G1,H,1,2,3\n\
             01_001,\"=Assistance, self-care\",,,\"$1,000.00\",,7\n\
             01_002,New name,@G2,E,4,5,6\n\
             ,No number,,,1,1,1\n\
             01_009,,,,1,1,1\n\
             01_003,Bad price,,,N/A,1,1\n\
             =01_004,Formula number,,,1,1,1\n\
             01_005,Bad remote,,,1,-5,1\n",
        );
        assert_eq!(
            items,
            vec![
                Item {
                    number: "01_001".into(),
                    name: "Assistance, self-care".into(),
                    group: None,
                    unit: None,
                    national: "1000.00".into(),
                    remote: "0".into(),
                    very_remote: "7".into(),
                },
                Item {
                    number: "01_002".into(),
                    name: "New name".into(),
                    group: Some("G2".into()),
                    unit: Some("E".into()),
                    national: "4".into(),
                    remote: "5".into(),
                    very_remote: "6".into(),
                },
            ]
        );
        assert_eq!(
            skips,
            vec![
                Skip {
                    line: 7,
                    reason: "price_not_a_number",
                    column: Some("price_national")
                },
                Skip {
                    line: 8,
                    reason: "formula_in_item_number",
                    column: None
                },
                Skip {
                    line: 9,
                    reason: "price_not_a_number",
                    column: Some("price_remote")
                },
            ]
        );
    }

    #[test]
    fn a_price_column_the_file_lacks_is_zero_as_before() {
        let (items, skips) = found("Support Item Number,Support Item Name,National Price\n01_001,A,5\n");
        assert_eq!(skips, vec![]);
        assert_eq!((items[0].remote.as_str(), items[0].very_remote.as_str()), ("0", "0"));
    }

    #[test]
    fn csv_data_is_judged_as_javascript_judged_it() {
        // falsy in JavaScript, missing, or no JSON object at all: no file
        for body in [
            r#"{}"#,
            r#"{"csv_data":null}"#,
            r#"{"csv_data":false}"#,
            r#"{"csv_data":0}"#,
            r#"{"csv_data":-0}"#,
            r#"{"csv_data":0.0}"#,
            r#"{"csv_data":-0.0}"#,
            r#"{"csv_data":""}"#,
            r#"{"other":{"csv_data":"x"}}"#,
            r#"{"csv_data":"x","csv_data":null}"#,
            r#"null"#,
            r#"[]"#,
            r#"["x"]"#,
            r#""csv_data""#,
            r#"{"csv_data":"x"} trailing"#,
            r#"{"csv_data":"x","other":[1,}"#,
            r#"not json"#,
            "",
        ] {
            assert_eq!(csv_data(body.as_bytes()), CsvData::Absent, "{body}");
        }
        for body in [
            r#"{"csv_data":true}"#,
            r#"{"csv_data":1}"#,
            r#"{"csv_data":-1}"#,
            r#"{"csv_data":0.5}"#,
            r#"{"csv_data":[]}"#,
            r#"{"csv_data":["a,b\n1,2"]}"#,
            r#"{"csv_data":{}}"#,
            r#"{"csv_data":{"csv_data":"a,b"}}"#,
        ] {
            assert_eq!(csv_data(body.as_bytes()), CsvData::Invalid, "{body}");
        }
        // the text, borrowed from the request when it has no escapes; the last csv_data counts; other fields,
        // whatever they hold, are skipped
        let plain = br#"{"before":[1,{"a":[null,true]}],"csv_data":"","csv_data":"a,b","after":"x"}"#;
        assert!(matches!(csv_data(plain), CsvData::Text(Cow::Borrowed("a,b"))));
        assert_eq!(
            csv_data(br#"{"csv_data":"a,b\n1,\"2\""}"#),
            CsvData::Text(Cow::Owned("a,b\n1,\"2\"".into()))
        );
        // a key with a character written as an escape is the same key
        let body = format!(r#"{{"x":1,"{}":"a,b"}}"#, escaped("csv_data"));
        assert!(
            body.contains("u0063sv_data") && !body.contains("\"csv_data\""),
            "{body}"
        );
        assert_eq!(csv_data(body.as_bytes()), CsvData::Text(Cow::Owned("a,b".into())));
    }
}
