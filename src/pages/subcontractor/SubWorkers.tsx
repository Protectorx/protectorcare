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
import { useMyProviderEntity, useSubWorkers, type SubWorker } from "@/hooks/use-subcontractor-workspace";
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
