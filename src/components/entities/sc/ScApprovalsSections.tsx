// Support Coordinator — Home ("new requests on home") and Approvals ("Approvals & Approved tabs incl.
// job-board listing approvals"; "marks services payable → routes by funding type") from the design
// handoff README. Reads and writes go only through the engagement-scoped RPCs in use-sc-workspace.
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import { cn } from "@/lib/utils";
import { FUNDING_LABEL, routeLine } from "@/lib/sc-workspace";
import { approvalCounts, newRequestRows, shiftHours } from "@/lib/sc-approvals";
import {
  useDecidePortalRequest, useReleaseShift, useScPortalRequests, useScRequests, useShiftReviews, type ScPortalRequest,
} from "@/hooks/use-sc-workspace";
import { useJobApprovals } from "@/hooks/use-job-board";
import type { EntitySectionId } from "@/lib/entity-sections";

const SECTION_LABEL = "mb-2 text-[11px] uppercase tracking-[0.12em] text-muted-foreground";
const ROW = "flex w-full items-center justify-between gap-3 border-b border-border py-[11px] text-left";

function Loading() {
  return <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
}

// ── Home ──────────────────────────────────────────────────────────────────────────────────────────
export function ScHomeSection({ participantCount, onGo }: { participantCount: number; onGo: (s: EntitySectionId) => void }) {
  const rfs = useScRequests();
  const portal = useScPortalRequests();
  const jobs = useJobApprovals();
  const shifts = useShiftReviews();
  const counts = approvalCounts({ rfs: rfs.data ?? [], portal: portal.data ?? [], jobs: jobs.data ?? [], shifts: shifts.data ?? [] });
  const rows = newRequestRows({ rfs: rfs.data ?? [], portal: portal.data ?? [], jobs: jobs.data ?? [] });
  const loading = rfs.isLoading || portal.isLoading || jobs.isLoading;

  const stats = [
    { n: participantCount, k: "participants", go: "participants" as const },
    { n: counts.newRequests, k: "new requests", go: "rfs" as const },
    { n: counts.approvals, k: "awaiting your approval", go: "approvals" as const },
  ];
  return (
    <div>
      <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">{format(new Date(), "EEEE d MMMM")}</div>
      <div className="mt-4 grid grid-cols-3 border-2 border-border">
        {stats.map((s, i) => (
          <button key={s.k} type="button" onClick={() => onGo(s.go)} className={cn("px-3 py-3.5 text-left hover:bg-accent", i > 0 && "border-l-2 border-border")}>
            <div className="text-2xl font-bold tabular-nums">{s.n}</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">{s.k}</div>
          </button>
        ))}
      </div>
      <div className="mt-5 border-t-2 border-border pt-3">
        <div className={SECTION_LABEL}>New requests</div>
        {loading ? <Loading /> : rows.length === 0 ? (
          <p className="pb-2 pt-1 text-[13px] text-muted-foreground">No new requests from clients, family or referrers right now.</p>
        ) : rows.map((r) => (
          <button key={r.key} type="button" className={ROW} onClick={() => onGo(r.go)}>
            <div className="min-w-0">
              <div className="text-sm font-semibold">{r.title}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{r.sub}</div>
            </div>
            <Tag tone={r.tone} className="shrink-0">{r.tag}</Tag>
          </button>
        ))}
      </div>
    </div>
  );
}

// ── Approvals / Approved ──────────────────────────────────────────────────────────────────────────
export function ScApprovalsSection({ onGo }: { onGo: (s: EntitySectionId) => void }) {
  const [tab, setTab] = useState<"pending" | "done">("pending");
  const shifts = useShiftReviews();
  const portal = useScPortalRequests();
  const jobs = useJobApprovals();
  const release = useReleaseShift();
  const decide = useDecidePortalRequest();
  const [declining, setDeclining] = useState<ScPortalRequest | null>(null);
  const [reason, setReason] = useState("");

  const pendingShifts = (shifts.data ?? []).filter((s) => !s.reviewed_at);
  const doneShifts = (shifts.data ?? []).filter((s) => s.reviewed_at);
  const pendingReqs = (portal.data ?? []).filter((r) => r.status === "pending");
  const doneReqs = (portal.data ?? []).filter((r) => r.status !== "pending");
  const pendingJobs = (jobs.data ?? []).filter((j) => j.status === "pending_approval");
  const listedJobs = (jobs.data ?? []).filter((j) => j.status === "open" || j.status === "filled");

  const tabBtn = (id: "pending" | "done", label: string) => (
    <button type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
      className={cn("-mb-0.5 border-b-2 px-4 py-2.5 text-[13px] font-semibold", tab === id ? "border-primary text-sidebar-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>
      {label}
    </button>
  );

  return (
    <div className="max-w-3xl">
      <div role="tablist" className="flex gap-0.5 border-b-2 border-border">
        {tabBtn("pending", "Approvals")}
        {tabBtn("done", "Approved")}
      </div>

      {tab === "pending" ? (
        <div className="mt-3.5 space-y-6">
          <div>
            <div className={SECTION_LABEL}>Shift reviews — release for payment</div>
            {shifts.isLoading ? <Loading /> : pendingShifts.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">No delivered shifts waiting for your review.</p>
            ) : (
              <div className="flex flex-col gap-3">
                {pendingShifts.slice(0, 40).map((s) => (
                  <WorkspaceCard
                    key={s.shift_id}
                    className="p-3.5"
                    kicker={`${format(new Date(`${s.shift_date}T00:00:00`), "EEE d MMM")} · ${s.start_time.slice(0, 5)} – ${s.end_time.slice(0, 5)} · ${shiftHours(s.start_time, s.end_time)} h`}
                    title={`${s.participant_name} · ${s.service}`}
                    meta={[s.worker_name, FUNDING_LABEL[s.route]].filter(Boolean).join(" · ")}
                    tag="Awaiting review"
                    tone="accent"
                    actions={
                      <Button className="min-h-11 w-full" disabled={release.isPending} onClick={() => release.mutate(s.shift_id)}>
                        Mark satisfied — release for payment
                      </Button>
                    }
                  />
                ))}
                {pendingShifts.length > 40 && <p className="text-xs text-muted-foreground">Showing the 40 most recent of {pendingShifts.length}.</p>}
              </div>
            )}
          </div>

          <div>
            <div className={SECTION_LABEL}>Service requests from clients & family</div>
            {portal.isLoading ? <Loading /> : pendingReqs.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">No service requests waiting for you.</p>
            ) : (
              <div className="flex flex-col gap-3">
                {pendingReqs.map((r) => (
                  <WorkspaceCard
                    key={r.id}
                    className="border-l-4 border-primary p-3.5 shadow-sm"
                    kicker={r.request_type === "additional_hours" ? "Extra hours request" : "Extra service request"}
                    title={`${r.participant_name}${r.message ? ` — ${r.message}` : ""}`}
                    meta={`${format(new Date(r.created_at), "d MMM, h:mm a")} · requested via the ${r.requester_role === "family" ? "family" : "client"} portal`}
                    tag="Awaiting approval"
                    tone="outline"
                    actions={
                      <>
                        <Button className="min-h-11 flex-1" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: true })}>Approve</Button>
                        <Button variant="ghost" className="min-h-11" disabled={decide.isPending} onClick={() => { setDeclining(r); setReason(""); }}>Decline</Button>
                      </>
                    }
                  />
                ))}
              </div>
            )}
          </div>

          <div>
            <div className={SECTION_LABEL}>Job board listings</div>
            {jobs.isLoading ? <Loading /> : pendingJobs.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">No listings waiting for your approval.</p>
            ) : (
              <button type="button" className={ROW} onClick={() => onGo("job-board")}>
                <div>
                  <div className="text-sm font-semibold">{pendingJobs.length} listing{pendingJobs.length === 1 ? "" : "s"} waiting for your approval</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{pendingJobs.slice(0, 3).map((j) => `${j.participant_name} — ${j.service_summary}`).join(" · ")}</div>
                </div>
                <Tag tone="accent" className="shrink-0">Open job board approvals</Tag>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="mt-3.5">
          {doneShifts.length + doneReqs.length + listedJobs.length === 0 ? (
            <p className="py-1 text-[13px] text-muted-foreground">Nothing approved yet.</p>
          ) : (
            <>
              {doneShifts.map((s) => (
                <div key={s.shift_id} className={ROW}>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold">Shift — {s.participant_name} · {s.service} · {format(new Date(`${s.shift_date}T00:00:00`), "d MMM")}</div>
                    <div className="mt-0.5 text-[11px] leading-normal text-muted-foreground">{routeLine(s.route)}{s.reviewed_by_name ? ` Released by ${s.reviewed_by_name}.` : ""}</div>
                  </div>
                  <Tag className="shrink-0">Released</Tag>
                </div>
              ))}
              {doneReqs.map((r) => (
                <div key={r.id} className={ROW}>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold">{r.participant_name}{r.message ? ` — ${r.message}` : ""}</div>
                    <div className="mt-0.5 text-[11px] leading-normal text-muted-foreground">{r.review_notes}</div>
                  </div>
                  <Tag tone={r.status === "rejected" ? "outline" : "neutral"} className="shrink-0">{r.status === "rejected" ? "Declined" : r.status === "actioned" ? "Actioned" : "Approved"}</Tag>
                </div>
              ))}
              {listedJobs.map((j) => (
                <div key={j.id} className={ROW}>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold">{j.participant_name} — {j.service_summary}</div>
                    <div className="mt-0.5 text-[11px] leading-normal text-muted-foreground">
                      {j.status === "filled" ? `Placed${j.filled_by ? ` with ${j.filled_by}` : ""}` : `Approved${j.decided_at ? ` ${format(new Date(j.decided_at), "d MMM")}` : ""} — live on job board`}
                    </div>
                  </div>
                  <Tag className="shrink-0">{j.status === "filled" ? "Filled" : "Listed"}</Tag>
                </div>
              ))}
            </>
          )}
        </div>
      )}

      <Dialog open={!!declining} onOpenChange={(o) => { if (!o) setDeclining(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Decline — {declining?.participant_name}</DialogTitle></DialogHeader>
          <Label htmlFor="req-reason">Reason (the requester sees this)</Label>
          <Textarea id="req-reason" value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. There isn’t enough Core budget left this period — let’s talk about options at our next catch-up." />
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeclining(null)}>Cancel</Button>
            <Button disabled={!reason.trim() || decide.isPending}
              onClick={() => declining && decide.mutate({ id: declining.id, approve: false, notes: reason }, { onSuccess: () => setDeclining(null) })}>
              Decline
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
