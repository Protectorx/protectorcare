//! The daily rate watch (`check-rate-updates`) against the development database, with the NDIS page served by a
//! stand-in in this process. Each test checks only its own organisations' subscriptions, on days in years far
//! from now (2093 to 2097), so the rows the watch writes for "everyone" (no organisation) are known for these
//! tests' and taken away.

mod common;
mod jobs_world;

use chrono::NaiveDate;
use jobs_world::{Site, World, serve};
use protectorcare_api::jobs::{PortedFunctions, posted_function};
use protectorcare_api::rate_watch::{Checked, PAGE, check_as_of};
use protectorcare_api::scheduled::Scheduled;
use protectorcare_api::webhooks::TestNetwork;
use std::sync::Arc;
use uuid::Uuid;

const PATH: &str = "/providers/pricing-and-payments/pricing/what-support-catalogue";

struct Watch {
    w: World,
    site: Arc<Site>,
    tenants: Vec<Uuid>,
}

impl std::ops::Deref for Watch {
    type Target = World;
    fn deref(&self) -> &World {
        &self.w
    }
}

fn day(y: i32, m: u32, d: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, d).unwrap()
}

fn page(links: &[(&str, &str)]) -> String {
    let items: String = links
        .iter()
        .map(|(href, title)| format!(r#"<li><a href="{href}" title="{title}">{title}</a> (XLSX 125KB)</li>"#))
        .collect();
    format!("<!DOCTYPE html><html><body><h2>The NDIS support catalogue</h2><ul>{items}</ul></body></html>")
}

async fn watch() -> Watch {
    let site = Arc::new(Site::default());
    let address = serve(site.clone()).await;
    // the page's own host, standing in
    let host = reqwest::Url::parse(PAGE).unwrap().host_str().unwrap().to_string();
    let w = World::new(TestNetwork {
        stand_in: Some((host, address)),
        resolves: Vec::new(),
    })
    .await;
    Watch {
        w,
        site,
        tenants: Vec::new(),
    }
}

impl Watch {
    async fn tenant(&mut self, name: &str) -> Uuid {
        let id = self.w.tenant(name).await;
        self.tenants.push(id);
        id
    }

    async fn subscribe(&self, tenant: Uuid, source: &str, active: bool) {
        sqlx::query("insert into public.rate_update_subscriptions (tenant_id, source, is_active) values ($1, $2, $3)")
            .bind(tenant)
            .bind(source)
            .bind(active)
            .execute(&self.admin)
            .await
            .unwrap();
    }

    async fn check(&self, today: NaiveDate) -> Result<Checked, String> {
        check_as_of(&self.state, today, Some(&self.tenants)).await
    }

    async fn known(&self, tenant: Uuid, source: &str) -> Option<String> {
        sqlx::query_scalar(
            "select last_known_version from public.rate_update_subscriptions where tenant_id = $1 and source = $2",
        )
        .bind(tenant)
        .bind(source)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    /// The outcomes logged for an organisation and source, oldest first.
    async fn logged(&self, tenant: Uuid, source: &str) -> Vec<String> {
        sqlx::query_scalar(
            "select outcome from public.rate_update_check_log where tenant_id = $1 and source = $2 order by id",
        )
        .bind(tenant)
        .bind(source)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// A person's notifications whose title starts so.
    async fn named(&self, person: Uuid, start: &str) -> Vec<(String, Option<String>, Option<String>)> {
        self.notifications(person)
            .await
            .into_iter()
            .filter(|n| n.0.starts_with(start))
            .collect()
    }

    /// Titles of a person's notifications.
    async fn titles(&self, person: Uuid) -> Vec<String> {
        self.notifications(person)
            .await
            .into_iter()
            .map(|(t, _, _)| t)
            .collect()
    }

    async fn done(self, years: std::ops::RangeInclusive<i32>) {
        sqlx::query(
            "delete from public.rate_update_check_log where tenant_id is null \
              and substr(detail->>'checked_for', 1, 4)::int between $1 and $2",
        )
        .bind(years.start())
        .bind(years.end())
        .execute(&self.admin)
        .await
        .unwrap();
        self.w.done().await;
    }
}

#[tokio::test]
async fn each_yearly_window_is_told_once_naming_the_year_that_starts_on_its_1_july() {
    let mut w = watch().await;
    w.site.answer(
        PATH,
        200,
        page(&[("/media/8955/download?attachment", "NDIS support catalogue 2026-27")]),
    );
    let ndis_and_award = w.tenant("Jobs NDIS Provider").await;
    let aged_care = w.tenant("Jobs Aged Care").await;
    let unsubscribed = w.tenant("Jobs Unsubscribed").await;
    let paused = w.tenant("Jobs Paused").await;
    w.subscribe(ndis_and_award, "ndis_papl", true).await;
    w.subscribe(ndis_and_award, "schads_award", true).await;
    w.subscribe(aged_care, "schads_award", true).await;
    w.subscribe(aged_care, "hcp_subsidy", true).await;
    w.subscribe(paused, "schads_award", false).await;
    let admin = w.person(Some(ndis_and_award), &["company_admin"]).await;
    let manager = w.person(Some(ndis_and_award), &["manager"]).await;
    let aged_admin = w.person(Some(aged_care), &["company_admin"]).await;
    let bystander = w.person(Some(unsubscribed), &["company_admin"]).await;
    let paused_admin = w.person(Some(paused), &["company_admin"]).await;
    let schads = |person: Uuid| {
        let w = &w;
        async move {
            w.named(person, "SCHADS")
                .await
                .into_iter()
                .map(|n| n.0)
                .collect::<Vec<_>>()
        }
    };

    // before the window: nothing about the award
    w.check(day(2093, 6, 24)).await.unwrap();
    assert!(schads(admin.id).await.is_empty());
    // its first day, in June: the year that starts on 1 July
    w.check(day(2093, 6, 25)).await.unwrap();
    let first = ["SCHADS award: check the 2093-94 pay rates".to_string()];
    assert_eq!(schads(admin.id).await, first);
    assert_eq!(schads(aged_admin.id).await, first);
    assert_eq!(
        w.known(ndis_and_award, "schads_award").await.as_deref(),
        Some("calendar:2093-94")
    );
    let (_, message, link) = w
        .notifications(admin.id)
        .await
        .into_iter()
        .find(|n| n.0.starts_with("SCHADS"))
        .unwrap();
    assert!(
        message
            .unwrap()
            .contains("SCHADS award (MA000100) pay guide for 2093-94")
    );
    assert_eq!(link.as_deref(), Some("/payroll"));
    // the rest of June and into July (the edge function told everyone again on 1 July, naming another year)
    for later in [day(2093, 6, 30), day(2093, 7, 1), day(2093, 7, 8), day(2093, 7, 9)] {
        w.check(later).await.unwrap();
    }
    assert_eq!(schads(admin.id).await, first);
    assert_eq!(schads(aged_admin.id).await, first);
    assert_eq!(
        w.logged(ndis_and_award, "schads_award").await,
        [
            "no_change",
            "new_version_detected",
            "no_change",
            "no_change",
            "no_change",
            "no_change"
        ]
    );
    // home care subsidies: from 1 July, once, to the organisation subscribed to them
    let hcp: Vec<String> = w
        .titles(aged_admin.id)
        .await
        .into_iter()
        .filter(|t| t.starts_with("Home care"))
        .collect();
    assert_eq!(hcp, ["Home care subsidies: check the 2093-94 rates"]);
    assert!(!w.titles(admin.id).await.iter().any(|t| t.starts_with("Home care")));
    // the next year's window: the next year's notice
    w.check(day(2094, 6, 25)).await.unwrap();
    assert_eq!(
        schads(admin.id).await,
        [
            first[0].clone(),
            "SCHADS award: check the 2094-95 pay rates".to_string()
        ]
    );
    // only the subscribed organisations' administrators hear of it
    assert!(w.titles(manager.id).await.is_empty());
    assert!(w.titles(bystander.id).await.is_empty());
    assert!(w.titles(paused_admin.id).await.is_empty());
    assert!(w.logged(unsubscribed, "schads_award").await.is_empty());
    assert!(w.logged(paused, "schads_award").await.is_empty());
    w.done(2093..=2094).await;
}

#[tokio::test]
async fn the_newest_catalogue_is_found_whatever_the_order_of_the_page_and_each_is_told_once() {
    let mut w = watch().await;
    let tenant = w.tenant("Jobs Price Guide").await;
    w.subscribe(tenant, "ndis_papl", true).await;
    let admin = w.person(Some(tenant), &["company_admin"]).await;
    let older = ("/media/8001/download?attachment", "NDIS support catalogue 2025-26");
    let current = ("/media/8955/download?attachment", "NDIS support catalogue 2026-27");
    let draft = (
        "/media/9001/download?attachment",
        "DRAFT NDIS support catalogue 2027-28",
    );
    w.site.answer(PATH, 200, page(&[older, current]));
    w.check(day(2095, 3, 1)).await.unwrap();
    let told = w.named(admin.id, "New NDIS").await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].0, "New NDIS support catalogue (2026-27)");
    assert_eq!(told[0].2.as_deref(), Some("/client-management"));
    let version = "2026-27|https://www.ndis.gov.au/media/8955/download?attachment";
    assert_eq!(w.known(tenant, "ndis_papl").await.as_deref(), Some(version));

    // the page lists them the other way round, and a draft of next year's first: nothing new
    w.site.answer(PATH, 200, page(&[draft, current, older]));
    w.check(day(2095, 3, 2)).await.unwrap();
    w.site.answer(PATH, 200, page(&[current, older]));
    w.check(day(2095, 3, 3)).await.unwrap();
    assert_eq!(w.named(admin.id, "New NDIS").await.len(), 1);
    assert_eq!(w.known(tenant, "ndis_papl").await.as_deref(), Some(version));
    assert_eq!(
        w.logged(tenant, "ndis_papl").await,
        ["new_version_detected", "no_change", "no_change"]
    );

    // next year's catalogue is published: told once
    let next = ("/media/9100/download?attachment", "NDIS support catalogue 2027-28");
    w.site.answer(PATH, 200, page(&[older, next, current]));
    w.check(day(2095, 7, 20)).await.unwrap();
    w.check(day(2095, 7, 21)).await.unwrap();
    let told = w.named(admin.id, "New NDIS").await;
    assert_eq!(told.len(), 2);
    assert_eq!(told[1].0, "New NDIS support catalogue (2027-28)");
    assert!(
        told[1]
            .1
            .as_deref()
            .unwrap()
            .contains("published a support catalogue for 2027-28")
    );
    w.done(2095..=2095).await;
}

#[tokio::test]
async fn a_broken_watch_tells_the_platform_administrators_once_a_day_and_fails_the_run() {
    let mut w = watch().await;
    let platform_tenant = w.tenant("Jobs Platform").await;
    let tenant = w.tenant("Jobs Subscriber").await;
    w.subscribe(tenant, "ndis_papl", true).await;
    let operator = w.person(Some(platform_tenant), &["platform_admin"]).await;
    let admin = w.person(Some(tenant), &["company_admin"]).await;
    const ALERT: &str = "Rate watch: the NDIS price page could not be read";
    // the subscriber already knows a version, which a broken page must not change
    w.site.answer(
        PATH,
        200,
        page(&[("/media/8955/download?attachment", "NDIS support catalogue 2026-27")]),
    );
    w.check(day(2096, 3, 1)).await.unwrap();
    let known = w.known(tenant, "ndis_papl").await;
    assert!(known.is_some());

    {
        let _platform = w.platform(platform_tenant).await;
        // the page has moved
        w.site.answer(PATH, 404, "gone");
        let failed = w.check(day(2096, 3, 2)).await;
        assert_eq!(
            failed.err().as_deref(),
            Some("the NDIS page could not be used: HTTP 404")
        );
        let told = w.named(operator.id, ALERT).await;
        assert_eq!(told.len(), 1);
        let message = told[0].1.as_deref().unwrap();
        assert!(message.contains(PAGE) && message.contains("HTTP 404"), "{message}");
        // the same day again: the run fails again, but nobody is told twice
        assert!(w.check(day(2096, 3, 2)).await.is_err());
        assert_eq!(w.named(operator.id, ALERT).await.len(), 1);
        // the next day: the page is there, but nothing on it is a catalogue
        w.site
            .answer(PATH, 200, page(&[("/media/1/download", "Annual report 2026-27")]));
        let failed = w.check(day(2096, 3, 3)).await;
        assert_eq!(
            failed.err().as_deref(),
            Some("the NDIS page could not be used: no support catalogue file for a financial year was found on it")
        );
        assert_eq!(w.named(operator.id, ALERT).await.len(), 2);
    }
    // the subscribers' record shows it, and what they knew stands; they are not told of a broken page
    assert_eq!(
        w.logged(tenant, "ndis_papl").await,
        ["new_version_detected", "fetch_failed", "fetch_failed", "fetch_failed"]
    );
    assert_eq!(w.known(tenant, "ndis_papl").await, known);
    assert_eq!(w.titles(admin.id).await.len(), 1);
    let (reason,): (Option<String>,) = sqlx::query_as(
        "select detail->>'reason' from public.rate_update_check_log where tenant_id = $1 order by id desc limit 1",
    )
    .bind(tenant)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(reason.as_deref(), Some("no_link_found"));

    // fixed: the run succeeds and nobody is told anything
    w.site.answer(
        PATH,
        200,
        page(&[("/media/8955/download?attachment", "NDIS support catalogue 2026-27")]),
    );
    assert!(w.check(day(2096, 3, 4)).await.is_ok());
    assert_eq!(w.named(operator.id, ALERT).await.len(), 2);
    w.done(2096..=2096).await;
}

#[tokio::test]
async fn the_daily_job_runs_it_here() {
    let w = watch().await;
    let scheduled = Scheduled::new(w.state.clone());
    assert!(scheduled.has("check-rate-updates"));
    let (command,): (String,) =
        sqlx::query_as("select command from cron.job where jobname = 'check_rate_updates_daily'")
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(posted_function(&command), Some("check-rate-updates"));
    w.done(2097..=2097).await;
}
