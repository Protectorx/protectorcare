//! The API's integration tests, as one test program: one build and one link for all of them instead of one per
//! file, and one pool of test threads for all of them, so that a file whose tests take turns (the platform
//! organisation's, the scanner's) no longer holds up every file after it. Run one file's tests with
//! `cargo test --test api signin::`.
//!
//! Tests of different files now run at the same moment. A test that needs something of the shared database to
//! itself takes a turn that every test needing it takes too (`forms_world::PLATFORM`). The email dispatcher's tests
//! empty the shared mail queues, which tests all over queue mail into, so they stay a program of their own
//! (`tests/email_dispatch.rs`): `cargo test` runs one program at a time.

#[path = "../common/mod.rs"]
mod common;

/// Declares each file here as a module, and lists them for `every_file_here_is_compiled`.
macro_rules! files {
    ($($name:ident),* $(,)?) => {
        $(mod $name;)*
        const FILES: &[&str] = &[$(stringify!($name)),*];
    };
}

files!(
    // shared by the tests below
    forms_world,
    jobs_world,
    memory,
    // the tests
    account,
    auto_reorder,
    calendar_feed,
    compliance_buyer,
    demo_request,
    family_portal,
    functions,
    holidays,
    jobs,
    mfa,
    ndis,
    participant_reports,
    payslips,
    portal_document,
    price_guide,
    print_document,
    provider_register,
    public_api,
    qualification_link,
    rate_watch,
    reports,
    request_context,
    rest_bridge,
    route_access,
    scan,
    scheduled,
    seed_demo,
    send_family_access,
    ses_feedback,
    signin,
    statement_resend,
    storage,
    submit_form,
    super_batch,
    throttle,
    timesheet_invoices,
    transactional,
    trial_plan,
    webhooks,
    workflows,
    worker_auth,
);

/// A file put in this folder runs only once it is declared above: without this, one left out would never run.
#[test]
fn every_file_here_is_compiled() {
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/api");
    let mut found: Vec<String> = std::fs::read_dir(&folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter_map(|name| name.strip_suffix(".rs").map(str::to_owned))
        .filter(|name| name != "main")
        .collect();
    found.sort();
    let mut declared: Vec<String> = FILES.iter().map(|name| name.to_string()).collect();
    declared.sort();
    assert_eq!(
        found, declared,
        "every file in tests/api is declared in tests/api/main.rs"
    );
}
