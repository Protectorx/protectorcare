//! The rules a server-side function applies to a storage path it read from a row, before it opens that path with
//! the service's rights: a port of the edge functions' `supabase/functions/_shared/storage-path.ts`, for the
//! functions ported here.
//!
//! The service's rights pass over the buckets' policies, so a path read from a row is only as safe as the row.
//! The database refuses a client's write of a path outside its row's own folder (`public.storage_path_ok`, the
//! `trg_storage_path_guard` triggers); these are the same rules, applied again before opening, so that a row
//! written before that guard (or past it) is refused too.
//!
//! A path is judged as written and as Supabase's storage service resolved it (each segment percent-decoded until
//! no `%XX` is left), and so is the key that service opened for it (the path cut at the first `?` or `#`, or
//! without its trailing spaces). This service looks names up exactly and never decodes them, so here those
//! further views only make the rules stricter; they are kept so that a path is refused here exactly when it was
//! refused before. `src/test/fixtures/storage-paths.json`, the case list the edge helper and the database's rule
//! are pinned to, pins this port too (see the tests).

use uuid::Uuid;

/// A backslash or a C0 or C1 control character: refused anywhere in a path.
fn bad_char(c: char) -> bool {
    c == '\\' || c <= '\u{1f}' || ('\u{7f}'..='\u{9f}').contains(&c)
}

fn has_escape(text: &str) -> bool {
    text.as_bytes()
        .windows(3)
        .any(|w| w[0] == b'%' && w[1].is_ascii_hexdigit() && w[2].is_ascii_hexdigit())
}

/// Every `%XX` escape in `text` decoded once, left to right; `None` if one is a control character or a byte
/// above 0x7E.
fn decoded_once(text: &str) -> Option<String> {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('%') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        match after.get(..2).filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit())) {
            Some(hex) => {
                let code = u8::from_str_radix(hex, 16).ok()?;
                if !(0x20..=0x7e).contains(&code) {
                    return None;
                }
                out.push(char::from(code));
                rest = &after[2..];
            }
            None => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    Some(out)
}

/// One segment as Supabase's storage service resolved it: decoded until no escape is left. `None` if an escape
/// was a control character or a byte above 0x7E, or the result is `.` or `..` or holds `/` or `\`.
fn resolved_segment(segment: &str) -> Option<String> {
    let mut decoded = segment.to_string();
    while has_escape(&decoded) {
        decoded = decoded_once(&decoded)?;
    }
    if decoded == "." || decoded == ".." || decoded.contains('/') || decoded.contains('\\') {
        return None;
    }
    Some(decoded)
}

/// A path's segments as written and as resolved, when it is a plain object key.
struct Views {
    written: Vec<String>,
    resolved: Vec<String>,
}

fn views(path: &str) -> Option<Views> {
    if path.is_empty() || path.chars().any(bad_char) {
        return None;
    }
    let mut written = Vec::new();
    let mut resolved = Vec::new();
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return None;
        }
        resolved.push(resolved_segment(segment)?);
        written.push(segment.to_string());
    }
    Some(Views { written, resolved })
}

/// The key Supabase's storage service opened for a path: up to its first `?` or `#`, or, with neither, without its
/// trailing spaces.
fn opened_key(path: &str) -> &str {
    match path.find(['?', '#']) {
        Some(cut) => &path[..cut],
        None => path.trim_end_matches(' '),
    }
}

/// The views of the path and, where it differs, of the key opened for it; `None` unless both are plain keys.
fn path_and_key_views(path: &str) -> Option<Vec<Views>> {
    let path_views = views(path)?;
    let key = opened_key(path);
    if key == path {
        return Some(vec![path_views]);
    }
    Some(vec![path_views, views(key)?])
}

/// `rule` holds for the path's segments as written and as resolved, and for those of the key opened for it.
fn holds(path: &str, rule: impl Fn(&[String]) -> bool) -> bool {
    path_and_key_views(path).is_some_and(|all| all.iter().all(|v| rule(&v.written) && rule(&v.resolved)))
}

/// A plain object key (the edge helper's `objectPathSegments` is not null).
pub(crate) fn object_path_ok(path: &str) -> bool {
    path_and_key_views(path).is_some()
}

/// A worker's own folder of a bucket: `{tenant}/{employee}/...` (a file in it, never the folder itself).
pub(crate) fn employee_folder_path_ok(path: &str, tenant: Uuid, employee: Uuid) -> bool {
    let (tenant, employee) = (tenant.to_string(), employee.to_string());
    holds(path, |s| s.len() >= 3 && s[0] == tenant && s[1] == employee)
}

/// `qualification-documents`: `{tenant}/{employee}/...` of the qualification's own worker (`qualificationPathOk`).
pub(crate) fn qualification_path_ok(path: &str, tenant: Uuid, employee: Uuid) -> bool {
    employee_folder_path_ok(path, tenant, employee)
}

/// `files`: the organisation's own part of the bucket, as `files_write_allowed` defines it: `{tenant}/...`, or
/// `client-docs/{tenant}/...` or `compliance/{tenant}/...` (`filesPathInTenant`).
pub(crate) fn files_path_in_tenant(path: &str, tenant: Uuid) -> bool {
    let tenant = tenant.to_string();
    holds(path, |s| {
        (s.len() >= 2 && s[0] == tenant)
            || (s.len() >= 3 && (s[0] == "client-docs" || s[0] == "compliance") && s[1] == tenant)
    })
}

/// A bucket whose first folder is the organisation: `{tenant}/...` (`tenantFolderPathOk`; a `document_compliance`
/// file in `compliance-docs` or `worker-documents`).
pub(crate) fn tenant_folder_path_ok(path: &str, tenant: Uuid) -> bool {
    let tenant = tenant.to_string();
    holds(path, |s| s.len() >= 2 && s[0] == tenant)
}

/// `files`: an external report `participant-reports` stored, `{tenant}/participant-reports/{participant}/{file}`
/// (`participantReportPathOk`).
pub(crate) fn participant_report_path_ok(path: &str, tenant: Uuid, participant: Uuid) -> bool {
    let (tenant, participant) = (tenant.to_string(), participant.to_string());
    holds(path, |s| {
        s.len() == 4 && s[0] == tenant && s[1] == "participant-reports" && s[2] == participant
    })
}

/// `compliance-logos`: the folder a buyer's logo is stored in, from their verified (lower-case) email
/// (`complianceLogoFolder`): each run of characters other than `a-z`, `0-9`, `.`, `_` and `-` made one `_`.
///
/// Not one-to-one (`a+b@x.com` and `a_b@x.com` share `a_b_x.com`), so it lays files out but never says whose a
/// file is: `compliance-business-profile` ties a logo to its buyer by a signature in the file's name.
pub(crate) fn compliance_logo_folder(email: &str) -> String {
    let mut folder = String::with_capacity(email.len());
    let mut in_run = false;
    for c in email.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-') {
            folder.push(c);
            in_run = false;
        } else if !in_run {
            folder.push('_');
            in_run = true;
        }
    }
    folder
}

/// `compliance-logos`: a logo in the buyer's own folder, `{folder}/logo-...` (`complianceLogoPathOk`).
pub(crate) fn compliance_logo_path_ok(path: &str, email: &str) -> bool {
    let folder = compliance_logo_folder(email);
    !email.is_empty()
        && !folder.is_empty()
        && holds(path, |s| s.len() == 2 && s[0] == folder && s[1].starts_with("logo-"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn a_buyer_s_logo_folder_is_the_edge_function_s() {
        // computed with complianceLogoFolder (supabase/functions/_shared/storage-path.ts) under node
        for (email, folder) in [
            ("a+b@x.com", "a_b_x.com"),
            ("a_b@x.com", "a_b_x.com"),
            ("dana.o'neil@care.example.com.au", "dana.o_neil_care.example.com.au"),
            ("ünï@x.com", "_n_x.com"),
            ("a++@@b.c", "a_b.c"),
            ("x-y_z.1@ex.co", "x-y_z.1_ex.co"),
            ("é😀@x.com", "_x.com"),
        ] {
            assert_eq!(compliance_logo_folder(email), folder, "{email}");
        }
        let email = "buyer@example.com";
        assert!(compliance_logo_path_ok("buyer_example.com/logo-1.png", email));
        for bad in [
            "buyer_example.com/x.png",
            "buyer_example.com/a/logo-1.png",
            "other_example.com/logo-1.png",
            "buyer_example.com/logo-1%2f..%2fx.png",
            "buyer_example.com/logo-1.png?/x",
            "logo-1.png",
            "",
        ] {
            assert!(!compliance_logo_path_ok(bad, email), "{bad:?}");
        }
        assert!(!compliance_logo_path_ok("_/logo-1.png", ""));
    }

    /// Every case of the list the edge helper and `public.storage_path_ok` are pinned to, judged by this port with
    /// the same row (tenant `{A}`, id `{ENV}`, employee `{EMP}`, entity `{ENT}`).
    #[test]
    fn the_shared_case_list_is_decided_as_it_says() {
        let fixture: Value = serde_json::from_str(include_str!("../../src/test/fixtures/storage-paths.json")).unwrap();
        let ids = fixture["ids"].as_object().unwrap();
        let fill = |text: &str| {
            let mut text = text.to_string();
            for (name, id) in ids {
                text = text.replace(&format!("{{{name}}}"), id.as_str().unwrap());
            }
            text
        };
        let id = |name: &str| ids[name].as_str().unwrap().to_string();
        let (tenant, envelope, employee, entity) = (id("A"), id("ENV"), id("EMP"), id("ENT"));
        let mut judged = 0;
        for case in fixture["cases"].as_array().unwrap() {
            let path = fill(case["path"].as_str().unwrap());
            let expected = case["ok"].as_bool().unwrap();
            let name = case["id"].as_str().unwrap();
            let got = match case["rule"].as_str().unwrap() {
                "qualification" => qualification_path_ok(
                    &path,
                    Uuid::parse_str(&tenant).unwrap(),
                    Uuid::parse_str(&employee).unwrap(),
                ),
                "files" => files_path_in_tenant(&path, Uuid::parse_str(&tenant).unwrap()),
                "usign" => holds(&path, |s| {
                    s.len() >= 4 && s[0] == tenant && s[1] == "usign" && s[2] == envelope
                }),
                "tenant" => tenant_folder_path_ok(&path, Uuid::parse_str(&tenant).unwrap()),
                "pm_entity" => holds(&path, |s| s.len() >= 2 && s[0] == entity),
                "platform" => holds(&path, |s| {
                    !(s.len() >= 2 && Uuid::parse_str(&s[0]).is_ok_and(|_| s[0].len() == 36))
                }),
                other => panic!("{name}: a rule this test does not know: {other}"),
            };
            assert_eq!(got, expected, "{name}: {path:?}");
            judged += 1;
        }
        assert!(judged >= 90, "the whole list is judged ({judged})");
    }

    #[test]
    fn a_participant_report_is_only_where_the_function_stores_one() {
        let tenant = Uuid::parse_str("11111111-1111-4111-8111-111111111111").unwrap();
        let participant = Uuid::parse_str("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb").unwrap();
        let ok = |path: &str| participant_report_path_ok(path, tenant, participant);
        assert!(ok(&format!(
            "{tenant}/participant-reports/{participant}/abc-OT report (1).pdf"
        )));
        for bad in [
            format!("{tenant}/participant-reports/{participant}"),
            format!("{tenant}/participant-reports/{participant}/a/b.pdf"),
            format!("{tenant}/participant-reports/{tenant}/x.pdf"),
            format!("{participant}/participant-reports/{participant}/x.pdf"),
            format!("{tenant}/other/{participant}/x.pdf"),
            format!("{tenant}/participant-reports/{participant}/%2e%2e"),
            format!("{tenant}/participant-reports/%2e%2e/x.pdf"),
            format!("{tenant}/participant-reports/{participant}/x.pdf?/y"),
            format!("{tenant}/participant-reports/{participant}/a\\b.pdf"),
            String::new(),
        ] {
            assert!(!ok(&bad), "{bad:?}");
        }
        assert!(object_path_ok("client-docs/a/b/50% off.pdf"));
        assert!(!object_path_ok("client-docs/a/%2e%2e/x.pdf"));
        assert!(!object_path_ok("client-docs/a/..?/x.pdf"));
        assert!(!object_path_ok(""));
    }

    #[test]
    fn a_worker_s_own_folder_and_the_organisation_s_are_theirs_alone() {
        // print-document's rule for a worker's own compliance file
        let tenant = Uuid::parse_str("11111111-1111-4111-8111-111111111111").unwrap();
        let employee = Uuid::parse_str("55555555-5555-4555-8555-555555555555").unwrap();
        let colleague = Uuid::parse_str("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee").unwrap();
        let other = Uuid::parse_str("22222222-2222-4222-8222-222222222222").unwrap();
        let mine = |path: &str| employee_folder_path_ok(path, tenant, employee);
        assert!(mine(&format!(
            "{tenant}/{employee}/worker-uploads/1712-Police_check.pdf"
        )));
        assert!(mine(&format!("{tenant}/{employee}/x.pdf")));
        for bad in [
            format!("{tenant}/{colleague}/worker-uploads/1712-Police_check.pdf"),
            format!("{other}/{employee}/x.pdf"),
            format!("{tenant}/{employee}"),
            format!("{tenant}/x.pdf"),
            format!("{tenant}/{employee}/%2e%2e/{colleague}/x.pdf"),
            format!("{tenant}/{employee}/..?/x.pdf"),
        ] {
            assert!(!mine(&bad), "{bad:?}");
        }
        // the organisation's folder is its first folder, never another organisation's
        assert!(tenant_folder_path_ok(&format!("{tenant}/{employee}/x.pdf"), tenant));
        assert!(!tenant_folder_path_ok(&format!("{other}/{employee}/x.pdf"), tenant));
        assert!(!tenant_folder_path_ok(&format!("{other}/{tenant}/x.pdf"), tenant));
    }
}
