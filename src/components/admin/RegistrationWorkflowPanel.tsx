import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, RefreshCw, AlertTriangle, CheckCircle2, BellRing, Database } from "lucide-react";
import { PROGRAM_LABEL, PROGRAM_REGISTRAR } from "@/lib/registration";
import { edgeFunctionMessage } from "@/lib/edge-function-error";

type Source = {
  id: string; label: string; url: string; configured: boolean; format: string;
  is_active: boolean; last_run_at: string | null; last_status: string | null;
  last_error: string | null; last_rows: number | null;
};
type ProgramStatus = {
  program: string;
  register_rows: number;
  register_last_loaded: string | null;
  sources: Source[];
  declared_registered: number;
  verified: number;
  awaiting_verification: number;
  register_review: number;
  under_umbrella: number;
  not_declared: number;
};
type Status = {
  programs: ProgramStatus[];
  tenants_total: number;
  tenants_no_declaration_at_all: number;
  checked_at: string;
};

const fmtDate = (s: string | null) =>
  s ? new Date(s).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }) : "never";

/**
 * Platform-only operations view for the provider-registration workflow.
 *
 * Exists because the workflow could fail silently: auto-verification runs against
 * public.provider_register, and that table sits at 0 rows whenever no register source is configured.
 * Nothing surfaced that, so declarations queued up while the automation meant to clear them could
 * never run. This panel makes the register load state the first thing you see, and lets a source be
 * pointed at a URL and re-ingested without hand-written SQL.
 */
export function RegistrationWorkflowPanel() {
  const { hasRole } = useAuth();
  const isPlatform = hasRole("platform_admin");
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, { url: string; active: boolean }>>({});

  const { data: status, isLoading, error } = useQuery({
    queryKey: ["registration_workflow_status"],
    enabled: isPlatform,
    queryFn: async () => {
      const { data, error } = await dbRpc<Status>("registration_workflow_status");
      if (error) throw new Error(error.message);
      return data as Status;
    },
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["registration_workflow_status"] });
    qc.invalidateQueries({ queryKey: ["pending_registrations"] });
    qc.invalidateQueries({ queryKey: ["tenant_registrations"] });
  };

  const saveSource = useMutation({
    mutationFn: async (v: { program: string; label: string; url: string; active: boolean }) => {
      const { error } = await dbRpc("set_provider_register_source", {
        _program: v.program, _source_label: v.label,
        _url: v.url.trim(), _format: "csv", _is_active: v.active,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      setDrafts((d) => { const n = { ...d }; delete n[`${v.program}::${v.label}`]; return n; });
      toast.success(v.active ? "Source saved and activated" : "Source saved (inactive)");
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Pulls the official registers and then re-runs auto-validation for every declaration.
  const refreshRegister = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("refresh-provider-register", { body: {} });
      if (error) throw new Error(await edgeFunctionMessage(error, data, "Register refresh failed"));
      return data;
    },
    onSuccess: (data: any) => {
      const results = Array.isArray(data?.results) ? data.results : [];
      const ok = results.filter((r: any) => r.ok);
      const bad = results.filter((r: any) => !r.ok);
      if (ok.length) toast.success(`Ingested ${ok.reduce((n: number, r: any) => n + (r.rows ?? 0), 0)} rows from ${ok.length} source(s)`);
      if (bad.length) toast.error(`${bad.length} source(s) failed: ${bad.map((r: any) => r.error).join("; ").slice(0, 180)}`);
      if (!results.length) toast.info("No active sources to refresh — configure a URL and activate it first.");
      if (data?.revalidate_error) toast.error(`Register loaded, but re-validation failed: ${String(data.revalidate_error).slice(0, 180)}`);
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const nudge = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<number>("nudge_undeclared_registrations", { _program: null });
      if (error) throw new Error(error.message);
      return data ?? 0;
    },
    onSuccess: (n) =>
      toast.success(n ? `Reminded ${n} admin(s) to declare their registration` : "Nobody to remind — every eligible tenant has declared"),
    onError: (e: Error) => toast.error(e.message),
  });

  if (!isPlatform) return null;
  if (isLoading) {
    return (
      <Card><CardContent className="py-8 flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading registration workflow status…
      </CardContent></Card>
    );
  }
  if (error || !status) {
    return (
      <Card><CardContent className="py-8 text-sm text-destructive">
        Couldn't load registration workflow status.
      </CardContent></Card>
    );
  }

  const anyRegisterEmpty = status.programs.some((p) => p.register_rows === 0);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <Database className="h-4 w-4" /> Registration workflow
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Providers declare their registration; it is auto-verified against the official register, and
          anything that can't be matched comes to you for a manual decision. Only a verified
          registration can claim directly — everyone else routes through the umbrella.
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        {anyRegisterEmpty && (
          <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
            <AlertTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
            <div className="text-sm">
              <p className="font-medium text-destructive">Auto-verification cannot run</p>
              <p className="text-muted-foreground">
                An official register holds no rows, so every declaration falls through to manual
                review. Configure the register URL below and activate it, then refresh.
              </p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={refreshRegister.isPending}
            onClick={() => refreshRegister.mutate()}>
            {refreshRegister.isPending
              ? <Loader2 className="h-4 w-4 animate-spin mr-2" />
              : <RefreshCw className="h-4 w-4 mr-2" />}
            Refresh registers now
          </Button>
          <Button size="sm" variant="outline" disabled={nudge.isPending} onClick={() => nudge.mutate()}>
            {nudge.isPending
              ? <Loader2 className="h-4 w-4 animate-spin mr-2" />
              : <BellRing className="h-4 w-4 mr-2" />}
            Remind undeclared providers
          </Button>
          <span className="text-xs text-muted-foreground self-center">
            {status.tenants_no_declaration_at_all} of {status.tenants_total} tenants have never declared
          </span>
        </div>

        {status.programs.map((p) => (
          <div key={p.program} className="rounded-md border p-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-sm">{PROGRAM_LABEL[p.program] ?? p.program}</span>
              <span className="text-xs text-muted-foreground">{PROGRAM_REGISTRAR[p.program]}</span>
              {p.register_rows > 0 ? (
                <Badge variant="secondary" className="gap-1">
                  <CheckCircle2 className="h-3 w-3" /> {p.register_rows.toLocaleString()} register entries
                </Badge>
              ) : (
                <Badge variant="destructive">Register not loaded</Badge>
              )}
              <span className="text-xs text-muted-foreground">
                last loaded {fmtDate(p.register_last_loaded)}
              </span>
            </div>

            {/* The declaration funnel — where every tenant sits for this programme. */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-xs">
              <Stat label="Verified" value={p.verified} tone="ok" />
              <Stat label="Awaiting review" value={p.awaiting_verification} tone={p.awaiting_verification ? "warn" : undefined} />
              <Stat label="Register mismatch" value={p.register_review} tone={p.register_review ? "bad" : undefined} />
              <Stat label="Under umbrella" value={p.under_umbrella} />
              <Stat label="Never declared" value={p.not_declared} tone={p.not_declared ? "warn" : undefined} />
            </div>

            <div className="space-y-2">
              {p.sources.length === 0 && (
                <p className="text-xs text-muted-foreground">No source configured for this programme.</p>
              )}
              {p.sources.map((s) => {
                const key = `${p.program}::${s.label}`;
                const draft = drafts[key] ?? { url: s.url ?? "", active: s.is_active };
                const dirty = draft.url !== (s.url ?? "") || draft.active !== s.is_active;
                return (
                  <div key={s.id} className="rounded border bg-muted/30 p-2 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium">{s.label}</span>
                      <Badge variant={s.is_active ? "default" : "outline"} className="text-[10px]">
                        {s.is_active ? "active" : "inactive"}
                      </Badge>
                      {!s.configured && <Badge variant="destructive" className="text-[10px]">no URL</Badge>}
                      {s.last_status && (
                        <span className="text-[11px] text-muted-foreground">
                          last run {fmtDate(s.last_run_at)} — {s.last_status}
                          {s.last_rows != null ? ` (${s.last_rows} rows)` : ""}
                        </span>
                      )}
                    </div>
                    {s.last_error && (
                      <p className="text-[11px] text-destructive break-all">{s.last_error}</p>
                    )}
                    <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
                      <div className="flex-1 min-w-0">
                        <Label className="text-[11px]">Register data URL (CSV)</Label>
                        <Input
                          className="h-8 text-xs"
                          placeholder="https://…"
                          value={draft.url}
                          onChange={(e) =>
                            setDrafts((d) => ({ ...d, [key]: { ...draft, url: e.target.value } }))}
                        />
                      </div>
                      <label className="flex items-center gap-1.5 text-xs whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={draft.active}
                          onChange={(e) =>
                            setDrafts((d) => ({ ...d, [key]: { ...draft, active: e.target.checked } }))}
                        />
                        Active
                      </label>
                      <Button
                        size="sm"
                        disabled={!dirty || saveSource.isPending || (draft.active && !draft.url.trim())}
                        onClick={() => saveSource.mutate({
                          program: p.program, label: s.label, url: draft.url, active: draft.active,
                        })}
                      >
                        {saveSource.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "ok" | "warn" | "bad" }) {
  const toneClass =
    tone === "ok" ? "text-success" : tone === "warn" ? "text-warning-emphasis" : tone === "bad" ? "text-destructive" : "";
  return (
    <div className="rounded border bg-background px-2 py-1.5">
      <div className={`font-medium tabular-nums ${toneClass}`}>{value}</div>
      <div className="text-muted-foreground">{label}</div>
    </div>
  );
}
