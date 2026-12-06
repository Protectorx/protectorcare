//! The upload scanner: every stored file in a bucket whose scan mode is not `off` is checked for malware, and
//! the verdict is written to `upload_scans`. The schema's read gate (`upload_read_allowed`, the buckets'
//! policies, and the check a link makes when it is used) acts on that verdict; this module only produces it.
//!
//! The scanner is ClamAV behind the small HTTP wrapper in `/clamav` (`POST /scan`, the file in a form field named
//! `file`, answer `{"Status":"OK"}` or `{"Status":"FOUND","Description":...}`). It is the operator's own, in
//! region: no file is ever sent to a third party.
//!
//! What it guarantees:
//! - **Only an explicit clean answer is "clean".** Anything else (an answer not understood, a refusal, a
//!   time-out, bytes that are not what the file's extension says) leaves the file held back.
//! - **A scanner that is down is not a verdict.** The file stays `pending` and is tried again on a later pass;
//!   a pass that meets several such failures in a row stops, so an outage costs a few calls, not one per file.
//! - **A verdict is for the bytes that were scanned.** It is recorded only if the file still has the version
//!   that was read (checked under a lock on the file's row), and only over a `pending` entry, so a verdict
//!   arriving late cannot clear a file that has since been replaced, nor overwrite one set meanwhile.
//! - **One scanner at a time**, however many instances of the service run.

use crate::AppState;
use crate::s3::{Store, StoreError};
use crate::storage::MAX_FILE_BYTES;
use axum::body::Bytes;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};

/// Files looked at in one pass.
pub const BATCH: i64 = 20;
/// Failures in a row that are no verdict (scanner or store unreachable) before a pass gives up.
pub const FAILURES_BEFORE_PAUSE: usize = 3;
/// How long the scanner may take over one file.
const SCAN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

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
    /// Files left `pending` for a later pass.
    pub left: usize,
    /// Why the pass ended early, if it did.
    pub stopped: Option<&'static str>,
}

#[derive(Debug, PartialEq, Eq)]
enum Verdict {
    Clean,
    Infected(String),
    /// Not clean, and trying again would not change it.
    Failed(String),
}

#[derive(Debug, PartialEq, Eq)]
enum Scanned {
    Verdict(Verdict),
    /// No verdict this time: the reason, for the log.
    NotNow(String),
}

/// The kinds of file the scanner can tell apart by their first bytes.
fn detected_type(bytes: &[u8]) -> &'static str {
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

/// What the scanner's answer means. Only `200` with exactly `"Status":"OK"` is clean.
fn read_answer(status: u16, body: &[u8]) -> Scanned {
    let answer: Option<Value> = serde_json::from_slice(body).ok();
    let field = |name: &str| {
        answer
            .as_ref()
            .and_then(|a| a.get(name))
            .and_then(Value::as_str)
            .unwrap_or("")
    };
    match (status, field("Status")) {
        (200, "OK") => Scanned::Verdict(Verdict::Clean),
        (200, "FOUND") => {
            let what = short(field("Description"));
            Scanned::Verdict(Verdict::Infected(if what.is_empty() {
                "signature match".into()
            } else {
                what
            }))
        }
        // the scanner will not take this file, now or later (too large for it, or not a file it can read)
        (400 | 413, _) => Scanned::Verdict(Verdict::Failed(format!("scanner refused the file ({status})"))),
        (200, _) => Scanned::Verdict(Verdict::Failed("scanner gave an answer that was not understood".into())),
        _ => Scanned::NotNow(format!("scanner answered {status}")),
    }
}

/// Ask the scanner about `bytes`.
async fn ask_scanner(state: &AppState, bytes: &Bytes) -> Scanned {
    let Some(base) = state.config.av_clamav_url.as_deref() else {
        return Scanned::NotNow("no scanner configured".into());
    };
    // the form by hand: one field named "file"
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
        .outbound
        .post(format!("{base}/scan"))
        .timeout(SCAN_TIMEOUT)
        .header("content-type", format!("multipart/form-data; boundary={boundary}"))
        .body(body);
    if let Some(token) = state.config.av_clamav_token.as_deref() {
        request = request.bearer_auth(token);
    }
    let response = match request.send().await {
        Ok(response) => response,
        Err(e) => return Scanned::NotNow(format!("scanner not reached: {}", e.without_url())),
    };
    let status = response.status().as_u16();
    match response.bytes().await {
        Ok(answer) if answer.len() <= 64 * 1024 => read_answer(status, &answer),
        Ok(_) => Scanned::Verdict(Verdict::Failed("scanner gave an answer that was not understood".into())),
        Err(e) => Scanned::NotNow(format!("scanner's answer was cut off: {}", e.without_url())),
    }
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
    declared: Option<String>,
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
            verdict: Verdict::Failed(why.into()),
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
    let Some(key) = key else {
        return Ok(Finding::failed("download_failed"));
    };
    let stored = match store.get(&key).await {
        Ok(stored) => stored,
        Err(StoreError::Missing) => return Ok(Finding::failed("download_failed")),
        Err(StoreError::Failed(why)) => return Err(format!("store: {why}")),
    };
    if stored.content_length().is_some_and(|n| n > MAX_FILE_BYTES as u64) {
        return Ok(Finding::failed("too_large"));
    }
    let bytes = stored
        .bytes()
        .await
        .map_err(|e| format!("store: {}", e.without_url()))?;
    if bytes.len() > MAX_FILE_BYTES {
        return Ok(Finding::failed("too_large"));
    }
    let detected = detected_type(&bytes);
    let sha256 = hex::encode(Sha256::digest(&bytes));
    let size = bytes.len() as i64;
    let finding = |verdict| Finding {
        verdict,
        detected: Some(detected),
        sha256: Some(sha256.clone()),
        size: Some(size),
    };
    // The bytes must be what the name's extension says they are: a file called .pdf that is something else is
    // not passed to anyone, whatever the scanner would say about it.
    if let Some(declared) = file.declared.as_deref().filter(|d| !d.is_empty())
        && promised_type(declared) != Some(detected)
    {
        return Ok(finding(Verdict::Failed(format!(
            "type_mismatch declared={} detected={detected}",
            short(declared)
        ))));
    }
    match ask_scanner(state, &bytes).await {
        Scanned::Verdict(verdict) => Ok(finding(verdict)),
        Scanned::NotNow(why) => Err(why),
    }
}

/// Write a verdict, if the file is still the one that was scanned and still waiting for one. Returns whether it
/// was written.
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
    let written = sqlx::query(
        "insert into public.upload_scans as s \
           (bucket, path, declared_type, scan_status, scan_engine, scan_detail, detected_type, sha256, size_bytes, scanned_at) \
         values ($1, $2, $3, $4::public.attachment_scan_status, 'clamav', $5, $6, $7, $8, now()) \
         on conflict (bucket, path) do update set \
           scan_status = excluded.scan_status, scan_engine = excluded.scan_engine, scan_detail = excluded.scan_detail, \
           detected_type = excluded.detected_type, sha256 = excluded.sha256, size_bytes = excluded.size_bytes, \
           scanned_at = excluded.scanned_at \
         where s.scan_status = 'pending'",
    )
    .bind(&file.bucket)
    .bind(&file.name)
    .bind(file.declared.as_deref())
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

/// One pass: the newest files still waiting for a verdict, one after another.
pub async fn scan_pending(state: &AppState) -> Result<Pass, sqlx::Error> {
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

    let mut tx = as_service(state).await?;
    let waiting: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
        "select o.bucket_id, o.name, o.version, s.declared_type \
           from storage.objects o \
           join public.upload_scan_policy p on p.bucket = o.bucket_id and p.mode <> 'off' \
           left join public.upload_scans s on s.bucket = o.bucket_id and s.path = o.name \
          where s.bucket is null or s.scan_status = 'pending' \
          order by o.created_at desc \
          limit $1",
    )
    .bind(BATCH)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let mut failures_in_a_row = 0;
    for (bucket, name, version, declared) in waiting {
        if state.is_stopping() {
            pass.stopped = Some("shutting_down");
            break;
        }
        // an entry the schema's trigger did not make (a file stored before scanning was switched on) has no
        // declared type yet: it is read from the name, as the trigger would have
        let declared = declared.or_else(|| extension(&name));
        let file = Candidate {
            bucket,
            name,
            version,
            declared,
        };
        match examine(state, &store, &file).await {
            Ok(finding) => {
                failures_in_a_row = 0;
                if !record(state, &file, &finding).await? {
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
                            path = file.name,
                            what,
                            "upload scan: infected file held back"
                        );
                    }
                    Verdict::Failed(why) => {
                        pass.failed += 1;
                        tracing::warn!(
                            bucket = file.bucket,
                            path = file.name,
                            why,
                            "upload scan: file could not be cleared"
                        );
                    }
                }
            }
            Err(why) => {
                pass.left += 1;
                failures_in_a_row += 1;
                tracing::warn!(
                    bucket = file.bucket,
                    path = file.name,
                    why,
                    "upload scan: no verdict this time"
                );
                if failures_in_a_row >= FAILURES_BEFORE_PAUSE {
                    pass.stopped = Some("scanner_or_store_unavailable");
                    break;
                }
            }
        }
    }
    turn.commit().await?;
    Ok(pass)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_explicit_ok_is_clean() {
        assert_eq!(
            read_answer(200, br#"{"Status":"OK"}"#),
            Scanned::Verdict(Verdict::Clean)
        );
        assert_eq!(
            read_answer(200, br#"{"Status":"FOUND","Description":"Eicar-Test-Signature"}"#),
            Scanned::Verdict(Verdict::Infected("Eicar-Test-Signature".into()))
        );
        assert_eq!(
            read_answer(200, br#"{"Status":"FOUND"}"#),
            Scanned::Verdict(Verdict::Infected("signature match".into()))
        );
        // nothing that merely looks like "ok" is clean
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
            assert!(
                matches!(read_answer(200, body), Scanned::Verdict(Verdict::Failed(_))),
                "{}",
                String::from_utf8_lossy(body)
            );
        }
        // an OK body under any other status is not a verdict at all
        for status in [201, 204, 301, 401, 403, 404, 429, 500, 502, 503] {
            assert!(
                matches!(read_answer(status, br#"{"Status":"OK"}"#), Scanned::NotNow(_)),
                "{status}"
            );
        }
        // a file the scanner will never take is settled as not cleared
        for status in [400, 413] {
            assert!(
                matches!(
                    read_answer(status, br#"{"Status":"OK"}"#),
                    Scanned::Verdict(Verdict::Failed(_))
                ),
                "{status}"
            );
        }
        // a description is kept short and on one line
        let long = format!(r#"{{"Status":"FOUND","Description":"{}\nx"}}"#, "a".repeat(500));
        let Scanned::Verdict(Verdict::Infected(what)) = read_answer(200, long.as_bytes()) else {
            panic!("infected");
        };
        assert!(what.len() == 200 && !what.contains('\n'));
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
