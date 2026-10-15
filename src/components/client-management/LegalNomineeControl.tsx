// Family Portal → a contact's legal nominee status. Managers and admins record that a full-access
// contact is the participant's legal nominee / representative (type, their legal name, evidence),
// or end it with a reason; both are audit-logged by the RPCs. A recorded nominee can sign the
// service agreement in the app with their own legal name. Everyone else sees the badge only.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dbRpc } from "@/integrations/supabase/db";
import {
  NOMINEE_TYPES, nomineeEligibility, nomineeError, nomineeTypeLabel, validateNomineeForm,
  type LegalNominee, type NomineeContact,
} from "@/lib/legal-nominee";

interface Props { contact: NomineeContact & { id: string; name: string }; nominee: LegalNominee | undefined; canManage: boolean }

export default function LegalNomineeControl({ contact, nominee, canManage }: Props) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<"set" | "end" | null>(null);
  const [type, setType] = useState("");
  const [legalName, setLegalName] = useState("");
  const [evidence, setEvidence] = useState("");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const done = (msg: string) => {
    qc.invalidateQueries({ queryKey: ["legal-nominees"] });
    setOpen(null); setFormError(null);
    toast.success(msg);
  };
  const setNominee = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("staff_set_legal_nominee", { _family_id: contact.id, _nominee_type: type, _legal_name: legalName.trim(), _evidence_note: evidence.trim() });
      if (error) throw new Error(nomineeError(error.message));
    },
    onSuccess: () => done(`${contact.name} is recorded as the legal nominee. They can now sign the service agreement in the app.`),
    onError: (e: Error) => setFormError(e.message),
  });
  const endNominee = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("staff_end_legal_nominee", { _family_id: contact.id, _reason: reason.trim() });
      if (error) throw new Error(nomineeError(error.message));
    },
    onSuccess: () => done(`${contact.name} is no longer recorded as the legal nominee.`),
    onError: (e: Error) => setFormError(e.message),
  });

  const ineligible = nomineeEligibility(contact);
  const openSet = () => {
    setType(nominee?.nominee_type ?? ""); setLegalName(nominee?.legal_name ?? contact.name); setEvidence(""); setFormError(null); setOpen("set");
  };
  const submitSet = () => {
    const err = validateNomineeForm({ type, legalName, evidence });
    if (err) { setFormError(err); return; }
    setNominee.mutate();
  };

  return (
    <>
      {nominee && (
        <Badge variant="outline" className="text-[10px]" title={`${nominee.legal_name} · evidence: ${nominee.evidence_note}`} data-testid="legal-nominee-badge">
          Legal nominee · {nomineeTypeLabel(nominee.nominee_type)}
        </Badge>
      )}
      {canManage && !nominee && !ineligible && (
        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={openSet}>Record as legal nominee</Button>
      )}
      {canManage && nominee && (
        <>
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={openSet}>Update nominee</Button>
          <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive" onClick={() => { setReason(""); setFormError(null); setOpen("end"); }}>End nominee</Button>
        </>
      )}

      <Dialog open={open === "set"} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record {contact.name} as the participant’s legal nominee</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">A recorded nominee can sign the service agreement in the app on the participant’s behalf, typing their own legal name. This is audit-logged and the participant is told.</p>
            <div className="space-y-1">
              <Label htmlFor="ln-type">Type</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger id="ln-type" aria-label="Nominee type"><SelectValue placeholder="Choose…" /></SelectTrigger>
                <SelectContent>{NOMINEE_TYPES.map((t) => <SelectItem key={t.type} value={t.type}>{t.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="ln-name">Their full legal name (as on the evidence)</Label>
              <Input id="ln-name" maxLength={160} value={legalName} onChange={(e) => setLegalName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ln-evidence">Evidence held</Label>
              <Textarea id="ln-evidence" maxLength={1000} placeholder="e.g. NDIA plan nominee letter dated 1 Sep 2026, filed in Documents" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
            </div>
            {formError && <p className="text-sm text-destructive" role="alert">{formError}</p>}
            <Button className="w-full" disabled={setNominee.isPending} onClick={submitSet}>{setNominee.isPending ? "Saving…" : "Record nominee"}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={open === "end"} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>End {contact.name}’s legal nominee record?</DialogTitle></DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="ln-reason">Reason</Label>
            <Textarea id="ln-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            {formError && <p className="text-sm text-destructive" role="alert">{formError}</p>}
            <Button className="w-full" variant="destructive" disabled={!reason.trim() || endNominee.isPending} onClick={() => endNominee.mutate()}>End nominee record</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
