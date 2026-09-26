// Support Coordinator — counts and rows for Home ("new requests"), the Approvals tabs and the sidebar
// badges. Pure shaping over rows the engagement-scoped RPCs return.
import type { TagTone } from "@/components/workspace/primitives";
import type { EntitySectionId } from "@/lib/entity-sections";

type Rfs = { id: string; status: string; participant_name: string; source: string; created_at: string; referred_by?: string | null };
type Portal = { id: string; status: string; participant_name: string; requester_role: string; request_type: string; message: string | null; created_at: string };
type Job = { id: string; status: string; participant_name: string; service_summary: string; raised_at: string };
type Shift = { reviewed_at: string | null };

export function approvalCounts(i: { rfs: Rfs[]; portal: Portal[]; jobs: Job[]; shifts: Shift[] }) {
  const newRequests = i.rfs.filter((r) => r.status === "new").length;
  const jobs = i.jobs.filter((j) => j.status === "pending_approval").length;
  const requests = i.portal.filter((r) => r.status === "pending").length;
  const shifts = i.shifts.filter((s) => !s.reviewed_at).length;
  return { newRequests, jobs, requests, shifts, approvals: jobs + requests + shifts };
}

export interface HomeRow { key: string; title: string; sub: string; tag: string; tone: TagTone; go: EntitySectionId; at: string }

const RFS_SOURCE: Record<string, string> = {
  tenant_referral: "Provider referral", ndia_rfs: "PACE RFS", mac_referral: "My Aged Care referral", self_referral: "Self / family referral",
};

/** Everything new that is waiting on the coordinator, newest first. */
export function newRequestRows(i: { rfs: Rfs[]; portal: Portal[]; jobs: Job[] }, limit = 8): HomeRow[] {
  const rows: HomeRow[] = [
    ...i.portal.filter((r) => r.status === "pending").map((r) => ({
      key: `p:${r.id}`, title: `${r.participant_name} — ${r.message?.trim() || (r.request_type === "additional_hours" ? "more hours" : "a service")}`,
      sub: `${r.requester_role === "family" ? "Family" : "Client"} request · needs your approval`, tag: "Approve", tone: "accent" as TagTone, go: "approvals" as EntitySectionId, at: r.created_at,
    })),
    ...i.jobs.filter((j) => j.status === "pending_approval").map((j) => ({
      key: `j:${j.id}`, title: `${j.participant_name} — ${j.service_summary}`, sub: "Job board listing · needs your approval",
      tag: "Approve", tone: "accent" as TagTone, go: "job-board" as EntitySectionId, at: j.raised_at,
    })),
    ...i.rfs.filter((r) => r.status === "new").map((r) => ({
      key: `r:${r.id}`, title: r.participant_name, sub: `${RFS_SOURCE[r.source] ?? "Request for service"}${r.referred_by ? ` from ${r.referred_by}` : ""}`,
      tag: "New", tone: "outline" as TagTone, go: "rfs" as EntitySectionId, at: r.created_at,
    })),
  ];
  return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

/** "09:00:00" → "12:00:00" = 3; overnight shifts wrap past midnight. */
export function shiftHours(start: string, end: string): number {
  const m = (t: string) => { const [h, mi] = t.split(":").map(Number); return h * 60 + (mi || 0); };
  let d = m(end) - m(start);
  if (d <= 0) d += 24 * 60;
  return Math.round((d / 60) * 100) / 100;
}

/** Sidebar badge text: empty when nothing is waiting. */
export const badge = (n: number) => (n > 0 ? String(n) : "");
