// Participant & family round 3: documents + request a copy, statement re-send wording, accepting the
// service agreement, and nominating a family contact.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { PortalContext } from "@/lib/mobile-portal";
import {
  acceptanceLine, agreementTerm, docRequestTag, fileSize, lineDetail, nominationTag, statementResendMessage,
  validateAcceptance, validateDocRequest, validateNomination,
} from "@/lib/portal-docs";
import { nomineeEligibility, nomineeError, nomineeTypeLabel, validateNomineeForm } from "@/lib/legal-nominee";
import { statementKindLabel, statementMonthParam } from "@/lib/portal-plan";
import { requestStatusLabel, statementProblem, isDocumentRequest } from "@/lib/portal-requests";
import { statementEmail } from "../../supabase/functions/_shared/statement-email";

describe("portal-docs rules", () => {
  it("document requests", () => {
    expect(validateDocRequest("other", "  ")).toMatch(/which document/);
    expect(validateDocRequest("ndis_plan", "")).toBeNull();
    expect(validateDocRequest("ndis_plan", "x".repeat(1001))).toMatch(/1,000/);
    expect(docRequestTag({ status: "pending" }).tag).toBe("With the team");
    expect(docRequestTag({ status: "actioned" }).tag).toBe("Done");
    expect(docRequestTag({ status: "rejected" }).tag).toBe("Not approved");
  });
  it("file sizes", () => {
    expect(fileSize(null)).toBeNull();
    expect(fileSize(2048)).toBe("2 KB");
    expect(fileSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });
  it("statement re-send never claims delivery that didn't happen", () => {
    expect(statementResendMessage({ ok: true, delivery_configured: true, request_status: "actioned", emailed_to: "s@x.test" }).text).toBe("On its way to s@x.test.");
    const notSetUp = statementResendMessage({ ok: true, delivery_configured: false, request_status: "pending" });
    expect(notSetUp.text).toMatch(/email isn’t set up/);
    expect(notSetUp.text).not.toMatch(/on its way/i);
    expect(statementResendMessage({ ok: false }).ok).toBe(false);
  });
  it("agreement acceptance needs the full name and the confirmation", () => {
    expect(validateAcceptance("", "Sarah Mitchell", true)).toMatch(/full legal name/);
    expect(validateAcceptance("Sarah", "Sarah Mitchell", true)).toMatch(/as it is on the agreement: Sarah Mitchell/);
    expect(validateAcceptance("  sarah   MITCHELL ", "Sarah Mitchell", false)).toMatch(/Tick the box/);
    expect(validateAcceptance("sarah mitchell", "Sarah Mitchell", true)).toBeNull();
    expect(agreementTerm({ start: "2026-03-01", end: null })).toBe("1 Mar 2026 – no end date");
    expect(lineDetail({ description: "x", item_code: null, category: null, hours: 100, unit_price: 70.23, amount: 7023 })).toBe("100 h · $70.23/h · $7,023.00");
    expect(lineDetail({ description: "x", item_code: null, category: null, hours: 10 })).toBe("10 h");
  });
  it("legal name only: a preferred name is refused, for the participant and for a nominee", () => {
    // Sarah's preferred name is Sally; only the legal name on record signs.
    expect(validateAcceptance("Sally Mitchell", "Sarah Mitchell", true)).toMatch(/full legal name as it is on the agreement: Sarah Mitchell/);
    expect(validateAcceptance("Sally", "Sarah Mitchell", true)).not.toBeNull();
    // A nominee types their OWN recorded legal name — not their display name, not the participant's.
    expect(validateAcceptance("Karen Mitchell", "Karen Anne Mitchell", true, true)).toMatch(/your own full legal name as your provider recorded it: Karen Anne Mitchell/);
    expect(validateAcceptance("Sarah Mitchell", "Karen Anne Mitchell", true, true)).not.toBeNull();
    expect(validateAcceptance(" karen  anne MITCHELL", "Karen Anne Mitchell", true, true)).toBeNull();
    expect(acceptanceLine({ typed_name: "Karen Anne Mitchell", accepted_at: "x", role: "nominee", nominee_label: "NDIS plan nominee", on_behalf_of: "Sarah Mitchell" }, "2 Oct"))
      .toBe("Signed in the app by Karen Anne Mitchell (NDIS plan nominee) on behalf of Sarah Mitchell on 2 Oct.");
    expect(acceptanceLine({ typed_name: "Sarah Mitchell", accepted_at: "x" }, "2 Oct")).toBe("Signed in the app by Sarah Mitchell on 2 Oct.");
  });
  it("legal nominee rules (staff)", () => {
    expect(nomineeEligibility({ approval_status: "approved", is_active: true, access_scope: "full", access_scope_set_at: "2026-10-01" })).toBeNull();
    expect(nomineeEligibility({ approval_status: "approved", is_active: true, access_scope: "care", access_scope_set_at: "2026-10-01" })).toMatch(/full access first/);
    expect(nomineeEligibility({ approval_status: "approved", is_active: true, access_scope: "full", access_scope_set_at: null })).toMatch(/full access first/);
    expect(nomineeEligibility({ approval_status: "pending", is_active: false, access_scope: "full", access_scope_set_at: "x" })).toMatch(/active, approved/);
    expect(validateNomineeForm({ type: "", legalName: "Karen Anne Mitchell", evidence: "letter" })).toMatch(/what kind/);
    expect(validateNomineeForm({ type: "guardian", legalName: "K", evidence: "order" })).toMatch(/legal name/);
    expect(validateNomineeForm({ type: "guardian", legalName: "Karen Anne Mitchell", evidence: "  " })).toMatch(/evidence/);
    expect(validateNomineeForm({ type: "ndis_plan_nominee", legalName: "Karen Anne Mitchell", evidence: "NDIA letter" })).toBeNull();
    expect(nomineeTypeLabel("ndis_plan_nominee")).toBe("NDIS plan nominee");
    expect(nomineeError("not_authorised")).toMatch(/managers and admins/);
  });
  it("statement month and labels", () => {
    expect(statementMonthParam("2026-08")).toBe("2026-08-01");
    expect(statementMonthParam("2026-08-15")).toBe("2026-08-01");
    expect(statementMonthParam("2026-13")).toBeNull();
    expect(statementMonthParam("nope")).toBeNull();
    expect(statementKindLabel("aged_care")).toBe("Itemised services");
    expect(statementKindLabel("plan_managed")).toBe("Services by date");
  });
  it("nominations", () => {
    expect(validateNomination("W", "w@x.test", "")).toMatch(/full name/);
    expect(validateNomination("Wendy Cooper", "nope", "")).toMatch(/valid email/);
    expect(validateNomination("Wendy Cooper", "w@x.test", "Aunt")).toBeNull();
    expect(nominationTag({ status: "pending" }).tag).toBe("Waiting for approval");
    expect(nominationTag({ status: "denied" }).tag).toBe("Not approved");
  });
  it("staff labels for the new request kinds", () => {
    expect(isDocumentRequest("document_copy")).toBe(true);
    expect(isDocumentRequest("service")).toBe(false);
    expect(requestStatusLabel({ status: "actioned", request_type: "statement_resend", payload: { auto_completed: true } })).toBe("Auto-completed");
    expect(requestStatusLabel({ status: "actioned", request_type: "document_copy", payload: {} })).toBe("Actioned");
    expect(statementProblem({ email_problem: "email_delivery_not_configured" })).toMatch(/isn’t set up/);
    expect(statementProblem({})).toBeNull();
  });
  it("statement email: escaped; plan-managed has no dollars; aged care never says invoice", () => {
    const rows = [{ date: "2026-07-03", service: "<b>Community</b>", worker: "Alice", hours: 3, amount: 150 }];
    const self = statementEmail({ rows, funding: "self_managed", label: "x", monthLabel: "July 2026", provider: "Harbour Care", person: "Sarah" });
    expect(self.html).toContain("&lt;b&gt;Community&lt;/b&gt;");
    expect(self.html).toContain("$150.00");
    expect(self.subject).toBe("Harbour Care — July 2026 statement");
    const pm = statementEmail({ rows, funding: "plan_managed", label: "x", monthLabel: "July 2026", provider: "Harbour Care", person: "Sarah" });
    expect(pm.html + pm.text).not.toContain("$");
    const aged = statementEmail({ rows: [{ ...rows[0], amount: null }], funding: "aged_care", label: "x", monthLabel: "July 2026", provider: "Harbour Care", person: "Sarah" });
    expect(aged.html + aged.text).not.toMatch(/invoice/i);
  });
});

let ctx: PortalContext;
vi.mock("@/components/mobile/PortalLayout", () => ({ usePortal: () => ctx }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", email: "sarah@example.test" }, signOut: vi.fn() }) }));
const ok = <T,>(data: T) => ({ data, isLoading: false, isError: false, refetch: vi.fn() });
const fail = () => ({ data: undefined, isLoading: false, isError: true, refetch: vi.fn() });
const actions: Record<string, { mutate: ReturnType<typeof vi.fn>; isPending: boolean }> = {};
const portalFn = vi.fn();
let docs: unknown;
let agreement: unknown;
let docsFail = false;
let statement: unknown;
let statementFail = false;
const printHtml = vi.fn();
vi.mock("@/lib/print-html", () => ({ printHtml: (...a: unknown[]) => printHtml(...a) }));
// P11's calendar link card and video-call list fetch on their own (tested in calendar-feed.test.tsx); stubbed here
vi.mock("@/components/calendar/TelehealthLinks", () => ({ TelehealthLinks: () => null }));
vi.mock("@/components/calendar/CalendarFeedCard", () => ({ CalendarFeedCard: () => null }));
vi.mock("@/hooks/use-mobile-portal", () => ({
  usePortalDocuments: () => (docsFail ? fail() : ok(docs)),
  usePortalAgreement: () => ok(agreement),
  usePortalStatement: () => (statementFail ? fail() : ok(statement)),
  useFamilyNominations: () => ok([{ id: "n1", name: "Wendy Cooper", email: "wendy@x.test", relationship: "Aunt", status: "pending", nominated_at: "2026-10-01T00:00:00Z", decided_at: null }]),
  useChangeRequests: () => ok([]),
  usePortalAction: (fn: string) => (actions[fn] ??= { mutate: vi.fn(), isPending: false }),
  portalFn: (...a: unknown[]) => portalFn(...a),
}));

import Documents from "@/pages/mobile/portal/Documents";
import Agreement from "@/pages/mobile/portal/Agreement";
import Settings from "@/pages/mobile/portal/Settings";
import Statement from "@/pages/mobile/portal/Statement";

const participant: PortalContext = {
  role: "participant", name: "Sarah Mitchell", scope: "full", client: { id: "c1", name: "Sarah Mitchell", first_name: "Sarah" },
  funding: "self_managed", coordinator: "Grace Kim", brand: { provider_name: "Harbour Care", logo_url: null, brand_color: null },
  family: [], consent_pending: [],
};
const fullFamily: PortalContext = { ...participant, role: "family", name: "Karen Mitchell", scope: "full", notes_shared: true };
const careFamily: PortalContext = { ...fullFamily, scope: "care" };
const at = (el: React.ReactNode) => render(<MemoryRouter>{el}</MemoryRouter>);

beforeEach(() => { Object.keys(actions).forEach((k) => delete actions[k]); portalFn.mockReset(); printHtml.mockReset(); docsFail = false; statementFail = false; });

describe("documents screen", () => {
  it("lists shared documents, opens one through the signed-link function, and asks for a copy", async () => {
    ctx = participant;
    docs = { allowed: true, documents: [{ id: "d1", name: "NDIS plan 2026.pdf", type: "general", mime: "application/pdf", size: 2048, shared_at: "2026-09-30T00:00:00Z", created_at: "2026-09-30T00:00:00Z" }],
      requests: [{ id: "r1", kind: "statement_resend", status: "actioned", message: "Statement re-send — August 2026", document_kind: null, month: "2026-08-01", decision_note: "Emailed to sarah@example.test", created_at: "2026-09-30T00:00:00Z", reviewed_at: null, mine: true }] };
    portalFn.mockRejectedValue(new Error("document_not_found"));
    at(<Documents />);
    expect(screen.getByText("NDIS plan 2026.pdf")).toBeTruthy();
    expect(screen.getByText("Statement re-send — August 2026")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open NDIS plan 2026.pdf" }));
    expect(portalFn).toHaveBeenCalledWith("mportal-document-url", { document_id: "d1" });
    fireEvent.click(screen.getByText("Ask for a document"));
    fireEvent.click(screen.getByRole("radio", { name: "Something else" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(actions.mportal_request_document?.mutate ?? vi.fn()).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Which document do you need?"), { target: { value: "Last OT report" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(actions.mportal_request_document.mutate).toHaveBeenCalledWith({ _kind: "other", _note: "Last OT report" });
  });
  it("care-updates-only family see why, not an empty list", () => {
    ctx = careFamily; docs = { allowed: false };
    at(<Documents />);
    expect(screen.getByText(/shared with family contacts who have full access/)).toBeTruthy();
    expect(screen.queryByText("Shared with you")).toBeNull();
  });
  it("a load failure is an error, never an empty state", () => {
    ctx = participant; docsFail = true;
    at(<Documents />);
    expect(screen.getByText("Couldn’t load your documents")).toBeTruthy();
    expect(screen.queryByText(/Nothing has been shared yet/)).toBeNull();
  });
});

const sentAgreement = {
  allowed: true, can_sign: true, client_name: "Sarah Mitchell", provider: "Harbour Care", money_shown: true, acceptance: null,
  agreement: { id: "a2", status: "sent", version: 2, start: "2026-03-01", end: "2027-02-28", sent_at: "2026-10-01T00:00:00Z", signed_at: null, notes: null, is_variation: true, value: 12000,
    lines: [{ description: "Community access", item_code: "04_104_0125_6_1", category: null, hours: 100, unit_price: 70.23, amount: 7023 }] },
};

describe("agreement screen", () => {
  it("participant signs with typed name + confirmation", () => {
    ctx = participant; agreement = sentAgreement;
    at(<Agreement />);
    expect(screen.getByText("Community access")).toBeTruthy();
    expect(screen.getByText("Total agreed value $12,000.00")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Type your full legal name/), { target: { value: "Sarah Mitchell" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    expect(actions.mportal_accept_agreement?.mutate ?? vi.fn()).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/I have read this service agreement/));
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    expect(actions.mportal_accept_agreement.mutate).toHaveBeenCalledWith({ _agreement_id: "a2", _typed_name: "Sarah Mitchell", _confirm: true });
  });
  it("full-access family can read but not sign", () => {
    ctx = fullFamily; agreement = { ...sentAgreement, can_sign: false };
    at(<Agreement />);
    expect(screen.getByText("Community access")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign the agreement" })).toBeNull();
    expect(screen.getByText(/Waiting for Sarah to sign it/)).toBeTruthy();
  });
  it("a signed agreement shows the app acceptance", () => {
    ctx = participant;
    agreement = { ...sentAgreement, agreement: { ...sentAgreement.agreement, status: "signed", signed_at: "2026-10-02T00:00:00Z" }, acceptance: { typed_name: "Sarah Mitchell", accepted_at: "2026-10-02T00:00:00Z" } };
    at(<Agreement />);
    expect(screen.getByText(/Signed in the app by Sarah Mitchell on 2 Oct/)).toBeTruthy();
  });
});

describe("agreement screen — owner decisions", () => {
  it("plan-managed participants see the prices on what they sign", () => {
    ctx = { ...participant, funding: "plan_managed" }; agreement = sentAgreement;
    at(<Agreement />);
    expect(screen.getByText(/\$70\.23\/h/)).toBeTruthy();
    expect(screen.getByText("Total agreed value $12,000.00")).toBeTruthy();
    expect(screen.getByText(/Your plan manager pays Harbour Care for these supports at the prices above/)).toBeTruthy();
    expect(screen.queryByText(/Prices go to your plan manager/)).toBeNull();
  });
  it("participant: preferred name is refused before the call", () => {
    ctx = participant; agreement = { ...sentAgreement, signer: { role: "participant", legal_name: "Sarah Mitchell" } };
    at(<Agreement />);
    fireEvent.change(screen.getByLabelText(/Type your full legal name \(Sarah Mitchell\)/), { target: { value: "Sally Mitchell" } });
    fireEvent.click(screen.getByLabelText(/I have read this service agreement/));
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    expect(actions.mportal_accept_agreement?.mutate ?? vi.fn()).not.toHaveBeenCalled();
  });
  it("a recorded legal nominee signs with their own legal name", () => {
    ctx = fullFamily;
    agreement = { ...sentAgreement, can_sign: true, signer: { role: "nominee", legal_name: "Karen Anne Mitchell", nominee_type: "ndis_plan_nominee", nominee_label: "NDIS plan nominee", on_behalf_of: "Sarah Mitchell" } };
    at(<Agreement />);
    expect(screen.getByText("Sign for Sarah Mitchell")).toBeTruthy();
    expect(screen.getByText(/recorded you as Sarah Mitchell’s NDIS plan nominee/)).toBeTruthy();
    const name = screen.getByLabelText(/Type your own full legal name \(Karen Anne Mitchell\)/);
    fireEvent.click(screen.getByLabelText(/agree to it on behalf of Sarah Mitchell/));
    fireEvent.change(name, { target: { value: "Karen Mitchell" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    expect(actions.mportal_accept_agreement?.mutate ?? vi.fn()).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "Sarah Mitchell" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    expect(actions.mportal_accept_agreement?.mutate ?? vi.fn()).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "Karen Anne Mitchell" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    expect(actions.mportal_accept_agreement.mutate).toHaveBeenCalledWith({ _agreement_id: "a2", _typed_name: "Karen Anne Mitchell", _confirm: true });
  });
  it("signed by a nominee says so", () => {
    ctx = participant;
    agreement = { ...sentAgreement, agreement: { ...sentAgreement.agreement, status: "signed", signed_at: "2026-10-02T00:00:00Z" },
      acceptance: { typed_name: "Karen Anne Mitchell", accepted_at: "2026-10-02T00:00:00Z", role: "nominee", nominee_label: "NDIS plan nominee", on_behalf_of: "Sarah Mitchell" } };
    at(<Agreement />);
    expect(screen.getByText(/by Karen Anne Mitchell \(NDIS plan nominee\) on behalf of Sarah Mitchell/)).toBeTruthy();
  });
});

const atMonth = (el: React.ReactNode, path: string) => render(
  <MemoryRouter initialEntries={[path]}><Routes><Route path="/m/:who/statement/:month" element={el} /></Routes></MemoryRouter>,
);
const rows = [{ date: "2026-08-03", service: "Community access", worker: "Alice Ng", hours: 3, amount: 210.69 }];

describe("statement in the app", () => {
  it("participant reads the statement, prints it and can still have it emailed", async () => {
    ctx = participant; statement = { month: "2026-08-01", funding: "self_managed", rows };
    printHtml.mockResolvedValue(undefined);
    portalFn.mockResolvedValue({ ok: true, delivery_configured: true, request_status: "actioned", emailed_to: "sarah@example.test" });
    atMonth(<Statement />, "/m/p/statement/2026-08");
    expect(screen.getByText("August 2026 statement")).toBeTruthy();
    expect(screen.getByText("Community access")).toBeTruthy();
    expect(screen.getAllByText("$210.69").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Print or save as PDF" }));
    expect(printHtml).toHaveBeenCalledTimes(1);
    const html = String(printHtml.mock.calls[0][0]);
    expect(html).toContain("August 2026 statement");
    expect(html).toContain("$210.69");
    await waitFor(() => expect((screen.getByRole("button", { name: "Email it to me" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Email it to me" }));
    expect(portalFn).toHaveBeenCalledWith("mportal-statement-resend", { month: "2026-08-01" });
  });
  it("full-access family can read and print; plan-managed shows no dollar figures", () => {
    ctx = { ...fullFamily, funding: "plan_managed" }; statement = { month: "2026-08-01", funding: "plan_managed", rows: [{ ...rows[0], amount: null }] };
    atMonth(<Statement />, "/m/f/statement/2026-08");
    expect(screen.getByText("Community access")).toBeTruthy();
    expect(screen.queryByText(/\$/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Print or save as PDF" }));
    expect(String(printHtml.mock.calls[0][0])).not.toContain("$");
  });
  it("a load failure is an error, never an empty statement", () => {
    ctx = participant; statementFail = true;
    atMonth(<Statement />, "/m/p/statement/2026-08");
    expect(screen.getByText("Couldn’t load the statement")).toBeTruthy();
    expect(screen.queryByText(/No completed services/)).toBeNull();
  });
  it("care-updates-only family are sent away", () => {
    ctx = careFamily; statement = { month: "2026-08-01", funding: "self_managed", rows };
    atMonth(<Statement />, "/m/f/statement/2026-08");
    expect(screen.queryByText("Community access")).toBeNull();
  });
});

describe("nominating a family contact", () => {
  it("shows pending nominations and files a new one", () => {
    ctx = participant; at(<Settings />);
    expect(screen.getByText("Wendy Cooper")).toBeTruthy();
    expect(screen.getByText("Waiting for approval")).toBeTruthy();
    fireEvent.click(screen.getByText("Nominate a family member or carer"));
    fireEvent.change(screen.getByLabelText("Their full name"), { target: { value: "Tom Cooper" } });
    fireEvent.change(screen.getByLabelText(/Their email/), { target: { value: "tom@x.test" } });
    fireEvent.change(screen.getByLabelText(/How they’re related/), { target: { value: "Uncle" } });
    fireEvent.click(screen.getByRole("button", { name: "Nominate" }));
    expect(actions.mportal_nominate_family.mutate).toHaveBeenCalledWith({ _name: "Tom Cooper", _email: "tom@x.test", _relationship: "Uncle", _note: null });
  });
  it("family contacts can't nominate, and care-only family get no Documents link", () => {
    ctx = careFamily; at(<Settings />);
    expect(screen.queryByText("Nominate a family member or carer")).toBeNull();
    expect(screen.queryByText("Documents")).toBeNull();
  });
});
