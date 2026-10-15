import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag, type TagTone } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { supabase } from "@/integrations/supabase/client";
import { useMyProviderEntity, useSubContext, useSubWorkers, type SubWorker } from "@/hooks/use-subcontractor-workspace";
import { dbRpc } from "@/integrations/supabase/db";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";

const SCREENING: Record<SubWorker["screening"], { label: string; tone: TagTone }> = {
  current: { label: "Current", tone: "neutral" },
  expired: { label: "Expired — cannot roster", tone: "accent" },
  pending: { label: "Pending — cannot roster", tone: "accent" },
  none: { label: "Not recorded — cannot roster", tone: "outline" },
};

export default function SubWorkers() {
  const { user } = useAuth();
  const { isModuleEnabled } = useTenantModules();
  // Wages are the subcontractor's own: timesheets and pay runs stay one click away.
  const payLinks = [
    isModuleEnabled("timesheets") ? { to: "/timesheets", label: "Timesheets" } : null,
    isModuleEnabled("payroll") ? { to: "/payroll", label: "Pay runs" } : null,
  ].filter(Boolean) as Array<{ to: string; label: string }>;
  const workers = useSubWorkers();
  const entity = useMyProviderEntity();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ email: "", full_name: "" });
  const ctx = useSubContext();
  const isSpace = ctx.data?.mode === "space";
  // BR-1 space: PRTCAS records screening (umbrella compliance); the subcontractor hands over the check.
  const [screenFor, setScreenFor] = useState<SubWorker | null>(null);
  const [screen, setScreen] = useState({ check: "", expiry: "" });
  const submitScreening = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("sub_submit_worker_screening", { _employee_id: screenFor!.id, _check_number: screen.check.trim(), _expiry: screen.expiry });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success("Sent to PRTCAS to verify and record"); setScreenFor(null); setScreen({ check: "", expiry: "" }); },
    onError: (e: Error) => toast.error(e.message),
  });

  // Subcontractors invite their own workers without PRTCAS approval; screening still gates rostering.
  const invite = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("invite-entity-worker", {
        body: { entity_id: entity.data!.entity_id, email: form.email.trim(), full_name: form.full_name.trim() || undefined },
      });
      const msg = (data as { error?: string } | null)?.error;
      if (error || msg) throw new Error(msg || error?.message || "Invite failed");
      return data as { pending?: boolean; email_queued?: boolean } | null;
    },
    onSuccess: (data) => {
      if (data?.pending && data.email_queued === false) {
        toast.warning("Invitation recorded, but the email could not be sent. They can accept it from the banner when they next sign in.");
      } else {
        toast.success("Invite sent — they complete onboarding and screening before their first shift");
      }
      setOpen(false);
      setForm({ email: "", full_name: "" });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <SubcontractorShell
      title="My workers"
      description="Your own staff — you pay their wages; screening must stay current under the PRTCAS agreement."
      actions={<Button className="min-h-[42px]" disabled={!entity.data} onClick={() => setOpen(true)}>+ Add worker</Button>}
    >
      <SectionState
        loading={workers.isLoading}
        error={workers.error}
        empty={workers.data?.length === 0 ? "No workers yet. Invite your staff to onboard." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Worker</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Screening</TableHead>
              <TableHead>Status</TableHead>
              {isSpace && <TableHead />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {(workers.data ?? []).map((w) => {
              const st = SCREENING[w.screening];
              return (
                <TableRow key={w.id}>
                  <TableCell className="text-[13px] font-semibold">{w.full_name}{user && w.user_id === user.id ? " (you)" : ""}</TableCell>
                  <TableCell className="text-[13px]">{w.position ?? "—"}</TableCell>
                  <TableCell className="text-[13px]">
                    {[w.check_number, w.screening_expiry ? `to ${new Date(`${w.screening_expiry}T00:00:00`).toLocaleDateString("en-AU", { month: "short", year: "numeric" })}` : null].filter(Boolean).join(" · ") || "—"}
                  </TableCell>
                  <TableCell><Tag tone={st.tone}>{st.label}</Tag></TableCell>
                  {isSpace && (
                    <TableCell className="text-right">
                      {w.screening !== "current" && <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => setScreenFor(w)}>Send screening to PRTCAS</Button>}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {payLinks.length > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">
            Paying your workers:{" "}
            {payLinks.map((l, i) => <span key={l.to}>{i > 0 && " · "}<Link className="underline" to={l.to}>{l.label}</Link></span>)}
          </p>
        )}
      </SectionState>

      <Dialog open={!!screenFor} onOpenChange={(o) => { if (!o) setScreenFor(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Worker screening — {screenFor?.full_name}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">PRTCAS verifies the check in the NDIS Worker Screening Database and records it. The worker can be rostered once it's recorded as cleared.</p>
          <div className="space-y-3">
            <div className="space-y-1"><Label htmlFor="sc-num">NDISWSD check number</Label><Input id="sc-num" value={screen.check} onChange={(e) => setScreen((x) => ({ ...x, check: e.target.value }))} /></div>
            <div className="space-y-1"><Label htmlFor="sc-exp">Expiry date</Label><Input id="sc-exp" type="date" value={screen.expiry} onChange={(e) => setScreen((x) => ({ ...x, expiry: e.target.value }))} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setScreenFor(null)}>Cancel</Button>
            <Button disabled={!screen.check.trim() || !screen.expiry || submitScreening.isPending} onClick={() => submitScreening.mutate()}>Send to PRTCAS</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add worker</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="wk-name">Full name</Label>
              <Input id="wk-name" value={form.full_name} onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="wk-email">Email</Label>
              <Input id="wk-email" type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!form.email.includes("@") || invite.isPending} onClick={() => invite.mutate()}>
              {invite.isPending ? "Sending…" : "Send invite"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SubcontractorShell>
  );
}
