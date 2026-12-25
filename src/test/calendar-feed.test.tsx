// P11: the calendar link card and its helpers. The server holds the rules (calendar_feeds_regression.sql); this pins
// that the link is built for the feed path, shown once, made and stopped through the server functions, and that only
// https telehealth links are offered as links.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

type Res = { data: unknown; error: { message: string } | null };
const state = vi.hoisted(() => ({ rpc: {} as Record<string, Res[]>, calls: [] as Array<{ fn: string; args: Record<string, unknown> }> }));
const toastFns = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const portal = vi.hoisted(() => ({ links: [] as unknown[] }));
vi.mock("@/hooks/use-mobile-portal", () => ({ mcall: async () => portal.links }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toastFns) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.calls.push({ fn, args });
      return state.rpc[fn]?.shift() ?? { data: null, error: null };
    },
  },
}));

import { appointmentTelehealthApi, calendarFeedApi, calendarFeedError, calendarFeedUrl, isTelehealthUrl, telehealthHost, telehealthPatch } from "@/lib/calendar-feed";
import { CalendarFeedCard } from "@/components/calendar/CalendarFeedCard";
import { TelehealthLinks } from "@/components/calendar/TelehealthLinks";
import { SCHEDULE_SHIFT_COLUMNS } from "@/hooks/use-schedule";

const TOKEN = "pcf_" + "a".repeat(43);
const queue = (fn: string, ...r: Res[]) => { (state.rpc[fn] ??= []).push(...r); };
const wrap = (ui: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>,
);

beforeEach(() => { state.rpc = {}; state.calls = []; toastFns.success.mockReset(); toastFns.error.mockReset(); });

describe("the feed link", () => {
  it("is built on the app's own host, from VITE_APP_URL, never the database's", () => {
    vi.stubEnv("VITE_APP_URL", "https://app.protectorcare.com.au/");
    vi.stubEnv("VITE_SUPABASE_URL", "https://abcdefgh.supabase.co");
    try {
      expect(calendarFeedUrl(TOKEN)).toBe(`https://app.protectorcare.com.au/calendar/${TOKEN}.ics`);
      expect(calendarFeedUrl(TOKEN)).not.toMatch(/supabase/);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(calendarFeedUrl(TOKEN, "https://app.prtcas.com.au")).toBe(`https://app.prtcas.com.au/calendar/${TOKEN}.ics`);
  });


  it("never wipes a shift's link the form did not load, and clears one the office emptied", () => {
    expect(telehealthPatch({ id: "s" }, "")).toEqual({});
    expect(telehealthPatch({ id: "s" }, " https://meet.example.com/r ")).toEqual({ telehealth_url: "https://meet.example.com/r" });
    expect(telehealthPatch({ id: "s", telehealth_url: "https://meet.example.com/r" }, "")).toEqual({ telehealth_url: null });
    expect(telehealthPatch({ id: "s", telehealth_url: null }, "https://meet.example.com/n")).toEqual({ telehealth_url: "https://meet.example.com/n" });
  });

  it("sets and reads appointment links only through the office's server functions", async () => {
    await appointmentTelehealthApi.forAppointments(["a1", "a2"]);
    await appointmentTelehealthApi.set("a1", null);
    expect(state.calls).toEqual([
      { fn: "clinical_appointment_telehealth_for", args: { p_appointment_ids: ["a1", "a2"] } },
      { fn: "set_clinical_appointment_telehealth", args: { p_appointment_id: "a1", p_url: null } },
    ]);
  });

  it("offers only https telehealth links", () => {
    expect(isTelehealthUrl("https://meet.example.com/room-1?pwd=x")).toBe(true);
    expect(isTelehealthUrl("http://meet.example.com/room")).toBe(false);
    expect(isTelehealthUrl("javascript:alert(1)")).toBe(false);
    expect(isTelehealthUrl("https://meet.example.com/a b")).toBe(false);
    expect(isTelehealthUrl("https://meet.example.com/a\u0001")).toBe(false);
    expect(isTelehealthUrl("https://a..com/")).toBe(false);
    expect(isTelehealthUrl("https://-.co/")).toBe(false);
    expect(isTelehealthUrl(null)).toBe(false);
  });

  it("names the host a link opens", () => {
    expect(telehealthHost("https://meet.google.com.evil.io/abc")).toBe("meet.google.com.evil.io");
    expect(telehealthHost("not a url")).toBe("");
    expect(telehealthHost(null)).toBe("");
  });

  it("loads a shift's link with the schedule, so editing the shift keeps it", () => {
    expect(SCHEDULE_SHIFT_COLUMNS.split(",").map((c) => c.trim())).toContain("telehealth_url");
  });

  it("names the server's refusals", () => {
    expect(calendarFeedError("calendar_feed_not_allowed: x")).toMatch(/can't manage this calendar/);
    expect(calendarFeedError("calendar_feed_rate_limited: x")).toMatch(/Too many new links/);
  });

  it("makes, lists and stops links through the server functions", async () => {
    queue("create_calendar_feed", { data: { id: "f1", token: TOKEN, hint: "aaaa" }, error: null });
    await calendarFeedApi.create("worker", "e1");
    await calendarFeedApi.list("client", "c1");
    await calendarFeedApi.revoke("f1");
    expect(state.calls).toEqual([
      { fn: "create_calendar_feed", args: { p_kind: "worker", p_subject: "e1" } },
      { fn: "calendar_feeds_for", args: { p_kind: "client", p_subject: "c1" } },
      { fn: "revoke_calendar_feed", args: { p_feed_id: "f1" } },
    ]);
  });
});

describe("the calendar link card", () => {
  it("shows the new link once, then only its last four characters", async () => {
    queue("calendar_feeds_for", { data: [], error: null }, { data: [{ id: "f1", hint: "aaaa", created_at: "2026-12-24T00:00:00Z", last_used_at: null, mine: true }], error: null });
    queue("create_calendar_feed", { data: { id: "f1", token: TOKEN, hint: "aaaa" }, error: null });
    wrap(<CalendarFeedCard kind="worker" subjectId="e1" />);
    expect(await screen.findByText("No calendar link yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Make a calendar link" }));
    const link = (await screen.findByLabelText("Calendar link")) as HTMLInputElement;
    expect(link.value).toMatch(new RegExp(`/calendar/${TOKEN}\\.ics$`));
    expect(screen.queryByRole("link", { name: /Google|Apple|Outlook/ })).toBeNull(); // no webcal: links, https only
    expect(state.calls.find((c) => c.fn === "create_calendar_feed")?.args).toEqual({ p_kind: "worker", p_subject: "e1" });
  });

  it("stops a live link", async () => {
    queue("calendar_feeds_for", { data: [{ id: "f9", hint: "wxyz", created_at: "2026-12-24T00:00:00Z", last_used_at: null, mine: true }], error: null },
      { data: [], error: null });
    wrap(<CalendarFeedCard kind="client" subjectId="c1" />);
    expect(await screen.findByText("wxyz")).toBeTruthy();
    expect(screen.queryByLabelText("Calendar link")).toBeNull(); // the token is never shown again
    fireEvent.click(screen.getByRole("button", { name: "Stop this link" }));
    await waitFor(() => expect(state.calls.some((c) => c.fn === "revoke_calendar_feed" && c.args.p_feed_id === "f9")).toBe(true));
  });

  it("shows the participant a family member's link to stop, apart from their own", async () => {
    queue("calendar_feeds_for", { data: [
      { id: "mine1", hint: "mmmm", created_at: "2026-12-24T00:00:00Z", last_used_at: null, mine: true },
      { id: "fam1", hint: "ffff", created_at: "2026-12-24T00:00:00Z", last_used_at: null, mine: false },
    ], error: null });
    wrap(<CalendarFeedCard kind="client" subjectId="c1" />);
    expect(await screen.findByText("Links other people made for this calendar:")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Stop this link" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Make a new link (stops your old one)" })).toBeTruthy();
  });

  it("gives the office every link to stop and no way to make one", async () => {
    queue("calendar_feeds_for", { data: [
      { id: "w1", hint: "1111", created_at: "2026-12-24T00:00:00Z", last_used_at: null, mine: false },
    ], error: null });
    wrap(<CalendarFeedCard kind="worker" subjectId="e1" manage />);
    expect(await screen.findByText("1111")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Make/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop this link" }));
    await waitFor(() => expect(state.calls.some((c) => c.fn === "revoke_calendar_feed" && c.args.p_feed_id === "w1")).toBe(true));
  });

  it("shows the server's refusal", async () => {
    queue("calendar_feeds_for", { data: [], error: null });
    queue("create_calendar_feed", { data: null, error: { message: "calendar_feed_not_allowed: no" } });
    wrap(<CalendarFeedCard kind="worker" subjectId="e2" />);
    fireEvent.click(await screen.findByRole("button", { name: "Make a calendar link" }));
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith("You can't manage this calendar's link."));
  });
});

describe("the portal's video calls", () => {
  it("lists only https links, each with its host", async () => {
    portal.links = [
      { kind: "visit", id: "s1", starts_at: "2026-12-26T00:00:00Z", ends_at: "2026-12-26T01:00:00Z", url: "https://meet.example.com/r1", with: "Wendy" },
      { kind: "appointment", id: "a1", starts_at: "2026-12-27T00:00:00Z", ends_at: "2026-12-27T01:00:00Z", url: "javascript:alert(1)", with: "Clinic" },
    ];
    wrap(<TelehealthLinks />);
    const join = await screen.findByRole("link", { name: /Join/ });
    expect(join.getAttribute("href")).toBe("https://meet.example.com/r1");
    expect(join.getAttribute("rel")).toBe("noopener noreferrer");
    expect(join.textContent).toContain("meet.example.com");
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("shows nothing when there are none", async () => {
    portal.links = [];
    const { container } = wrap(<TelehealthLinks />);
    await waitFor(() => expect(container.querySelector("section")).toBeNull());
  });
});
