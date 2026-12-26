// E2E bug #4: PRTCAS → Compliance Docs bounced a signed-in admin to /login on every visit / refresh,
// because the page redirected on `!user` before AuthContext had restored the session.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HelmetProvider } from "react-helmet-async";

type AuthState = { user: { id: string; email: string } | null; tenant: { id: string } | null; isLoading: boolean };
let auth: AuthState;
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));

type Access = { eligible: boolean; isLoading: boolean; isFetched: boolean; isError: boolean; error: Error | null; refetch: () => void };
let access: Access;
vi.mock("@/hooks/useComplianceDocsAccess", () => ({ useComplianceDocsAccess: () => access }));
vi.mock("@/hooks/useBusinessProfile", () => ({ useBusinessProfile: () => ({ profile: null }) }));
vi.mock("@/hooks/useComplianceDocCheckout", () => ({ useComplianceDocCheckout: () => ({ checkoutBundle: vi.fn(), checkoutDocument: vi.fn(), loading: false }) }));
vi.mock("@/components/PaymentTestModeBanner", () => ({ PaymentTestModeBanner: () => null }));

let docsResult: { data: unknown[] | null; error: { message: string } | null };
const fromCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/integrations/supabase/client", () => {
  const chain = (): Record<string, unknown> => {
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "ilike"]) c[m] = () => c;
    c.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(docsResult).then(res, rej);
    return c;
  };
  return { supabase: { from: () => { fromCalls.n += 1; return chain(); }, functions: { invoke: vi.fn() } } };
});

import ComplianceDocs from "@/pages/ComplianceDocs";

function LoginProbe() {
  const loc = useLocation();
  return <div>LOGIN PAGE {loc.pathname + loc.search}</div>;
}

function renderAt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HelmetProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/compliance-docs"]}>
          <Routes>
            <Route path="/compliance-docs" element={<ComplianceDocs />} />
            <Route path="/login" element={<LoginProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  );
}

beforeEach(() => {
  docsResult = { data: [{ id: "d1", title: "Incident policy", module: "core", category: "policy", price: 65.99 }], error: null };
  access = { eligible: true, isLoading: false, isFetched: true, isError: false, error: null, refetch: vi.fn() };
});

describe("Compliance Docs auth guard (bug #4)", () => {
  it("does not redirect while the session is still being restored", () => {
    auth = { user: null, tenant: null, isLoading: true };
    renderAt();
    expect(screen.queryByText(/LOGIN PAGE/)).toBeNull();
  });

  it("a restored, eligible admin stays on the library", async () => {
    auth = { user: { id: "u1", email: "admin@prtcas.test" }, tenant: { id: "t1" }, isLoading: false };
    renderAt();
    expect(await screen.findByText("Audit-ready policies, procedures & templates")).toBeInTheDocument();
    expect(screen.queryByText(/LOGIN PAGE/)).toBeNull();
  });

  it("a visitor who is really signed out goes to /login and comes back here", () => {
    auth = { user: null, tenant: null, isLoading: false };
    renderAt();
    expect(screen.getByText("LOGIN PAGE /login?next=/compliance-docs")).toBeInTheDocument();
  });

  it("asks the database for nothing before a session exists (Q60: no anon call, so no permission-denied toast)", () => {
    fromCalls.n = 0;
    auth = { user: null, tenant: null, isLoading: true };
    renderAt();
    auth = { user: null, tenant: null, isLoading: false };
    renderAt();
    expect(fromCalls.n).toBe(0);
    auth = { user: { id: "u1", email: "a@example.test" }, tenant: { id: "t1" }, isLoading: false };
    renderAt();
    expect(fromCalls.n).toBeGreaterThan(0);
  });

  it("a failed access check is an error with a retry, not 'not available on your account'", () => {
    auth = { user: { id: "u1", email: "admin@prtcas.test" }, tenant: { id: "t1" }, isLoading: false };
    access = { ...access, eligible: false, isError: true, error: new Error("permission denied for function is_registered_provider_admin") };
    renderAt();
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't check your access");
    expect(screen.getByRole("alert")).toHaveTextContent("permission denied for function is_registered_provider_admin");
    expect(screen.queryByText(/aren't available on your account/)).toBeNull();
  });

  it("a failed document load is an error, not 'No documents found'", async () => {
    auth = { user: { id: "u1", email: "admin@prtcas.test" }, tenant: { id: "t1" }, isLoading: false };
    docsResult = { data: null, error: { message: "JWT expired" } };
    renderAt();
    expect(await screen.findByText("The document library couldn't be loaded")).toBeInTheDocument();
    expect(screen.queryByText("No documents found")).toBeNull();
  });
});
