import { useMemo, useState } from "react";
import { PlanExtractPanel } from "@/components/plan-extraction/PlanExtractPanel";
import { supportsSummary } from "@/lib/plan-extraction";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Tag } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import {
  FUNDING_LABEL, agreedService, isBookable, onboardProblems, scopeLabel, todayIso,
  useMirrorClients, useMyProviderEntity, useSubContext, useSubClientScopes, useSubOnboardingRequests, useSubShifts, useSubmitSubOnboarding, useWithdrawSubOnboarding,
  type Funding, type OnboardDraft, type SubOnboardingRequest,
} from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { CoordinationUnlockBanner } from "@/components/subcontractor/SubcontractorRulePanels";
import { shortDate } from "./format";

const RECURRENCE: Record<string, string> = { weekly: "Weekly", fortnightly: "Fortnightly", monthly: "Monthly" };

/** "Garden maintenance (HCP L2)" — the service and how it's funded, from the onboarding request. */
function requestService(r: SubOnboardingRequest): string {
  return `${r.service} (${r.funding_detail || FUNDING_LABEL[r.funding]})`;
}

export default function SubClients() {
  const { tenant } = useAuth();
  const subCtx = useSubContext();
  const navigate = useNavigate();
  const clients = useMirrorClients();
  const requests = useSubOnboardingRequests("mine");
  const withdraw = useWithdrawSubOnboarding();
  const myEntity = useMyProviderEntity();
  const ids = useMemo(() => (clients.data ?? []).map((c) => c.id), [clients.data]);
  const shifts = useSubShifts(ids);
  const scopes = useSubClientScopes();
  const scopeFor = useMemo(() => new Map((scopes.data ?? []).map((x) => [x.client_id, x])), [scopes.data]);
  const [onboarding, setOnboarding] = useState(false);
  const today = todayIso();
  const open = (requests.data ?? []).filter((r) => r.status === "submitted" || r.status === "declined");
  const empty = clients.data?.length === 0 && open.length === 0;

  return (
    <SubcontractorShell
      title="My clients"
      description={`Only the clients ${subCtx.data?.name ?? tenant?.name ?? "you"} brought onboard — other subcontractors’ clients are never visible.`}
      actions={<Button className="min-h-[42px]" onClick={() => setOnboarding(true)}>+ Onboard client</Button>}
    >
      {/* BR-1 owner rule: in-house coordination unlocks at 5 clients this subcontractor onboarded. */}
      <div className="mb-4"><CoordinationUnlockBanner entityId={myEntity.data?.entity_id} /></div>
      <SectionState
        loading={clients.isLoading}
        error={clients.error}
        empty={empty ? "No clients yet. Use Onboard client to send PRTCAS a new client — they appear here once PRTCAS activates them." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>Service</TableHead>
              <TableHead>Schedule</TableHead>
              <TableHead>Status</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(clients.data ?? []).map((c) => {
              const mine = (shifts.data ?? []).filter((s) => s.client_id === c.id);
              const next = mine.filter((s) => s.shift_date >= today && s.status === "scheduled")
                .sort((a, b) => a.shift_date.localeCompare(b.shift_date))[0];
              const recurring = mine.find((s) => s.is_recurring && s.recurrence_pattern);
              const scope = scopeFor.get(c.id);
              const service = agreedService(mine, c.id);
              const bookable = isBookable(c);
              return (
                <TableRow key={c.id}>
                  <TableCell className="text-[13px] font-semibold">{c.name}</TableCell>
                  <TableCell className="text-[13px]">
                    {scope ? scopeLabel(scope)
                      : service ? (service.service_type ?? service.ndis_support_item_number)
                      : <span className="text-muted-foreground">No service on record</span>}
                  </TableCell>
                  <TableCell className="text-[13px]">
                    {[recurring ? (RECURRENCE[recurring.recurrence_pattern!] ?? recurring.recurrence_pattern) : scope?.schedule ?? null,
                      next ? `next ${shortDate(next.shift_date)}` : null].filter(Boolean).join(" · ") || "—"}
                  </TableCell>
                  <TableCell>
                    <Tag tone={bookable ? "neutral" : "outline"}>{bookable ? "Active" : `Paused${c.status ? ` — ${c.status}` : ""}`}</Tag>
                    {bookable && !c.has_location && (
                      <div className="mt-1 text-xs text-muted-foreground">No service location yet — visits can’t be geofence-verified or billed until PRTCAS sets it.</div>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {bookable && (
                      <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => navigate(`/provider-portal/shifts?book=${c.id}`)}>
                        Book service
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
            {open.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="text-[13px] font-semibold">{r.client_name}</TableCell>
                <TableCell className="text-[13px]">{requestService(r)}</TableCell>
                <TableCell className="text-[13px]">{r.schedule ?? "—"}</TableCell>
                <TableCell>
                  {r.status === "submitted"
                    ? <Tag tone="outline">Awaiting PRTCAS activation</Tag>
                    : <Tag tone="accent">Not activated{r.decision_notes ? ` — ${r.decision_notes}` : ""}</Tag>}
                </TableCell>
                <TableCell className="text-right">
                  {r.status === "submitted" && (
                    <Button variant="outline" className="h-[34px] px-2.5 text-xs" disabled={withdraw.isPending} onClick={() => withdraw.mutate(r.id)}>
                      Withdraw
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SectionState>

      {onboarding && <OnboardDialog onClose={() => setOnboarding(false)} />}
    </SubcontractorShell>
  );
}

const BLANK: OnboardDraft = { name: "", funding: "", fundingDetail: "", service: "", schedule: "", email: "", phone: "", dob: "", address: "", notes: "" };

// Onboard client: the subcontractor sends the client's details with the care plan or service
// agreement; PRTCAS verifies the funding and activates the client, who then appears in My clients.
function OnboardDialog({ onClose }: { onClose: () => void }) {
  const entity = useMyProviderEntity();
  const submit = useSubmitSubOnboarding(entity.data?.entity_id);
  const [d, setD] = useState<OnboardDraft>(BLANK);
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const problems = onboardProblems(d);
  const set = (k: keyof OnboardDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setD({ ...d, [k]: e.target.value });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Onboard client</DialogTitle>
          <DialogDescription>
            Upload the care plan or service agreement and confirm the client’s details. PRTCAS verifies the funding and activates the client — on activation they appear in My clients.
          </DialogDescription>
        </DialogHeader>
        <form
          id="sub-onboard"
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault(); setTouched(true);
            if (problems.length) return;
            submit.mutate({ draft: d, file }, { onSuccess: onClose });
          }}
        >
          <PlanExtractPanel
            id="so-doc" segmentHint="ndis" label="Care plan or service agreement (PDF, DOCX or photo)"
            onFile={setFile}
            onExtracted={({ data }) => setD((cur) => ({
              ...cur,
              name: data.client_name || cur.name,
              funding: cur.funding || (data.detected_segment === "ndis" ? "ndis" : data.hcp_level ? "hcp" : cur.funding),
              fundingDetail: cur.fundingDetail || (data.hcp_level ? `HCP L${data.hcp_level}` : data.ndis_number ? `NDIS ${data.ndis_number}` : ""),
              service: cur.service || (data.support_categories?.[0]?.support_item_name || data.support_categories?.[0]?.category || ""),
              notes: cur.notes || supportsSummary(data).slice(0, 4000),
            }))}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="so-name">Client’s name</Label><Input id="so-name" value={d.name} onChange={set("name")} maxLength={120} /></div>
            <div className="grid gap-1.5"><Label htmlFor="so-dob">Date of birth</Label><Input id="so-dob" type="date" value={d.dob} onChange={set("dob")} /></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Funding</Label>
              <Select value={d.funding} onValueChange={(v) => setD({ ...d, funding: v as Funding })}>
                <SelectTrigger aria-label="Funding"><SelectValue placeholder="How is the service funded?" /></SelectTrigger>
                <SelectContent>{(Object.keys(FUNDING_LABEL) as Funding[]).map((f) => <SelectItem key={f} value={f}>{FUNDING_LABEL[f]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5"><Label htmlFor="so-fdetail">Funding detail</Label><Input id="so-fdetail" placeholder="e.g. HCP L2 or NDIS core" value={d.fundingDetail} onChange={set("fundingDetail")} maxLength={120} /></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="so-service">Service you’ll deliver</Label><Input id="so-service" placeholder="e.g. Garden maintenance" value={d.service} onChange={set("service")} maxLength={200} /></div>
            <div className="grid gap-1.5"><Label htmlFor="so-sched">Schedule</Label><Input id="so-sched" placeholder="e.g. Fortnightly · Tue am" value={d.schedule} onChange={set("schedule")} maxLength={120} /></div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="so-addr">Service address</Label><Input id="so-addr" value={d.address} onChange={set("address")} maxLength={300} /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="so-email">Email (for their portal invite)</Label><Input id="so-email" type="email" value={d.email} onChange={set("email")} /></div>
            <div className="grid gap-1.5"><Label htmlFor="so-phone">Phone</Label><Input id="so-phone" value={d.phone} onChange={set("phone")} maxLength={30} /></div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="so-notes">Notes for PRTCAS</Label><Textarea id="so-notes" value={d.notes} onChange={set("notes")} maxLength={4000} /></div>
          {touched && problems.length > 0 && <ul className="list-disc pl-5 text-xs text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="sub-onboard" disabled={submit.isPending || !entity.data}>{submit.isPending ? "Sending…" : "Send to PRTCAS"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
