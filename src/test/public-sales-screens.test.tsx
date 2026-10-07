// G1 / G3 / G12 screens: Contact sales goes to PRTCAS as a lead (no demo email), the Sales enquiries
// screen shows a failed load as an error and moves an enquiry through the RPC, and the public
// provider-invoice form sends the file and says so when the file didn't upload.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const { invoke, rpc, toastFns } = vi.hoisted(() => ({
  invoke: vi.fn(), rpc: vi.fn(),
  toastFns: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) }, rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a), dbUntyped: {} }));
vi.mock("sonner", () => ({ toast: toastFns }));
vi.mock("@/components/ModuleHeader", () => ({ ModuleHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
// Turnstile configured (hotfix #54 API): a token is required, and the mocked widget supplies one.
vi.mock("@/lib/turnstile", () => ({ turnstileSiteKey: () => "site-key", turnstileRequired: () => true, captchaSatisfied: (t: string | null | undefined) => !!t }));
vi.mock("@/components/security/TurnstileWidget", async () => {
  const React = await import("react");
  return {
    TurnstileWidget: React.forwardRef(function T({ onToken }: { onToken(t: string | null): void }, ref) {
      React.useImperativeHandle(ref, () => ({ reset() { /* single-use */ } }));
      React.useEffect(() => { onToken("tok"); }, [onToken]);
      return null;
    }),
  };
});

import { DemoRequestModal } from "@/components/landing/DemoRequestModal";
import SalesEnquiries from "@/pages/admin/SalesEnquiries";
import { IntakeForm } from "@/components/public/IntakeForm";
import { PUBLIC_PAGES } from "@/content/publicPages";

const wrap = (node: ReactNode, path = "/") => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <HelmetProvider><QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}>{node}</MemoryRouter></QueryClientProvider></HelmetProvider>;
};

beforeEach(() => {
  invoke.mockReset(); rpc.mockReset();
  Object.values(toastFns).forEach((f) => f.mockReset());
});

describe("Contact sales (Pricing → Enterprise)", () => {
  it("sends source=contact_sales, plan=enterprise and does not send the demo access email", async () => {
    invoke.mockResolvedValueOnce({ data: { ok: true, id: "d1", lead_id: "l1", notified_admins: 2 }, error: null });
    const onOpenChange = vi.fn();
    render(wrap(<DemoRequestModal open onOpenChange={onOpenChange} mode="contact_sales" plan="enterprise" />));
    expect(screen.getByText("Contact sales")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Full Name/), { target: { value: "Ada Admin" } });
    fireEvent.change(screen.getByLabelText(/Work Email/), { target: { value: "ada@group.org" } });
    fireEvent.change(screen.getByLabelText(/Phone Number/), { target: { value: "+61 400 000 000" } });
    fireEvent.change(screen.getByLabelText(/Company Name/), { target: { value: "Big Group" } });
    fireEvent.click(screen.getByRole("button", { name: /send to sales/i }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][0]).toBe("submit-demo-request");
    expect(invoke.mock.calls[0][1].body).toMatchObject({ source: "contact_sales", plan_interest: "enterprise", turnstile_token: "tok" });
    expect(toastFns.success).toHaveBeenCalledWith(expect.stringContaining("ada@group.org"));
  });

  it("shows the server's failure and claims nothing when the lead couldn't be created", async () => {
    invoke.mockResolvedValueOnce({ data: { error: "routing_unavailable", message: "We couldn't pass your request to our team." }, error: null });
    const onOpenChange = vi.fn();
    render(wrap(<DemoRequestModal open onOpenChange={onOpenChange} mode="contact_sales" plan="enterprise" />));
    fireEvent.change(screen.getByLabelText(/Full Name/), { target: { value: "Ada" } });
    fireEvent.change(screen.getByLabelText(/Work Email/), { target: { value: "ada@group.org" } });
    fireEvent.change(screen.getByLabelText(/Phone Number/), { target: { value: "0400000000" } });
    fireEvent.change(screen.getByLabelText(/Company Name/), { target: { value: "G" } });
    fireEvent.click(screen.getByRole("button", { name: /send to sales/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't pass your request/);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(toastFns.success).not.toHaveBeenCalled();
  });
});

describe("PRTCAS Sales enquiries", () => {
  const enquiry = {
    id: "l1", name: "Ada Admin", email: "ada@group.org", phone: "0400", company: "Big Group", message: "40 sites",
    source: "website_contact_sales", plan_interest: "enterprise", status: "new", created_at: "2026-10-02T00:00:00Z", status_changed_at: null, notes: [],
  };
  it("shows a failed load as an error, not 'no enquiries'", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "prtcas_only" } });
    render(wrap(<SalesEnquiries />, "/admin/sales-enquiries"));
    expect(await screen.findByText(/Couldn't load sales enquiries/)).toBeTruthy();
    expect(screen.queryByText(/No open enquiries/)).toBeNull();
  });
  it("lists enquiries and moves one to contacted with a note", async () => {
    rpc.mockImplementation((fn: string) => fn === "prtcas_sales_enquiries"
      ? Promise.resolve({ data: { counts: { new: 1, open: 1, closed: 0 }, enquiries: [enquiry] }, error: null })
      : Promise.resolve({ data: { ok: true }, error: null }));
    render(wrap(<SalesEnquiries />, "/admin/sales-enquiries?lead=l1"));
    expect(await screen.findByText("Ada Admin")).toBeTruthy();
    expect(screen.getByText("Contact sales · Enterprise")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Called, demo Tuesday" } });
    fireEvent.click(screen.getByRole("button", { name: /mark contacted/i }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("prtcas_set_enquiry_status", { _lead_id: "l1", _status: "contacted", _note: "Called, demo Tuesday" }));
    await waitFor(() => expect(toastFns.success).toHaveBeenCalled());
  });
});

describe("public provider-invoice form", () => {
  const config = PUBLIC_PAGES["provider-invoice"].form!;
  const fill = () => {
    fireEvent.change(screen.getByLabelText(/Your business name/), { target: { value: "Acme Therapy" } });
    fireEvent.change(screen.getByLabelText(/^ABN/), { target: { value: "12345678901" } });
    fireEvent.change(screen.getByLabelText(/Your email/), { target: { value: "acc@acme.au" } });
    fireEvent.change(screen.getByLabelText(/Participant name/), { target: { value: "Pat" } });
    fireEvent.change(screen.getByLabelText(/Line items/), { target: { value: "OT 2h" } });
  };
  it("sends the invoice file as multipart and confirms", async () => {
    invoke.mockResolvedValueOnce({ data: { ok: true, id: "s1", attachment: "stored" }, error: null });
    render(wrap(<IntakeForm config={config} />));
    fill();
    const file = new File(["%PDF-1.4"], "inv-1001.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/Invoice \(PDF or image\)/), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: /submit invoice details/i }));
    expect(await screen.findByText("Invoice details received")).toBeTruthy();
    const body = invoke.mock.calls[0][1].body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect((body.get("file") as File).name).toBe("inv-1001.pdf");
    expect(JSON.parse(String(body.get("payload"))).formType).toBe("provider_invoice");
    expect(screen.queryByText(/didn't upload/)).toBeNull();
  });
  it("says so when the details were saved but the file didn't upload", async () => {
    invoke.mockResolvedValueOnce({ data: { ok: true, id: "s1", attachment: "failed" }, error: null });
    render(wrap(<IntakeForm config={config} />));
    fill();
    fireEvent.change(screen.getByLabelText(/Invoice \(PDF or image\)/), { target: { files: [new File(["%PDF"], "a.pdf")] } });
    fireEvent.click(screen.getByRole("button", { name: /submit invoice details/i }));
    expect(await screen.findByText(/invoice file didn't upload/)).toBeTruthy();
  });
  it("won't submit without the invoice file", () => {
    render(wrap(<IntakeForm config={config} />));
    fill();
    fireEvent.click(screen.getByRole("button", { name: /submit invoice details/i }));
    expect(screen.getByText("Attach the document.")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });
});
