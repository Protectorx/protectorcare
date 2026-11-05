// Task #12 H2 (FIXES4): the screens that show offline data on a shared device. A writes offline and signs out;
// B signs in on the same device and sees none of A's drafts or sync badges (nor A's cached rows); A signs in
// again and sees them. NotesTab, AttendanceTab and the sign-out in AuthContext run for real, on the real
// src/lib/offline code, against the in-memory Dexie and the switchable supabase session (helpers/).
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

vi.mock("dexie", async () => {
  const m = await import("./helpers/fake-dexie");
  return { default: m.default, Dexie: m.default };
});
vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("./helpers/fake-supabase-session")).fakeSupabase,
}));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn(), logAudit: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
// Radix Select does not run in jsdom: a native <select> with the same value / onValueChange contract.
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  type Ctx = { value?: string; onValueChange?: (v: string) => void };
  const SelectCtx = React.createContext<Ctx>({});
  return {
    Select: ({ value, onValueChange, children }: Ctx & { children: ReactNode }) =>
      React.createElement(SelectCtx.Provider, { value: { value, onValueChange } }, children),
    SelectTrigger: ({ children }: { children: ReactNode }) => React.createElement(React.Fragment, null, children),
    SelectValue: () => null,
    SelectContent: ({ children }: { children: ReactNode }) => {
      const c = React.useContext(SelectCtx);
      return React.createElement(
        "select",
        { value: c.value ?? "", onChange: (e: { target: { value: string } }) => c.onValueChange?.(e.target.value) },
        React.createElement("option", { value: "" }, "—"),
        children,
      );
    },
    SelectItem: ({ value, children }: { value: string; children: ReactNode }) => React.createElement("option", { value }, children),
  };
});

const auth = vi.hoisted(() => ({ user: null as { id: string; email?: string } | null }));
vi.mock("@/contexts/AuthContext", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/contexts/AuthContext")>();
  return {
    ...real,
    useAuth: () => ({
      user: auth.user,
      tenantId: auth.user ? "tenant-1" : null,
      tenant: auth.user ? { id: "tenant-1" } : null,
    }),
  };
});

import { serveRows, resetFakeSupabase, signInAs, signOutFails } from "./helpers/fake-supabase-session";
import type FakeDexie from "./helpers/fake-dexie";
import { offlineDb, READ_CACHE_TABLES } from "@/lib/offline/db";
import { startOwnerTracking } from "@/lib/offline/owner";
import { enqueueWrite } from "@/lib/offline/sync-queue";
import { clearReadCachesAtSignOut } from "@/lib/offline/own-data";
import { refreshAllCaches } from "@/lib/offline/cache";
import NotesTab from "@/components/client-management/NotesTab";
import AttendanceTab from "@/components/client-management/AttendanceTab";
import { OfflineIndicator } from "@/components/OfflineIndicator";

const fake = offlineDb as unknown as FakeDexie;
const A = "user-a-0000";
const B = "user-b-0000";
const T = "tenant-1";

let online = true;
Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });

function serveServerRows() {
  serveRows("clients", (as) => (as === null ? [] : [
    { id: "c1", tenant_id: T, name: "Client One", status: "active" },
    ...(as === A ? [{ id: "c-a", tenant_id: T, name: "A-ONLY client", status: "active" }] : []),
  ]));
  serveRows("employees", (as) => (as === null ? [] : [
    { id: "e-a", full_name: "Worker A", user_id: A, is_active: true },
    { id: "e-b", full_name: "Worker B", user_id: B, is_active: true },
  ]));
  // A's open visit and B's open visit, both at Client One (both users may read the tenant's attendance).
  serveRows("client_attendance", (as) => (as === null ? [] : [
    { id: "att-a", tenant_id: T, client_id: "c1", employee_id: "e-a", check_in: "2026-11-04T09:00:00Z", employees: { full_name: "Worker A" } },
    { id: "att-b", tenant_id: T, client_id: "c1", employee_id: "e-b", check_in: "2026-11-04T08:00:00Z", employees: { full_name: "Worker B" } },
  ]));
  serveRows("client_notes", (as) => (as === null ? [] : [
    { id: "note-1", tenant_id: T, client_id: "c1", content: "Server note one", note_type: "general", is_task: true, task_completed: false, created_at: "2026-11-03T10:00:00Z" },
    { id: "note-2", tenant_id: T, client_id: "c1", content: "Server note two", note_type: "general", is_task: true, task_completed: false, created_at: "2026-11-02T10:00:00Z" },
  ]));
}

function show(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

/** `uid` signs in on this device while online, and the app warms the offline caches as them. */
async function signInOnline(uid: string) {
  online = true;
  signInAs(uid);
  auth.user = { id: uid, email: `${uid}@example.test` };
  await refreshAllCaches(T);
}

/** The signed-in user signs out (AuthContext.signOut: the auth event, then the awaited clear; the page reloads). */
async function signOutAndReload() {
  signInAs(null);
  await clearReadCachesAtSignOut();
  auth.user = null;
  cleanup();
}

/**
 * Delay reads of the queue's per-user index (ownQueuedWrites' items, getQueueSummary's counts) by `ms`, for the
 * next `when` reads (a number) or while `when()` is true, so a load started for one user can finish after the
 * next user's.
 */
function delayQueueReads(ms: number, when: number | (() => boolean) = 1) {
  type Coll = { toArray: () => Promise<unknown[]>; count: () => Promise<number> };
  const realWhere = offlineDb.syncQueue.where.bind(offlineDb.syncQueue) as (index: string) => { anyOf: (...a: unknown[]) => Coll; equals: (v: unknown) => Coll };
  let left = typeof when === "number" ? when : Infinity;
  const active = () => (typeof when === "number" ? left > 0 : when());
  const later = <R,>(run: () => Promise<R>) => new Promise((r) => setTimeout(r, ms)).then(run);
  const slowed = (c: Coll): Coll => ({ toArray: () => later(() => c.toArray()), count: () => later(() => c.count()) });
  return vi.spyOn(offlineDb.syncQueue, "where").mockImplementation(((index: string) => {
    const w = realWhere(index);
    if (index !== "[owner_user_id+status]" || !active()) return w;
    left--;
    return { ...w, anyOf: (...a: unknown[]) => slowed(w.anyOf(...a)), equals: (v: unknown) => slowed(w.equals(v)) };
  }) as never);
}

const selectClient = async (clientName: string) => {
  await screen.findByRole("option", { name: clientName });
  fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "c1" } });
};

beforeAll(() => startOwnerTracking());

beforeEach(async () => {
  online = true;
  signInAs(null);
  auth.user = null;
  resetFakeSupabase();
  await fake.resetAll();
  serveServerRows();
});

afterEach(() => {
  cleanup();
  window.history.pushState({}, "", "/");
});

describe("NotesTab on a shared device", () => {
  it("A's offline draft is shown to A only: not to B after A signed out, and to A again after signing back in", async () => {
    await signInOnline(A);
    online = false;
    show(<NotesTab />);
    await selectClient("Client One");
    expect(screen.getByRole("option", { name: "A-ONLY client" })).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Write your note or task…"), { target: { value: "A-DRAFT" } });
    fireEvent.click(screen.getByRole("button", { name: /Add/ }));
    const draft = await screen.findByText("A-DRAFT", { selector: "p" });
    expect(within(draft.parentElement!).getByText("Queued")).toBeInTheDocument();
    await signOutAndReload();

    await signInOnline(B);
    await enqueueWrite({ table: "client_notes", action: "insert", tempId: "b-note", tenantId: T, userId: B, payload: { id: "b-note", tenant_id: T, client_id: "c1", content: "B-NOTE", note_type: "general" } });
    // B's own queued check-in at the same client is not a note.
    await enqueueWrite({ table: "client_attendance", action: "insert", tempId: "b-in", tenantId: T, userId: B, payload: { id: "b-in", tenant_id: T, client_id: "c1", employee_id: "e-b", check_in: "2026-11-05T07:00:00Z" } });
    online = false;
    show(<NotesTab />);
    await selectClient("Client One");
    expect(await screen.findByText("B-NOTE", { selector: "p" })).toBeInTheDocument();
    expect(screen.queryByText("A-DRAFT", { selector: "p" })).toBeNull();
    expect(screen.getAllByText("Queued")).toHaveLength(1);
    expect(screen.queryByRole("option", { name: "A-ONLY client" })).toBeNull();
    await signOutAndReload();

    await signInOnline(A);
    online = false;
    show(<NotesTab />);
    await selectClient("Client One");
    const again = await screen.findByText("A-DRAFT", { selector: "p" });
    expect(within(again.parentElement!).getByText("Queued")).toBeInTheDocument();
    expect(screen.queryByText("B-NOTE", { selector: "p" })).toBeNull();
  });

  it("the badge of A's queued change to a server note shows for A only", async () => {
    signInAs(A);
    await enqueueWrite({ table: "client_notes", action: "update", tempId: "a-done", tenantId: T, userId: A, payload: { id: "note-1", task_completed: true } });
    await signOutAndReload();

    await signInOnline(B);
    await enqueueWrite({ table: "client_notes", action: "update", tempId: "b-done", tenantId: T, userId: B, payload: { id: "note-2", task_completed: true } });
    show(<NotesTab />);
    const two = await screen.findByText("Server note two");
    await waitFor(() => expect(within(two.parentElement!).getByText("Queued")).toBeInTheDocument());
    expect(within(screen.getByText("Server note one").parentElement!).queryByText("Queued")).toBeNull();
    await signOutAndReload();

    await signInOnline(A);
    show(<NotesTab />);
    const one = await screen.findByText("Server note one");
    await waitFor(() => expect(within(one.parentElement!).getByText("Queued")).toBeInTheDocument());
    expect(within(screen.getByText("Server note two").parentElement!).queryByText("Queued")).toBeNull();
  });
});

// Each screen: A's queued change badges a server row; B's queued change badges another. Online, so both rows
// come from the server for either user and only the badges differ.
const screensWithBadges = [
  {
    name: "NotesTab",
    Screen: NotesTab,
    queue: { table: "client_notes", a: { id: "note-1", task_completed: true }, b: { id: "note-2", task_completed: true } },
    aRow: () => screen.getByText("Server note one").parentElement!,
    bRow: () => screen.getByText("Server note two").parentElement!,
    ready: () => screen.findByText("Server note two"),
  },
  {
    name: "AttendanceTab",
    Screen: AttendanceTab,
    queue: { table: "client_attendance", a: { id: "att-a", check_out: "2026-11-05T09:00:00Z" }, b: { id: "att-b", check_out: "2026-11-05T09:00:00Z" } },
    aRow: () => screen.getAllByRole("row").find((r) => within(r).queryByText("Worker A"))!,
    bRow: () => screen.getAllByRole("row").find((r) => within(r).queryByText("Worker B"))!,
    ready: () => screen.findByText("Worker B"),
  },
];

describe.each(screensWithBadges)("$name: another user signs in while it is open (no reload)", ({ Screen, queue, aRow, bRow, ready }) => {
  const queueBoth = async () => {
    signInAs(A);
    await enqueueWrite({ table: queue.table, action: "update", tempId: "a-change", tenantId: T, userId: A, payload: queue.a });
    signInAs(B);
    await enqueueWrite({ table: queue.table, action: "update", tempId: "b-change", tenantId: T, userId: B, payload: queue.b });
    signInAs(null);
  };
  const switchTo = (uid: string, view: ReturnType<typeof show>, qc: QueryClient) => {
    act(() => {
      signInAs(uid);
      auth.user = { id: uid };
    });
    view.rerender(<QueryClientProvider client={qc}><Screen /></QueryClientProvider>);
  };

  it("drops A's badges at once, before B's own have loaded", async () => {
    await queueBoth();
    signInAs(A);
    auth.user = { id: A };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={qc}><Screen /></QueryClientProvider>);
    await ready();
    await waitFor(() => expect(within(aRow()).getByText("Queued")).toBeInTheDocument());
    const slow = delayQueueReads(400);
    try {
      switchTo(B, view, qc);
      expect(screen.queryAllByText("Queued")).toHaveLength(0);
      await ready(); // B's rows are listed while B's queue is still loading: no badge of A's on them
      expect(screen.queryAllByText("Queued")).toHaveLength(0);
      await waitFor(() => expect(within(bRow()).getByText("Queued")).toBeInTheDocument(), { timeout: 3000 });
      expect(within(aRow()).queryByText("Queued")).toBeNull();
    } finally {
      slow.mockRestore();
    }
  });

  it("a load started for A that finishes after B's never replaces B's", async () => {
    await queueBoth();
    signInAs(A);
    auth.user = { id: A };
    const slow = delayQueueReads(80); // A's first load
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(<QueryClientProvider client={qc}><Screen /></QueryClientProvider>);
      switchTo(B, view, qc);
      await ready();
      await waitFor(() => expect(within(bRow()).getByText("Queued")).toBeInTheDocument());
      await new Promise((r) => setTimeout(r, 150)); // A's load has finished by now
      expect(within(bRow()).getByText("Queued")).toBeInTheDocument();
      expect(within(aRow()).queryByText("Queued")).toBeNull();
    } finally {
      slow.mockRestore();
    }
  });
});

describe("cached rows another user left behind (their sign-out clear never ran)", () => {
  async function leaveBehindAsA() {
    await offlineDb.cacheOwner.put({ id: "current", user_id: A, since: "2026-11-01T00:00:00Z" });
    await offlineDb.clients.bulkPut([
      { id: "c1", tenant_id: T, name: "Client One", status: "active" },
      { id: "c-a", tenant_id: T, name: "A-ONLY client", status: "active" },
    ]);
    await offlineDb.employees.bulkPut([{ id: "e-a", full_name: "Worker A", user_id: A, is_active: true }]);
    await offlineDb.attendance.put({ id: "att-left", tenant_id: T, client_id: "c1", employee_id: "e-a", check_in: "2026-11-01T09:00:00Z", employee_name: "Worker A LEFT" });
  }

  it("are not shown to B, offline, on either screen", async () => {
    signInAs(B);
    auth.user = { id: B };
    await new Promise((r) => setTimeout(r, 0));
    await leaveBehindAsA();
    online = false;
    show(<NotesTab />);
    await waitFor(() => expect(screen.getAllByRole("combobox")[0]).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("option", { name: "Client One" })).toBeNull();
    expect(screen.queryByRole("option", { name: "A-ONLY client" })).toBeNull();
    cleanup();
    show(<AttendanceTab />);
    expect(await screen.findByText("No attendance records")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Worker A LEFT")).toBeNull();
    expect(screen.queryByRole("option", { name: "A-ONLY client" })).toBeNull();
  });

  it("a check-in by the signed-in user never lands in another user's cache", async () => {
    // B's caches were left behind; A signs in and checks in online.
    signInAs(A);
    auth.user = { id: A };
    await new Promise((r) => setTimeout(r, 0));
    await offlineDb.cacheOwner.put({ id: "current", user_id: B, since: "2026-11-01T00:00:00Z" });
    await offlineDb.attendance.put({ id: "att-b-left", tenant_id: T, client_id: "c1", employee_id: "e-b", check_in: "2026-11-01T09:00:00Z", employee_name: "Worker B LEFT" });
    show(<AttendanceTab />);
    await selectClient("Client One");
    await screen.findByText("Worker B"); // the server's rows
    fireEvent.click(await screen.findByRole("button", { name: /Check Out/ }));
    await waitFor(async () => expect((await offlineDb.syncQueue.toArray()).some((i) => i.owner_user_id === A)).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    cleanup();
    // B signs in (B's own cache, as far as the device knows) and goes offline: nothing of A's is there.
    signInAs(B);
    auth.user = { id: B };
    await new Promise((r) => setTimeout(r, 0));
    online = false;
    show(<AttendanceTab />);
    expect(await screen.findByText("No attendance records")).toBeInTheDocument();
    expect((await offlineDb.attendance.toArray()).some((r) => r.employee_id === "e-a")).toBe(false);
  });
});

describe("the screens' query memory across a sign-in change (no reload)", () => {
  it("B never sees A's offline client list from the screen's query memory", async () => {
    await signInOnline(A);
    online = false;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={qc}><NotesTab /></QueryClientProvider>);
    await screen.findByRole("option", { name: "A-ONLY client" });
    act(() => {
      signInAs(B);
      auth.user = { id: B };
    });
    view.rerender(<QueryClientProvider client={qc}><NotesTab /></QueryClientProvider>);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("option", { name: "A-ONLY client" })).toBeNull();
  });
});

describe("AttendanceTab on a shared device", () => {
  const rowOf = (name: string) => screen.getAllByRole("row").filter((r) => within(r).queryByText(name));

  it("A's offline check-out and check-in show for A only: not for B after A signed out, and for A after signing back in", async () => {
    await signInOnline(A);
    online = false;
    show(<AttendanceTab />);
    await selectClient("Client One");
    fireEvent.click(await screen.findByRole("button", { name: /Check Out/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Check In/ }));
    await waitFor(() => expect(rowOf("Worker A")).toHaveLength(2));
    cleanup();
    show(<AttendanceTab />); // the next visit to the tab, still offline
    await selectClient("Client One");
    await waitFor(() => expect(screen.getAllByText("Queued")).toHaveLength(2));
    await signOutAndReload();

    await signInOnline(B);
    await enqueueWrite({ table: "client_attendance", action: "update", tempId: "b-out", tenantId: T, userId: B, payload: { id: "att-b", check_out: "2026-11-05T09:00:00Z" } });
    online = false;
    show(<AttendanceTab />);
    await selectClient("Client One");
    await waitFor(() => expect(within(rowOf("Worker B")[0]).getByText("Queued")).toBeInTheDocument());
    expect(rowOf("Worker A")).toHaveLength(1); // the server's row only, not A's queued check-in
    expect(within(rowOf("Worker A")[0]).queryByText("Queued")).toBeNull();
    expect(screen.getAllByText("Queued")).toHaveLength(1);
    await signOutAndReload();

    await signInOnline(A);
    online = false;
    show(<AttendanceTab />);
    await selectClient("Client One");
    await waitFor(() => expect(rowOf("Worker A")).toHaveLength(2)); // A's queued check-in is back, from A's queue
    await waitFor(() => expect(rowOf("Worker A").every((r) => within(r).queryByText("Queued"))).toBe(true));
    expect(within(rowOf("Worker B")[0]).queryByText("Queued")).toBeNull();
  });

  it("offline, the signed-in worker is found in their own cached staff list (is_active is not an index)", async () => {
    await signInOnline(A);
    online = false;
    show(<AttendanceTab />);
    await selectClient("Client One");
    expect(await screen.findByText("Currently Checked In")).toBeInTheDocument();
  });
});

describe("the sync chip and its queue (OfflineIndicator) across a sign-in change", () => {
  async function aFailedChange() {
    signInAs(A);
    await enqueueWrite({ table: "client_notes", action: "insert", tempId: "a-note", tenantId: T, userId: A, payload: { id: "a-note-0001", content: "A-DRAFT" } });
    await offlineDb.syncQueue.where("temp_id").equals("a-note").modify({ status: "failed", retries: 10 });
  }
  const mount = () => {
    auth.user = { id: A };
    return render(<OfflineIndicator />);
  };
  const switchToB = (view: ReturnType<typeof render>) => {
    act(() => {
      signInAs(B);
      auth.user = { id: B };
    });
    view.rerender(<OfflineIndicator />);
  };

  it("the open queue lists the signed-in user's own items, and drops them at once when another user signs in", async () => {
    await aFailedChange();
    const view = mount();
    fireEvent.click(await screen.findByText("1 issue"));
    expect(await screen.findByText(/client notes \(1\)/i)).toBeInTheDocument();
    const slow = delayQueueReads(400, 10);
    try {
      switchToB(view);
      expect(screen.queryByText(/client notes/i)).toBeNull();
    } finally {
      slow.mockRestore();
    }
  });

  it("the chip recounts for the new user at once, not at the next 5s poll", async () => {
    await aFailedChange();
    const view = mount();
    expect(await screen.findByText("1 issue")).toBeInTheDocument();
    switchToB(view);
    await waitFor(() => expect(screen.queryByText("1 issue")).toBeNull(), { timeout: 2000 });
  });

  it("a count started for A that finishes after B's never replaces B's", async () => {
    await aFailedChange();
    let slowForA = true;
    const slow = delayQueueReads(300, () => slowForA);
    try {
      const view = mount(); // A's first count is slow
      slowForA = false;
      switchToB(view);
      await new Promise((r) => setTimeout(r, 600)); // A's count has finished by now
      expect(screen.queryByText("1 issue")).toBeNull();
    } finally {
      slow.mockRestore();
    }
  });
});

describe("sign-out (AuthContext)", () => {
  const vc = () => (window as unknown as { _virtualConsole: { on: (e: string, f: (err: Error) => void) => void; off: (e: string, f: (err: Error) => void) => void } })._virtualConsole;

  /** Count the read-cache rows at the moment the page tries to navigate (jsdom reports each attempt). */
  function watchNavigation() {
    const atNavigation: Array<Promise<number>> = [];
    const onError = (e: Error) => {
      if (/navigation/.test(e.message)) {
        // count() reads the rows when called, so this is the state at the navigation.
        atNavigation.push(Promise.all(READ_CACHE_TABLES.map((t) => offlineDb.table(t).count())).then((n) => n.reduce((a, b) => a + b, 0)));
      }
    };
    vc().on("jsdomError", onError);
    return { atNavigation, stop: () => vc().off("jsdomError", onError) };
  }

  async function mountSignedIn(uid: string) {
    const { AuthProvider, useAuth: realUseAuth } = await vi.importActual<typeof import("@/contexts/AuthContext")>("@/contexts/AuthContext");
    let signOut: () => Promise<void> = async () => {};
    function Probe() {
      const a = realUseAuth();
      signOut = a.signOut;
      return <div>{a.user ? `signed in ${a.user.id}` : "signed out"}</div>;
    }
    serveRows("profiles", (as) => (as ? [{ id: as, tenant_id: T, full_name: as }] : []));
    serveRows("tenants", (as) => (as ? [{ id: T, name: "T", slug: "t", plan: "business" }] : []));
    serveRows("user_roles", (as) => (as ? [{ role: "employee" }] : []));
    // A signed-in page (the session-loss redirect skips public pages such as "/").
    window.history.pushState({}, "", "/clients");
    render(<AuthProvider><Probe /></AuthProvider>);
    act(() => signInAs(uid));
    await screen.findByText(`signed in ${uid}`);
    await refreshAllCaches(T);
    return () => signOut();
  }

  /** Slow every IndexedDB transaction down, so a clear that is not awaited is still running at the navigation. */
  function slowTransactions() {
    const real = offlineDb.transaction.bind(offlineDb) as (...a: unknown[]) => Promise<unknown>;
    return vi.spyOn(offlineDb, "transaction").mockImplementation(((...args: unknown[]) =>
      new Promise((r) => setTimeout(r, 30)).then(() => real(...args))) as never);
  }

  it("empties the read caches before the page goes to the login screen; the queue is kept", async () => {
    const signOut = await mountSignedIn(A);
    await enqueueWrite({ table: "client_notes", action: "insert", tempId: "a-draft", tenantId: T, userId: A, payload: { id: "a-draft" } });
    expect(await offlineDb.clients.count()).toBeGreaterThan(0);
    const nav = watchNavigation();
    const slow = slowTransactions();
    try {
      await act(() => signOut());
      await waitFor(() => expect(nav.atNavigation.length).toBeGreaterThan(0));
      expect(await Promise.all(nav.atNavigation)).toEqual(nav.atNavigation.map(() => 0));
    } finally {
      slow.mockRestore();
      nav.stop();
    }
    expect(await offlineDb.syncQueue.count()).toBe(1);
  });

  it("empties them even when the sign-out request fails (offline: auth-js keeps the session and sends no event)", async () => {
    const signOut = await mountSignedIn(A);
    signOutFails({ message: "Failed to fetch" });
    const nav = watchNavigation();
    const slow = slowTransactions();
    try {
      expect(await offlineDb.sessions.count()).toBe(1); // A's cached auth session
      await act(() => signOut());
      await waitFor(() => expect(nav.atNavigation.length).toBeGreaterThan(0));
      expect(await Promise.all(nav.atNavigation)).toEqual(nav.atNavigation.map(() => 0));
      expect(await offlineDb.sessions.count()).toBe(0);
    } finally {
      slow.mockRestore();
      nav.stop();
    }
  });

  it("a session lost elsewhere (SIGNED_OUT from another tab) empties them before the redirect to the login screen", async () => {
    await mountSignedIn(A);
    expect(await offlineDb.clients.count()).toBeGreaterThan(0);
    const nav = watchNavigation();
    const slow = slowTransactions();
    try {
      act(() => signInAs(null));
      await waitFor(() => expect(nav.atNavigation.length).toBeGreaterThan(0), { timeout: 3000 });
      expect(await Promise.all(nav.atNavigation)).toEqual(nav.atNavigation.map(() => 0));
    } finally {
      slow.mockRestore();
      nav.stop();
    }
  });
});
