// E2E #3 — the signup "Demo workspace" got 0 shifts and 0 invoices while the app said "ready".
// Every demo shift was refused by the roster qualification gate and atomic-onboard discarded the
// seed's per-table errors. Pins: the seed now satisfies the real gates (labelled demo qualifications
// for ACTIVE workers only, tenant-local times, sourced invoices), reports every failure, and the
// onboarding toast / demo banner never claim success over a failed seed.
import { describe, it, expect } from "vitest";
import {
  seedDemoData, summariseDemoSeed, recordDemoSeedOutcome, zonedIso, localDateIn, DEMO_NOTIFICATIONS,
  describeDemoClear, demoSeedRequestGate,
} from "../../supabase/functions/_shared/demo-seed.ts";
import { demoBannerState, readDemoSeedRecord, onboardingDemoToast, demoActionFailure } from "@/lib/demo-seed-status";
import { readFileSync } from "node:fs";

type Row = Record<string, unknown>;

/** A minimal stand-in for the service-role client: records inserts, can fail chosen tables. */
function fakeClient(opts: { failTables?: Record<string, string>; timezone?: string | null; settings?: Row | null } = {}) {
  const inserts: Record<string, Row[]> = {};
  const upserts: Array<{ table: string; row: Row }> = [];
  let seq = 0;
  const from = (table: string) => {
    const api: Record<string, unknown> = {};
    api.insert = (rows: Row[]) => {
      const fail = opts.failTables?.[table];
      const withIds = fail ? [] : rows.map((r) => ({ id: `${table}-${++seq}`, ...r }));
      if (!fail) (inserts[table] ??= []).push(...withIds);
      const result = { data: fail ? null : null, error: fail ? { message: fail } : null };
      return {
        select: async () => ({ data: fail ? null : withIds, error: fail ? { message: fail } : null }),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result).then(res, rej),
      };
    };
    api.upsert = async (row: Row) => { upserts.push({ table, row }); return { error: null }; };
    const chain = {
      eq: () => chain,
      maybeSingle: async () => {
        if (table === "tenants") return { data: opts.timezone === undefined ? { timezone: "Australia/Sydney" } : { timezone: opts.timezone }, error: null };
        if (table === "tenant_settings") return { data: opts.settings === undefined ? null : { settings: opts.settings }, error: null };
        return { data: null, error: null };
      },
      then: (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res),
    };
    api.select = () => chain;
    return api;
  };
  return { client: { from }, inserts, upserts };
}

describe("demo seed — timezone helpers", () => {
  it("zonedIso turns tenant wall-clock time into the right instant (DST-aware)", () => {
    expect(zonedIso("2026-10-12", "09:00:00", "Australia/Sydney")).toBe("2026-10-11T22:00:00.000Z"); // AEDT +11
    expect(zonedIso("2026-06-01", "09:00:00", "Australia/Sydney")).toBe("2026-05-31T23:00:00.000Z"); // AEST +10
    expect(zonedIso("2026-06-01", "09:00:00", "Australia/Perth")).toBe("2026-06-01T01:00:00.000Z");
  });
  it("localDateIn uses the tenant's date, not the server's", () => {
    const now = new Date("2026-10-18T14:30:00Z"); // 01:30 on the 19th in Sydney
    expect(localDateIn("Australia/Sydney", 0, now)).toBe("2026-10-19");
    expect(localDateIn("Australia/Sydney", -1, now)).toBe("2026-10-18");
    expect(localDateIn("UTC", 0, now)).toBe("2026-10-18");
  });
});

describe("seedDemoData — demo rows pass the real gates", () => {
  it("labelled demo qualifications for the ACTIVE workers only, before any shift", async () => {
    const f = fakeClient();
    const res = await seedDemoData(f.client, "t1", "u1");
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual({});
    const emps = f.inserts.employees;
    const active = emps.filter((e) => e.is_active).map((e) => e.id);
    const quals = f.inserts.employee_qualifications;
    expect(new Set(quals.map((q) => q.employee_id))).toEqual(new Set(active));
    for (const need of ["first_aid", "police_check", "ndis_worker_screening"]) {
      expect(quals.filter((q) => q.qualification_type === need)).toHaveLength(active.length);
    }
    for (const q of quals) {
      expect(String(q.qualification_number)).toMatch(/^DEMO-SAMPLE-/);
      expect(String(q.notes)).toMatch(/not a real check/);
    }
  });

  it("rosters only active workers, at tenant-local times, with no double-booking", async () => {
    const f = fakeClient();
    await seedDemoData(f.client, "t1", "u1");
    const active = new Set(f.inserts.employees.filter((e) => e.is_active).map((e) => e.id));
    const shifts = f.inserts.client_shifts;
    expect(shifts.length).toBe(14);
    const assigned = shifts.filter((s) => s.employee_id);
    expect(assigned.every((s) => active.has(s.employee_id as string))).toBe(true);
    const slots = assigned.map((s) => `${s.employee_id}|${s.shift_date}|${s.start_time}`);
    expect(new Set(slots).size).toBe(slots.length);
    // Attendance is stamped at the rostered instant in the tenant's timezone (check-in window gate).
    for (const a of f.inserts.client_attendance) {
      const s = shifts.find((x) => x.id === a.shift_id)!;
      expect(a.check_in).toBe(zonedIso(String(s.shift_date), String(s.start_time), "Australia/Sydney"));
    }
  });

  it("an invoice in a status that needs a source is always linked to a completed demo shift", async () => {
    const f = fakeClient();
    await seedDemoData(f.client, "t1", "u1");
    const completed = new Set(f.inserts.client_shifts.filter((s) => s.status === "completed").map((s) => s.id));
    const invoices = f.inserts.invoices;
    expect(invoices).toHaveLength(8);
    for (const inv of invoices) {
      if (!["draft", "paid", "cancelled"].includes(String(inv.status))) {
        expect(completed.has(inv.source_id as string)).toBe(true);
      }
      if (inv.source_id) expect(inv.source_type).toBe("client_shift");
    }
  });

  it("demo care plans carry the management type they state, so billing can classify them", async () => {
    const f = fakeClient();
    await seedDemoData(f.client, "t1", "u1");
    for (const p of f.inserts.care_plans) expect(p.management_type).toBe("self_managed");
  });

  it("a refused table is reported, never swallowed (ok=false, errors named)", async () => {
    const f = fakeClient({ failTables: { client_shifts: "Cannot roster Jessica Roberts: missing qualifications: first_aid" } });
    const res = await seedDemoData(f.client, "t1", "u1");
    expect(res.ok).toBe(false);
    expect(res.errors.client_shifts).toMatch(/missing qualifications/);
    const out = summariseDemoSeed(res);
    expect(out.status).toBe("partial");
    expect(out.message).toMatch(/^Some sample data couldn't be loaded: shifts \(Cannot roster/);
  });

  it("sample notifications use the app's `message` column, are labelled, and a refusal is reported", async () => {
    const f = fakeClient();
    const res = await seedDemoData(f.client, "t1", "u1");
    const notes = f.inserts.notifications;
    expect(notes).toHaveLength(DEMO_NOTIFICATIONS.length);
    for (const n of notes) {
      expect(n).not.toHaveProperty("body"); // the column that does not exist (every insert was refused)
      expect(String(n.message).length).toBeGreaterThan(0);
      expect(n.user_id).toBe("u1");
      expect(n.tenant_id).toBe("t1");
      expect(String(n.title)).toMatch(/demo/i);
    }
    expect(res.inserted.notifications).toBe(DEMO_NOTIFICATIONS.length);

    const refused = await seedDemoData(fakeClient({ failTables: { notifications: "permission denied" } }).client, "t1", "u1");
    expect(refused.ok).toBe(false);
    expect(summariseDemoSeed(refused).message).toMatch(/notifications \(permission denied\)/);
  });

  it("counts rows inserted without a select (they used to be reported as 0)", async () => {
    const f = fakeClient();
    const res = await seedDemoData(f.client, "t1", "u1");
    expect(res.inserted.crm_contacts).toBe(5);
    expect(res.inserted.tasks).toBe(12);
  });
});

describe("summariseDemoSeed / recordDemoSeedOutcome", () => {
  it("complete only with no failures; failed when nothing landed or seeding threw", () => {
    expect(summariseDemoSeed({ inserted: { clients: 6 }, errors: {} }).status).toBe("complete");
    expect(summariseDemoSeed({ inserted: { clients: 0 }, errors: { clients: "boom" } }).status).toBe("failed");
    const thrown = summariseDemoSeed(null, "network down");
    expect(thrown.status).toBe("failed");
    expect(thrown.message).toMatch(/seeding stopped \(network down\)/);
  });

  it("records the outcome on the tenant without dropping existing settings", async () => {
    const f = fakeClient({ settings: { invoice_prefix: "ABC" } });
    const outcome = summariseDemoSeed({ inserted: { clients: 6 }, errors: { invoices: "x" } });
    expect(await recordDemoSeedOutcome(f.client, "t1", outcome)).toBeNull();
    expect(f.upserts).toHaveLength(1);
    const row = f.upserts[0].row as { tenant_id: string; settings: Row };
    expect(row.tenant_id).toBe("t1");
    expect(row.settings.invoice_prefix).toBe("ABC");
    expect((row.settings.demo_seed as Row).status).toBe("partial");
  });
});

describe("onboarding toast and demo banner — honest about the seed", () => {
  it("'Demo workspace ready' only when the seed completed", () => {
    expect(onboardingDemoToast({ demo_seeded: true }).kind).toBe("success");
    const t = onboardingDemoToast({ demo_seeded: false, seed_error: "Some sample data couldn't be loaded: shifts (x)" });
    expect(t.kind).toBe("warning");
    expect(t.title).not.toMatch(/ready/i);
    expect(t.description).toMatch(/shifts/);
    expect(onboardingDemoToast(undefined).kind).toBe("warning");
  });

  it("the E2E state (0 shifts, 0 invoices, seed partial) shows the failure, not 'Demo mode active'", () => {
    const seed = readDemoSeedRecord({ demo_seed: { status: "partial", message: "Some sample data couldn't be loaded: shifts (Cannot roster …)" } });
    const v = demoBannerState({ clients: 6, shifts: 0, invoices: 0 }, null, seed);
    expect(v.show).toBe(true);
    expect(v.tone).toBe("warning");
    expect(v.title).toBe("Demo data only partly loaded");
    expect(v.text).toMatch(/shifts \(Cannot roster/);
  });

  it("a fully failed seed is shown even with no demo rows at all", () => {
    const v = demoBannerState({ clients: 0, shifts: 0, invoices: 0 }, null, { status: "failed", message: "The sample data couldn't be loaded: clients (x)" });
    expect(v.show && v.title === "Demo data couldn't be loaded").toBe(true);
  });

  it("a failed count is reported, never shown as 0", () => {
    const v = demoBannerState(null, "permission denied", null);
    expect(v.show).toBe(true);
    expect(v.text).toMatch(/Couldn't count the sample records: permission denied/);
  });

  it("a complete seed shows the real counts; no demo rows → no banner", () => {
    expect(demoBannerState({ clients: 6, shifts: 14, invoices: 8 }, null, { status: "complete" }).text).toMatch(/6 clients · 14 shifts · 8 invoices/);
    expect(demoBannerState({ clients: 0, shifts: 0, invoices: 0 }, null, null).show).toBe(false);
  });
});

// Owner decision 2026-10-21: "Clear demo data" really empties the demo workspace. The database does it in
// one transaction (clear_demo_data, 20261021100000); these pin how the edge function and the app report it.
describe("Clear demo data — one transaction, reported honestly", () => {
  it("seed-demo-data clears through clear_demo_data, not table by table", () => {
    const src = readFileSync("supabase/functions/seed-demo-data/index.ts", "utf8");
    expect(src).toMatch(/rpc\("clear_demo_data"/);
    expect(src).toMatch(/_notification_titles: DEMO_NOTIFICATIONS\.map/);
    expect(src).not.toMatch(/SEED_TABLES/);
    expect(src).not.toMatch(/\.delete\(/);
  });

  it("success only when the database reports the workspace emptied", () => {
    const ok = describeDemoClear({ success: true, deleted: { clients: 6, shift_pay: 4, incidents: 4 } });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ success: true, cleared: { clients: 6, shift_pay: 4, incidents: 4 } });
  });

  it("a real record linked to demo data is named, and the user is told nothing was removed", () => {
    const r = describeDemoClear({
      success: false, reason: "real_records_linked", deleted: {},
      links: [{ table: "client_shifts", column: "client_id", references: "clients", rows: 2 }],
    });
    expect(r.status).toBe(409);
    expect(r.body.success).toBe(false);
    expect(String(r.body.error)).toContain("2 shifts not tagged DEMO are linked to demo clients");
    expect(String(r.body.error)).toContain("Nothing was removed");
  });

  it("a refused delete names the step and the database's reason; leftovers are listed", () => {
    const refused = describeDemoClear({ success: false, reason: "delete_refused", step: "employees", error: "violates foreign key constraint \"x\"" });
    expect(refused.status).toBe(409);
    expect(String(refused.body.error)).toContain("removing workers was refused (violates foreign key constraint");
    const left = describeDemoClear({ success: false, reason: "rows_left", step: "verify", left: { incidents: 1 } });
    expect(String(left.body.error)).toContain("1 incidents");
    expect(left.body.success).toBe(false);
  });

  it("a failed call is a failure without claiming nothing changed", () => {
    for (const r of [describeDemoClear(null, "permission denied"), describeDemoClear(null, null), describeDemoClear({} as never)]) {
      expect(r.status).toBe(500);
      expect(r.body.success).toBe(false);
      expect(String(r.body.error)).not.toContain("Nothing was removed");
    }
  });

  it("the app shows the server's reason for a refused clear, not 'non-2xx status code'", async () => {
    const body = { success: false, error: "Demo data wasn't cleared: 1 shifts not tagged DEMO is linked to demo clients." };
    const httpError = Object.assign(new Error("Edge Function returned a non-2xx status code"), {
      context: new Response(JSON.stringify(body), { status: 409, headers: { "Content-Type": "application/json" } }),
    });
    expect(await demoActionFailure(httpError, null)).toBe(body.error);
    // a transport error without a JSON body keeps its own message
    expect(await demoActionFailure(new Error("Failed to send a request"), null)).toBe("Failed to send a request");
    // a 2xx answer that says it failed is a failure; a success is not
    expect(await demoActionFailure(null, { success: false, error: "partial" })).toBe("partial");
    expect(await demoActionFailure(null, { success: true })).toBeNull();
  });
});

// Found in the 2026-10-23 production smoke test: atomic-onboard seeds a demo workspace in production and
// the demo banner offers "Clear demo data" there, but seed-demo-data answered 404 to every production call
// (load AND clear), so a production tenant could never remove its demo rows. Only LOAD is gated now.
describe("seed-demo-data — production gate applies to load only", () => {
  const src = readFileSync("supabase/functions/seed-demo-data/index.ts", "utf8");

  it("production: load is hidden (404) unless ALLOW_DEMO_SEED; clear is offered", () => {
    expect(demoSeedRequestGate({ action: "load" }, "production", false)).toEqual({ ok: false, status: 404, body: { error: "not_found" } });
    expect(demoSeedRequestGate({}, "production", false)).toEqual({ ok: false, status: 404, body: { error: "not_found" } });
    expect(demoSeedRequestGate({ action: "load" }, "production", true)).toEqual({ ok: true, action: "load" });
    expect(demoSeedRequestGate({ action: "clear" }, "production", false)).toEqual({ ok: true, action: "clear" });
  });

  it("outside production both actions are offered; the default is load", () => {
    expect(demoSeedRequestGate({ action: "clear" }, "development", false)).toEqual({ ok: true, action: "clear" });
    expect(demoSeedRequestGate({ action: "load" }, "preview", false)).toEqual({ ok: true, action: "load" });
    for (const body of [null, undefined, {}, [], "clear", 7]) {
      expect(demoSeedRequestGate(body, "development", false)).toEqual({ ok: true, action: "load" });
    }
  });

  it("any other action is refused (400), wherever it runs", () => {
    for (const action of ["wipe", "", null, 1, "CLEAR"]) {
      for (const env of ["production", "development"]) {
        expect(demoSeedRequestGate({ action }, env, false)).toEqual({ ok: false, status: 400, body: { error: "invalid_action" } });
      }
    }
  });

  it("the function gates first, then requires a signed-in company / platform admin before any clear", () => {
    const at = (s: string) => { const i = src.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i; };
    const gate = at("demoSeedRequestGate(await req.json().catch(() => null), environment, allowOverride)");
    const bearer = at('if (!authHeader?.startsWith("Bearer ")) {');
    const user = at('if (userError || !user?.id) return json({ error: "Unauthorized" }, 401);');
    const tenant = at("const tenantId = profile?.tenant_id;");
    const role = at('if (!roleRow) return json({ error: "forbidden" }, 403);');
    const clear = at('if (action === "clear")');
    expect(gate).toBeLessThan(bearer);
    expect(bearer).toBeLessThan(user);
    expect(user).toBeLessThan(tenant);
    expect(tenant).toBeLessThan(role);
    expect(role).toBeLessThan(clear);
    // getUser (as atomic-onboard), not getClaims, which threw on the deployed supabase-js build
    expect(src).toMatch(/await anon\.auth\.getUser\(token\)/);
    expect(src).not.toMatch(/auth\.getClaims\(/);
    // the tenant is the caller's own, from their profile; the body only picks the action
    expect(src).toMatch(/\.from\("profiles"\)\.select\("tenant_id"\)\.eq\("id", userId\)/);
    expect(src).toMatch(/rpc\("clear_demo_data", \{\s*_tenant: tenantId,/);
    expect(src.match(/req\.(json|clone|text|formData)\(/g)).toEqual(["req.json("]);
    // a user holding both admin roles is not refused
    expect(src).toMatch(/\.in\("role", \["company_admin", "platform_admin"\]\)\s*\.limit\(1\)\s*\.maybeSingle\(\)/);
  });

  it("the demo banner offers Clear only to company / platform admins", () => {
    const banner = readFileSync("src/components/DemoModeBanner.tsx", "utf8");
    expect(banner).toMatch(/const canClear = hasRole\("company_admin"\) \|\| hasRole\("platform_admin"\);/);
    expect(banner).toMatch(/\{canClear \? \(\s*<Button/);
    expect(banner).toMatch(/\{canClear && <AlertDialog/);
  });
});
