//! The daily regulatory rate watch (the `check_rate_updates_daily` job), ported from
//! `supabase/functions/check-rate-updates`. It has no HTTP address: the job runner calls it.
//!
//! Three sources, each logged once globally (`rate_update_check_log`, no organisation) and once for every active
//! subscription of an active organisation (`rate_update_subscriptions`, whose `last_checked_at` and
//! `last_known_version` it keeps):
//! - `ndis_papl`: the NDIS support catalogue page is read for its file links, and **the newest financial year's
//!   file is chosen, the same one whatever order the page lists them in** (the edge function took the first
//!   matching link, so a page that reordered its links, or listed an older year first, flipped the fingerprint
//!   and notified everyone again). The page watched is the support catalogue's own, the page
//!   `scripts/load-ndis-price-guide.mjs` cites: the edge function's `pricing-arrangements/pricing-updates` page
//!   now redirects to the pricing arrangements page, whose files are PDF and Word pricing schedules, and whose
//!   links no longer carry a file name at all, so its pattern found nothing there.
//! - `schads_award` (25 June to 8 July) and `hcp_subsidy` (1 to 14 July): reminders in the weeks the yearly rates
//!   change, **named for the financial year that starts on that 1 July, in June and in July alike**, so each
//!   window is one notice a year (the edge function named the year then ending in June and the new one in July:
//!   two notices a year, the first naming the wrong year). The day is Australia's (Sydney's), not UTC's.
//!
//! A new version is told to the administrators (`company_admin`) of each subscribed organisation **as a
//! notification**, in the same transaction that records it as known, so it is neither lost nor repeated. The
//! edge function only raised a `rate_update_available` system event, whose sole reader is the AI billing agent
//! (not on this stack); no event is raised now: nothing in the schema reads one, and its insert trigger queues a
//! call to that agent carrying the service key.
//!
//! **A broken watch is not silent**: when the page cannot be read, or no catalogue link is found on it, the
//! platform's administrators are told (at most once a day) and the job's run is recorded as failed.

use crate::AppState;
use crate::webhooks::{self, Outbound};
use chrono::{Datelike, NaiveDate};
use serde_json::{Value, json};
use std::cmp::Ordering;
use std::time::Duration;
use uuid::Uuid;

/// The NDIS support catalogue page.
pub const PAGE: &str = "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue";
const USER_AGENT: &str = "ProtectorCare-RateBot/1.0 (+https://prtcas.com.au)";
const MAX_PAGE_BYTES: usize = 2 * 1024 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(20);
/// Links looked at on one page; a page with more is read no further.
const MAX_LINKS: usize = 5_000;

/// A link on the page: where it goes, and what it says (its title and its text).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub href: String,
    pub label: String,
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        // (the name of an entity is short: a `&` with no `;` soon after is just an ampersand)
        let Some(end) = rest.bytes().take(13).position(|b| b == b';') else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let name = &rest[1..end];
        let decoded = match name {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            "ndash" => Some('\u{2013}'),
            "mdash" => Some('\u{2014}'),
            _ => name
                .strip_prefix("#x")
                .or_else(|| name.strip_prefix("#X"))
                .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                .or_else(|| name.strip_prefix('#').and_then(|dec| dec.parse().ok()))
                .and_then(char::from_u32),
        };
        match decoded {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The `<a>` elements of a page: `href`, and `title` with the link's text. Enough HTML to find links, no more.
pub fn links(html: &str) -> Vec<Link> {
    // ASCII lower case keeps every byte where it was, so positions found in it hold in the page itself
    let lower = html.to_ascii_lowercase();
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(at) = lower[from..].find("<a").map(|i| from + i) {
        from = at + 2;
        if !lower[from..].starts_with(|c: char| c.is_ascii_whitespace()) {
            continue;
        }
        // the end of the tag, outside quotes
        let bytes = lower.as_bytes();
        let mut quote = None;
        let mut end = None;
        for (i, &b) in bytes.iter().enumerate().skip(from) {
            match (quote, b) {
                (Some(q), _) if b == q => quote = None,
                (Some(_), _) => {}
                (None, b'"' | b'\'') => quote = Some(b),
                (None, b'>') => {
                    end = Some(i);
                    break;
                }
                _ => {}
            }
        }
        let Some(end) = end else { break };
        let attributes = attributes(&html[from..end]);
        let close = lower[end..].find("</a").map_or(lower.len(), |i| end + i);
        let inner = strip_tags(&html[end + 1..close]);
        from = close;
        let attribute = |name: &str| {
            attributes
                .iter()
                .find(|(n, _)| n == name)
                .map(|(_, v)| decode_entities(v))
        };
        let Some(href) = attribute("href") else {
            continue;
        };
        let label = format!("{} {}", attribute("title").unwrap_or_default(), decode_entities(&inner));
        let label: String = label
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(500)
            .collect();
        found.push(Link {
            href: href.trim().to_string(),
            label,
        });
        if found.len() >= MAX_LINKS {
            break;
        }
    }
    found
}

/// `name="value"` pairs of a tag, names in lower case.
fn attributes(tag: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut chars = tag.char_indices().peekable();
    loop {
        while chars.next_if(|(_, c)| c.is_whitespace() || *c == '/').is_some() {}
        let Some(&(start, _)) = chars.peek() else { break };
        while chars.next_if(|(_, c)| !c.is_whitespace() && *c != '=').is_some() {}
        let name_end = chars.peek().map_or(tag.len(), |(i, _)| *i);
        let name = tag[start..name_end].to_ascii_lowercase();
        while chars.next_if(|(_, c)| c.is_whitespace()).is_some() {}
        if chars.next_if(|(_, c)| *c == '=').is_none() {
            out.push((name, String::new()));
            continue;
        }
        while chars.next_if(|(_, c)| c.is_whitespace()).is_some() {}
        let value = match chars.peek() {
            Some(&(i, q @ ('"' | '\''))) => {
                chars.next();
                let close = tag[i + 1..].find(q).map_or(tag.len(), |j| i + 1 + j);
                while chars.next_if(|(j, _)| *j <= close).is_some() {}
                tag[i + 1..close.min(tag.len())].to_string()
            }
            Some(&(i, _)) => {
                while chars.next_if(|(_, c)| !c.is_whitespace()).is_some() {}
                let close = chars.peek().map_or(tag.len(), |(j, _)| *j);
                tag[i..close].to_string()
            }
            None => String::new(),
        };
        out.push((name, value));
    }
    out
}

fn strip_tags(html: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for c in html.chars() {
        match c {
            '<' => inside = true,
            '>' => {
                inside = false;
                out.push(' ');
            }
            _ if !inside => out.push(c),
            _ => {}
        }
    }
    out
}

/// The financial year a label names (`2026-27`, `2026–27`, `2026_27`, `2026-2027`), as the year it starts in.
/// The latest when it names several.
fn financial_year(label: &str) -> Option<i32> {
    let chars: Vec<char> = label.chars().collect();
    let digits = |from: usize, n: usize| -> Option<i32> {
        let part: String = chars.get(from..from + n)?.iter().collect();
        (part.len() == n && part.chars().all(|c| c.is_ascii_digit())).then(|| part.parse().ok())?
    };
    let mut best = None;
    for at in 0..chars.len() {
        // not the middle of a longer number
        if at > 0 && chars[at - 1].is_ascii_digit() {
            continue;
        }
        let Some(start) = digits(at, 4).filter(|y| (2000..2100).contains(y)) else {
            continue;
        };
        if !matches!(
            chars.get(at + 4),
            Some('-' | '\u{2010}' | '\u{2011}' | '\u{2013}' | '\u{2014}' | '_' | '/')
        ) {
            continue;
        }
        let next = |n: usize| digits(at + 5, n).filter(|_| !chars.get(at + 5 + n).is_some_and(char::is_ascii_digit));
        let names_next_year = next(2) == Some((start + 1) % 100) || next(4) == Some(start + 1);
        if names_next_year {
            best = best.max(Some(start));
        }
    }
    best
}

/// Order two addresses as a person would: runs of digits as numbers (`/media/9001` before `/media/10001`).
fn natural(a: &str, b: &str) -> Ordering {
    let runs = |s: &str| -> Vec<(bool, String)> {
        let mut runs: Vec<(bool, String)> = Vec::new();
        for c in s.chars() {
            let digit = c.is_ascii_digit();
            match runs.last_mut() {
                Some((d, run)) if *d == digit => run.push(c),
                _ => runs.push((digit, c.to_string())),
            }
        }
        runs
    };
    let (a, b) = (runs(a), runs(b));
    for ((da, ra), (db, rb)) in a.iter().zip(&b) {
        let order = if *da && *db {
            let (ra, rb) = (ra.trim_start_matches('0'), rb.trim_start_matches('0'));
            ra.len().cmp(&rb.len()).then_with(|| ra.cmp(rb))
        } else {
            ra.cmp(rb)
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    a.len().cmp(&b.len())
}

/// The catalogue file a page offers: the newest financial year's, and of several for that year the one with the
/// greatest address (a later upload), whatever order the page lists them in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Catalogue {
    /// The financial year, `2026-27`.
    pub fy: String,
    pub url: String,
    /// `xlsx`, `csv`, or `unknown` when the address does not say.
    pub kind: &'static str,
}

impl Catalogue {
    /// What identifies this release: the year and the file.
    pub fn version(&self) -> String {
        format!("{}|{}", self.fy, self.url)
    }
}

pub fn newest_catalogue(html: &str, page: &str) -> Option<Catalogue> {
    let base = reqwest::Url::parse(page).ok()?;
    let mut best: Option<(i32, String, &'static str)> = None;
    for link in links(html) {
        let words: String = format!("{} {}", link.label, link.href)
            .to_lowercase()
            .chars()
            .map(|c| if c.is_alphanumeric() { c } else { ' ' })
            .collect();
        let words = format!(" {} ", words.split_whitespace().collect::<Vec<_>>().join(" "));
        let names_catalogue = [" support catalogue ", " pricing schedule ", " papl ", " price guide "]
            .iter()
            .any(|k| words.contains(k));
        // a draft is not a release; the SDA schedule is another document; a PDF or Word file is not the data
        let other = [" draft ", " sda ", " pdf ", " doc ", " docx "]
            .iter()
            .any(|k| words.contains(k));
        if !names_catalogue || other {
            continue;
        }
        let Some(start) = financial_year(&format!("{} {}", link.label, link.href)) else {
            continue;
        };
        let Ok(mut url) = base.join(&link.href) else {
            continue;
        };
        if !matches!(url.scheme(), "https" | "http") {
            continue;
        }
        url.set_fragment(None);
        let url = url.to_string();
        if url.len() > 500 {
            continue;
        }
        let path = url.split('?').next().unwrap_or("").to_ascii_lowercase();
        let kind = if path.ends_with(".xlsx") || path.ends_with(".xls") {
            "xlsx"
        } else if path.ends_with(".csv") {
            "csv"
        } else {
            "unknown"
        };
        let better = match &best {
            None => true,
            Some((y, u, _)) => start.cmp(y).then_with(|| natural(&url, u)) == Ordering::Greater,
        };
        if better {
            best = Some((start, url, kind));
        }
    }
    best.map(|(start, url, kind)| Catalogue {
        fy: format!("{start}-{:02}", (start + 1) % 100),
        url,
        kind,
    })
}

/// What one source's check found.
#[derive(Debug, Clone, PartialEq)]
pub struct Outcome {
    pub source: &'static str,
    /// `no_change`, `new_version_detected` or `fetch_failed`, as `rate_update_check_log` takes them.
    pub outcome: &'static str,
    pub version: Option<String>,
    pub detail: Value,
    /// The financial year a new version is for, for the notice.
    pub fy: Option<String>,
    /// Why the watch could not do its job, in the service's own words.
    pub broken: Option<String>,
}

/// The yearly reminders: the SCHADS award from 25 June to 8 July, home care subsidies from 1 to 14 July, each
/// named for the financial year that starts on that 1 July.
pub fn calendar(source: &'static str, today: NaiveDate) -> Outcome {
    let (month, day) = (today.month(), today.day());
    let in_window = match source {
        "schads_award" => (month == 6 && day >= 25) || (month == 7 && day <= 8),
        "hcp_subsidy" => month == 7 && day <= 14,
        _ => false,
    };
    if !in_window {
        return Outcome {
            source,
            outcome: "no_change",
            version: None,
            detail: json!({ "reason": "outside_review_window" }),
            fy: None,
            broken: None,
        };
    }
    // in June and July alike, the year that starts (or has just started) on 1 July of this calendar year
    let start = today.year();
    let fy = format!("{start}-{:02}", (start + 1) % 100);
    let hint = if source == "schads_award" {
        "Fair Work AWR effective 1 July. Verify SCHADS pay guide MA000100."
    } else {
        "Aged-care subsidy schedule typically updates 1 July."
    };
    Outcome {
        source,
        outcome: "new_version_detected",
        version: Some(format!("calendar:{fy}")),
        detail: json!({ "fy": fy, "hint": hint }),
        fy: Some(fy),
        broken: None,
    }
}

/// Read the NDIS page and find its newest catalogue file.
async fn probe_ndis(state: &AppState) -> Outcome {
    let broken = |reason: &str, why: String| Outcome {
        source: "ndis_papl",
        outcome: "fetch_failed",
        version: None,
        detail: json!({ "reason": reason, "why": why, "page": PAGE }),
        fy: None,
        broken: Some(why),
    };
    let headers = [("user-agent", USER_AGENT), ("accept", "text/html")];
    let page = webhooks::fetch_public(
        PAGE,
        state.config.test_network.as_ref(),
        &headers,
        MAX_PAGE_BYTES,
        FETCH_TIMEOUT,
    )
    .await;
    let html = match page {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(Outbound::Blocked(why)) => {
            tracing::error!(why, "rate watch: the NDIS page's address was refused");
            return broken("fetch_failed", "its address was refused as not public".into());
        }
        Err(Outbound::Unresolved) => return broken("fetch_failed", "its host name did not resolve".into()),
        Err(Outbound::Failed(why)) => return broken("fetch_failed", why),
    };
    match newest_catalogue(&html, PAGE) {
        Some(catalogue) => Outcome {
            source: "ndis_papl",
            outcome: "new_version_detected",
            version: Some(catalogue.version()),
            detail: json!({ "fy": catalogue.fy, "file_url": catalogue.url, "mime_hint": catalogue.kind, "page": PAGE }),
            fy: Some(catalogue.fy),
            broken: None,
        },
        None => broken(
            "no_link_found",
            "no support catalogue file for a financial year was found on it".into(),
        ),
    }
}

/// The notice an organisation's administrators get for a new version.
fn notice(source: &str, fy: &str) -> (String, String, &'static str) {
    match source {
        "ndis_papl" => (
            format!("New NDIS support catalogue ({fy})"),
            format!(
                "The NDIS has published a support catalogue for {fy}. Check the new price limits and import them \
                 under Client management, NDIS price guide."
            ),
            "/client-management",
        ),
        "schads_award" => (
            format!("SCHADS award: check the {fy} pay rates"),
            format!(
                "Fair Work's annual wage review takes effect from 1 July. Check the SCHADS award (MA000100) pay \
                 guide for {fy} and update your pay rates."
            ),
            "/payroll",
        ),
        _ => (
            format!("Home care subsidies: check the {fy} rates"),
            format!(
                "Home care subsidy rates usually change on 1 July. Check the published {fy} schedule and update \
                 your rates."
            ),
            "/client-management",
        ),
    }
}

/// What one check did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Checked {
    /// Subscriptions checked, over the three sources.
    pub subscriptions: i64,
    /// Subscriptions that had a new version.
    pub new_versions: i64,
    /// Notifications written to organisations' administrators.
    pub notified: i64,
    /// Platform administrators told the watch is broken.
    pub alerted: u64,
}

async fn as_service(state: &AppState) -> Result<sqlx::Transaction<'_, sqlx::Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '120s', true), \
                set_config('lock_timeout', '30s', true), set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

/// Record one source's outcome for every subscription to it, and tell the administrators of each organisation
/// it is new to, in one transaction. Returns (subscriptions, new to, notifications).
async fn apply(state: &AppState, o: &Outcome, only: Option<&[Uuid]>) -> Result<(i64, i64, i64), sqlx::Error> {
    let (title, message, link) = match &o.fy {
        Some(fy) => {
            let (t, m, l) = notice(o.source, fy);
            (Some(t), Some(m), Some(l))
        }
        None => (None, None, None),
    };
    let mut tx = as_service(state).await?;
    let counts: (i64, i64, i64) = sqlx::query_as(
        "with subs as ( \
           select s.id, s.tenant_id, s.last_known_version \
             from public.rate_update_subscriptions s \
             join public.tenants t on t.id = s.tenant_id and t.is_active \
            where s.is_active and s.source = $1::text and ($5::uuid[] is null or s.tenant_id = any($5::uuid[])) \
            for update of s \
         ), news as ( \
           select id, tenant_id from subs \
            where $2::text = 'new_version_detected' and $3::text is not null \
              and last_known_version is distinct from $3::text \
         ), logged as ( \
           insert into public.rate_update_check_log (source, tenant_id, outcome, detected_version, detail) \
           select $1::text, subs.tenant_id, \
                  case when $2::text = 'new_version_detected' \
                        and not exists (select 1 from news where news.id = subs.id) then 'no_change' \
                       else $2::text end, \
                  $3::text, $4::jsonb \
             from subs \
           returning 1 \
         ), touched as ( \
           update public.rate_update_subscriptions s \
              set last_checked_at = now(), updated_at = now(), \
                  last_known_version = case when exists (select 1 from news where news.id = s.id) then $3::text \
                                            else s.last_known_version end \
            where s.id in (select id from subs) \
           returning 1 \
         ), told as ( \
           insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link) \
           select distinct news.tenant_id, ur.user_id, $6::text, $7::text, 'info', false, $8::text \
             from news \
             join public.profiles p on p.tenant_id = news.tenant_id \
             join public.user_roles ur on ur.user_id = p.id and ur.role = 'company_admin' \
           returning 1 \
         ) \
         select (select count(*) from subs), (select count(*) from news), (select count(*) from told)",
    )
    .bind(o.source)
    .bind(o.outcome)
    .bind(&o.version)
    .bind(&o.detail)
    .bind(only)
    .bind(title)
    .bind(message)
    .bind(link)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(counts)
}

/// Run the watch for today (Sydney's day).
pub async fn check(state: &AppState) -> Result<Checked, String> {
    let today: Result<NaiveDate, sqlx::Error> =
        sqlx::query_scalar("select (now() at time zone 'Australia/Sydney')::date")
            .fetch_one(&state.pool)
            .await;
    let today = today.map_err(|e| {
        tracing::error!(error = %e, "rate watch: the day could not be read");
        "the database could not be reached".to_string()
    })?;
    check_as_of(state, today, None).await
}

/// As `check`, with the day given, and the subscriptions of only these organisations (when given). For tests.
#[doc(hidden)]
pub async fn check_as_of(state: &AppState, today: NaiveDate, only: Option<&[Uuid]>) -> Result<Checked, String> {
    let ndis = probe_ndis(state).await;
    let outcomes = [ndis, calendar("schads_award", today), calendar("hcp_subsidy", today)];
    let mut done = Checked::default();
    let mut troubles: Vec<String> = Vec::new();
    let day = today.to_string();

    // A broken watch is told to the platform's administrators, once a day.
    let mut alerted_today = false;
    if let Some(why) = &outcomes[0].broken {
        let told_before = async {
            let mut tx = as_service(state).await?;
            let told: bool = sqlx::query_scalar(
                "select exists (select 1 from public.rate_update_check_log \
                                 where tenant_id is null and source = 'ndis_papl' \
                                   and checked_at > now() - interval '3 days' and detail->>'alerted_on' = $1)",
            )
            .bind(&day)
            .fetch_one(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok::<_, sqlx::Error>(told)
        };
        match told_before.await {
            Ok(true) => {}
            Ok(false) => {
                let told = crate::provider_register::notify_platform_admins(
                    state,
                    "Rate watch: the NDIS price page could not be read",
                    &format!(
                        "The daily check for new NDIS price limits could not use {PAGE}: {why}. Until it is fixed, a \
                         new support catalogue will not be noticed. Check the page, and the rate watch \
                         (check-rate-updates) if the page has moved."
                    ),
                    "/admin",
                )
                .await;
                match told {
                    Ok(n) => {
                        done.alerted = n;
                        alerted_today = true;
                    }
                    Err(e) => {
                        tracing::error!(error = %e, "rate watch: platform administrators could not be told");
                        troubles.push("platform administrators could not be told".into());
                    }
                }
            }
            Err(e) => {
                tracing::error!(error = %e, "rate watch: earlier alerts could not be read");
                troubles.push("earlier alerts could not be read".into());
            }
        }
        troubles.push(format!("the NDIS page could not be used: {why}"));
    }

    // "We did look today", once for each source.
    let global = async {
        let mut tx = as_service(state).await?;
        for o in &outcomes {
            let mut detail = o.detail.clone();
            detail["checked_for"] = json!(day);
            if alerted_today && o.broken.is_some() {
                detail["alerted_on"] = json!(day);
            }
            sqlx::query(
                "insert into public.rate_update_check_log (source, tenant_id, outcome, detected_version, detail) \
                 values ($1, null, $2, $3, $4)",
            )
            .bind(o.source)
            .bind(o.outcome)
            .bind(&o.version)
            .bind(&detail)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await
    };
    if let Err(e) = global.await {
        tracing::error!(error = %e, "rate watch: the day's check could not be logged");
        troubles.push("the day's check could not be logged".into());
    }

    for o in &outcomes {
        if state.is_stopping() {
            troubles.push("stopped with the service; the next run checks again".into());
            break;
        }
        match apply(state, o, only).await {
            Ok((subscriptions, new_versions, notified)) => {
                done.subscriptions += subscriptions;
                done.new_versions += new_versions;
                done.notified += notified;
            }
            Err(e) => {
                tracing::error!(source = o.source, error = %e, "rate watch: subscriptions could not be updated");
                troubles.push(format!("{} could not be recorded for its subscribers", o.source));
            }
        }
    }
    tracing::info!(
        ndis = outcomes[0].outcome,
        schads = outcomes[1].outcome,
        hcp = outcomes[2].outcome,
        subscriptions = done.subscriptions,
        new_versions = done.new_versions,
        notified = done.notified,
        "rate watch"
    );
    if !troubles.is_empty() {
        return Err(troubles.join("; "));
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
    fn each_window_names_the_year_that_starts_on_its_1_july() {
        for today in [day(2027, 6, 25), day(2027, 6, 30), day(2027, 7, 1), day(2027, 7, 8)] {
            let o = calendar("schads_award", today);
            assert_eq!(o.outcome, "new_version_detected", "{today}");
            assert_eq!(o.version.as_deref(), Some("calendar:2027-28"), "{today}");
        }
        for today in [day(2027, 6, 24), day(2027, 7, 9), day(2027, 1, 1), day(2027, 12, 31)] {
            assert_eq!(calendar("schads_award", today).outcome, "no_change", "{today}");
        }
        assert_eq!(calendar("hcp_subsidy", day(2027, 6, 30)).outcome, "no_change");
        assert_eq!(
            calendar("hcp_subsidy", day(2027, 7, 14)).version.as_deref(),
            Some("calendar:2027-28")
        );
        assert_eq!(calendar("hcp_subsidy", day(2027, 7, 15)).outcome, "no_change");
        // the turn of the century is written as the schema's other years are
        assert_eq!(
            calendar("schads_award", day(2099, 7, 1)).version.as_deref(),
            Some("calendar:2099-00")
        );
    }

    #[test]
    fn a_financial_year_is_two_years_in_a_row() {
        for (label, year) in [
            ("NDIS support catalogue 2026-27", Some(2026)),
            ("support-catalogue-2025-26.xlsx", Some(2025)),
            ("NDIS Support Catalogue 2026\u{2013}27", Some(2026)),
            ("catalogue 2026/2027", Some(2026)),
            ("catalogue 2026_27 and 2025-26", Some(2026)),
            ("catalogue 2026-28", None),
            ("catalogue 12026-27", None),
            ("catalogue 2026-275", None),
            ("effective 1 December 2026", None),
            ("2026", None),
        ] {
            assert_eq!(financial_year(label), year, "{label}");
        }
    }

    #[test]
    fn the_newest_year_s_file_is_chosen_whatever_the_order_of_the_page() {
        let page = "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue";
        let one = r#"<ul>
            <li><a href="/media/8001/download?attachment" title="NDIS support catalogue 2025-26">NDIS support catalogue 2025-26</a></li>
            <li><A HREF='/media/8955/download?attachment' data-x="a>b" title="NDIS support catalogue 2026-27">NDIS support
                catalogue 2026&ndash;27</A> (XLSX 125KB)</li>
            <li><a href="/media/9001/download?attachment" title="DRAFT NDIS Pricing Schedule 2027-28 v1.2.pdf">Draft</a></li>
            <li><a href="/media/8844/download" title="NDIS pricing schedule for SDA 2027-28">SDA</a></li>
            <li><a href="/about">About 2030-31</a></li>
        </ul>"#;
        let reordered = r#"<a href="/media/8955/download?attachment" title="NDIS support catalogue 2026-27">x</a>
            <a href="/media/8001/download?attachment">NDIS support catalogue 2025-26</a>"#;
        let expected = Catalogue {
            fy: "2026-27".into(),
            url: "https://www.ndis.gov.au/media/8955/download?attachment".into(),
            kind: "unknown",
        };
        assert_eq!(newest_catalogue(one, page), Some(expected.clone()));
        assert_eq!(newest_catalogue(reordered, page), Some(expected.clone()));
        // two files for the same year: the later upload, by number not by spelling
        let two = r#"<a href="/media/9999/download">Support catalogue 2026-27</a>
            <a href="/media/10001/download">Support catalogue 2026-27 v1.1</a>
            <a href="https://files.example.org/support-catalogue-2026-27.csv#top">csv</a>"#;
        let chosen = newest_catalogue(two, page).unwrap();
        assert_eq!(chosen.url, "https://www.ndis.gov.au/media/10001/download");
        // file names that say it all, as the edge function looked for
        let named = r#"<a href="/sites/default/files/NDIS-Pricing-Schedule-2027-28.xlsx">Pricing</a>"#;
        let chosen = newest_catalogue(named, page).unwrap();
        assert_eq!((chosen.fy.as_str(), chosen.kind), ("2027-28", "xlsx"));
        assert_eq!(newest_catalogue("<p>No links</p>", page), None);
        assert_eq!(
            newest_catalogue(r#"<a href="javascript:alert(1)">support catalogue 2026-27</a>"#, page),
            None
        );
    }

    #[test]
    fn addresses_compare_their_numbers_as_numbers() {
        assert_eq!(natural("/media/9001", "/media/10001"), Ordering::Less);
        assert_eq!(natural("/media/010", "/media/9"), Ordering::Greater);
        assert_eq!(natural("/a/b", "/a/b"), Ordering::Equal);
        assert_eq!(natural("/a/b", "/a/c"), Ordering::Less);
    }

    #[test]
    fn entities_and_odd_markup_do_not_confuse_the_links() {
        assert_eq!(
            decode_entities("a &amp; b &#8211; c &#x2014; &bogus; &"),
            "a & b \u{2013} c \u{2014} &bogus; &"
        );
        let found =
            links(r#"<abbr>x</abbr><a  href = "/x?a=1&amp;b=2" >One</a><a>no href</a><a href=/bare title='T'>Two"#);
        assert_eq!(
            found,
            [
                Link {
                    href: "/x?a=1&b=2".into(),
                    label: "One".into()
                },
                Link {
                    href: "/bare".into(),
                    label: "T Two".into()
                },
            ]
        );
    }
}
