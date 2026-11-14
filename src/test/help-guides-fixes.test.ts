// The false claims the help guides used to make, kept out for good (design §3.5, GAP-001/002/003/023/039/040).
// Each guide's checks already pin the UI text a step relies on (help-guides.test.ts); this file pins what
// the guides must NOT say, and the few facts the fixes added, so a later edit cannot put a claim back.
import { describe, it, expect } from "vitest";
import { HELP_GUIDES } from "@/lib/help/guides";
import type { HelpGuide } from "@/lib/help/guide-types";

const byId = (id: string): HelpGuide => {
  const g = HELP_GUIDES.find((x) => x.id === id);
  if (!g) throw new Error(`guide ${id} is missing`);
  return g;
};

/** Everything a reader can see in a guide, lower-cased. */
const textOf = (g: HelpGuide): string =>
  [g.title, g.summary, g.lead ?? "", ...g.steps.map((s) => s.text), ...(g.notes ?? []), ...(g.when ?? []),
    ...(g.errors ?? []).flatMap((e) => [e.message, e.meaning, e.fix])].join("\n").toLowerCase();
const ALL = HELP_GUIDES.map((g) => [g.id, textOf(g)] as const);

describe("help guides: claims that are false must not come back", () => {
  it.each([
    ["no email is sent by an invite", "they get an email"],
    ["App Store is not a sidebar item for everyone", "in the left sidebar, open app store"],
    ["the phone cannot attach a receipt", "receipt is required"],
    ["the phone app does edit details", "can't be edited in the app"],
    ["adding an employee does not invite through Settings → Team", "invite them from settings → team"],
    // Integration (WPZ) fixes, from the documentation packages' verified gaps.
    ["the notification switches stop notifications (nothing reads them: NEW-shared-31)", "turn each notification on or off"],
    ["Sync from NDIA loads the official price list (it only says where to download it: NEW-staff-admin-finance-23)", "sync from ndia (the official price list)"],
    ["a bank or super change waits for the next pay run (it applies 24 hours after approval)", "from the next pay run"],
  ])("no guide says %s", (_why, phrase) => {
    for (const [id, text] of ALL) expect(text, id).not.toContain(phrase);
  });

  it("no step tells everyone to open Client Management or Helpdesk from the left sidebar (managers have no such link)", () => {
    for (const g of HELP_GUIDES) {
      for (const st of g.steps) {
        expect(st.text.toLowerCase(), g.id).not.toMatch(/^in the left sidebar, open (client management|helpdesk)/);
      }
    }
  });

  it("invite-team-member says plainly that Settings → Team sends nothing, and gives the routes that work", () => {
    const g = byId("invite-team-member");
    expect(g.version).toBeGreaterThanOrEqual(2);
    expect(g.title).toBe("Give a colleague access (what works today)");
    expect(g.lead).toBe("Invite on Settings → Team doesn't send an email yet — nothing reaches them.");
    const t = textOf(g);
    expect(t).toContain("add role...");
    expect(t).toContain("invite to mobile");
    expect(t).toContain("contact protectorcare support");
  });

  it("enable-module goes through the Settings menu at the bottom of the sidebar", () => {
    const g = byId("enable-module");
    expect(g.version).toBeGreaterThanOrEqual(2);
    expect(g.steps[0].text).toContain("click your name (the Settings menu) and choose App Store");
    expect(g.checks.some((c) => c.text === 'aria-label="Settings menu"')).toBe(true);
    expect((g.errors ?? []).map((e) => e.message)).toEqual(expect.arrayContaining(["Cannot uninstall: {modules} depend on this module", "{Module} is not switched on"]));
  });

  it.each(["add-prices", "create-client", "create-shift", "cancel-shift", "remove-client"])(
    "%s gives managers the Ctrl+K way into Client Management",
    (id) => {
      const g = byId(id);
      expect(g.steps[0].text).toContain("Company admins: in the left sidebar, open Client Management.");
      expect(g.steps[0].text).toContain("Managers: press Ctrl+K (⌘K on a Mac) and choose Client Management under Navigation.");
      expect(g.steps[0].route).toBe("/client-management");
      expect(g.checks.some((c) => c.text === 'heading="Navigation"')).toBe(true);
    },
  );

  it("log-helpdesk-request gives managers the Ctrl+K way into Helpdesk", () => {
    const g = byId("log-helpdesk-request");
    expect(g.steps[0].text).toContain("Managers: press Ctrl+K (⌘K on a Mac) and choose Helpdesk under Navigation.");
  });

  it("add-employee says an employee has no login until invited to mobile", () => {
    const t = textOf(byId("add-employee"));
    expect(t).toContain("doesn't give them a login");
    expect(t).toContain("invite to mobile");
    expect(t).toContain("police check");
  });

  it("mobile-expense-claim says the phone cannot attach a receipt, and names the real categories", () => {
    const g = byId("mobile-expense-claim");
    expect(g.lead).toContain("The phone can't attach a receipt.");
    const t = textOf(g);
    for (const c of ["client activity", "consumables", "parking"]) expect(t).toContain(c);
    expect(t).toContain("travel km");
  });

  it("mobile-my-details describes the controls that exist on the phone", () => {
    const t = textOf(byId("mobile-my-details"));
    for (const label of ["change mobile or email", "add missing details", "change address", "save details", "save address"]) expect(t).toContain(label);
  });

  it("the account guides are also for the worker portal", () => {
    for (const id of ["turn-on-mfa", "turn-off-mfa", "update-my-details", "change-password", "notification-preferences", "dark-mode"]) {
      expect(byId(id).personas, id).toEqual(["worker"]);
    }
  });

  it("approve-timesheets and mobile-request-leave carry their added notes", () => {
    expect(textOf(byId("approve-timesheets"))).toContain("manual entries");
    expect(textOf(byId("approve-timesheets"))).toContain("locks the week");
    expect(textOf(byId("mobile-request-leave"))).toContain("annual, personal and fdv");
  });

  it("integration fixes: who can save company details, the Employees module, bank and super timing", () => {
    // Only a company admin's Save is stored (NEW-staff-admin-setup-42).
    expect(byId("update-company-details").roles).toEqual(["company_admin"]);
    // Employees (and Invite to mobile) exists only with the hr module on.
    expect(textOf(byId("invite-team-member"))).toContain("only when your organisation has the employees module switched on");
    expect(textOf(byId("mobile-change-bank"))).toContain("24 hours after approval");
    expect(textOf(byId("notification-preferences"))).toContain("doesn't stop it yet");
  });

  it("every guide this package changed has a raised version", () => {
    const MIN: Record<string, number> = {
      "turn-on-mfa": 3, "turn-off-mfa": 3, "update-my-details": 2, "change-password": 2, "notification-preferences": 3, "dark-mode": 2,
      "invite-team-member": 3, "enable-module": 2, "add-prices": 3, "create-client": 2, "create-shift": 3, "cancel-shift": 2, "remove-client": 2,
      "add-employee": 2, "approve-timesheets": 2, "log-helpdesk-request": 2, "mobile-request-leave": 2, "mobile-expense-claim": 2, "mobile-my-details": 2,
      // Raised by the integration fixes (with notification-preferences, invite-team-member and add-prices above).
      "update-company-details": 2, "mobile-change-bank": 2,
    };
    for (const [id, v] of Object.entries(MIN)) expect(byId(id).version, id).toBeGreaterThanOrEqual(v);
  });
});
