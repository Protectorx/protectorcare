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
/// The identifier is whatever the caller sends, so the table is bounded: past this many keys the expired ones
/// are dropped, and if that is not enough the table starts again.
const MAX_KEYS: usize = 50_000;
const MAX_IDENTIFIER_CHARS: usize = 320;

#[derive(Default)]
pub(crate) struct RateLimiter {
    counts: Mutex<HashMap<String, (u32, Instant)>>,
}

impl RateLimiter {
    /// Count one more for `key` and say whether it is still within `max` for the current window.
    fn hit(&self, key: String, max: u32, now: Instant) -> (bool, u32) {
        let mut counts = self.counts.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if counts.len() >= MAX_KEYS {
            counts.retain(|_, (_, resets_at)| *resets_at > now);
            if counts.len() >= MAX_KEYS {
                counts.clear();
            }
        }
        let entry = counts.entry(key).or_insert((0, now + WINDOW));
        if now > entry.1 {
            *entry = (0, now + WINDOW);
        }
        entry.0 = entry.0.saturating_add(1);
        (entry.0 <= max, max.saturating_sub(entry.0))
    }
}

#[derive(Deserialize)]
pub(crate) struct Body {
    action: Option<String>,
    identifier: Option<String>,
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
    let is_auth = body.action.as_deref().is_some_and(|a| AUTH_ACTIONS.contains(&a));
    let (category, max) = if is_auth {
        ("auth", AUTH_MAX)
    } else {
        ("default", DEFAULT_MAX)
    };
    let identifier: String = body
        .identifier
        .filter(|i| !i.is_empty())
        .unwrap_or_else(|| "anonymous".into())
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
    fn the_table_cannot_grow_without_bound() {
        let limiter = RateLimiter::default();
        let start = Instant::now();
        for n in 0..MAX_KEYS {
            limiter.hit(format!("k{n}"), 1, start);
        }
        assert_eq!(limiter.counts.lock().unwrap().len(), MAX_KEYS);
        // a newcomer while every key is still live: the table starts again rather than growing
        limiter.hit("newcomer".into(), 1, start);
        assert_eq!(limiter.counts.lock().unwrap().len(), 1);
        // expired keys are dropped first, live ones kept
        for n in 0..MAX_KEYS - 1 {
            limiter.hit(format!("old{n}"), 1, start);
        }
        limiter.hit("late".into(), 1, start + WINDOW + Duration::from_secs(1));
        assert_eq!(
            limiter.counts.lock().unwrap().len(),
            1,
            "everything from the first window was dropped"
        );
    }
}
