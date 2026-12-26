// Board task Q60: a signed-out visitor sent to a provider-portal page landed on the login page under a red "permission
// denied" toast, because the page's queries ran as anon before SubcontractorShell redirected. SignedIn sends the visitor
// to sign-in before the page mounts, so none of its queries run.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

type AuthState = { user: { id: string } | null; isLoading: boolean };
let auth: AuthState;
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));

import { SignedIn } from "@/components/SignedIn";

let mounted = 0;
function Page() {
  mounted += 1;
  return <div>PORTAL PAGE</div>;
}
function LoginProbe() {
  const loc = useLocation();
  return <div>LOGIN PAGE {loc.pathname + loc.search}</div>;
}
function renderAt(path: string) {
  mounted = 0;
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/provider-portal/jobs" element={<SignedIn><Page /></SignedIn>} />
        <Route path="/login" element={<LoginProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("SignedIn (Q60)", () => {
  it("sends a signed-out visitor to sign-in, back to the page they asked for, without mounting it", () => {
    auth = { user: null, isLoading: false };
    renderAt("/provider-portal/jobs?offer=7");
    expect(screen.getByText(`LOGIN PAGE /login?next=${encodeURIComponent("/provider-portal/jobs?offer=7")}`)).toBeInTheDocument();
    expect(mounted).toBe(0);
  });

  it("waits while the session is being restored, without mounting the page or redirecting", () => {
    auth = { user: null, isLoading: true };
    renderAt("/provider-portal/jobs");
    expect(screen.queryByText(/LOGIN PAGE/)).toBeNull();
    expect(mounted).toBe(0);
  });

  it("lets a signed-in visitor through", () => {
    auth = { user: { id: "u1" }, isLoading: false };
    renderAt("/provider-portal/jobs");
    expect(screen.getByText("PORTAL PAGE")).toBeInTheDocument();
  });

  it("wraps every provider-portal page in App.tsx", () => {
    const app = readFileSync(join(process.cwd(), "src/App.tsx"), "utf8");
    const routes = Array.from(app.matchAll(/<Route path="(\/provider-portal\/[^"]+)" element=\{([^\n]*)\} \/>/g));
    expect(routes.length).toBeGreaterThanOrEqual(13);
    for (const [, path, element] of routes) expect(element, path).toMatch(/^<PortalMfaGate><SignedIn>/);
  });
});
