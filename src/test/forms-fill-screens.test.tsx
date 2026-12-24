// Filling in published forms: the worker app's shift forms, the portal's forms, and the staff tab in
// Client Management. Each screen checks the answers before sending (the database checks them again,
// see supabase/tests/forms_capture_answers_regression.sql) and sends only the form's own fields.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const fields = [
  { key: "summary", label: "Visit summary", type: "short_text", required: true, clinical: false },
  { key: "hazards", label: "Hazards found", type: "multi_choice", required: false, options: ["Trip", "Fire"], clinical: false },
  { key: "smoke_alarm", label: "Smoke alarm works", type: "yes_no", required: false, clinical: false },
  { key: "stars", label: "How safe does home feel", type: "rating", required: false, clinical: false },
];

// ── worker app ──
const submitShift = vi.fn();
vi.mock("@/hooks/use-worker-mobile", () => ({
  useShift: () => ({ data: { id: "s1", client: { first: "Dana" } }, isLoading: false, isError: false }),
  useShiftForms: () => ({
    data: { forms: [{ id: "f1", title: "Home safety check", description: null, kind: "checklist", fields }], done: [{ id: "r0", survey_id: "f1", title: "Home safety check", submitted_at: "2026-12-23T01:00:00Z" }] },
    isLoading: false, isError: false, refetch: vi.fn(), isFetching: false,
  }),
  useSubmitShiftForm: () => ({ mutate: submitShift, isPending: false }),
}));

// ── portal ──
const answerPortal = vi.fn();
vi.mock("@/components/mobile/PortalLayout", () => ({
  usePortal: () => ({ role: "family", brand: { provider_name: "Harbour Care", logo_url: null, brand_color: null } }),
}));
vi.mock("@/hooks/use-mobile-portal", () => ({
  usePortalForms: () => ({
    data: {
      open: [{ id: "q1", title: "How are we going?", description: "A short survey", fields, message: "Thanks for helping us", due_on: "2027-01-10", sent_at: "2026-12-20T00:00:00Z" }],
      answered: [{ id: "q0", title: "Earlier survey", answered_at: "2026-11-02T00:00:00Z", fields, answers: { summary: "All good", smoke_alarm: true } }],
    },
    isLoading: false, isError: false, refetch: vi.fn(),
  }),
  usePortalAction: () => ({ mutate: answerPortal, isPending: false }),
}));

// ── staff web ──
const rpc = vi.fn();
const tables: Record<string, unknown[]> = {};
function builder(table: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "order", "limit", "in", "gte", "lte"]) b[m] = () => b;
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(res, rej);
  return b;
}
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (t: string) => builder(t) } }));
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: { from: (t: string) => builder(t) },
  dbRpc: (fn: string, args: unknown) => { rpc(fn, args); return Promise.resolve({ data: "new-id", error: null }); },
}));
let roles: string[] = ["manager"];
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t1", roles }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import ShiftForms from "@/pages/mobile/ShiftForms";
import PortalForms from "@/pages/mobile/portal/Forms";
import ClientFormsTab from "@/components/client-management/ClientFormsTab";

const wrap = (el: React.ReactNode, path = "/", route = "/") => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}><Routes><Route path={route} element={el} /></Routes></MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => { submitShift.mockReset(); answerPortal.mockReset(); rpc.mockReset(); roles = ["manager"]; });

// Radix Select scrolls and captures the pointer, which jsdom does not implement.
Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
Element.prototype.releasePointerCapture = vi.fn();

describe("worker app: forms on a shift", () => {
  it("lists the published forms and what was filled on the shift", () => {
    wrap(<ShiftForms />, "/m/shift/s1/forms", "/m/shift/:id/forms");
    expect(screen.getByText("Filled in about Dana and saved with this shift.")).toBeTruthy();
    expect(screen.getByText("Checklist")).toBeTruthy();
    expect(screen.getByText("Filled on this shift")).toBeTruthy();
  });

  it("refuses to save without the required answer, then sends only the form's answers", () => {
    wrap(<ShiftForms />, "/m/shift/s1/forms", "/m/shift/:id/forms");
    fireEvent.click(screen.getByRole("button", { name: /Home safety check/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save form" }));
    expect(screen.getByRole("alert").textContent).toBe("Required");
    expect(submitShift).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: /Visit summary/ }), { target: { value: "  No hazards  " } });
    fireEvent.click(screen.getByLabelText("Trip"));
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    fireEvent.click(screen.getByRole("radio", { name: "4" }));
    fireEvent.click(screen.getByRole("button", { name: "Save form" }));
    expect(submitShift).toHaveBeenCalledTimes(1);
    expect(submitShift.mock.calls[0][0]).toEqual({ surveyId: "f1", answers: { summary: "No hazards", hazards: ["Trip"], smoke_alarm: false, stars: 4 } });
  });
});

describe("portal: forms sent to a participant or family", () => {
  it("lists open forms and shows what was sent before", () => {
    wrap(<PortalForms />);
    expect(screen.getByText("How are we going?")).toBeTruthy();
    expect(screen.getByText(/please answer by/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Earlier survey/ }));
    expect(screen.getByText("All good")).toBeTruthy();
    expect(screen.getByText("Yes")).toBeTruthy();
  });

  it("answers a form once its required question is answered", () => {
    wrap(<PortalForms />);
    fireEvent.click(screen.getByRole("button", { name: /How are we going\?/ }));
    expect(screen.getByText("Thanks for helping us")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
    expect(answerPortal).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: /Visit summary/ }), { target: { value: "Going well" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
    expect(answerPortal).toHaveBeenCalledWith({ _request_id: "q1", _answers: { summary: "Going well" } });
  });
});

describe("staff: Client Management > Forms", () => {
  beforeEach(() => {
    tables.clients = [{ id: "c1", name: "Dana Smith", user_id: null }];
    tables.surveys = [{ id: "f1", title: "Home safety check", description: null, form_kind: "checklist", questions: fields }];
    tables.form_responses = [{
      id: "r1", survey_id: "f1", client_id: "c1", shift_id: null, respondent_kind: "family", submitted_by: "u9", employee_id: null,
      family_portal_user_id: "fu1", form_snapshot: { title: "Home safety check", fields }, answers: { summary: "Fine" }, submitted_at: "2026-12-20T02:00:00Z",
    }];
    tables.form_requests = [{ id: "q1", survey_id: "f1", recipient_kind: "family", family_portal_user_id: "fu1", title: "Home safety check", status: "sent", sent_at: "2026-12-21T00:00:00Z", answered_at: null, due_on: null, response_id: null }];
    tables.family_portal_users = [{ id: "fu1", name: "Karen Smith", relationship: "Mother", is_active: true, revoked_at: null, approval_status: "approved", expires_at: null }];
    tables.client_shifts = [];
    tables.profiles = [];
    tables.employees = [];
  });

  it("is read-only for a viewer", async () => {
    roles = ["viewer"];
    wrap(<ClientFormsTab />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Client" })).toBeTruthy());
    expect(screen.queryByRole("button", { name: /Fill in a form/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Send to the portal/ })).toBeNull();
  });

  it("withdraws a waiting form through form_cancel_request", async () => {
    wrap(<ClientFormsTab />);
    const trigger = await screen.findByRole("combobox", { name: "Client" });
    await waitFor(() => expect(trigger.textContent).toMatch(/Choose a client/));
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Dana Smith" }), { key: "Enter" });
    // what came back (a family contact's answers) and what is waiting
    await waitFor(() => expect(screen.getAllByText("Karen Smith").length).toBe(2));
    expect(screen.getByText("Waiting")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View Home safety check" }));
    expect(await screen.findByText("Fine")).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("form_cancel_request", { _request_id: "q1" }));
  });

  const pickClient = async () => {
    const trigger = await screen.findByRole("combobox", { name: "Client" });
    await waitFor(() => expect(trigger.textContent).toMatch(/Choose a client/));
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Dana Smith" }), { key: "Enter" });
    await waitFor(() => expect((screen.getByRole("button", { name: /Fill in a form/ }) as HTMLButtonElement).disabled).toBe(false));
  };
  const pick = async (label: string, option: string) => {
    fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name: option }), { key: "Enter" });
  };

  it("fills in a form about the client through form_submit", async () => {
    wrap(<ClientFormsTab />);
    await pickClient();
    fireEvent.click(screen.getByRole("button", { name: /Fill in a form/ }));
    await pick("Form", "Home safety check");
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: /Visit summary/ }), { target: { value: " Checked " } });
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("form_submit", {
      _survey_id: "f1", _client_id: "c1", _answers: { summary: "Checked", smoke_alarm: true }, _shift_id: null,
    }));
  });

  it("sends a form to a family contact through form_send_request", async () => {
    wrap(<ClientFormsTab />);
    await pickClient();
    fireEvent.click(screen.getByRole("button", { name: /Send to the portal/ }));
    await pick("Form", "Home safety check");
    await pick("To", "Karen Smith (Mother)");
    fireEvent.change(screen.getByRole("textbox", { name: /Message/ }), { target: { value: " Before the visit please " } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("form_send_request", {
      _survey_id: "f1", _client_id: "c1", _family_portal_user_id: "fu1", _message: "Before the visit please", _due_on: null,
    }));
  });
});
