// Participant / family / coordinator phone portals (Worker design: consent, ptabs, ftabs, ctabs) —
// the wording and rules, pure so they're tested. Data comes from the mportal_* RPCs.
import { rangeBare, t12, t12bare } from "@/lib/worker-shift";
import { formSaveError } from "@/lib/form-schema";

export type PortalRole = "participant" | "family" | "coordinator";
export type Funding = "self_managed" | "plan_managed" | "ndia_managed" | "aged_care" | "unknown";

export interface PortalBrand { provider_name: string; logo_url: string | null; brand_color: string | null }
export interface FamilyContact { id: string; name: string; relationship: string | null; email: string | null; scope: "full" | "care"; decided: boolean }
export interface PortalContext {
  role: PortalRole | null;
  name: string | null;
  scope?: "full" | "care";
  /** Family: care notes and wellbeing are shared once the participant has made the choice. */
  notes_shared?: boolean;
  client?: { id: string; name: string; first_name: string };
  funding?: Funding;
  plan?: { start: string | null; end: string | null; level: number | null };
  coordinator?: string | null;
  family?: FamilyContact[];
  consent_pending?: FamilyContact[];
  brand?: PortalBrand;
  tz?: string;
}

export interface Visit {
  id: string; date: string; start: string | null; end: string | null; service: string; status: string;
  worker: string | null; worker_photo: string | null; offered_to: string | null;
  checked_in_at: string | null; checked_out_at: string | null; has_note: boolean;
  notice_hours: number; fee: number | null; cancel: { by: string; late: boolean } | null; from_request: boolean;
  has_incident?: boolean;
}
export type RequestStage = "sent" | "approved" | "matched" | "scheduled" | "rejected" | "cancelled";
export interface PortalRequest {
  id: string; service: string; date: string; start: string; end: string; note: string | null; stage: RequestStage;
  worker: string | null; declines: number; requested_by: "client" | "family"; decision_note: string | null;
  created_at: string; shift_id: string | null; client?: string; funds_left?: number | null;
}
export interface Bucket { name: string; category?: string | null; total: number | null; used: number | null; pct: number | null; from: string | null; until: string | null }
export interface Wellbeing { visits: number; mood_good: number; mood_recorded: number; meals_well: number; meals_recorded: number; incidents_30d: number }
export interface PortalHome { today: string; window_hours: number; visits: Visit[]; requests: PortalRequest[]; buckets: Bucket[]; services: string[]; wellbeing: Wellbeing | null }

/** Where a signed-in portal user lands. */
export function portalHomePath(ctx: Pick<PortalContext, "role" | "consent_pending"> | null | undefined): string | null {
  if (!ctx?.role) return null;
  if (ctx.role === "participant") return (ctx.consent_pending?.length ?? 0) > 0 ? "/m/consent" : "/m/p";
  return ctx.role === "family" ? "/m/f" : "/m/c";
}

const DAY = 86_400_000;
const parseDay = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return Date.UTC(y, m - 1, dd); };
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Today" / "Tomorrow" / "Fri 15 Aug". */
export function dayLabel(date: string, today: string): string {
  const diff = Math.round((parseDay(date) - parseDay(today)) / DAY);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  const d = new Date(parseDay(date));
  return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}

/** The design's date kicker: "Tuesday 12 August". */
export function longDate(date: string): string {
  const d = new Date(parseDay(date));
  return `${WEEKDAY[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
}

export const shortDate = (date: string | null | undefined) => {
  if (!date) return "—";
  const d = new Date(parseDay(date.slice(0, 10)));
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};
export const longDay = (date: string) => { const d = new Date(parseDay(date.slice(0, 10))); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
export const monthName = (date: string) => { const d = new Date(parseDay(date.slice(0, 10))); return `${MONTH[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
export const monthOnly = (date: string) => MONTH[new Date(parseDay(date.slice(0, 10))).getUTCMonth()];

/** "Today · 10:00 – 1:00". */
export const visitWhen = (v: Pick<Visit, "date" | "start" | "end">, today: string) => `${dayLabel(v.date, today)} · ${rangeBare(v.start, v.end)}`;

export const firstName = (n: string | null | undefined) => (n ?? "").trim().split(/\s+/)[0] || "";

export function money(n: number | null | undefined, cents = true): string {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  return "$" + Number(n).toLocaleString("en-AU", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
}

/** Who's coming: the worker, the worker offered it, or still being matched. */
export function visitWho(v: Pick<Visit, "worker" | "offered_to">): string {
  if (v.worker) return v.worker;
  if (v.offered_to) return `${v.offered_to} · awaiting confirmation`;
  return "Worker being matched";
}

export function visitTag(v: Visit): { tag: string; cls: string } {
  if (v.status === "cancelled") return v.cancel?.late ? { tag: "Cancelled · short notice", cls: "tag-accent" } : { tag: "Cancelled", cls: "tag-neutral" };
  if (v.status === "completed" || v.checked_out_at) return { tag: "Completed", cls: "tag-accent" };
  if (v.checked_in_at) return { tag: "In progress", cls: "tag-accent" };
  if (!v.worker) return { tag: "Matching", cls: "tag-outline" };
  if (v.from_request) return { tag: "New", cls: "tag-accent" };
  return { tag: "Confirmed", cls: "tag-neutral" };
}

/** A visit can be cancelled until it starts (and not once the worker has checked in). */
export const canCancelVisit = (v: Visit) => (v.status === "scheduled" || v.status === "approved") && !v.checked_in_at && v.notice_hours > 0;

/** The 48h policy, as the confirmation box and the toast say it. */
export function cancelCopy(late: boolean, fee: number | null, windowHours: number) {
  const amount = fee != null ? ` (${money(fee)})` : "";
  return late
    ? {
        head: `Under ${windowHours} hours notice — the full charge can apply`,
        msg: `Your service agreement asks for ${windowHours} hours notice. Cancelling now means the booked amount${amount} can still be charged — your provider applies it under your agreement.`,
        toast: `Cancelled — under ${windowHours} hours notice, the booked amount${amount} can still be charged`,
      }
    : {
        head: `More than ${windowHours} hours notice — no charge`,
        msg: "You’re giving enough notice, so nothing will be charged. The roster and your worker are updated straight away.",
        toast: `Cancelled — no charge (${windowHours}+ hours notice)`,
      };
}

/** The coordinator's version (booked time stays payable to the worker inside the window). */
export function coordCancelCopy(late: boolean, windowHours: number) {
  return late
    ? { head: `Under ${windowHours} hours notice — booked time payable`, msg: `The ${windowHours}-hour policy applies: the worker is paid for the booked time and the provider decides the client charge. The worker and the client are notified.`, toast: `Cancelled — under ${windowHours} h: booked time is payable; worker & client notified` }
    : { head: `More than ${windowHours} hours notice — no charge`, msg: "Enough notice — nothing is charged. The roster updates and the worker and client are notified.", toast: "Cancelled — worker & client notified" };
}

export const requestWhen = (r: Pick<PortalRequest, "date" | "start" | "end">, today: string) => `${dayLabel(r.date, today)} · ${t12bare(r.start)} – ${t12(r.end)}`;

/** The status card over a request (design: reqTag / reqBody). */
export function requestCopy(r: PortalRequest, coordinator: string | null | undefined, today: string, self = true) {
  const coord = coordinator?.split(",")[0]?.trim() || "your coordinator";
  const coordFirst = firstName(coord) || "your coordinator";
  const title = `${r.service} · ${requestWhen(r, today)}`;
  switch (r.stage) {
    case "sent":
      return { tag: "Awaiting approval", cls: "tag-outline", title, settled: false,
        body: `Sent to ${coord}${self ? ", your support coordinator" : ""}. You’ll hear back shortly.` };
    case "approved":
      return { tag: "Approved", cls: "tag-outline", title, settled: false,
        body: `Approved by ${coordFirst} — finding a suitable worker with the right qualifications and availability…` };
    case "rejected":
      return { tag: "Not approved", cls: "tag-outline", title, settled: true,
        body: r.decision_note ? `${coordFirst}: “${r.decision_note}”` : `${coordFirst} couldn’t approve this one — message them to talk about options.` };
    case "cancelled":
      return { tag: "Cancelled", cls: "tag-outline", title, settled: true, body: "This extra visit was cancelled." };
    case "matched":
      return { tag: "Worker matched", cls: "tag-accent", title, settled: true,
        body: r.declines > 0
          ? `The first worker couldn’t take this one, so it went to the next best match: ${r.worker} (available, with the right qualifications). Awaiting their confirmation.`
          : `${r.worker} — with the right qualifications and availability (workers on leave or unavailable are excluded) — was matched and offered the shift. Awaiting their confirmation.` };
    default:
      return { tag: "Worker matched", cls: "tag-accent", title, settled: true,
        body: r.declines > 0
          ? `The first worker couldn’t take this one, so it went to the next best match: ${r.worker} has accepted.`
          : `${r.worker} accepted the shift — it’s confirmed in your visits below.` };
  }
}

/** The request board: Requested → Approved → Matched → Scheduled. */
export function requestColumns(r: PortalRequest, today: string, coordinator: string | null | undefined) {
  const order: RequestStage[] = ["sent", "approved", "matched", "scheduled"];
  const cur = r.stage === "rejected" || r.stage === "cancelled" ? -1 : order.indexOf(r.stage);
  const coordFirst = firstName(coordinator?.split(",")[0]) || "your coordinator";
  return ([["Requested", "sent"], ["Approved", "approved"], ["Matched", "matched"], ["Scheduled", "scheduled"]] as const).map(([name, stage], idx) => ({
    name, reached: idx <= cur, hasCard: r.stage === stage,
    cardSub: stage === "sent" ? `With ${coordFirst} for approval`
      : stage === "approved" ? "Matching a worker…"
      : stage === "matched" ? `Offered to ${r.worker ?? "a worker"}`
      : `${requestWhen(r, today)} · ${r.worker ?? ""}`,
  }));
}

/** Pace of a funding bucket against the time elapsed in its period: "34% used · On track" (the
 *  lanes); with withPct = false just "On track" (the design's Core / Capacity building rows). */
export function paceNote(b: Pick<Bucket, "pct" | "from" | "until">, today: string, withPct = true): string {
  if (b.pct == null) return "";
  const used = withPct ? `${b.pct}% used` : "";
  if (!b.from || !b.until) return used;
  const span = parseDay(b.until) - parseDay(b.from);
  if (span <= 0) return used;
  const elapsed = Math.max(0, Math.min(100, Math.round(((parseDay(today) - parseDay(b.from)) / span) * 100)));
  const diff = b.pct - elapsed;
  const pace = diff > 10 ? "Faster than planned" : diff < -15 ? "Underspent" : "On track";
  return withPct ? `${used} · ${pace}` : pace;
}

/** The note under a Core / Capacity building row: "On track · plan ends 28 Feb 2027". */
export const groupNote = (g: Pick<Bucket, "pct" | "from" | "until">, today: string) =>
  [paceNote(g, today, false) || null, g.until ? `plan ends ${longDay(g.until)}` : null].filter(Boolean).join(" · ");

/** Core / Capacity building / Capital roll-up of NDIS buckets (the "Plan at a glance" rows). */
export function planGroups(buckets: Bucket[]): Array<{ name: string; total: number | null; used: number | null; pct: number | null; from: string | null; until: string | null }> {
  const groupOf = (b: Bucket) => {
    const c = (b.category ?? "").toLowerCase();
    if (c.startsWith("core")) return "Core supports";
    if (c.startsWith("cb")) return "Capacity building";
    if (c.startsWith("capital")) return "Capital";
    return b.name;
  };
  const map = new Map<string, { name: string; total: number | null; used: number | null; pctSum: number; n: number; from: string | null; until: string | null }>();
  for (const b of buckets) {
    const k = groupOf(b);
    const g = map.get(k) ?? { name: k, total: b.total == null ? null : 0, used: b.used == null ? null : 0, pctSum: 0, n: 0, from: null, until: null };
    if (g.total != null && b.total != null) g.total += Number(b.total);
    if (g.used != null && b.used != null) g.used += Number(b.used);
    g.pctSum += b.pct ?? 0; g.n += 1;
    if (b.until && (!g.until || b.until > g.until)) g.until = b.until;
    if (b.from && (!g.from || b.from < g.from)) g.from = b.from;
    map.set(k, g);
  }
  return [...map.values()].map((g) => ({
    name: g.name, total: g.total, used: g.used, from: g.from, until: g.until,
    pct: g.total ? Math.round(((g.used ?? 0) / g.total) * 100) : g.n ? Math.round(g.pctSum / g.n) : null,
  }));
}

/** Family home: the wellbeing rows, from the workers' checks on the last visits. */
export function wellbeingRows(w: Wellbeing | null | undefined) {
  if (!w) return [];
  const rows: Array<{ k: string; v: string; tag: string; cls: string }> = [];
  rows.push(w.mood_recorded
    ? { k: "Mood", v: `Good on ${w.mood_good} of ${w.mood_recorded} visits`, tag: w.mood_good / w.mood_recorded >= 0.6 ? "Steady" : "Mixed", cls: w.mood_good / w.mood_recorded >= 0.6 ? "tag-neutral" : "tag-outline" }
    : { k: "Mood", v: "Not recorded yet", tag: "—", cls: "tag-neutral" });
  rows.push(w.meals_recorded
    ? { k: "Meals", v: `Ate well on ${w.meals_well} of ${w.meals_recorded}`, tag: w.meals_well === w.meals_recorded ? "Great" : w.meals_well / w.meals_recorded >= 0.6 ? "Good" : "Watch", cls: w.meals_well === w.meals_recorded ? "tag-accent" : "tag-neutral" }
    : { k: "Meals", v: "Not recorded yet", tag: "—", cls: "tag-neutral" });
  rows.push(w.incidents_30d === 0
    ? { k: "Incidents", v: "None in the last 30 days", tag: "Clear", cls: "tag-neutral" }
    : { k: "Incidents", v: `${w.incidents_30d} in the last 30 days`, tag: "Reported", cls: "tag-accent" });
  return rows;
}

export const fundingLabel: Record<Funding, string> = {
  self_managed: "Self-managed", plan_managed: "Plan-managed", ndia_managed: "NDIA-managed", aged_care: "Support at Home", unknown: "NDIS",
};

/** Budget screen sub-heading. */
export function budgetSub(funding: Funding, plan: PortalContext["plan"], clientFirst: string | null): string {
  const whose = clientFirst ? `${clientFirst}’s` : "Your";
  if (funding === "aged_care") return `${whose} Support at Home${plan?.level ? ` · Classification ${plan.level}` : ""} · managed by ${clientFirst ? "their" : "your"} provider`;
  const period = plan?.start && plan?.end ? ` · ${longDay(plan.start)} – ${longDay(plan.end)}` : "";
  return `${whose} NDIS plan${period}${funding !== "unknown" ? ` · ${fundingLabel[funding]}` : ""}`;
}

/** One month's statement as a CSV file. Plan-managed statements carry no dollar column. */
export function statementCsv(rows: Array<{ date: string; service: string; worker: string | null; hours: number; amount: number | null }>, funding: Funding): string {
  const esc = (s: string) => /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  const withAmount = funding !== "plan_managed";
  const head = ["Date", "Service", "Worker", "Hours", ...(withAmount ? ["Amount"] : [])];
  const lines = rows.map((r) => [r.date, r.service, r.worker ?? "", String(r.hours), ...(withAmount ? [r.amount == null ? "" : Number(r.amount).toFixed(2)] : [])].map(esc).join(","));
  if (withAmount) {
    const total = rows.reduce((a, r) => a + Number(r.amount ?? 0), 0);
    lines.push(["Total", "", "", "", total.toFixed(2)].join(","));
  }
  return [head.join(","), ...lines].join("\n");
}

/** Generic CSV for the coordinator's exports. */
export function toCsv(head: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const esc = (v: string | number | null | undefined) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [head.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
}

/** What billing already did with a completed visit, by the client's funding route. */
export function routingText(route: string | null, invoice: string | null, claim: boolean): string {
  if (route === "plan_managed") return invoice ? `Invoice ${invoice} was generated from the visit record and sent to the plan manager's review queue.` : "Not billed yet — the invoice is generated from the visit record and goes to the plan manager.";
  if (route === "ndia_managed") return claim ? "The claim line was generated from the visit record and queued for the provider's next NDIA bulk claim (PRODA)." : "Not claimed yet — the claim line is generated from the visit record for the next NDIA bulk claim.";
  if (route === "aged_care") return invoice ? "The itemised charge was generated from the visit record and appears on the client's statement." : "Not billed yet — the charge is generated from the visit record for the client's statement.";
  return invoice ? `Invoice ${invoice} was generated from the visit record for the client / their authorised representative to approve and pay.` : "Not billed yet — the invoice is generated from the visit record for the client to approve and pay.";
}

export const planTag = (segment: string | null, funding: string | null) =>
  segment === "aged_care" ? "Support at Home" : `NDIS${funding && funding !== "unknown" && funding !== "aged_care" ? ` · ${fundingLabel[funding as Funding] ?? ""}` : ""}`;

export function portalError(e: unknown): string {
  const msg = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e ?? "");
  const map: Record<string, string> = {
    family_access_care_only: "Only care updates are shared with you — ask for full access to do this.",
    not_a_portal_user: "This login isn’t linked to a participant or family record.",
    not_a_coordinator: "This login doesn’t have a caseload.",
    onboarding_staff_only: "New participants are added to your caseload by a manager.",
    service_not_in_plan: "That service isn’t funded in the plan — pick one from the list.",
    service_required: "Pick a service first.",
    date_must_be_future: "Pick a day from tomorrow on.",
    invalid_times: "Check the times — the finish must be after the start.",
    visit_not_cancellable: "This visit can’t be cancelled any more.",
    visit_already_started: "This visit has already started.",
    visit_not_found: "That visit isn’t on your schedule.",
    invoice_not_awaiting_approval: "This invoice has already been dealt with.",
    not_self_managed: "Invoices go to your plan manager — nothing to approve here.",
    note_required: "Add a short note so the client knows why.",
    request_closed: "This request has already been decided.",
    request_date_passed: "The requested day has passed — ask the client for a new date.",
    already_reviewed: "Already signed off.",
    not_your_note: "You can only delete your own notes.",
    empty_message: "Write a message first.",
    empty_note: "Write a note first.",
    invalid_scope: "Pick full access or care updates only.",
    not_authorised: "You don’t have permission to do this.",
    use_mportal_set_family_access: "Family access is changed through the participant’s consent choice.",
    nothing_to_import: "The file has no participant rows.",
    too_many_rows: "Import up to 200 participants at a time.",
    contact_not_found: "That contact isn’t on your record any more.",
    already_revoked: "Their access has already been stopped.",
    reason_too_long: "Keep the reason under 500 characters.",
    invalid_kind: "Pick what you’d like to change.",
    details_required: "Tell us what should change.",
    invalid_hours: "Enter the extra hours per week (1–80).",
    note_too_long: "Keep it under 1,000 characters.",
    body_too_long: "Keep it under 4,000 characters.",
    invalid_incident_date: "Pick the day it happened — today or earlier, within the last year.",
    rate_limited: "You’ve sent several reports in the last hour — please call your provider if it’s urgent.",
    request_already_open: "You’ve already asked for this — it’s with the care team.",
    document_not_found: "That document isn’t shared with you any more.",
    file_unavailable: "The file couldn’t be opened right now — try again shortly.",
    invalid_month: "Pick a month from the last two years.",
    no_statement_for_month: "There were no completed services that month, so there’s no statement.",
    no_email_on_login: "Your login has no email address to send it to — ask your provider.",
    participant_only: "Only the participant (or, for an agreement or the Statement of Rights, their recorded legal nominee) can do this.",
    confirm_required: "Tick the box to confirm you agree.",
    not_aged_care: "The Statement of Rights is for aged care clients.",
    statement_changed: "The Statement of Rights has been updated. Read the new version, then confirm again.",
    name_mismatch: "Type your full legal name exactly as it is on the agreement — not a preferred name.",
    name_required: "Enter the full name.",
    not_signable: "This agreement isn’t waiting for a signature any more.",
    agreement_not_found: "That agreement isn’t on your record.",
    invalid_email: "Enter a valid email address.",
    contact_exists: "That person is already a contact, or waiting for approval.",
    too_many_pending: "You have five contacts waiting for approval — wait for those first.",
    relationship_too_long: "Keep the relationship short.",
    print_unavailable: "Printing isn’t available on this device — download the statement instead.",
  };
  // Forms sent through the portal (mportal_form_answer): the answer check's own reasons.
  if (!map[msg] && /^(answer|answers|form)_/.test(msg)) return formSaveError(msg);
  return map[msg] ?? (msg || "Something went wrong — try again.");
}

export function downloadText(filename: string, text: string, type = "text/csv") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Split CSV text into rows of cells (quoted cells, doubled quotes and CRLF handled). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = []; let cell = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

export type OnboardFunding = "NDIS" | "Support at Home" | "CHSP";

/** "Import from another system": participants out of another system's CSV export (this app's own
 *  "Export caseload data" file included). Needs a name column; the funding column is optional. */
export function caseloadImportRows(text: string): { rows: Array<{ name: string; funding: OnboardFunding }>; error: string | null } {
  const all = parseCsv(text.replace(/^\uFEFF/, ""));
  if (all.length < 2) return { rows: [], error: "The file has no participant rows." };
  const head = all[0].map((h) => h.trim().toLowerCase());
  const nameCol = head.findIndex((h) => /^(participant|client|name|full name|participant name|client name)$/.test(h));
  const fundCol = head.findIndex((h) => /^(plan|funding|program|programme|funding type)$/.test(h));
  if (nameCol < 0) return { rows: [], error: "No name column found — the first row needs a “Participant” or “Name” heading." };
  const fundingOf = (v: string): OnboardFunding => {
    const s = v.toLowerCase();
    if (/chsp|commonwealth home support/.test(s)) return "CHSP";
    if (/support at home|\bsah\b|\bhcp\b|home care|\baged\b/.test(s)) return "Support at Home";
    return "NDIS";
  };
  const seen = new Set<string>();
  const rows = all.slice(1).flatMap((r) => {
    const name = (r[nameCol] ?? "").trim().replace(/\s+/g, " ");
    if (!name || seen.has(name.toLowerCase())) return [];
    seen.add(name.toLowerCase());
    return [{ name, funding: fundingOf(fundCol >= 0 ? r[fundCol] ?? "" : "") }];
  });
  return rows.length ? { rows, error: null } : { rows: [], error: "The file has no participant rows." };
}
