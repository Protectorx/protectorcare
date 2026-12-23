// Statement of Rights (Aged Care Act 2024). Every aged care client, whether they have been given a copy of the
// Statement and had it explained (Aged Care Rules 2025 s 155-15, before or when services start), and whether they
// acknowledged it, in the portal or to staff. Records are append-only: a mistake is corrected by a new record that
// supersedes the old one. The database enforces that (record_aged_care_rights; no write policy on the table).
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { QueryError } from "@/components/QueryError";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, ScrollText, Plus, History } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/display-format";
import { todayIso } from "@/lib/coordination";
import {
  ACKNOWLEDGEMENTS, COPY_FORMATS, EXPLAINED_HOW, RECEIVED_BY, STATEMENT_VERSION,
  currentRecords, describeRecord, rightsStatus, validateRightsForm,
  type RightsForm, type RightsRecord,
} from "@/lib/aged-care-rights";
import { StatementOfRightsText, printStatementOfRights } from "@/components/aged-care/StatementOfRights";

type Filter = "attention" | "all";

// The data API caps a response at its max-rows setting (1,000 on Supabase), so read every page rather than trust a
// single .limit(): a register that silently stops at the cap would show "Nothing recorded" for whoever is past it.
const PAGE = 1000;
async function fetchAllPages<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
}
interface ClientRow { id: string; name: string; status: string | null }

const emptyForm = (today: string): RightsForm => ({
  given_on: today, copy_given: true, copy_format: "printed", explained: true, explained_how: "in_person",
  acknowledgement: "signed", received_by: "self", received_by_name: "", relationship: "", language: "", notes: "",
});

export default function AgedCareRightsTab() {
  const { tenantId, tenant, hasRole } = useAuth();
  const qc = useQueryClient();
  const canRecord = hasRole("company_admin") || hasRole("manager") || hasRole("platform_admin");
  const [filter, setFilter] = useState<Filter>("attention");
  const [recordFor, setRecordFor] = useState<ClientRow | null>(null);
  const [historyFor, setHistoryFor] = useState<ClientRow | null>(null);
  const [showStatement, setShowStatement] = useState(false);
  const today = todayIso();
  const [form, setForm] = useState<RightsForm>(() => emptyForm(today));
  const [supersedes, setSupersedes] = useState<string>("");

  const clientsQ = useQuery({
    queryKey: ["aged_care_rights_clients", tenantId],
    enabled: !!tenantId,
    queryFn: () => fetchAllPages<ClientRow>((from, to) => supabase.from("clients").select("id, name, status")
      .eq("segment", "aged_care").is("deleted_at", null).order("name").order("id").range(from, to)),
  });
  const recordsQ = useQuery({
    queryKey: ["aged_care_rights_records", tenantId],
    enabled: !!tenantId,
    queryFn: () => fetchAllPages<RightsRecord>((from, to) => dbUntyped.from("aged_care_rights_records")
      .select("id, client_id, statement_version, given_on, copy_given, copy_format, explained, explained_how, language, acknowledgement, received_by, received_by_name, relationship, source, notes, supersedes, recorded_by, recorded_at")
      .order("given_on", { ascending: false }).order("id").range(from, to)),
  });

  const byClient = useMemo(() => {
    const m = new Map<string, RightsRecord[]>();
    for (const r of recordsQ.data ?? []) m.set(r.client_id, [...(m.get(r.client_id) ?? []), r]);
    return m;
  }, [recordsQ.data]);

  const rows = useMemo(() => (clientsQ.data ?? []).map((c) => ({ client: c, status: rightsStatus(byClient.get(c.id) ?? []) })), [clientsQ.data, byClient]);
  const shown = filter === "all" ? rows : rows.filter((r) => !r.status.met);
  const counts = useMemo(() => ({
    met: rows.filter((r) => r.status.met).length,
    partial: rows.filter((r) => !r.status.met && (r.status.copyGivenOn || r.status.explainedOn)).length,
    none: rows.filter((r) => !r.status.copyGivenOn && !r.status.explainedOn).length,
  }), [rows]);

  const record = useMutation({
    mutationFn: async ({ clientId, f, sup }: { clientId: string; f: RightsForm; sup: string }) => {
      const { error } = await dbRpc("record_aged_care_rights", {
        _client_id: clientId, _given_on: f.given_on, _copy_given: f.copy_given,
        _copy_format: f.copy_given ? f.copy_format : null, _explained: f.explained,
        _explained_how: f.explained ? f.explained_how : null, _acknowledgement: f.acknowledgement,
        _received_by: f.received_by, _received_by_name: f.received_by === "self" ? null : f.received_by_name.trim(),
        // Only what the form shows: a hidden field keeps what was typed before it was hidden.
        _relationship: f.received_by === "self" ? null : f.relationship.trim() || null,
        _language: f.explained ? f.language.trim() || null : null,
        _notes: f.notes.trim() || null, _supersedes: sup || null, _statement_version: STATEMENT_VERSION,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Statement of Rights recorded");
      qc.invalidateQueries({ queryKey: ["aged_care_rights_records"] });
      setRecordFor(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const openRecord = (c: ClientRow) => { setForm(emptyForm(todayIso())); setSupersedes(""); setRecordFor(c); };
  const submit = () => {
    if (!recordFor) return;
    const err = validateRightsForm(form, todayIso());
    if (err) { toast.error(err); return; }
    record.mutate({ clientId: recordFor.id, f: form, sup: supersedes });
  };
  const print = () => { if (!printStatementOfRights(tenant?.name)) toast.error("Your browser blocked the print window. Allow pop-ups for this site and try again."); };
  const set = <K extends keyof RightsForm>(k: K, v: RightsForm[K]) => setForm((p) => ({ ...p, [k]: v }));
  // Staff correct staff records only; a person's own acknowledgement in the app is never superseded by staff.
  const recordCurrent = recordFor ? currentRecords(byClient.get(recordFor.id) ?? []).filter((r) => r.source === "staff") : [];
  const history = historyFor ? [...(byClient.get(historyFor.id) ?? [])].sort((a, b) => b.recorded_at.localeCompare(a.recorded_at)) : [];
  const replacedIds = new Set((recordsQ.data ?? []).map((r) => r.supersedes).filter(Boolean));

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2"><ScrollText className="h-4 w-4" /> Statement of Rights</CardTitle>
          <CardDescription>
            Under the Aged Care Act 2024 each aged care client must be given a copy of the Statement of Rights and helped
            to understand it, before or when their services start (Aged Care Rules 2025, s 155-15). Records are kept as
            evidence and cannot be edited; correct a mistake by recording again.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2 items-center">
          <Badge variant="outline" className="bg-success/10 text-success border-success/20">Given and explained: {counts.met}</Badge>
          <Badge variant="outline" className="bg-warning/10 text-warning-emphasis border-warning/20">Part done: {counts.partial}</Badge>
          <Badge variant="outline" className="bg-destructive/10 text-destructive border-destructive/20">Nothing recorded: {counts.none}</Badge>
          <div className="ml-auto flex gap-2">
            <Select value={filter} onValueChange={(v) => setFilter(v as Filter)}>
              <SelectTrigger className="w-[180px]" aria-label="Which clients"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="attention">Needs action</SelectItem>
                <SelectItem value="all">All aged care clients</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" onClick={() => setShowStatement(true)}>View the Statement</Button>
          </div>
        </CardContent>
      </Card>

      <Card><CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>Copy given</TableHead>
              <TableHead>Explained</TableHead>
              <TableHead className="hidden md:table-cell">Acknowledged</TableHead>
              <TableHead className="w-[160px]">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {clientsQ.isError || recordsQ.isError ? (
              <TableRow><TableCell colSpan={5}><QueryError what="Statement of Rights records" error={clientsQ.error ?? recordsQ.error} onRetry={() => { void clientsQ.refetch(); void recordsQ.refetch(); }} retrying={clientsQ.isFetching || recordsQ.isFetching} /></TableCell></TableRow>
            ) : clientsQ.isLoading || recordsQ.isLoading ? (
              <TableRow><TableCell colSpan={5} className="text-center py-8"><Loader2 className="h-5 w-5 animate-spin inline" /></TableCell></TableRow>
            ) : shown.length === 0 ? (
              <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                {rows.length === 0 ? "No aged care clients yet." : "Every aged care client has been given the Statement and had it explained."}
              </TableCell></TableRow>
            ) : shown.map(({ client: c, status: s }) => (
              <TableRow key={c.id}>
                <TableCell>
                  <span className="font-medium">{c.name}</span>
                  {s.olderVersionOnly && <span className="block text-xs text-warning-emphasis">Recorded for an earlier version of the Statement only</span>}
                </TableCell>
                <TableCell className="text-sm">{s.copyGivenOn ? formatDate(s.copyGivenOn) : <span className="text-destructive">Not recorded</span>}</TableCell>
                <TableCell className="text-sm">{s.explainedOn ? formatDate(s.explainedOn) : <span className="text-destructive">Not recorded</span>}</TableCell>
                <TableCell className="text-sm hidden md:table-cell">{s.acknowledgedOn ? formatDate(s.acknowledgedOn) : <span className="text-muted-foreground">No</span>}</TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    {canRecord && (
                      <Button size="sm" variant="outline" onClick={() => openRecord(c)} aria-label={`Record the Statement of Rights for ${c.name}`}>
                        <Plus className="h-3.5 w-3.5 mr-1" /> Record
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" disabled={!(byClient.get(c.id)?.length)} title="History"
                      aria-label={`History for ${c.name}`} onClick={() => setHistoryFor(c)}>
                      <History className="h-4 w-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>

      <Dialog open={showStatement} onOpenChange={setShowStatement}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Statement of Rights</DialogTitle></DialogHeader>
          <StatementOfRightsText provider={tenant?.name} onPrint={print} />
        </DialogContent>
      </Dialog>

      <Dialog open={!!recordFor} onOpenChange={(o) => { if (!o) setRecordFor(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Record the Statement of Rights</DialogTitle>
            <DialogDescription>{recordFor?.name}: what was given, how it was explained, and who received it.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="acr-date">Date it happened</Label>
              <Input id="acr-date" type="date" max={today} min="2025-11-01" value={form.given_on} onChange={(e) => set("given_on", e.target.value)} />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="acr-copy" checked={form.copy_given} onCheckedChange={(v) => set("copy_given", v === true)} />
              <Label htmlFor="acr-copy">A copy of the Statement was given</Label>
            </div>
            {form.copy_given && (
              <Select value={form.copy_format} onValueChange={(v) => set("copy_format", v)}>
                <SelectTrigger aria-label="How the copy was given"><SelectValue /></SelectTrigger>
                <SelectContent>{COPY_FORMATS.map((x) => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}</SelectContent>
              </Select>
            )}
            <div className="flex items-center gap-2">
              <Checkbox id="acr-explained" checked={form.explained} onCheckedChange={(v) => set("explained", v === true)} />
              <Label htmlFor="acr-explained">It was explained, to help them understand it</Label>
            </div>
            {form.explained && (
              <div className="grid grid-cols-2 gap-2">
                <Select value={form.explained_how} onValueChange={(v) => set("explained_how", v)}>
                  <SelectTrigger aria-label="How it was explained"><SelectValue /></SelectTrigger>
                  <SelectContent>{EXPLAINED_HOW.map((x) => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}</SelectContent>
                </Select>
                <Input aria-label="Language, if not English" placeholder="Language, if not English" value={form.language} maxLength={60} onChange={(e) => set("language", e.target.value)} />
              </div>
            )}
            <div className="space-y-1">
              <Label>Who received it</Label>
              <Select value={form.received_by} onValueChange={(v) => set("received_by", v)}>
                <SelectTrigger aria-label="Who received it"><SelectValue /></SelectTrigger>
                <SelectContent>{RECEIVED_BY.map((x) => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {form.received_by !== "self" && (
              <div className="grid grid-cols-2 gap-2">
                <Input aria-label="Their name" placeholder="Their name" value={form.received_by_name} maxLength={160} onChange={(e) => set("received_by_name", e.target.value)} />
                <Input aria-label="Relationship" placeholder="Relationship (e.g. daughter)" value={form.relationship} maxLength={80} onChange={(e) => set("relationship", e.target.value)} />
              </div>
            )}
            <div className="space-y-1">
              <Label>Acknowledgement</Label>
              <Select value={form.acknowledgement} onValueChange={(v) => set("acknowledgement", v)}>
                <SelectTrigger aria-label="Acknowledgement"><SelectValue /></SelectTrigger>
                <SelectContent>{ACKNOWLEDGEMENTS.map((x) => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {recordCurrent.length > 0 && (
              <div className="space-y-1">
                <Label>Does this correct an earlier record?</Label>
                <Select value={supersedes || "none"} onValueChange={(v) => setSupersedes(v === "none" ? "" : v)}>
                  <SelectTrigger aria-label="Earlier record this corrects"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No, it is a new record</SelectItem>
                    {recordCurrent.map((r) => <SelectItem key={r.id} value={r.id}>Corrects the record of {formatDate(r.given_on)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="acr-notes">Notes</Label>
              <Textarea id="acr-notes" rows={2} maxLength={2000} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Optional: questions asked, where the signed copy is kept" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRecordFor(null)}>Cancel</Button>
            <Button onClick={submit} disabled={record.isPending}>{record.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!historyFor} onOpenChange={(o) => { if (!o) setHistoryFor(null); }}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{historyFor?.name}: Statement of Rights records</DialogTitle></DialogHeader>
          {history.length === 0 ? <p className="text-sm text-muted-foreground">Nothing recorded yet.</p> : (
            <ul className="space-y-3">
              {history.map((r) => (
                <li key={r.id} className="rounded-md border p-3 text-sm">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium">{formatDate(r.given_on)}</span>
                    <Badge variant="outline">{r.source === "portal" ? "In the app" : "Recorded by staff"}</Badge>
                    {replacedIds.has(r.id) && <Badge variant="outline" className="text-muted-foreground">Corrected by a later record</Badge>}
                  </div>
                  <p className="mt-1">{describeRecord(r)}</p>
                  {r.language && <p className="text-xs text-muted-foreground">Language: {r.language}</p>}
                  {r.notes && <p className="text-xs text-muted-foreground whitespace-pre-wrap">{r.notes}</p>}
                  <p className="text-xs text-muted-foreground">Entered {formatDate(r.recorded_at)}</p>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
