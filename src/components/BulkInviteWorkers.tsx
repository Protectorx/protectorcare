import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { UserPlus, Loader2 } from "lucide-react";
import { toast } from "sonner";

interface ParsedRow { full_name: string; email: string; position: string; phone: string; }
// "link" = the invite exists but email delivery is not configured on the platform yet, so the
// admin must hand the setup link over themselves (the row carries it).
interface RowResult { email: string; state: "created" | "invited" | "link" | "duplicate" | "error"; detail?: string; setupUrl?: string; }

const HEADER_ALIASES: Record<string, keyof ParsedRow> = {
  name: "full_name", full_name: "full_name", "full name": "full_name", worker: "full_name",
  email: "email", "email address": "email",
  position: "position", role: "position", title: "position", "job title": "position",
  phone: "phone", mobile: "phone", "phone number": "phone",
};

/** Tiny CSV parser (comma-delimited, optional quoted fields). Good enough for a paste box. */
function parseCsv(text: string): ParsedRow[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return [];
  const splitLine = (l: string) => l.match(/(".*?"|[^,]+)(?=\s*,|\s*$)/g)?.map((c) => c.replace(/^"|"$/g, "").trim()) ?? [];
  const header = splitLine(lines[0]).map((h) => h.toLowerCase());
  const hasHeader = header.some((h) => h in HEADER_ALIASES);
  const cols = hasHeader ? header.map((h) => HEADER_ALIASES[h]) : (["full_name", "email", "position", "phone"] as (keyof ParsedRow)[]);
  const bodyLines = hasHeader ? lines.slice(1) : lines;
  const rows: ParsedRow[] = [];
  for (const line of bodyLines) {
    const cells = splitLine(line);
    const row: ParsedRow = { full_name: "", email: "", position: "", phone: "" };
    cols.forEach((c, i) => { if (c && cells[i]) (row[c] as string) = cells[i]; });
    if (row.email) rows.push(row);
  }
  return rows;
}

const isEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export default function BulkInviteWorkers({ onDone }: { onDone?: () => void }) {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<RowResult[] | null>(null);

  const parsed = useMemo(() => parseCsv(raw), [raw]);
  const valid = parsed.filter((r) => r.full_name && isEmail(r.email));
  const invalid = parsed.length - valid.length;

  const run = async () => {
    if (!tenant) return;
    setRunning(true);
    setResults(null);
    const out: RowResult[] = [];
    // Existing emails in this tenant → skip duplicates.
    const emails = valid.map((r) => r.email.toLowerCase());
    const { data: existing } = await dbUntyped
      .from("employees").select("email").eq("tenant_id", tenant.id).is("deleted_at", null);
    const have = new Set(((existing ?? []) as { email: string | null }[]).map((e) => (e.email ?? "").toLowerCase()).filter(Boolean));

    for (const r of valid) {
      const key = r.email.toLowerCase();
      if (have.has(key)) { out.push({ email: r.email, state: "duplicate" }); continue; }
      try {
        const { data: emp, error } = await dbUntyped.from("employees").insert({
          tenant_id: tenant.id,
          full_name: r.full_name,
          email: r.email,
          position: r.position || null,
          phone: r.phone || null,
          // Active from day one: every roster/attendance/assignment picker filters is_active=true,
          // so an "inactive until onboarded" worker was invisible everywhere (QA: the invited
          // worker existed but "reported zero workers"). Onboarding progress is onboarding_status.
          is_active: true,
        }).select("id").single();
        if (error || !emp) { out.push({ email: r.email, state: "error", detail: error?.message }); continue; }
        have.add(key);
        // Send the worker-mobile onboarding invite (best-effort — the record exists either way).
        try {
          const { data: inv, error: invErr } = await supabase.functions.invoke("worker-mobile-issue-invite", { body: { employee_id: emp.id } });
          const res = inv as { email_queued?: boolean; delivery_configured?: boolean; setup_url?: string } | null;
          if (invErr) {
            out.push({ email: r.email, state: "created", detail: "record created, invite failed" });
          } else if (res?.delivery_configured === false || res?.email_queued === false) {
            out.push({ email: r.email, state: "link", detail: "email not configured — copy link", setupUrl: res?.setup_url });
          } else {
            out.push({ email: r.email, state: "invited", setupUrl: res?.setup_url });
          }
        } catch {
          out.push({ email: r.email, state: "created", detail: "record created, invite failed" });
        }
      } catch (e) {
        out.push({ email: r.email, state: "error", detail: (e as Error).message });
      }
    }
    setResults(out);
    setRunning(false);
    const invited = out.filter((o) => o.state === "invited").length;
    const linkOnly = out.filter((o) => o.state === "link").length;
    const created = out.filter((o) => o.state === "created").length;
    qc.invalidateQueries({ queryKey: ["compliance_employees"] });
    if (linkOnly > 0) {
      toast.warning(
        `${linkOnly} invite${linkOnly === 1 ? "" : "s"} created but email delivery isn't set up yet — use "Copy setup links" and send them yourself.`,
        { duration: 15000 },
      );
    } else {
      toast.success(`${invited} invited, ${created} created, ${out.filter((o) => o.state === "duplicate").length} skipped`);
    }
    onDone?.();
  };

  const copySetupLinks = () => {
    const lines = (results ?? [])
      .filter((r) => r.setupUrl)
      .map((r) => `${r.email}: ${r.setupUrl}`);
    if (lines.length === 0) return;
    navigator.clipboard?.writeText(lines.join("\n")).then(
      () => toast.success(`${lines.length} setup link${lines.length === 1 ? "" : "s"} copied`),
      () => toast.error("Couldn't copy to the clipboard"),
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setRaw(""); setResults(null); } }}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline"><UserPlus className="h-4 w-4 mr-1" /> Bulk invite (CSV)</Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Bulk-invite workers</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">
          Paste CSV with columns <code>name, email, position, phone</code> (a header row is optional).
          Each new worker gets an employee record and an onboarding invite. Existing emails are skipped.
        </p>
        <Textarea
          rows={7}
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          placeholder={"name,email,position,phone\nJane Smith,jane@example.com,Support Worker,0412 000 000"}
          className="font-mono text-xs"
        />
        {raw.trim() && (
          <p className="text-xs text-muted-foreground">
            {valid.length} valid row{valid.length === 1 ? "" : "s"}
            {invalid > 0 && <span className="text-warning-emphasis"> · {invalid} skipped (missing name/email)</span>}
          </p>
        )}

        {results && (
          <div className="rounded-md border border-border divide-y max-h-48 overflow-y-auto">
            {results.map((r, i) => (
              <div key={i} className="flex items-center justify-between px-3 py-1.5 text-xs">
                <span className="truncate">{r.email}</span>
                <Badge
                  variant={r.state === "invited" ? "default" : r.state === "duplicate" ? "secondary" : r.state === "error" ? "destructive" : "outline"}
                  className={r.state === "link" ? "text-[10px] border-warning text-warning-emphasis" : "text-[10px]"}
                >
                  {r.state}{r.detail ? ` · ${r.detail}` : ""}
                </Badge>
              </div>
            ))}
          </div>
        )}

        <DialogFooter>
          {results?.some((r) => r.setupUrl) && (
            <Button variant="outline" onClick={copySetupLinks}>
              Copy setup links
            </Button>
          )}
          <Button onClick={run} disabled={running || valid.length === 0}>
            {running ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <UserPlus className="h-4 w-4 mr-1" />}
            {results ? "Re-run" : `Invite ${valid.length} worker${valid.length === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
