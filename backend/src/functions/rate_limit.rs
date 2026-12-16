//! `rate-limit`: the count the sign-in, sign-up, password-reset and demo-request forms ask before submitting.
//!
//! It is a courtesy check for the forms, kept in memory per running service, exactly as the edge function kept
//! it. The limits that actually protect accounts are enforced where the action happens (`signin`).

use crate::AppState;
use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_secs(60);
const AUTH_ACTIONS: [&str; 4] = ["login", "signup", "password_reset", "demo_request"];
const AUTH_MAX: u32 = 20;
const DEFAULT_MAX: u32 = 100;
/// The identifier may be whatever the caller sends (the `rate-limit` route; submit-form keeps a table of its own,
/// keyed by network), so the table is bounded. When it is full, expired keys are dropped
/// (at most once a window); if it is still full, a key not already in it is simply not counted. Counts already
/// being kept are never thrown away, so nobody can reset them by flooding the table.
const MAX_KEYS: usize = 50_000;
const MAX_IDENTIFIER_CHARS: usize = 320;

#[derive(Default)]
struct Counts {
    by_key: HashMap<String, (u32, Instant)>,
    swept_at: Option<Instant>,
}

#[derive(Default)]
pub(crate) struct RateLimiter {
    counts: Mutex<Counts>,
}

impl RateLimiter {
    /// Count one more for `key` and say whether it is still within `max` for the current window.
    pub(crate) fn hit(&self, key: String, max: u32, now: Instant) -> (bool, u32) {
        Self::count(&mut self.lock(), key, max, now)
    }

    /// Count an attempt by a network and by the wider networks it is part of (`chain`, narrowest first, each with
    /// its limit), under one lock, and say whether all were within their limits. While any wider one is already at
    /// its limit nothing is counted, so a wider network that is full adds none of its parts to the table; otherwise
    /// each is counted in turn, a wider one only if the narrower was within its own, so one part over its limit
    /// uses none of what the wider networks leave its other parts.
    pub(crate) fn hit_chain(&self, chain: &[(&str, u32)], now: Instant) -> bool {
        let mut counts = self.lock();
        if chain
            .iter()
            .skip(1)
            .any(|(key, max)| Self::used(&counts, key, now) >= *max)
        {
            return false;
        }
        chain
            .iter()
            .all(|(key, max)| Self::count(&mut counts, (*key).to_string(), *max, now).0)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Counts> {
        self.counts.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// How many `key` has used in its current window.
    fn used(counts: &Counts, key: &str, now: Instant) -> u32 {
        counts
            .by_key
            .get(key)
            .map_or(0, |(used, resets_at)| if now > *resets_at { 0 } else { *used })
    }

    fn count(counts: &mut Counts, key: String, max: u32, now: Instant) -> (bool, u32) {
        if counts.by_key.len() >= MAX_KEYS && !counts.by_key.contains_key(&key) {
            if counts.swept_at.is_none_or(|at| now.duration_since(at) >= WINDOW) {
                counts.by_key.retain(|_, (_, resets_at)| *resets_at >= now);
                counts.swept_at = Some(now);
            }
            if counts.by_key.len() >= MAX_KEYS {
                return (true, max.saturating_sub(1));
            }
        }
        let entry = counts.by_key.entry(key).or_insert((0, now + WINDOW));
        if now > entry.1 {
            *entry = (0, now + WINDOW);
        }
        entry.0 = entry.0.saturating_add(1);
        (entry.0 <= max, max.saturating_sub(entry.0))
    }
}

#[derive(Deserialize)]
pub(crate) struct Body {
    // read leniently: a field of the wrong type is treated as absent, never as a reason to skip the count
    action: Option<Value>,
    identifier: Option<Value>,
}

pub(crate) async fn handle(
    State(state): State<AppState>,
    body: Result<Json<Body>, JsonRejection>,
) -> (StatusCode, Json<Value>) {
    // A body that cannot be read is let through, as before: this check must never be what stops a form.
    let Ok(Json(body)) = body else {
        return (
            StatusCode::OK,
            Json(json!({ "allowed": true, "remaining": DEFAULT_MAX })),
        );
    };
    let is_auth = body
        .action
        .as_ref()
        .and_then(Value::as_str)
        .is_some_and(|a| AUTH_ACTIONS.contains(&a));
    let (category, max) = if is_auth {
        ("auth", AUTH_MAX)
    } else {
        ("default", DEFAULT_MAX)
    };
    let identifier: String = body
        .identifier
        .as_ref()
        .and_then(Value::as_str)
        .filter(|i| !i.is_empty())
        .unwrap_or("anonymous")
        .chars()
        .take(MAX_IDENTIFIER_CHARS)
        .collect();
    let (allowed, remaining) = state
        .rate_limiter
        .hit(format!("{category}:{identifier}"), max, Instant::now());
    let status = if allowed {
        StatusCode::OK
    } else {
        StatusCode::TOO_MANY_REQUESTS
    };
    (status, Json(json!({ "allowed": allowed, "remaining": remaining })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_within_a_window_and_starts_again_after_it() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        for n in 1..=3 {
            assert_eq!(limiter.hit("k".into(), 3, start), (true, 3 - n));
        }
        assert_eq!(limiter.hit("k".into(), 3, start), (false, 0));
        assert_eq!(
            limiter.hit("other".into(), 3, start),
            (true, 2),
            "keys are counted apart"
        );
        assert_eq!(
            limiter.hit("k".into(), 3, start + WINDOW),
            (false, 0),
            "the window's last instant still counts"
        );
        assert_eq!(
            limiter.hit("k".into(), 3, start + WINDOW + Duration::from_millis(1)),
            (true, 2)
        );
    }

    #[test]
    fn a_full_table_never_loses_a_count_it_is_keeping() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        // a login already at its limit, then a flood of other keys fills the table
        for _ in 0..4 {
            limiter.hit("victim".into(), 3, start);
        }
        for n in 0..MAX_KEYS {
            limiter.hit(format!("flood{n}"), 3, start);
        }
        assert_eq!(limiter.counts.lock().unwrap().by_key.len(), MAX_KEYS);
        // the flood did not reset it, and it is still counted
        assert_eq!(limiter.hit("victim".into(), 3, start), (false, 0));
        // a key the full table has no room for is let through and not stored
        assert_eq!(limiter.hit("newcomer".into(), 3, start), (true, 2));
        assert_eq!(limiter.hit("newcomer".into(), 3, start), (true, 2));
        assert_eq!(limiter.counts.lock().unwrap().by_key.len(), MAX_KEYS);
        // once the window has passed, the expired keys make room
        let later = start + WINDOW + Duration::from_secs(1);
        assert_eq!(limiter.hit("newcomer".into(), 3, later), (true, 2));
        assert_eq!(limiter.counts.lock().unwrap().by_key.len(), 1);
        assert_eq!(limiter.hit("newcomer".into(), 3, later), (true, 1));
    }
}
