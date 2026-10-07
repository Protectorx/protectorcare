// Public website (desktop browser): home + header navigation, pricing & Contact sales, Knowledge Hub,
// careers (published role → application), demo request, contact form, signup (Turnstile unconfigured),
// and /join business registration incl. the BR-1 "registered provider → choose a plan" route.
import { checkPage, fx, navLinks, settle, snap, test, expect } from "../support/fixtures";
import { sqlJson } from "../support/env";

const stamp = () => Date.now().toString(36);

test.describe("public website", () => {
  test("home and every header/footer destination render", async ({ page, watch }, info) => {
    test.setTimeout(15 * 60_000);
    await checkPage(page, watch, info, "/", "public-home", { expectText: /Your NDIS plan, in your hands/ });
    const links = (await navLinks(page, "header, footer")).filter((l) => !/^\/(login|signup|m\/|dashboard)/.test(l.href) && !l.href.includes("#"));
    expect(links.length).toBeGreaterThan(5);
    for (const l of links) {
      await test.step(`public → ${l.href}`, async () => {
        await checkPage(page, watch, info, l.href, `public${l.href}`, { expectPath: (/^\/(referrals|bills)/.test(l.href) ? /.*/ : l.href.split("?")[0]) as string | RegExp });
      });
    }
  });

  test("software pricing: Contact sales creates a sales enquiry", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/software/pricing", "public-software-pricing", { expectText: /per-worker pricing/i });
    await page.getByRole("button", { name: "Contact sales" }).first().click();
    const email = `sales.${stamp()}@e2e.test`;
    await page.locator("#demo-name").fill("E2E Sally Sales");
    await page.locator("#demo-company").fill("E2E Enterprise Prospect");
    await page.locator("#demo-email").fill(email);
    await page.locator("#demo-phone").fill("+61 400 000 001");
    await page.locator("#demo-message").fill("E2E: 400 workers, interested in Enterprise");
    await snap(page, info, "public-contact-sales-form");
    await page.getByRole("dialog").getByRole("button", { name: /submit|send|contact|request/i }).last().click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/sales team has your enquiry/);
    await snap(page, info, "public-contact-sales-sent");
    const rows = sqlJson<{ n: number }>(`select count(*)::int n from public.demo_requests where lower(email) = '${email}'`);
    expect(rows[0].n, "enquiry stored").toBe(1);
  });

  test("software pricing: Book a demo is saved and says email isn't set up", async ({ page }, info) => {
    await page.goto("/software/pricing");
    await settle(page);
    await page.getByRole("button", { name: "Book a demo" }).first().click();
    const email = `demo.${stamp()}@e2e.test`;
    await page.locator("#demo-name").fill("E2E Dana Demo");
    await page.locator("#demo-company").fill("E2E Small Provider");
    await page.locator("#demo-email").fill(email);
    await page.locator("#demo-phone").fill("+61 400 000 002");
    await page.getByRole("dialog").getByRole("button", { name: /submit|send|request|book/i }).last().click();
    const toast = page.locator("[data-sonner-toast]").first();
    await expect(toast).toBeVisible();
    await snap(page, info, "public-demo-request");
    // SES is not configured locally: the honest answer is the warning, not "we emailed you".
    await expect(toast).toContainText(/email delivery isn't set up|could not be sent|queued/);
    expect(sqlJson<{ n: number }>(`select count(*)::int n from public.demo_requests where lower(email) = '${email}'`)[0].n).toBe(1);
  });

  test("Knowledge Hub article opens", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/knowledge", "public-knowledge", { expectText: /NDIS Knowledge Hub/ });
    const first = page.locator("a[href^='/knowledge/']").first();
    const href = await first.getAttribute("href");
    await checkPage(page, watch, info, href!, "public-knowledge-article");
    await expect(page.locator("h1").first()).toBeVisible();
  });

  test("careers: the published role is listed and takes an application", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/careers", "public-careers");
    await checkPage(page, watch, info, "/jobs/listings", "public-job-listings", { expectText: "E2E Support Coordinator" });
    await page.getByText("E2E Support Coordinator").first().click();
    await settle(page);
    await snap(page, info, "public-job-detail");
    const email = `applicant.${stamp()}@e2e.test`;
    await page.getByLabel("Your name").fill("E2E Andy Applicant");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel(/Tell us about your experience/).fill("E2E: five years coordinating NDIS supports.");
    await page.locator("#apply").getByRole("button").last().click();
    await expect(page.getByText(/received it|Thank|got your/i).first()).toBeVisible();
    await snap(page, info, "public-job-applied");
    expect(sqlJson<{ n: number }>(`select count(*)::int n from public.applicants where lower(email) = '${email}'`)[0].n, "applicant on the position").toBe(1);
  });

  test("contact form is submitted", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/contact", "public-contact");
    await page.getByLabel(/Your name/).fill("E2E Connie Contact");
    await page.getByLabel(/^Email/).fill(`contact.${stamp()}@e2e.test`);
    await page.getByLabel(/How can we help/).fill("E2E: question about plan management");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText(/received it|Thanks|got your message/i).first()).toBeVisible();
    await snap(page, info, "public-contact-sent");
  });

  test("signup with Turnstile unconfigured creates the account and continues to onboarding", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/signup", "public-signup");
    const email = `signup.${stamp()}@e2e.test`;
    await page.getByLabel("Full name").fill("E2E Sid Signup");
    await page.getByLabel("Company name").fill("E2E Signup Care");
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Password").fill(fx().password);
    await page.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: "Create account" }).click();
    await page.waitForTimeout(4000);
    await snap(page, info, "public-signup-submitted");
    expect(sqlJson<{ n: number }>(`select count(*)::int n from auth.users where email = '${email}'`)[0].n, "auth user created").toBe(1);
    await expect(page.locator("[data-sonner-toast][data-type=error]")).toHaveCount(0);
  });

  test("/join: subcontractor registers; a registered provider is routed to plans", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/join", "public-join", { expectText: "Join ProtectorCare" });
    const open = async () => {
      await page.locator("div", { has: page.getByRole("heading", { name: "Provider" }) }).getByRole("button", { name: "Register your business" }).last().click();
    };
    // 1) Unregistered provider → PRTCAS subcontractor registration (pending review).
    await open();
    const legal = `E2E Join Unregistered ${stamp()} Pty Ltd`;
    await page.getByRole("dialog").locator("input").nth(0).fill(legal);
    await page.getByRole("dialog").locator("input[type=email]").fill(`join.${stamp()}@e2e.test`);
    await page.getByRole("dialog").getByRole("button", { name: "Submit registration" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Registration submitted/);
    await snap(page, info, "public-join-submitted");
    const [ent] = sqlJson<{ status: string; entity_type: string }>(`select status, entity_type from public.business_entities where legal_name = '${legal}'`);
    expect(ent?.entity_type).toBe("provider");

    // 2) A provider that gives a registration number is not a subcontractor → choose a plan (/pricing?registered=1).
    await page.goto("/join?as=provider");
    await settle(page);
    await page.getByRole("dialog").locator("input").nth(0).fill(`E2E Join Registered ${stamp()} Pty Ltd`);
    await page.getByRole("dialog").locator("input[type=email]").fill(`joinreg.${stamp()}@e2e.test`);
    await page.locator("#join-reg").fill("4050012345");
    await page.getByRole("dialog").getByRole("button", { name: "Submit registration" }).click();
    await page.waitForURL(/\/pricing\?registered=1/, { timeout: 30_000 });
    await settle(page);
    await snap(page, info, "public-join-registered-to-plans");
  });
});
