//! Every route the API serves is in docs/security/route-access.md with who may call it (SEC4), and every route marked
//! "signed in" there refuses a caller with no user token.

use crate::common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::*;
use protectorcare_api::app;
use std::collections::{BTreeMap, BTreeSet};
use tower::ServiceExt;

const DOC: &str = include_str!("../../../docs/security/route-access.md");

/// The routers: the prefix each is served under (routes.rs nests the others), its file, and its source.
const ROUTERS: [(&str, &str, &str); 5] = [
    ("", "src/routes.rs", include_str!("../../src/routes.rs")),
    ("/auth/v1", "src/signin.rs", include_str!("../../src/signin.rs")),
    ("/rest/v1", "src/rest.rs", include_str!("../../src/rest.rs")),
    ("/functions/v1", "src/functions/mod.rs", include_str!("../../src/functions/mod.rs")),
    ("/storage/v1", "src/storage.rs", include_str!("../../src/storage.rs")),
];

const METHODS: [&str; 6] = ["get", "post", "put", "patch", "delete", "any"];

/// The text of a call whose opening parenthesis ends `src[..start]`, up to its closing one, with comments left out
/// and every string literal but the first (the path) emptied, escaped quotes included (so a `(` or a method name in
/// them counts for nothing).
fn call_text(src: &str, start: usize) -> String {
    let b = src.as_bytes();
    let (mut depth, mut i, mut out) = (1usize, start, String::new());
    let mut strings = 0;
    while i < b.len() && depth > 0 {
        match b[i] {
            b'"' => {
                let mut end = i + 1;
                while end < b.len() && b[end] != b'"' {
                    end += if b[end] == b'\\' { 2 } else { 1 };
                }
                let end = end.min(b.len() - 1);
                out.push_str(if strings == 0 { &src[i..=end] } else { "\"\"" });
                strings += 1;
                i = end + 1;
                continue;
            }
            b'/' if b.get(i + 1) == Some(&b'/') => {
                i = src[i..].find('\n').map_or(b.len(), |e| i + e);
                continue;
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i = src[i + 2..].find("*/").map_or(b.len(), |e| i + 2 + e + 2);
                continue;
            }
            b'(' => depth += 1,
            b')' => depth -= 1,
            _ => {}
        }
        if depth > 0 {
            out.push(b[i] as char);
        }
        i += 1;
    }
    out
}

/// The methods a route's handler chain answers: `get(..)`, `.post(..)` and so on, as a whole word.
fn methods_in(call: &str) -> BTreeSet<String> {
    // outside the path string
    let after_path = call.find('"').and_then(|s| call[s + 1..].find('"').map(|e| s + e + 2)).unwrap_or(0);
    let code = &call[after_path..];
    let mut found = BTreeSet::new();
    for m in METHODS {
        let mut from = 0;
        while let Some(i) = code[from..].find(&format!("{m}(")) {
            let at = from + i;
            let before = code[..at].chars().next_back();
            if !before.is_some_and(|c| c.is_alphanumeric() || c == '_') {
                found.insert(m.to_ascii_uppercase());
            }
            from = at + m.len();
        }
    }
    found
}

/// Every `.route("<path>", <methods>)` in a router's source.
fn routes_in(src: &str) -> Vec<(String, BTreeSet<String>)> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(i) = src[from..].find(".route(") {
        let start = from + i + ".route(".len();
        let call = call_text(src, start);
        let path = call.trim_start().strip_prefix('"').and_then(|a| a.find('"').map(|e| a[..e].to_string()));
        if let Some(path) = path {
            out.push((path, methods_in(&call)));
        }
        from = start;
    }
    out
}

/// Every route in the source, with its full path, and the methods it answers.
fn source_routes() -> BTreeMap<String, BTreeSet<String>> {
    let mut all = BTreeMap::new();
    for (prefix, _, src) in ROUTERS {
        for (path, methods) in routes_in(src) {
            all.entry(format!("{prefix}{path}")).or_insert_with(BTreeSet::new).extend(methods);
        }
    }
    all
}

struct Row {
    methods: Vec<String>,
    path: String,
    access: String,
}

fn rows() -> Vec<Row> {
    DOC.lines()
        .filter_map(|l| {
            let cells: Vec<&str> = l.trim().trim_matches('|').split('|').map(str::trim).collect();
            (cells.len() >= 3 && cells[1].starts_with('/')).then(|| Row {
                methods: cells[0].split(',').map(|m| m.trim().to_string()).collect(),
                path: cells[1].to_string(),
                access: cells[2].to_string(),
            })
        })
        .collect()
}

#[test]
fn every_route_in_the_source_is_in_the_list_with_its_methods_and_nothing_else_is() {
    let source = source_routes();
    // a path may have a row per method (who may call it can differ by method)
    let mut listed: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for r in rows() {
        listed.entry(r.path).or_default().extend(r.methods);
    }
    let missing: Vec<_> = source.keys().filter(|p| !listed.contains_key(*p)).collect();
    let stale: Vec<_> = listed.keys().filter(|p| !source.contains_key(*p)).collect();
    assert!(
        missing.is_empty() && stale.is_empty(),
        "docs/security/route-access.md is out of step with the routers.\n  in the source, not listed (add each with who may call it): {missing:?}\n  listed, not in the source: {stale:?}"
    );
    let wrong: Vec<_> = source
        .iter()
        .filter(|(p, m)| listed.get(*p) != Some(m))
        .map(|(p, m)| format!("{p}: the router answers {m:?}, the list says {:?}", listed[p]))
        .collect();
    assert!(wrong.is_empty(), "methods out of step with the routers:\n{}", wrong.join("\n"));
    assert!(source.len() > 50, "only {} routes found: is the scan still reading the routers?", source.len());
    assert!(source.values().all(|m| !m.is_empty()), "a route with no method found: is the scan reading the methods?");
}

#[test]
fn the_scan_reads_every_router_there_is() {
    // every file that declares a route is one of ROUTERS
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().is_some_and(|x| x == "rs") {
                out.push(p);
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    walk(&root.join("src"), &mut files);
    let known: BTreeSet<_> = ROUTERS.iter().map(|(_, f, _)| root.join(f)).collect();
    let unread: Vec<_> = files
        .iter()
        .filter(|f| std::fs::read_to_string(f).unwrap().contains(".route(") && !known.contains(*f))
        .collect();
    assert!(unread.is_empty(), "these files declare routes the route list test does not read (add them to ROUTERS): {unread:?}");
    // and every router routes.rs nests or merges is one of ROUTERS, under its prefix
    let nested: BTreeSet<String> = routes_src()
        .split(".nest(")
        .skip(1)
        .filter_map(|r| r.trim_start().strip_prefix('"').and_then(|a| a.find('"').map(|e| a[..e].to_string())))
        .collect();
    let prefixes: BTreeSet<String> = ROUTERS.iter().filter(|(p, _, _)| !p.is_empty()).map(|(p, _, _)| p.to_string()).collect();
    assert_eq!(nested, prefixes, "routes.rs nests other routers than ROUTERS lists");
    assert!(!routes_src().contains(".merge("), "routes.rs merges a router: add its routes to ROUTERS");
    // the scan itself: methods as whole words, across lines, not in comments or other calls
    let probe = routes_in(
        ".route(\n    \"/x\",\n    get(a)\n        .post(b) // put(c)\n        /* delete(d) ( */ .layer(DefaultBodyLimit::max(1)),\n)\n.route(\"/y\", axum::routing::any(forget(x, \"a \\\" ) patch(\")))",
    );
    let set = |m: &[&str]| m.iter().map(|s| s.to_string()).collect::<BTreeSet<_>>();
    assert_eq!(probe, [("/x".to_string(), set(&["GET", "POST"])), ("/y".to_string(), set(&["ANY"]))]);
}

fn routes_src() -> &'static str {
    ROUTERS[0].2
}

#[test]
fn every_row_says_who_may_call_it_and_a_public_one_says_why() {
    for r in rows() {
        assert!(
            ["signed in", "own credential", "public"].contains(&r.access.as_str()),
            "{}: access must be signed in, own credential or public, not {:?}",
            r.path,
            r.access
        );
    }
    for l in DOC.lines().filter(|l| l.contains("| public |") || l.contains("| own credential |")) {
        let why = l.trim().trim_matches('|').split('|').nth(3).map(str::trim).unwrap_or_default();
        assert!(why.len() > 20, "a public route needs its reason: {l}");
    }
}

/// A concrete address for a listed path.
fn concrete(path: &str) -> String {
    path.replace("{bucket}", "documents")
        .replace("{*name}", "a/b.txt")
        .replace("{*rest}", "v1/x")
        .replace("{*path}", "clients")
}

#[tokio::test]
async fn every_signed_in_route_refuses_a_caller_with_no_user_token() {
    let s = state(2).await;
    let mut wrong = Vec::new();
    let mut checked = 0;
    for r in rows().into_iter().filter(|r| r.access == "signed in") {
        for m in &r.methods {
            let path = concrete(&r.path);
            for with_anon_key in [false, true] {
                let mut req = Request::builder()
                    .method(m.as_str())
                    .uri(&path)
                    .header("content-type", "application/json")
                    .header("apikey", ANON_KEY);
                if with_anon_key {
                    // the browser client's public key as the bearer: anonymous
                    req = req.header("authorization", format!("Bearer {ANON_KEY}"));
                }
                let res = app(s.clone()).oneshot(req.body(Body::from("{}")).unwrap()).await.unwrap();
                checked += 1;
                if res.status() != StatusCode::UNAUTHORIZED {
                    wrong.push(format!("{m} {path} (anon key as bearer: {with_anon_key}): {}", res.status()));
                }
            }
        }
    }
    assert!(checked >= 40, "only {checked} requests made");
    assert!(wrong.is_empty(), "these signed-in routes did not refuse an anonymous caller with 401:\n{}", wrong.join("\n"));
}
