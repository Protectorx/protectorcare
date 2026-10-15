// G18 — Portals: worker-app / client-portal suspension shows on the row without touching the record,
// and the toast never claims a change the server did not make.
import { describe, expect, it } from "vitest";
import { clientRows, workerRows } from "@/lib/portal-users";
import { portalAccessError, portalAccessToast } from "@/lib/portal-access";
import { syncOutcome } from "@/pages/subcontractor/format";

describe("portal rows", () => {
  const emp = { id: "e1", full_name: "Wendy", position: null, user_id: "u1", is_active: true, email: "w@x" };
  it("a suspended worker app reads as Suspended with the record unchanged", () => {
    const [r] = workerRows([emp], [], new Date(), new Map([["e1", { employee_id: "e1", has_pin: true, suspended: true }]]));
    expect(r).toMatchObject({ status: "Suspended", portalSuspended: true, appSetUp: true });
    expect(r.access).toContain("employee record unchanged");
  });
  it("an active worker without a PIN says the app is not set up", () => {
    const [r] = workerRows([emp], [], new Date(), new Map([["e1", { employee_id: "e1", has_pin: false, suspended: false }]]));
    expect(r).toMatchObject({ status: "Active", appSetUp: false });
    expect(r.access).toBe("Portal login · worker app not set up");
  });
  it("a deactivated employee stays 'Deactivated', not a portal suspension", () => {
    const [r] = workerRows([{ ...emp, is_active: false }], [], new Date(), new Map([["e1", { employee_id: "e1", has_pin: true, suspended: true }]]));
    expect(r.portalSuspended).toBe(false);
    expect(r.access).toBe("Deactivated — no portal access");
  });
  it("without app status (non-manager) rows read as before", () => {
    const [r] = workerRows([emp], []);
    expect(r).toMatchObject({ status: "Active", access: "Portal + mobile app" });
  });
  it("a suspended client portal reads as Suspended while the client stays active", () => {
    const c = { id: "c1", name: "Margaret", segment: "aged_care", plan_management_type: null, user_id: "u2", email: "m@x", status: "active" };
    const [r] = clientRows([c], new Map(), new Set(["c1"]));
    expect(r).toMatchObject({ status: "Suspended", portalSuspended: true });
    expect(r.access).toContain("client record unchanged");
  });
});

describe("portal access copy", () => {
  it("only real changes are successes", () => {
    expect(portalAccessToast("worker_app", "Wendy", "suspended").ok).toBe(true);
    expect(portalAccessToast("client_portal", "Margaret", "removed").text).toContain("send a new invite");
    expect(portalAccessToast("worker_app", "Wendy", "not_suspended").ok).toBe(false);
    expect(portalAccessToast("worker_app", "Wendy", "").ok).toBe(false);
  });
  it("maps server errors", () => {
    expect(portalAccessError("not_authorised")).toContain("managers and admins");
    expect(portalAccessError("no_portal_login")).toContain("no portal login");
    expect(portalAccessError("boom")).toContain("couldn’t be changed");
  });
  it("accounting sync toast flags failures", () => {
    expect(syncOutcome({ pushed: 0, pushErrors: ["INV-SC-001: Xero did not accept the invoice"] }).kind).toBe("warning");
  });
});
