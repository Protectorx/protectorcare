import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { QueryError } from "@/components/QueryError";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, ShieldCheck, Info, Loader2, Ban } from "lucide-react";
import {
  CONSENT_TYPES, CONSENT_SCOPES, SHARE_WITH_KINDS, CONSENT_SOURCES,
  scopeLabel, shareWithLabel, describeConsent, type ConsentRow,
} from "@/lib/consent";

/**
 * Consent — who this person's information may be shared with, which information, and why.
 *
 * The records here are append-only. Nothing on this screen edits a consent: withdrawal is a separate
 * one-way action that records who withdrew it and why, and a mistake is corrected by recording a new
 * consent that supersedes the old one. That is enforced in the database, not here — there is no
 * UPDATE or DELETE policy on the table at all.
 */
export default function ConsentTab() {
  const { tenantId, hasRole } = useAuth();
  const qc = useQueryClient();
  const canRecord =
    hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager") || hasRole("employee");

  const [open, setOpen] = useState(false);
  const [revoking, setRevoking] = useState<ConsentRow | null>(null);
  const [reason, setReason] = useState("");

  const [clientId, setClientId] = useState("");
  const [consentType, setConsentType] = useState("share_information");
  const [scopes, setScopes] = useState<string[]>([]);
  const [shareKind, setShareKind] = useState("");
  const [shareName, setShareName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [expires, setExpires] = useState("");
  const [source, setSource] = useState("portal");
  const [evidence, setEvidence] = useState("");

  const reset = () => {
    setClientId(""); setConsentType("share_information"); setScopes([]);
    setShareKind(""); setShareName(""); setPurpose(""); setExpires("");
    setSource("portal"); setEvidence("");
  };

  const { data: clients = [] } = useQuery({
    queryKey: ["clients-for-consent", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients")
        .select("id, name").eq("tenant_id", tenantId!).is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
  });

  const { data: consents = [], isLoading, error: consentsError, refetch: refetchConsents, isFetching: consentsFetching } = useQuery({
    queryKey: ["client_consents", tenantId],
    meta: { errorInline: true },
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.from("client_consents")
        .select("*").eq("tenant_id", tenantId!).order("granted_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as ConsentRow[];
    },
  });

  const clientName = (id: string) => clients.find((c) => c.id === id)?.name ?? "—";

  const record = useMutation({
    mutationFn: async () => {
      if (!clientId) throw new Error("Choose the person this consent belongs to.");
      if (scopes.length === 0) {
        // The database treats an unnamed category as not consented, so an empty scope produces a
        // record that permits nothing. Better to refuse it here than to store a consent that silently
        // authorises no disclosure at all.
        throw new Error("Tick at least one category of information — a consent with none permits nothing.");
      }
      if (!shareKind) throw new Error("Say who the information may be shared with.");
      const { error } = await dbRpc("grant_client_consent", {
        _client_id: clientId,
        _consent_type: consentType,
        _scope: scopes,
        _share_with_kind: shareKind,
        _share_with_entity_id: null,
        _share_with_name: shareName.trim() || null,
        _purpose: purpose.trim() || null,
        _expires_at: expires ? new Date(expires).toISOString() : null,
        _source: source,
        _evidence_ref: evidence.trim() || null,
        _consent_text_version: null,
        _supersedes: null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Consent recorded");
      qc.invalidateQueries({ queryKey: ["client_consents"] });
      setOpen(false); reset();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const withdraw = useMutation({
    mutationFn: async () => {
      if (!revoking) return;
      if (!reason.trim()) throw new Error("Record why the consent was withdrawn.");
      const { error } = await dbRpc("revoke_client_consent", {
        _consent_id: revoking.id, _reason: reason.trim(),
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Consent withdrawn");
      qc.invalidateQueries({ queryKey: ["client_consents"] });
      setRevoking(null); setReason("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const isActive = (c: ConsentRow) =>
    !c.revoked_at && (!c.expires_at || new Date(c.expires_at) > new Date());

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Consent to share</h2>
          <p className="text-sm text-muted-foreground">
            What each person has agreed may be shared, with whom, and for what purpose.
          </p>
        </div>
        {canRecord && (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4 mr-2" /> Record consent
          </Button>
        )}
      </div>

      <div className="flex gap-2 rounded-md border bg-muted/40 p-3 text-sm">
        <Info className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
        <p className="text-muted-foreground">
          These records cannot be edited or deleted — by anyone, including an administrator. A consent
          is evidence of something a person did, so the only change possible is withdrawing it, which
          records who withdrew it and why. To correct a mistake, record a new consent that supersedes it.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" /> Recorded consents
            <Badge variant="secondary">{consents.length}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {consentsError ? (
            <QueryError what="consents" error={consentsError} onRetry={() => void refetchConsents()} retrying={consentsFetching} />
          ) : isLoading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : consents.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">
              No consent has been recorded yet. A person cannot be activated for service until at
              least one active consent exists.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Person</TableHead>
                    <TableHead>Consent</TableHead>
                    <TableHead>Shared with</TableHead>
                    <TableHead>Information</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {consents.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-medium">{clientName(c.client_id)}</TableCell>
                      <TableCell className="text-sm">
                        {CONSENT_TYPES.find((t) => t.value === c.consent_type)?.label ?? c.consent_type}
                        {c.purpose && (
                          <div className="text-xs text-muted-foreground">{c.purpose}</div>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {shareWithLabel(c.share_with_kind)}
                        {c.share_with_name && (
                          <div className="text-xs text-muted-foreground">{c.share_with_name}</div>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">
                        {(c.scope ?? []).length === 0
                          ? <span className="text-muted-foreground">none — permits nothing</span>
                          : (c.scope ?? []).map(scopeLabel).join(", ")}
                      </TableCell>
                      <TableCell>
                        {isActive(c)
                          ? <Badge variant="secondary">active</Badge>
                          : c.revoked_at
                            ? <Badge variant="outline" className="gap-1"><Ban className="h-3 w-3" /> withdrawn</Badge>
                            : <Badge variant="outline">expired</Badge>}
                        {c.revoked_at && c.revocation_reason && (
                          <div className="text-xs text-muted-foreground mt-0.5">{c.revocation_reason}</div>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {canRecord && isActive(c) && (
                          <Button size="sm" variant="outline"
                            onClick={() => { setRevoking(c); setReason(""); }}>
                            Withdraw
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Record ------------------------------------------------------------------ */}
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Record consent</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Person</Label>
              <Select value={clientId} onValueChange={setClientId}>
                <SelectTrigger className="h-9"><SelectValue placeholder="Choose…" /></SelectTrigger>
                <SelectContent>
                  {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="text-xs">What they are consenting to</Label>
              <Select value={consentType} onValueChange={setConsentType}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CONSENT_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="text-xs">Which information</Label>
              <div className="mt-1 grid grid-cols-2 gap-1.5">
                {CONSENT_SCOPES.map((s) => (
                  <label key={s.value} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={scopes.includes(s.value)}
                      onCheckedChange={(v) =>
                        setScopes((prev) => v ? [...prev, s.value] : prev.filter((x) => x !== s.value))}
                    />
                    {s.label}
                  </label>
                ))}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Only the categories ticked here are covered. Anything not ticked is not consented to.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">Shared with</Label>
                <Select value={shareKind} onValueChange={setShareKind}>
                  <SelectTrigger className="h-9"><SelectValue placeholder="Choose…" /></SelectTrigger>
                  <SelectContent>
                    {SHARE_WITH_KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Their name (optional)</Label>
                <Input className="h-9" value={shareName} onChange={(e) => setShareName(e.target.value)}
                  placeholder="e.g. Acme Plan Management" />
              </div>
            </div>

            <div>
              <Label className="text-xs">Purpose</Label>
              <Textarea rows={2} value={purpose} onChange={(e) => setPurpose(e.target.value)}
                placeholder="Why this information may be shared" />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <Label className="text-xs">Expires (optional)</Label>
                <Input type="date" className="h-9" value={expires} onChange={(e) => setExpires(e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">How captured</Label>
                <Select value={source} onValueChange={setSource}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CONSENT_SOURCES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Evidence ref</Label>
                <Input className="h-9" value={evidence} onChange={(e) => setEvidence(e.target.value)}
                  placeholder="Form / file" />
              </div>
            </div>

            {clientId && scopes.length > 0 && shareKind && (
              <p className="rounded-md border bg-muted/40 p-2 text-xs text-muted-foreground">
                {describeConsent(clientName(clientId), consentType, scopes, shareKind, shareName)}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={record.isPending} onClick={() => record.mutate()}>
              {record.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Record
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Withdraw ---------------------------------------------------------------- */}
      <Dialog open={!!revoking} onOpenChange={(o) => { if (!o) { setRevoking(null); setReason(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Withdraw consent</DialogTitle></DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              This does not delete the record. It stamps the withdrawal with your name, the time, and
              the reason below, and it cannot be undone — if consent is given again later, record it
              as a new consent.
            </p>
            <div>
              <Label className="text-xs">Reason</Label>
              <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Withdrawn by the participant at the plan review meeting" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevoking(null)}>Cancel</Button>
            <Button variant="destructive" disabled={withdraw.isPending || !reason.trim()}
              onClick={() => withdraw.mutate()}>
              {withdraw.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Withdraw
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
