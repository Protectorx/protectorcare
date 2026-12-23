//! The upload scanner: every stored file in a bucket whose scan mode is not `off` is checked for malware, and
//! the verdict is written to `upload_scans`. The schema's read gate (`upload_read_allowed`, the buckets'
//! policies, and the check a link makes when it is used) acts on that verdict; this module only produces it.
//!
//! The scanner is ClamAV behind the small HTTP wrapper in `/clamav` (`POST /scan`, the file in a form field named
//! `file`, answer `{"Status":"OK"}` or `{"Status":"FOUND","Description":...}`). It is the operator's own, in
//! region: no file is ever sent to a third party.
//!
//! What it guarantees:
//! - **Only an explicit clean answer is "clean"**: status 200 and `"Status":"OK"`. Nothing else is.
//! - **Every file is put to the scanner**, whatever its name. A file whose bytes are not what its extension says
//!   is not cleared even when the scanner finds nothing in it; if the scanner does find something, that is
//!   what is recorded.
//! - **No answer is not a verdict.** A scanner or store that is down, an answer not understood, a time-out:
//!   the file stays `pending` and is tried again later, each time after a longer wait, so one file the scanner
//!   cannot get through does not stand in front of the others. A pass that meets several such failures in a
//!   row stops (an outage costs a few calls, not one per file). A file is given up on (`error`) only after
//!   several attempts *and* only if other files were getting verdicts in the meantime, which is what tells a
//!   bad file from a scanner that is down.
//! - **A verdict is for the bytes that were scanned.** It is recorded only if the file still has the version
//!   that was read (checked under a lock on the file's row). A verdict arriving late does not overwrite one set
//!   meanwhile, except that "infected" always stands.
//! - **One scanner at a time**, however many instances of the service run.

use crate::AppState;
use crate::s3::{Store, StoreError};
use crate::storage::MAX_FILE_BYTES;
use axum::body::Bytes;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// Files looked at in one pass.
pub const BATCH: usize = 20;
/// Failures in a row that are no verdict before a pass gives up.
pub const FAILURES_BEFORE_PAUSE: usize = 3;
/// Attempts without a verdict after which a file is given up on, if the scanner was answering for others.
pub const ATTEMPTS_BEFORE_GIVING_UP: u32 = 5;
/// How long the scanner may take over one file, and the store to hand one over.
const SCAN_TIMEOUT: Duration = Duration::from_secs(60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(120);
/// The wait after a first failed attempt; doubled after each further one, up to the longest.
const FIRST_WAIT: Duration = Duration::from_secs(60);
const LONGEST_WAIT: Duration = Duration::from_secs(30 * 60);
/// Files with no entry at all (stored before their bucket was scanned) are looked for on the first pass and then
/// every this many passes.
const BACKFILL_EVERY: u64 = 40;

pub fn configured(state: &AppState) -> bool {
    state.config.av_clamav_url.is_some() && Store::of(state).is_some()
}

/// What one pass did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Pass {
    pub clean: usize,
    pub infected: usize,
    /// Files given the verdict `error`: they stay held back and are not tried again by themselves.
    pub failed: usize,
    /// Files tried and left `pending` for a later pass.
    pub left: usize,
    /// Why the pass ended early, if it did.
    pub stopped: Option<&'static str>,
}

/// What this instance remembers between passes about files that got no verdict. Kept in memory: after a restart
/// every waiting file is simply tried afresh.
#[derive(Default)]
pub(crate) struct Memory {
    tried: HashMap<String, Tried>,
    /// When a verdict was last recorded for any file: proof the scanner was working then.
    last_verdict: Option<Instant>,
    passes: u64,
}

struct Tried {
    attempts: u32,
    first: Instant,
    not_before: Instant,
}

#[derive(Debug, PartialEq, Eq)]
enum Verdict {
    Clean,
    Infected(String),
    /// Not clean, and trying again would not change it.
    Failed(String),
}

/// The kinds of file the scanner can tell apart by their first bytes.
pub(crate) fn detected_type(bytes: &[u8]) -> &'static str {
    let starts = |signature: &[u8], at: usize| {
        bytes.len() >= at + signature.len() && &bytes[at..at + signature.len()] == signature
    };
    if starts(b"%PDF", 0) {
        "pdf"
    } else if starts(&[0xff, 0xd8, 0xff], 0) {
        "jpeg"
    } else if starts(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a], 0) {
        "png"
    } else if starts(b"GIF8", 0) {
        "gif"
    } else if starts(b"RIFF", 0) && starts(b"WEBP", 8) {
        "webp"
    } else if starts(&[b'P', b'K', 3, 4], 0) || starts(&[b'P', b'K', 5, 6], 0) {
        "zip"
    } else if starts(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0) {
        "msoffice"
    } else {
        "unknown"
    }
}

/// The kind of file an extension promises. `None` for an extension the upload forms do not take.
fn promised_type(extension: &str) -> Option<&'static str> {
    Some(match extension.to_ascii_lowercase().as_str() {
        "pdf" => "pdf",
        "jpg" | "jpeg" => "jpeg",
        "png" => "png",
        "webp" => "webp",
        "gif" => "gif",
        // a .docx is a zip container; an old .doc is an OLE file
        "docx" => "zip",
        "doc" => "msoffice",
        _ => return None,
    })
}

/// A name's extension, as the schema's own trigger reads it: the letters and digits after the last dot.
fn extension(name: &str) -> Option<String> {
    let (_, last) = name.rsplit_once('.')?;
    (!last.is_empty() && last.bytes().all(|b| b.is_ascii_alphanumeric())).then(|| last.to_ascii_lowercase())
}

fn short(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(200).collect()
}

/// What the scanner's answer means: clean, infected, or (`Err`) no verdict, with the reason.
fn read_answer(status: u16, body: &[u8]) -> Result<Verdict, String> {
    let answer: Option<Value> = serde_json::from_slice(body).ok();
    let field = |name: &str| {
        answer
            .as_ref()
            .and_then(|a| a.get(name))
            .and_then(Value::as_str)
            .unwrap_or("")
    };
    match (status, field("Status")) {
        (200, "OK") => Ok(Verdict::Clean),
        (200, "FOUND") => {
            let what = short(field("Description"));
            Ok(Verdict::Infected(if what.is_empty() {
                "signature match".into()
            } else {
                what
            }))
        }
        (200, _) => Err("scanner gave an answer that was not understood".into()),
        _ => Err(format!("scanner answered {status}")),
    }
}

/// Ask the scanner about `bytes`.
async fn ask_scanner(state: &AppState, bytes: &Bytes) -> Result<Verdict, String> {
    let Some(base) = state.config.av_clamav_url.as_deref() else {
        return Err("no scanner configured".into());
    };
    // The form by hand: one field named "file". The boundary is random for each request, so nothing in a file
    // can pass itself off as the end of the field.
    let boundary = format!("----pc-scan-{}", uuid::Uuid::new_v4().simple());
    let mut body = Vec::with_capacity(bytes.len() + 256);
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"upload.bin\"\r\n\
             Content-Type: application/octet-stream\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let mut request = state
        .scanner
        .post(format!("{base}/scan"))
        .timeout(SCAN_TIMEOUT)
        .header("content-type", format!("multipart/form-data; boundary={boundary}"))
        .body(body);
    if let Some(token) = state.config.av_clamav_token.as_deref() {
        request = request.bearer_auth(token);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("scanner not reached: {}", e.without_url()))?;
    let status = response.status().as_u16();
    if response.content_length().is_some_and(|n| n > 64 * 1024) {
        return Err("scanner gave an answer that was not understood".into());
    }
    let answer = response
        .bytes()
        .await
        .map_err(|e| format!("scanner's answer was cut off: {}", e.without_url()))?;
    read_answer(status, &answer)
}

async fn as_service(state: &AppState) -> Result<Transaction<'_, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '10s', true), \
                set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

struct Candidate {
    bucket: String,
    name: String,
    version: Option<String>,
}

impl Candidate {
    /// What the instance's memory knows this file by: its bytes, not its name.
    fn remembered_as(&self) -> String {
        format!("{}/{}", self.bucket, self.version.as_deref().unwrap_or(""))
    }
}

struct Finding {
    verdict: Verdict,
    detected: Option<&'static str>,
    sha256: Option<String>,
    size: Option<i64>,
}

impl Finding {
    fn failed(why: &str) -> Self {
        Self {
            verdict: Verdict::Failed(short(why)),
            detected: None,
            sha256: None,
            size: None,
        }
    }
}

/// Fetch, check and scan one file. `Err` is "no verdict this time".
async fn examine(state: &AppState, store: &Store<'_>, file: &Candidate) -> Result<Finding, String> {
    let key = file
        .version
        .as_deref()
        .and_then(|v| uuid::Uuid::parse_str(v).ok())
        .map(|v| format!("{}/{v}", file.bucket));
    // Bytes that are not (or not yet) in the store are no verdict either: they may still be on their way.
    let Some(key) = key else {
        return Err("download_failed".into());
    };
    let fetch = async {
        let stored = match store.get(&key).await {
            Ok(stored) => stored,
            Err(StoreError::Missing) => return Err("download_failed".to_string()),
            Err(StoreError::Failed(why)) => return Err(format!("store: {why}")),
        };
        if stored.content_length().is_some_and(|n| n > MAX_FILE_BYTES as u64) {
            return Ok(None);
        }
        let bytes = stored
            .bytes()
            .await
            .map_err(|e| format!("store: {}", e.without_url()))?;
        Ok((bytes.len() <= MAX_FILE_BYTES).then_some(bytes))
    };
    let bytes = match tokio::time::timeout(FETCH_TIMEOUT, fetch).await {
        Ok(fetched) => fetched?,
        Err(_) => return Err("store: took too long".into()),
    };
    // larger than anything this service stores: nothing that will change
    let Some(bytes) = bytes else {
        return Ok(Finding::failed("too_large"));
    };
    let detected = detected_type(&bytes);
    let sha256 = hex::encode(Sha256::digest(&bytes));
    let size = bytes.len() as i64;
    let verdict = match ask_scanner(state, &bytes).await? {
        // The scanner found nothing. The bytes must still be what the name's extension says they are: a file
        // called .pdf that is something else is not passed to anyone.
        Verdict::Clean => match extension(&file.name) {
            Some(declared) if promised_type(&declared) != Some(detected) => {
                Verdict::Failed(format!("type_mismatch declared={declared} detected={detected}"))
            }
            _ => Verdict::Clean,
        },
        other => other,
    };
    Ok(Finding {
        verdict,
        detected: Some(detected),
        sha256: Some(sha256),
        size: Some(size),
    })
}

/// Write a verdict, if the file is still the one that was scanned. Returns whether it was written.
async fn record(state: &AppState, file: &Candidate, finding: &Finding) -> Result<bool, sqlx::Error> {
    let mut tx = as_service(state).await?;
    // The file's row is held as it is until the verdict is in: a replacement of the file waits, and then puts
    // the entry back to pending after this.
    let now: Option<(Option<String>,)> = sqlx::query_as(
        "select version from storage.objects where bucket_id = $1 and name = $2 collate \"C\" for share",
    )
    .bind(&file.bucket)
    .bind(&file.name)
    .fetch_optional(&mut *tx)
    .await?;
    if now.map(|(version,)| version) != Some(file.version.clone()) {
        return Ok(false);
    }
    let (status, detail) = match &finding.verdict {
        Verdict::Clean => ("clean", None),
        Verdict::Infected(what) => ("infected", Some(what.as_str())),
        Verdict::Failed(why) => ("error", Some(why.as_str())),
    };
    // Only over an entry still waiting: a verdict someone set meanwhile stands. Except that "infected" is
    // written over anything: these are the very bytes, and the scanner found something in them.
    let written = sqlx::query(
        "insert into public.upload_scans as s \
           (bucket, path, declared_type, scan_status, scan_engine, scan_detail, detected_type, sha256, size_bytes, scanned_at) \
         values ($1, $2, $3, $4::public.attachment_scan_status, 'clamav', $5, $6, $7, $8, now()) \
         on conflict (bucket, path) do update set \
           scan_status = excluded.scan_status, scan_engine = excluded.scan_engine, scan_detail = excluded.scan_detail, \
           detected_type = excluded.detected_type, sha256 = excluded.sha256, size_bytes = excluded.size_bytes, \
           scanned_at = excluded.scanned_at \
         where s.scan_status = 'pending' or excluded.scan_status = 'infected'",
    )
    .bind(&file.bucket)
    .bind(&file.name)
    .bind(extension(&file.name))
    .bind(status)
    .bind(detail)
    .bind(finding.detected)
    .bind(finding.sha256.as_deref())
    .bind(finding.size)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(written.rows_affected() == 1)
}

/// Give every file stored without a scan entry (before its bucket was scanned) an entry to wait in.
async fn enter_unlisted(state: &AppState, under: &str) -> Result<u64, sqlx::Error> {
    let mut tx = as_service(state).await?;
    let entered = sqlx::query(
        "insert into public.upload_scans (bucket, path, declared_type, scan_status, created_at) \
         select o.bucket_id, o.name, lower(substring(o.name from '\\.([A-Za-z0-9]+)$')), 'pending', now() \
           from storage.objects o \
           join public.upload_scan_policy p on p.bucket = o.bucket_id and p.mode <> 'off' \
          where starts_with(o.name collate \"C\", $1) \
            and not exists (select 1 from public.upload_scans s where s.bucket = o.bucket_id and s.path = o.name) \
          limit 500 \
         on conflict (bucket, path) do nothing",
    )
    .bind(under)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(entered.rows_affected())
}

/// One pass: the newest files waiting for a verdict, one after another.
pub async fn scan_pending(state: &AppState) -> Result<Pass, sqlx::Error> {
    scan_pending_under(state, "").await
}

/// As `scan_pending`, for files whose names start with `under` only. Tests use it to stay among their own
/// files in a database they share.
pub async fn scan_pending_under(state: &AppState, under: &str) -> Result<Pass, sqlx::Error> {
    let mut pass = Pass::default();
    let Some(store) = Store::of(state) else {
        pass.stopped = Some("not_configured");
        return Ok(pass);
    };
    if state.config.av_clamav_url.is_none() {
        pass.stopped = Some("not_configured");
        return Ok(pass);
    }
    // One scanner at a time across every instance: this transaction holds nothing but the turn.
    let mut turn = state.pool.begin().await?;
    let (mine,): (bool,) = sqlx::query_as("select pg_try_advisory_xact_lock(hashtextextended('upload-scanner', 0))")
        .fetch_one(&mut *turn)
        .await?;
    if !mine {
        pass.stopped = Some("another_scanner_is_running");
        return Ok(pass);
    }

    let backfill = {
        let mut memory = state.scan_memory.lock().unwrap_or_else(|e| e.into_inner());
        memory.passes += 1;
        (memory.passes - 1).is_multiple_of(BACKFILL_EVERY)
    };
    if backfill {
        let entered = enter_unlisted(state, under).await?;
        if entered > 0 {
            tracing::info!(entered, "upload scan: files stored without a scan entry were entered");
        }
    }

    // Driven from the entries that are waiting (there is an index on the status), newest first.
    let mut tx = as_service(state).await?;
    let waiting: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "select o.bucket_id, o.name, o.version \
           from public.upload_scans s \
           join public.upload_scan_policy p on p.bucket = s.bucket and p.mode <> 'off' \
           join storage.objects o on o.bucket_id = s.bucket and o.name = s.path collate \"C\" \
          where s.scan_status = 'pending' and starts_with(s.path, $1) \
          order by s.created_at desc \
          limit 500",
    )
    .bind(under)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    // Files tried lately without a verdict wait their time out; the rest of the queue goes ahead of them.
    let due: Vec<Candidate> = {
        let memory = state.scan_memory.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        waiting
            .into_iter()
            .map(|(bucket, name, version)| Candidate { bucket, name, version })
            .filter(|file| {
                memory
                    .tried
                    .get(&file.remembered_as())
                    .is_none_or(|tried| tried.not_before <= now)
            })
            .take(BATCH)
            .collect()
    };

    let mut failures_in_a_row = 0;
    for file in due {
        if state.is_stopping() {
            pass.stopped = Some("shutting_down");
            break;
        }
        let finding = match examine(state, &store, &file).await {
            Ok(finding) => {
                failures_in_a_row = 0;
                finding
            }
            Err(why) => {
                // No verdict. Remember the attempt; give the file up only if it has had its attempts and the
                // scanner has been answering for other files since the first of them.
                let given_up = {
                    let mut memory = state.scan_memory.lock().unwrap_or_else(|e| e.into_inner());
                    let now = Instant::now();
                    let last_verdict = memory.last_verdict;
                    let tried = memory.tried.entry(file.remembered_as()).or_insert(Tried {
                        attempts: 0,
                        first: now,
                        not_before: now,
                    });
                    tried.attempts += 1;
                    let wait = FIRST_WAIT
                        .saturating_mul(1 << (tried.attempts - 1).min(10))
                        .min(LONGEST_WAIT);
                    tried.not_before = now + wait;
                    tried.attempts >= ATTEMPTS_BEFORE_GIVING_UP && last_verdict.is_some_and(|at| at > tried.first)
                };
                tracing::warn!(
                    bucket = file.bucket,
                    version = file.version,
                    why,
                    given_up,
                    "upload scan: no verdict this time"
                );
                if !given_up {
                    pass.left += 1;
                    failures_in_a_row += 1;
                    if failures_in_a_row >= FAILURES_BEFORE_PAUSE {
                        pass.stopped = Some("scanner_or_store_unavailable");
                        break;
                    }
                    continue;
                }
                Finding::failed(&format!("no verdict after {ATTEMPTS_BEFORE_GIVING_UP} attempts: {why}"))
            }
        };
        // One file's record failing (a busy database) is that file left for later, not the end of the pass.
        let written = match record(state, &file, &finding).await {
            Ok(written) => written,
            Err(e) => {
                tracing::error!(bucket = file.bucket, version = file.version, error = %e, "upload scan: verdict not recorded");
                pass.left += 1;
                continue;
            }
        };
        {
            let mut memory = state.scan_memory.lock().unwrap_or_else(|e| e.into_inner());
            memory.tried.remove(&file.remembered_as());
            // (a finding with a checksum is one the scanner answered for: giving a file up, or finding it too
            // large, says nothing about whether the scanner is working)
            if written && finding.sha256.is_some() {
                memory.last_verdict = Some(Instant::now());
            }
            // never more than a bounded amount remembered
            if memory.tried.len() > 10_000 {
                memory.tried.clear();
            }
        }
        if !written {
            // replaced, removed or given a verdict meanwhile
            pass.left += 1;
            continue;
        }
        match finding.verdict {
            Verdict::Clean => pass.clean += 1,
            Verdict::Infected(what) => {
                pass.infected += 1;
                tracing::warn!(
                    bucket = file.bucket,
                    version = file.version,
                    what,
                    "upload scan: infected file held back"
                );
            }
            Verdict::Failed(why) => {
                pass.failed += 1;
                tracing::warn!(
                    bucket = file.bucket,
                    version = file.version,
                    why,
                    "upload scan: file could not be cleared"
                );
            }
        }
    }
    turn.commit().await?;
    Ok(pass)
}

/// As if every wait after a failed attempt had run out. For tests, which cannot wait half an hour.
pub fn waits_are_over(state: &AppState) {
    let mut memory = state.scan_memory.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    for tried in memory.tried.values_mut() {
        tried.not_before = now;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_explicit_ok_is_clean() {
        assert_eq!(read_answer(200, br#"{"Status":"OK"}"#), Ok(Verdict::Clean));
        assert_eq!(
            read_answer(200, br#"{"Status":"FOUND","Description":"Eicar-Test-Signature"}"#),
            Ok(Verdict::Infected("Eicar-Test-Signature".into()))
        );
        assert_eq!(
            read_answer(200, br#"{"Status":"FOUND"}"#),
            Ok(Verdict::Infected("signature match".into()))
        );
        // nothing that merely looks like "ok" is a verdict at all
        for body in [
            &br#"{"Status":"NOT OK"}"#[..],
            br#"{"Status":"ok"}"#,
            br#"{"Status":"OKAY"}"#,
            br#"{"status":"OK"}"#,
            br#"{"Status":"ERROR","Description":"clamd unavailable"}"#,
            br#"{"Status":true}"#,
            br#""OK""#,
            b"OK",
            b"clean",
            b"",
            b"<html>ok</html>",
        ] {
            assert!(read_answer(200, body).is_err(), "{}", String::from_utf8_lossy(body));
        }
        // nor is an OK, or a FOUND, under any status but 200
        for status in [201, 204, 301, 400, 401, 403, 404, 413, 429, 500, 502, 503] {
            assert!(read_answer(status, br#"{"Status":"OK"}"#).is_err(), "{status}");
            assert!(read_answer(status, br#"{"Status":"FOUND"}"#).is_err(), "{status}");
        }
        // a description is kept short and on one line
        let long = format!(
            r#"{{"Status":"FOUND","Description":"line one\nline two\u0000{}"}}"#,
            "a".repeat(500)
        );
        let Ok(Verdict::Infected(what)) = read_answer(200, long.as_bytes()) else {
            panic!("infected");
        };
        assert!(what.len() == 200 && what.starts_with("line oneline two") && !what.contains(char::is_control));
    }

    #[test]
    fn a_file_is_what_its_first_bytes_say() {
        assert_eq!(detected_type(b"%PDF-1.7 ..."), "pdf");
        assert_eq!(detected_type(&[0xff, 0xd8, 0xff, 0xe0]), "jpeg");
        assert_eq!(
            detected_type(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0]),
            "png"
        );
        assert_eq!(detected_type(b"GIF89a"), "gif");
        assert_eq!(detected_type(b"RIFF\0\0\0\0WEBPVP8 "), "webp");
        assert_eq!(detected_type(b"RIFF\0\0\0\0WAVEfmt "), "unknown");
        assert_eq!(detected_type(&[b'P', b'K', 3, 4, 20]), "zip");
        assert_eq!(
            detected_type(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
            "msoffice"
        );
        for other in [&b""[..], b"%PD", b"<html>", b"MZ\x90\0", b" %PDF"] {
            assert_eq!(detected_type(other), "unknown", "{other:?}");
        }
    }

    #[test]
    fn an_extension_promises_one_kind_of_file() {
        assert_eq!(promised_type("PDF"), Some("pdf"));
        assert_eq!(promised_type("jpg"), Some("jpeg"));
        assert_eq!(promised_type("docx"), Some("zip"));
        assert_eq!(promised_type("doc"), Some("msoffice"));
        for other in ["exe", "html", "svg", "", "pdf.exe"] {
            assert_eq!(promised_type(other), None, "{other}");
        }
        assert_eq!(extension("t/a/Report.PDF").as_deref(), Some("pdf"));
        assert_eq!(extension("t/a.tar.gz").as_deref(), Some("gz"));
        for none in ["t/a", "t/a.", "t/a.p df", "t/a.é"] {
            assert_eq!(extension(none), None, "{none}");
        }
    }
}
