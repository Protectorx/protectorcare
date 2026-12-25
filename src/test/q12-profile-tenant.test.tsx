// Q12: "No tenant" once an organisation has a second member. Five writes read "my profile" with
// supabase.from("profiles").select("tenant_id").single() and no id filter; row level security lets a member read every
// profile of the organisation, so .single() got several rows, failed, and the write stopped with "No tenant". They now
// take the organisation and the user from the session (useAuth).
import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type React from "react";

/** Every table the component asked the data API for. */
const asked: string[] = [];
function builder(table: string) {
  asked.push(table);
  const q: Record<string, unknown> = {};
  const chain = () => q;
  Object.assign(q, {
    select: chain, eq: chain, neq: chain, in: chain, is: chain, gte: chain, lte: chain, order: chain, limit: chain, range: chain,
    single: chain, maybeSingle: chain,
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve(table === "profiles"
        // what an unfiltered single() gets once the organisation has two members
        ? { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } }
        : { data: [], error: null }).then(res, rej),
  });
  return q;
}
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (t: string) => builder(t), rpc: vi.fn() } }));
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: (t: string) => builder(t) }, dbRpc: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenantId: "t-1", tenant: { id: "t-1" }, user: { id: "u-1" }, hasRole: () => true }),
}));
vi.mock("@/contexts/ActiveSegmentContext", () => ({ useActiveSegment: () => ({ activeSegment: "ndis" }) }));
vi.mock("@/lib/migrate-mutation", () => ({
  insertMutation: vi.fn(async () => ({})), updateMutation: vi.fn(), softDeleteMutation: vi.fn(), migrateMutation: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { insertMutation } from "@/lib/migrate-mutation";
import RosteringTab from "@/components/client-management/RosteringTab";

// Radix's select measures itself; jsdom has no ResizeObserver.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}

const show = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

/** Each read of public.profiles in src that asks for one row without saying whose (no eq / match / in in the chain). */
function unfilteredProfileSingles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "test" && name !== "node_modules") out.push(...unfilteredProfileSingles(p));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(name)) continue;
    const s = readFileSync(p, "utf8");
    for (const m of s.matchAll(/from\(\s*["']profiles["']\s*\)/g)) {
      const end = s.indexOf(";", m.index!);
      const chain = s.slice(m.index!, end === -1 ? m.index! + 400 : end);
      if (/\.(single|maybeSingle)\(\)/.test(chain) && !/\.(eq|match|in)\(/.test(chain)) {
        out.push(`${p}:${s.slice(0, m.index!).split("\n").length}`);
      }
    }
  }
  return out;
}

describe("the organisation for a write comes from the session", () => {
  it("no read of profiles in src asks for one row without saying whose", () => {
    expect(unfilteredProfileSingles(join(process.cwd(), "src"))).toEqual([]);
  });

  it("the scan finds the old form (it is not vacuous)", () => {
    const s = 'const { data: profile } = await supabase.from("profiles").select("tenant_id").single();';
    const m = s.match(/from\(\s*["']profiles["']\s*\)/)!;
    const chain = s.slice(m.index!, s.indexOf(";", m.index!));
    expect(/\.(single|maybeSingle)\(\)/.test(chain) && !/\.(eq|match|in)\(/.test(chain)).toBe(true);
  });

  it("a roster template is created in the session's organisation, by the signed-in user, without reading profiles", async () => {
    asked.length = 0;
    vi.mocked(insertMutation).mockClear();
    show(<RosteringTab segment="ndis" />);
    fireEvent.click(await screen.findByRole("button", { name: /New Template/ }));
    const name = (await screen.findByText("Name *")).parentElement!.querySelector("input")!;
    fireEvent.change(name, { target: { value: "Weekdays" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(insertMutation).toHaveBeenCalled());
    expect(vi.mocked(insertMutation).mock.calls[0][0]).toBe("roster_templates");
    expect(vi.mocked(insertMutation).mock.calls[0][1]).toMatchObject({ tenant_id: "t-1", created_by: "u-1", name: "Weekdays" });
    expect(asked).not.toContain("profiles");
  }, 30_000);
});
