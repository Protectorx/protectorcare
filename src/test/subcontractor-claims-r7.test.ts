// FIXES7 on the Shift authorisations card, with real round-7 bodies (fix7-ui/probe/r7_probe.sql, a rolled-back probe on
// the branch's database; the R7_* constants below are its captures, checked equal by fix7-ui/vt/fixtures7.py):
//   D23 a support item padded with a tab, or with no-break spaces and a BOM, is listed as the price-guide item it names,
//       signed from the card with that item, and billed once on it; padding added after the list was read still signs;
//       a change of letter case is a changed item (item_changed); price-guide names are tidied by the same rule (B03).
//   D21 the coordinator signed the $200 roster, the visit then took 1.8 h: PRTCAS, shown $180, signs, and the server
//       clears the coordinator's sign-off (it covered another amount) - the card says the coordinator must sign again,
//       never that the sign-off simply went through; the coordinator's fresh $180 sign-off bills $180. In between, the
//       completion wizard's billing call is refused in words it already has.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement as h, type ReactNode } from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  authorizeShiftArgs, authShiftAmount, authShiftItem, seenShiftItem, seenTotal, shiftAuthErrorToast, shiftAuthToast,
  type AuthShift, type ReviewClaim,
} from "@/lib/subcontractor-claims";

// ── Page harness (as in subcontractor-claims.test.ts) ────────────────────────────────────────────────────────────────
type Res = { data: unknown; error: { message: string } | null };
const rpc: Record<string, Res> = {};
let operator = false;
const chain = (): Record<string, unknown> => {
  const c: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "maybeSingle"]) c[m] = () => c;
  c.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok, bad);
  return c;
};
const dbRpcMock = vi.fn(async (fn: string, _args?: Record<string, unknown>): Promise<Res> => rpc[fn] ?? { data: [], error: null });
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: () => chain() }, dbRpc: (fn: string, args?: Record<string, unknown>) => dbRpcMock(fn, args) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1", is_platform: true }, aal: { current: "aal1" } }) }));
vi.mock("@/hooks/use-prtcas-operator", () => ({ usePrtcasOperator: () => operator }));
vi.mock("@/components/admin/Tier2StepUp", () => ({
  Tier2StepUp: () => null, useTier2Policy: () => ({ data: { dual_factor: false }, isError: false, isLoading: false }),
}));
vi.mock("react-helmet-async", () => ({ Helmet: () => null }));
vi.mock("@/components/ModuleHeader", () => ({ ModuleHeader: ({ title }: { title: string }) => h("h1", null, title) }));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

import { completionBillingToast } from "@/lib/billing-week";
import SubcontractorClaims from "@/pages/SubcontractorClaims";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrap = (children: ReactNode) => h(QueryClientProvider, { client: qc }, h(MemoryRouter, null, children));
  return render(wrap(h(SubcontractorClaims)));
}

// ── Real round-7 bodies (fix7-ui/probe/r7_probe.out) ─────────────────────────────────────────────────────────────────
const R7_IDS = {"t_bn": "4977d532-b1c7-4c9d-9e58-19c46553141c", "t_pn": "642070fb-0d0e-4a3b-b5f5-a2511dcec163", "q_dec": "f0345896-2258-4920-88cd-64c883c0d0b4", "rs_ok": "ee946975-46c1-457f-9aca-4ef83ae0f062", "t_pad": "49a26a3e-d75e-492a-869f-9cb61d60fb1f", "t_tab": "05d5464c-f36d-4fd6-af80-3492ed3c99d8", "rs_aud": "6f6e38a8-8ec4-4d45-9742-0aa802eb7917", "t_case": "26879fa9-22f5-4fe3-8c4a-73fa4e31ca67", "t_nbsp": "6f75afdd-2318-4a72-af04-b273a744e18f", "rs_two1": "46e3d466-943c-4d01-9b98-2dd9dc9135a1", "rs_two2": "17ef538f-fda6-48ec-9744-aba99a7e0327"};
const R7_T_QUEUE = [{"unit": "H", "hours": 2.00, "total": 200.00, "status": "completed", "end_time": "11:00:00", "shift_id": "05d5464c-f36d-4fd6-af80-3492ed3c99d8", "shift_date": "2026-10-20", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "completed", "end_time": "11:00:00", "shift_id": "6f75afdd-2318-4a72-af04-b273a744e18f", "shift_date": "2026-10-21", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "49a26a3e-d75e-492a-869f-9cb61d60fb1f", "shift_date": "2026-11-12", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "26879fa9-22f5-4fe3-8c4a-73fa4e31ca67", "shift_date": "2026-11-13", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": false, "support_item_name": null, "support_item_number": "Ui7_Case", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "642070fb-0d0e-4a3b-b5f5-a2511dcec163", "shift_date": "2026-11-14", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": false, "support_item_name": "UI7 padded name", "support_item_number": "UI7_PADNAME", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "4977d532-b1c7-4c9d-9e58-19c46553141c", "shift_date": "2026-11-15", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": false, "support_item_name": null, "support_item_number": "UI7_BLANKNAME", "authorization_status": "pending", "subcontractor_liability": false}];
const R7_T_SENT = {"t_bn": [200, "UI7_BLANKNAME"], "t_pn": [200, "UI7_PADNAME"], "t_pad": [200, "01_011_0107_1_1"], "t_tab": [200, "01_011_0107_1_1"], "t_case": [200, "Ui7_Case"], "t_nbsp": [200, "01_011_0107_1_1"]};
const R7_TAB_PENDING = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R7_NBSP_PENDING = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R7_PAD_PENDING = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R7_CASE_CHANGED = {"code": "23514", "hint": "Reload Subcontractor Claims → Shift authorisations and sign the support item it shows now.", "details": "The shift now bills on UI7_CASE; the item shown was Ui7_Case.", "message": "item_changed"};
const R7_T_REREAD = [{"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "49a26a3e-d75e-492a-869f-9cb61d60fb1f", "shift_date": "2026-11-12", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": true, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "26879fa9-22f5-4fe3-8c4a-73fa4e31ca67", "shift_date": "2026-11-13", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": false, "support_item_name": null, "support_item_number": "UI7_CASE", "authorization_status": "pending", "subcontractor_liability": false}];
const R7_T_QUEUE_ADM = [{"unit": "H", "hours": 2.00, "total": 200.00, "status": "completed", "end_time": "11:00:00", "shift_id": "05d5464c-f36d-4fd6-af80-3492ed3c99d8", "shift_date": "2026-10-20", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": true, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "completed", "end_time": "11:00:00", "shift_id": "6f75afdd-2318-4a72-af04-b273a744e18f", "shift_date": "2026-10-21", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": true, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "49a26a3e-d75e-492a-869f-9cb61d60fb1f", "shift_date": "2026-11-12", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": true, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}];
const R7_TAB_AUTHORIZED = {"status": "authorized", "billing": {"unit": "H", "hours": 2.00, "total": 200.00, "billed": true, "fee_pct": 18.00, "quantity": 2.00, "config_key": "ndis.ndia_managed", "invoice_id": "eb9e1061-8e57-4472-a398-2bc26548f2ba", "week_start": "2026-10-19", "claim_route": "ndia_proda", "new_invoice": true, "week_closed": true, "line_item_id": "b368c69c-4013-4ff6-b092-b036ae531da9", "budget_debited": true, "claim_on_issue": true, "invoice_number": "DRAFT-eb9e1061-8e57-4472-a398-2bc26548f2ba", "invoice_status": "draft", "ndis_claim_created": false, "remittance_created": true, "classification_version": "1"}, "provider_done": true, "coordinator_done": true};
const R7_NBSP_AUTHORIZED = {"status": "authorized", "billing": {"unit": "H", "hours": 2.00, "total": 200.00, "billed": true, "fee_pct": 18.00, "quantity": 2.00, "config_key": "ndis.ndia_managed", "invoice_id": "eb9e1061-8e57-4472-a398-2bc26548f2ba", "week_start": "2026-10-19", "claim_route": "ndia_proda", "new_invoice": false, "week_closed": true, "line_item_id": "ca3055b4-679a-45a3-97e8-b206eb5e95be", "budget_debited": true, "claim_on_issue": true, "invoice_number": "DRAFT-eb9e1061-8e57-4472-a398-2bc26548f2ba", "invoice_status": "draft", "ndis_claim_created": false, "remittance_created": true, "classification_version": "1"}, "provider_done": true, "coordinator_done": true};
const R7_PAD_AUTHORIZED = {"status": "authorized", "billing": null, "provider_done": true, "coordinator_done": true};
const R7_TAB_STATE = {"auth": "authorized", "prov": true, "seen": [["shift_authorization_leg", 200, "01_011_0107_1_1"], ["shift_authorization_leg", 200, "01_011_0107_1_1"]], "coord": true, "lines": [["01_011_0107_1_1", "H", 2.00, 100]], "covers": {"provider": [200.00, "H", "01_011_0107_1_1"], "coordinator": [200.00, "H", "01_011_0107_1_1"]}, "remits": 1, "resets": [], "status": "completed", "item_now": "01_011_0107_1_1\t", "live_links": 1, "billable_now": [200.00, "H", "01_011_0107_1_1"]};
const R7_NBSP_STATE = {"auth": "authorized", "prov": true, "seen": [["shift_authorization_leg", 200, "01_011_0107_1_1"], ["shift_authorization_leg", 200, "01_011_0107_1_1"]], "coord": true, "lines": [["01_011_0107_1_1", "H", 2.00, 100]], "covers": {"provider": [200.00, "H", "01_011_0107_1_1"], "coordinator": [200.00, "H", "01_011_0107_1_1"]}, "remits": 1, "resets": [], "status": "completed", "item_now": "\u00a001_011_0107_1_1\u00a0\ufeff", "live_links": 1, "billable_now": [200.00, "H", "01_011_0107_1_1"]};
const R7_PAD_STATE = {"auth": "authorized", "prov": true, "seen": [["shift_authorization_leg", 200, "01_011_0107_1_1"], ["shift_authorization_leg", 200, "01_011_0107_1_1"]], "coord": true, "lines": [], "covers": {"provider": [200.00, "H", "01_011_0107_1_1"], "coordinator": [200.00, "H", "01_011_0107_1_1"]}, "remits": 0, "resets": [], "status": "scheduled", "item_now": " 01_011_0107_1_1\t", "live_links": 0, "billable_now": [200.00, "H", "01_011_0107_1_1"]};
const R7_Q_QUEUE_MGR = [{"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "11:00:00", "shift_id": "f0345896-2258-4920-88cd-64c883c0d0b4", "shift_date": "2026-10-27", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}];
const R7_Q_PENDING_MGR = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R7_Q_QUEUE_ADM = [{"unit": "H", "hours": 1.80, "total": 180.00, "status": "completed", "end_time": "11:00:00", "shift_id": "f0345896-2258-4920-88cd-64c883c0d0b4", "shift_date": "2026-10-27", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": false, "provider_name": "UI7 Subcontractor", "coordinator_done": true, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}];
const R7_Q_CLEARED = {"status": "pending", "billing": null, "provider_done": true, "coordinator_done": false};
const R7_Q_STATE_CLEARED = {"auth": "pending", "prov": true, "seen": [["shift_authorization_leg", 200, "01_011_0107_1_1"], ["shift_authorization_leg", 180, "01_011_0107_1_1"]], "coord": false, "lines": [], "covers": {"provider": [180.00, "H", "01_011_0107_1_1"]}, "remits": 0, "resets": [["amount_at_sign_off"]], "status": "completed", "item_now": "01_011_0107_1_1", "live_links": 0, "billable_now": [180.00, "H", "01_011_0107_1_1"]};
const R7_Q_WIZARD = {"billed": false, "reason": "unauthorized_subcontractor"};
const R7_Q_QUEUE_REREAD = [{"unit": "H", "hours": 1.80, "total": 180.00, "status": "completed", "end_time": "11:00:00", "shift_id": "f0345896-2258-4920-88cd-64c883c0d0b4", "shift_date": "2026-10-27", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI7 Sub Worker", "provider_done": true, "provider_name": "UI7 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": true}];
const R7_Q_AUTHORIZED = {"status": "authorized", "billing": {"unit": "H", "hours": 1.80, "total": 180.00, "billed": true, "fee_pct": 18.00, "quantity": 1.80, "config_key": "ndis.ndia_managed", "invoice_id": "da3972d3-b8ad-466b-b1f0-2105545b85f0", "week_start": "2026-10-26", "claim_route": "ndia_proda", "new_invoice": true, "week_closed": true, "line_item_id": "8dab1993-957a-4fef-9e50-b94035cb3612", "budget_debited": true, "claim_on_issue": true, "invoice_number": "DRAFT-da3972d3-b8ad-466b-b1f0-2105545b85f0", "invoice_status": "draft", "ndis_claim_created": false, "remittance_created": true, "classification_version": "1"}, "provider_done": true, "coordinator_done": true};

const PAPL_ITEM = "01_011_0107_1_1";
const PAPL = `Support item ${PAPL_ITEM} · Assistance With Self-Care Activities - Standard - Weekday Daytime`;
const rowOf = (rows: AuthShift[], id: string): AuthShift => rows.find((r) => r.shift_id === id)!;
const sent = (id: string, role: "coordinator" | "provider", total: number, item: string) =>
  ({ _shift_id: id, _role: role, _approve: true, _note: null, _seen_total: total, _seen_item: item });

describe("D23 on the card: padded support items (real round-7 rows)", () => {
  it("the server lists each padded item as the item it names, and a padded or blank name is tidied (B03)", () => {
    expect(R7_T_QUEUE.map((q) => authShiftItem(q).text)).toEqual([
      PAPL, PAPL, PAPL,
      "Support item Ui7_Case · no name found in the price guide",
      "Support item UI7_PADNAME · UI7 padded name",
      "Support item UI7_BLANKNAME · no name found in the price guide",
    ]);
  });

  it("what the card sends for each row is exactly what the probe sent, and the server took it", () => {
    for (const [k, pair] of Object.entries(R7_T_SENT)) {
      const r = rowOf(R7_T_QUEUE, R7_IDS[k as keyof typeof R7_IDS]);
      expect([k, seenTotal(r), seenShiftItem(r)]).toEqual([k, ...pair]);
      expect(authorizeShiftArgs(r, "coordinator", true)).toEqual(sent(r.shift_id, "coordinator", pair[0] as number, pair[1] as string));
    }
    for (const res of [R7_TAB_PENDING, R7_NBSP_PENDING, R7_PAD_PENDING]) expect(res).toEqual({ status: "pending", billing: null, provider_done: false, coordinator_done: true });
  });

  it("a row as a server that doesn't tidy the item would send it: shown and sent as the item it names", () => {
    const tab = rowOf(R7_T_QUEUE, R7_IDS.t_tab);
    const raw = { ...tab, support_item_number: `${PAPL_ITEM}\t`, support_item_name: `\u00a0${tab.support_item_name}\r\n` };
    expect(authShiftItem(raw).text).toBe(PAPL);
    expect(authorizeShiftArgs(raw, "provider", true)).toEqual(sent(tab.shift_id, "provider", 200, PAPL_ITEM));
    const nbsp = { ...tab, support_item_number: `\u00a0${PAPL_ITEM}\u00a0\ufeff` };
    expect(authorizeShiftArgs(nbsp, "provider", true)._seen_item).toBe(PAPL_ITEM);
    const name = { ...rowOf(R7_T_QUEUE, R7_IDS.t_pn), support_item_name: "  UI7 padded name\t" };
    expect(authShiftItem(name).text).toBe("Support item UI7_PADNAME · UI7 padded name");
  });

  it("both sign-offs of each padded item authorised it and billed it once, on the plain item, at the $200 shown", () => {
    for (const [res, state] of [[R7_TAB_AUTHORIZED, R7_TAB_STATE], [R7_NBSP_AUTHORIZED, R7_NBSP_STATE]] as const) {
      expect(shiftAuthToast(res, "provider", rowOf(R7_T_QUEUE_ADM, res === R7_TAB_AUTHORIZED ? R7_IDS.t_tab : R7_IDS.t_nbsp)))
        .toEqual({ tone: "success", message: "Shift authorised — $200.00 added to the week's draft invoice." });
      expect(state.lines).toEqual([[PAPL_ITEM, "H", 2.0, 100]]);
      // each sign-off covers exactly what its signer's card sent
      expect(state.seen).toEqual([["shift_authorization_leg", 200, PAPL_ITEM], ["shift_authorization_leg", 200, PAPL_ITEM]]);
      expect(state.covers).toEqual({ coordinator: [200, "H", PAPL_ITEM], provider: [200, "H", PAPL_ITEM] });
      expect(state.item_now).not.toBe(PAPL_ITEM); // the shift itself still holds the padded text
    }
  });

  it("padding added after the list was read is the same item: the sign-off records (no item_changed)", () => {
    expect(rowOf(R7_T_REREAD, R7_IDS.t_pad).support_item_number).toBe(PAPL_ITEM);
    expect(R7_PAD_STATE.item_now).toBe(` ${PAPL_ITEM}\t`);
    expect(shiftAuthToast(R7_PAD_PENDING, "coordinator", rowOf(R7_T_QUEUE, R7_IDS.t_pad)))
      .toEqual({ tone: "success", message: "Coordinator sign-off recorded — PRTCAS must sign next." });
    expect(shiftAuthToast(R7_PAD_AUTHORIZED, "provider", rowOf(R7_T_QUEUE_ADM, R7_IDS.t_pad)))
      .toEqual({ tone: "info", message: "Shift authorised. It hasn't been billed yet." });
  });

  it("a change of letter case is a changed item: the honest warning names both", () => {
    expect(shiftAuthErrorToast(R7_CASE_CHANGED)).toEqual({
      tone: "warning",
      message: "The support item changed since the list was loaded, so nothing was recorded.",
      description: "This shift now bills on item UI7_CASE; you were shown item Ui7_Case. The list has been refreshed — check the new support item, then sign or reject again.",
    });
    expect(authShiftItem(rowOf(R7_T_REREAD, R7_IDS.t_case)).text).toBe("Support item UI7_CASE · no name found in the price guide");
  });
});

describe("D21 on the card: a second sign-off shown another amount clears the first (real round-7 bodies)", () => {
  it("PRTCAS, shown $180 beside the coordinator's $200 sign-off: recorded, and the coordinator must sign again", () => {
    const shown = rowOf(R7_Q_QUEUE_ADM, R7_IDS.q_dec);
    expect([shown.coordinator_done, authShiftAmount(shown)]).toEqual([true, { kind: "priced", total: 180, basis: "1.8 h × $100.00/h" }]);
    expect(authorizeShiftArgs(shown, "provider", true)).toEqual(sent(R7_IDS.q_dec, "provider", 180, PAPL_ITEM));
    expect(shiftAuthToast(R7_Q_CLEARED, "provider", shown)).toEqual({
      tone: "warning", message: "PRTCAS sign-off recorded, but the coordinator's earlier sign-off no longer counts.",
      description: "The shift changed after the coordinator signed, so a coordinator must sign again for what the list shows now.",
    });
    // what the server did: the coordinator's $200 sign-off was cleared (amount_at_sign_off); PRTCAS's covers $180
    expect(R7_Q_STATE_CLEARED.resets).toEqual([["amount_at_sign_off"]]);
    expect(R7_Q_STATE_CLEARED.covers).toEqual({ provider: [180, "H", PAPL_ITEM] });
  });

  it("meanwhile the completion wizard's billing call says the delivery isn't authorised (words it already has)", () => {
    expect(completionBillingToast(R7_Q_WIZARD, "RV Alice")).toEqual({
      tone: "warning", message: "Shift completed, but it wasn't billed automatically.",
      description: "Subcontractor delivery not authorised. Your office will need to review it before it can be invoiced.",
    });
  });

  it("the coordinator's first sign-off at $200 was ordinary; the fresh one at $180 bills $180", () => {
    expect(authorizeShiftArgs(rowOf(R7_Q_QUEUE_MGR, R7_IDS.q_dec), "coordinator", true)).toEqual(sent(R7_IDS.q_dec, "coordinator", 200, PAPL_ITEM));
    expect(shiftAuthToast(R7_Q_PENDING_MGR, "coordinator", rowOf(R7_Q_QUEUE_MGR, R7_IDS.q_dec)))
      .toEqual({ tone: "success", message: "Coordinator sign-off recorded — PRTCAS must sign next." });
    const reread = rowOf(R7_Q_QUEUE_REREAD, R7_IDS.q_dec);
    expect([reread.coordinator_done, reread.provider_done]).toEqual([false, true]);
    expect(authorizeShiftArgs(reread, "coordinator", true)).toEqual(sent(R7_IDS.q_dec, "coordinator", 180, PAPL_ITEM));
    expect(shiftAuthToast(R7_Q_AUTHORIZED, "coordinator", reread))
      .toEqual({ tone: "success", message: "Shift authorised — $180.00 added to the week's draft invoice." });
  });
});

describe("Shift authorisations card, round 7 (page)", () => {
  beforeEach(() => {
    for (const k of Object.keys(rpc)) delete rpc[k];
    operator = false;
    dbRpcMock.mockClear();
    Object.values(toastMock).forEach((f) => f.mockClear());
  });
  const cardRows = async () => { await screen.findByText(/Shift authorisations \(/); return screen.findAllByTestId("auth-shift"); };
  const cardRow = async (date: string) => (await cardRows()).find((r) => r.textContent!.includes(date))!;
  const authCalls = () => dbRpcMock.mock.calls.filter(([fn]) => fn === "authorize_shift").map(([, a]) => a);
  const listCalls = () => dbRpcMock.mock.calls.filter(([fn]) => fn === "get_shifts_awaiting_authorization").length;

  it("D23: the padded items' rows show the item they name; each sign-off sends it, and the second bills it once", async () => {
    rpc.get_shifts_awaiting_authorization = { data: R7_T_QUEUE, error: null };
    rpc.authorize_shift = { data: R7_TAB_PENDING, error: null };
    const first = renderPage();
    const rows = await cardRows();
    expect(rows.map((r) => within(r).getByTestId("auth-shift-item").textContent)).toEqual(R7_T_QUEUE.map((q) => authShiftItem(q).text));
    for (const date of ["20 Oct 2026", "21 Oct 2026"]) {
      fireEvent.click(within(await cardRow(date)).getByRole("button", { name: "Authorise (SC)" }));
      await waitFor(() => expect(screen.getAllByRole("button", { name: "Authorise (SC)" })[0]).toBeEnabled());
    }
    await waitFor(() => expect(authCalls()).toHaveLength(2));
    expect(authCalls()).toEqual([sent(R7_IDS.t_tab, "coordinator", 200, PAPL_ITEM), sent(R7_IDS.t_nbsp, "coordinator", 200, PAPL_ITEM)]);
    first.unmount();
    operator = true;
    rpc.get_shifts_awaiting_authorization = { data: R7_T_QUEUE_ADM, error: null };
    rpc.authorize_shift = { data: R7_TAB_AUTHORIZED, error: null };
    renderPage();
    const tab = await cardRow("20 Oct 2026");
    expect(tab.textContent).toContain("· SC ✓");
    expect(within(tab).getByTestId("auth-shift-item").textContent).toBe(PAPL);
    fireEvent.click(within(tab).getByRole("button", { name: "Authorise (PRTCAS)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Shift authorised — $200.00 added to the week's draft invoice.", undefined));
    expect(authCalls()[2]).toEqual(sent(R7_IDS.t_tab, "provider", 200, PAPL_ITEM));
    expect(toastMock.warning).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("D23: a case change between the list and the click is a warning, never a success, and the list is re-read", async () => {
    rpc.get_shifts_awaiting_authorization = { data: R7_T_QUEUE, error: null };
    rpc.authorize_shift = { data: null, error: R7_CASE_CHANGED };
    renderPage();
    const before = await cardRow("13 Nov 2026");
    const reads = listCalls();
    rpc.get_shifts_awaiting_authorization = { data: R7_T_REREAD, error: null };
    fireEvent.click(within(before).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("The support item changed since the list was loaded, so nothing was recorded.",
      { description: "This shift now bills on item UI7_CASE; you were shown item Ui7_Case. The list has been refreshed — check the new support item, then sign or reject again." }));
    expect(authCalls()).toEqual([sent(R7_IDS.t_case, "coordinator", 200, "Ui7_Case")]);
    await waitFor(() => expect(listCalls()).toBeGreaterThan(reads));
    await waitFor(async () => expect(within(await cardRow("13 Nov 2026")).getByTestId("auth-shift-item").textContent).toBe("Support item UI7_CASE · no name found in the price guide"));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("D21: PRTCAS's sign-off that cleared the coordinator's is a warning; the list is re-read and the coordinator re-signs $180", async () => {
    operator = true;
    rpc.get_shifts_awaiting_authorization = { data: R7_Q_QUEUE_ADM, error: null };
    rpc.authorize_shift = { data: R7_Q_CLEARED, error: null };
    const first = renderPage();
    const row = await cardRow("27 Oct 2026");
    expect(row.textContent).toContain("· SC ✓");
    expect(row.textContent).toContain("$180.00 · 1.8 h × $100.00/h");
    const reads = listCalls();
    rpc.get_shifts_awaiting_authorization = { data: R7_Q_QUEUE_REREAD, error: null };
    fireEvent.click(within(row).getByRole("button", { name: "Authorise (PRTCAS)" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("PRTCAS sign-off recorded, but the coordinator's earlier sign-off no longer counts.",
      { description: "The shift changed after the coordinator signed, so a coordinator must sign again for what the list shows now." }));
    expect(authCalls()).toEqual([sent(R7_IDS.q_dec, "provider", 180, PAPL_ITEM)]);
    expect(toastMock.success).not.toHaveBeenCalled();
    await waitFor(() => expect(listCalls()).toBeGreaterThan(reads));
    await waitFor(async () => expect((await cardRow("27 Oct 2026")).textContent).toContain("· PRTCAS ✓"));
    expect((await cardRow("27 Oct 2026")).textContent).not.toContain("SC ✓");
    first.unmount();
    operator = false;
    rpc.authorize_shift = { data: R7_Q_AUTHORIZED, error: null };
    renderPage();
    fireEvent.click(within(await cardRow("27 Oct 2026")).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Shift authorised — $180.00 added to the week's draft invoice.", undefined));
    expect(authCalls()[1]).toEqual(sent(R7_IDS.q_dec, "coordinator", 180, PAPL_ITEM));
  });
});

// The claims list (mirror claims) reads its support item by the same rule: a padded item is shown, and signed, as the
// item it names; a whitespace-only one is no item (D23).
describe("claims list, round 7 (page): the mirror claim's item by the same rule", () => {
  beforeEach(() => {
    for (const k of Object.keys(rpc)) delete rpc[k];
    operator = false;
    dbRpcMock.mockClear();
    Object.values(toastMock).forEach((f) => f.mockClear());
  });
  const mirror = (o: Partial<ReviewClaim>): ReviewClaim => ({
    id: "c7", participant_id: "p1", entity_id: "e1", shift_date: "2026-10-20", hours: 2, service_type: null,
    status: "pending_review", created_at: "2026-10-20T10:00:00Z", participant_name: "Sam", is_complex: false,
    entity_legal_name: "Acme Care Pty Ltd", entity_trading_name: null, delivery_model: "mirror", est_amount: 200,
    shift_amount: null, approved_gross: null, coordinator_done: false, prtcas_done: false, signed_by_me: null,
    next_leg_for_me: "coordinator", approved_item: null, blocked_reason: null, ...o,
  });
  const itemCell = (dialog: HTMLElement) => within(dialog).getByText("NDIS support item").nextElementSibling!.textContent;
  const reviewCall = () => dbRpcMock.mock.calls.find(([fn]) => fn === "review_subcontractor_claim")![1];

  it("a padded agreed item: the row, the dialog and the sign-off all use the item it names", async () => {
    operator = true;
    rpc.get_subcontractor_review_claims = { data: [mirror({
      approved_item: `\t${PAPL_ITEM}\u00a0\ufeff`, approved_gross: 200, coordinator_done: true, next_leg_for_me: "prtcas",
    })], error: null };
    rpc.review_subcontractor_claim = { data: { status: "leg_recorded", model: "mirror", leg: "prtcas", coordinator_done: true, prtcas_done: true }, error: null };
    renderPage();
    const row = (await screen.findByText(/Sam ·/)).closest("tr")!;
    expect(within(row).getByText(`Agreed item ${PAPL_ITEM}`)).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Sign as PRTCAS" }));
    const dialog = await screen.findByRole("dialog");
    expect(itemCell(dialog)).toBe(`${PAPL_ITEM} (agreed at the coordinator sign-off)`);
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as PRTCAS" }));
    await waitFor(() => expect(dbRpcMock.mock.calls.some(([fn]) => fn === "review_subcontractor_claim")).toBe(true));
    expect(reviewCall()).toMatchObject({ _claim_id: "c7", _seen_item: PAPL_ITEM, _gross: 200 });
  });

  it("a whitespace-only item is no item: the dialog says so, and the sign-off sends ''", async () => {
    rpc.get_subcontractor_review_claims = { data: [mirror({ approved_item: "\u00a0\t\u3000" })], error: null };
    rpc.review_subcontractor_claim = { data: { status: "leg_recorded", model: "mirror", leg: "coordinator", coordinator_done: true, prtcas_done: false, approved_gross: 200 }, error: null };
    renderPage();
    const row = (await screen.findByText(/Sam ·/)).closest("tr")!;
    expect(within(row).getByText("No NDIS support item")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Sign as coordinator" }));
    const dialog = await screen.findByRole("dialog");
    expect(itemCell(dialog)).toBe("None");
    expect(within(dialog).getByText(/The visit has no NDIS support item that is current in the price guide on its date/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as coordinator" }));
    await waitFor(() => expect(dbRpcMock.mock.calls.some(([fn]) => fn === "review_subcontractor_claim")).toBe(true));
    expect(reviewCall()).toMatchObject({ _claim_id: "c7", _seen_item: "", _gross: 200 });
  });
});
