// Settings → Company → "Laya decisions". Connection status (not configured / unreachable / healthy, from
// the laya-status function), the on/off switch, Shadow vs Suggest, per-feature switches, thresholds, and
// the last 30 days of decisions — including errors, so a broken connection never looks like "quiet".
// Off by default; the switch stays disabled until a healthy Laya server is connected.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { Activity, AlertTriangle, CheckCircle2, Loader2, Sparkles, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { QueryError } from "@/components/QueryError";
import { LayaFlagChips } from "@/components/laya/LayaDecisionBox";
import { useLayaDecisionLog, useLayaProbe, useLayaSettings, useLayaStatus, useUpdateLayaSettings } from "@/hooks/use-laya";
import {
  LAYA_FEATURES, LAYA_THRESHOLDS, decisionState, pct, thresholdWarning,
  type LayaFeatureKey, type LayaFlag, type LayaSettings, type LayaStatusReport, type LayaThresholdKey,
} from "@/lib/laya";

const FEATURE_NAME: Record<string, string> = {
  family_chat: "Live Chat", helpdesk: "Helpdesk", care_note: "Shift note", feedback: "Feedback", document: "Document",
};

function ConnectionLine({ st }: { st: LayaStatusReport }) {
  if (!st.configured) {
    return (
      <p className="flex items-start gap-2 text-sm text-warning-emphasis">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span><b>Not configured.</b> {st.detail} A platform administrator sets this up (docs/laya-hosting.md); until then Laya cannot be switched on.</span>
      </p>
    );
  }
  const h = st.health;
  if (st.model_problem) {
    // Up, but not serving LAYA_MODEL: the launcher preloads what it serves and refuses anything else, so
    // every check would fail. Not "healthy", and Laya cannot be switched on (review fix, PR #58).
    return (
      <p className="flex items-start gap-2 text-sm text-destructive">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span><b>Misconfigured.</b> {st.host} ({st.region}): {st.model_problem}</span>
      </p>
    );
  }
  if (!st.healthy || !h || h.ok === false) {
    const why = !h ? "no answer" : h.ok === false ? h.detail : `the server reports “${h.status}”`;
    return (
      <p className="flex items-start gap-2 text-sm text-destructive">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span><b>Unreachable.</b> {st.host} ({st.region}): {why}. Nothing is being checked while it is down — every assessment is recorded as failed.</span>
      </p>
    );
  }
  return (
    <p className="flex items-start gap-2 text-sm text-success">
      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>
        <b>Healthy.</b> {st.host} · region {st.region} · model {st.model} (loaded) · health check {h.latency_ms} ms
        {h.device ? ` · ${h.device}` : ""}
      </span>
    </p>
  );
}

export function LayaSettingsCard() {
  const settings = useLayaSettings();
  const status = useLayaStatus();
  const probe = useLayaProbe();
  const save = useUpdateLayaSettings();
  const log = useLayaDecisionLog(!!settings.data);
  const [draft, setDraft] = useState<LayaSettings | null>(null);
  const [thr, setThr] = useState<Record<string, string>>({});

  useEffect(() => {
    if (settings.data) {
      setDraft(settings.data);
      setThr(Object.fromEntries(Object.entries(settings.data.overrides ?? {}).map(([k, v]) => [k, String(v)])));
    }
  }, [settings.data]);

  const thrErrors = useMemo(() => {
    const e: Record<string, string> = {};
    for (const [k, v] of Object.entries(thr)) {
      if (v.trim() === "") continue;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0.05 || n > 0.95) e[k] = "0.05 – 0.95";
    }
    return e;
  }, [thr]);

  if (settings.error) return <Card><CardContent className="pt-6"><QueryError what="Laya settings" error={settings.error} onRetry={() => settings.refetch()} retrying={settings.isFetching} /></CardContent></Card>;
  if (!settings.data || !draft) return <Card><CardContent className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></CardContent></Card>;

  const s = settings.data;
  const canManage = s.can_manage;
  const st = status.data;
  const healthy = !!st?.configured && !!st.healthy;
  // You can always switch Laya OFF; switching it ON needs a healthy server and the AI module.
  const canTurnOn = healthy && s.ai_module_enabled;
  const dirty = JSON.stringify({ e: draft.enabled, m: draft.mode, f: draft.features }) !== JSON.stringify({ e: s.enabled, m: s.mode, f: s.features })
    || JSON.stringify(thr) !== JSON.stringify(Object.fromEntries(Object.entries(s.overrides ?? {}).map(([k, v]) => [k, String(v)])));
  const overrides = Object.fromEntries(Object.entries(thr).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)]));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <Sparkles className="h-4 w-4" aria-hidden /> Laya decisions
          {s.enabled ? <Badge>{s.mode === "suggest" ? "On — Suggest" : "On — Shadow"}</Badge> : <Badge variant="outline">Off</Badge>}
        </CardTitle>
        <CardDescription>
          Typed checks — possibly urgent, a safety concern, a possible unreported incident, a likely team or document type — answered by
          your organisation's own Laya server, hosted in Australia. Laya only ever adds attention: it suggests and flags; a person
          decides every time, and it never lowers a priority, lodges or skips an incident, or verifies a document. The shipped model has
          not been trained on care text, so start in Shadow mode and compare before turning on Suggest.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {/* ── connection ── */}
        <section className="space-y-2" aria-label="Laya connection">
          <div className="flex flex-wrap items-center gap-2">
            <Label className="text-[12px] uppercase tracking-[0.1em]">Connection</Label>
            <Button size="sm" variant="ghost" onClick={() => status.refetch()} disabled={status.isFetching}>
              {status.isFetching ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Activity className="mr-1 h-3.5 w-3.5" />}Re-check
            </Button>
            {canManage && healthy && (
              <Button size="sm" variant="outline" onClick={() => probe.mutate()} disabled={probe.isPending}>
                {probe.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}Test a decision
              </Button>
            )}
          </div>
          {status.error ? (
            <QueryError compact what="the Laya connection" error={status.error} onRetry={() => status.refetch()} retrying={status.isFetching} />
          ) : !st ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : (
            <ConnectionLine st={st} />
          )}
          {st?.probe && (st.probe.ok === true ? (
            <p className="text-[12px] text-foreground/70">
              Test decision answered in {st.probe.latency_ms} ms by {st.probe.model}: “is this a test message?” → yes {pct(st.probe.p_true)}.
              (A fixed sentence about no one — it is not stored.)
            </p>
          ) : (
            <p role="alert" className="text-[12px] text-destructive">Test decision failed: {st.probe.ok === false ? st.probe.detail : ""}</p>
          ))}
          {!s.ai_module_enabled && (
            <p className="text-[12px] text-warning-emphasis">
              The AI Assistant module (your organisation's AI setting) is off. Laya sends nothing while it is off.
            </p>
          )}
        </section>

        {/* ── switches ── */}
        <section className="space-y-3" aria-label="Laya settings">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={draft.enabled}
                disabled={!canManage || (!draft.enabled && !canTurnOn)}
                onCheckedChange={(v) => setDraft({ ...draft, enabled: v })}
                aria-label="Laya on"
              /> Laya on
            </label>
            {!draft.enabled && !canTurnOn && canManage && (
              <span className="text-[12px] text-muted-foreground">Needs a healthy connection{s.ai_module_enabled ? "" : " and the AI Assistant module"} first.</span>
            )}
            <div className="flex items-center gap-2">
              <Label htmlFor="laya-mode" className="text-sm">Mode</Label>
              <Select value={draft.mode} disabled={!canManage} onValueChange={(v) => setDraft({ ...draft, mode: v as LayaSettings["mode"] })}>
                <SelectTrigger id="laya-mode" className="h-8 w-[220px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="shadow">Shadow — record only</SelectItem>
                  <SelectItem value="suggest">Suggest — show staff, notify</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-[12px] text-muted-foreground">
            Shadow records what Laya would have flagged (below) without showing anyone or sending notifications — use it to check Laya against
            your team's own decisions. Suggest shows badges on Helpdesk, Live Chat and the review queue, and tells managers about possible
            urgency, safety concerns and incidents.
          </p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {LAYA_FEATURES.map((f) => (
              <li key={f.key} className="flex items-start gap-2 border border-border p-2">
                <Switch
                  checked={f.unavailable ? false : (draft.features[f.key as LayaFeatureKey] ?? false)}
                  disabled={!canManage || !!f.unavailable}
                  onCheckedChange={(v) => setDraft({ ...draft, features: { ...draft.features, [f.key]: v } })}
                  aria-label={f.label}
                />
                <div>
                  <div className="text-sm font-medium">{f.label}{f.unavailable && <span className="ml-1 text-[11px] font-normal text-muted-foreground">(not available)</span>}</div>
                  <div className="text-[12px] text-muted-foreground">{f.help}</div>
                  {f.unavailable && <div className="text-[12px] text-warning-emphasis">{f.unavailable}</div>}
                </div>
              </li>
            ))}
          </ul>
          <details>
            <summary className="cursor-pointer text-sm font-medium">Thresholds</summary>
            <p className="mt-1 text-[12px] text-muted-foreground">
              Laya's probabilities are not calibrated on your data yet. Every default sits above what an answer with no signal gives
              (0.5 for a yes/no question, 0.33 / 0.67 for the urgency levels), so a chance-level answer never flags anything or notifies
              anyone. Leave blank to use the default.
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {LAYA_THRESHOLDS.map((t) => (
                <div key={t.key} className="space-y-0.5">
                  <Label htmlFor={`laya-thr-${t.key}`} className="text-[12px]">{t.label} <span className="text-muted-foreground">(default {s.defaults[t.key as LayaThresholdKey]})</span></Label>
                  <Input
                    id={`laya-thr-${t.key}`} inputMode="decimal" className="h-8" disabled={!canManage}
                    value={thr[t.key] ?? ""} placeholder={String(s.defaults[t.key as LayaThresholdKey])}
                    onChange={(e) => setThr({ ...thr, [t.key]: e.target.value })}
                    aria-invalid={!!thrErrors[t.key]}
                  />
                  <p className={thrErrors[t.key] ? "text-[11px] text-destructive" : "text-[11px] text-muted-foreground"}>{thrErrors[t.key] ?? t.help}</p>
                  {!thrErrors[t.key] && (thr[t.key] ?? "").trim() !== "" && thresholdWarning(t.key as LayaThresholdKey, Number(thr[t.key])) && (
                    <p className="text-[11px] text-warning-emphasis">{thresholdWarning(t.key as LayaThresholdKey, Number(thr[t.key]))}</p>
                  )}
                </div>
              ))}
            </div>
          </details>
          {canManage ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                disabled={!dirty || save.isPending || Object.keys(thrErrors).length > 0}
                onClick={() => save.mutate({
                  enabled: draft.enabled, mode: draft.mode, overrides,
                  // An unavailable switch is always saved off (the server refuses it on).
                  features: { ...draft.features, ...Object.fromEntries(LAYA_FEATURES.filter((f) => f.unavailable).map((f) => [f.key, false])) },
                })}
              >{save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Save</Button>
              {s.updated_at && <span className="text-[12px] text-muted-foreground">Last changed {formatDistanceToNow(new Date(s.updated_at), { addSuffix: true })}{s.updated_by_name ? ` by ${s.updated_by_name}` : ""}.</span>}
            </div>
          ) : (
            <p className="text-[12px] text-muted-foreground">Only a company admin can change these.</p>
          )}
        </section>

        {/* ── evidence ── */}
        <section className="space-y-2" aria-label="Recent Laya decisions">
          <div className="flex flex-wrap items-center gap-2">
            <Label className="text-[12px] uppercase tracking-[0.1em]">Last 30 days</Label>
            <Link className="text-[12px] underline" to="/laya-review">Review queue</Link>
          </div>
          {log.error ? (
            <QueryError compact what="recent Laya decisions" error={log.error} onRetry={() => log.refetch()} retrying={log.isFetching} />
          ) : !log.data ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : log.data.counts.total === 0 ? (
            <p className="text-[12px] text-muted-foreground">No Laya checks yet.</p>
          ) : (
            <>
              <p className="text-[12px]">
                {log.data.counts.total} checks · {log.data.counts.done} answered · <span className={log.data.counts.error ? "text-destructive" : ""}>{log.data.counts.error} failed</span>
                {" "}· {log.data.counts.flagged} flagged · {log.data.counts.reviewed} reviewed ({log.data.counts.accepted} agreed with)
              </p>
              <ul className="divide-y divide-border border border-border text-[12px]">
                {log.data.items.slice(0, 10).map((d) => {
                  const ds = decisionState({ ...d, error_detail: d.error_detail ?? null });
                  return (
                    <li key={d.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5">
                      <span className="w-24 font-medium">{FEATURE_NAME[d.feature] ?? d.feature}</span>
                      <span className="text-foreground/50">{formatDistanceToNow(new Date(d.created_at), { addSuffix: true })} · {d.mode}</span>
                      {ds.kind === "error" ? <span className="text-destructive">{ds.message}</span>
                        : ds.kind === "lost" ? <span className="text-warning-emphasis">no result received</span>
                          : ds.kind === "pending" ? <span className="text-foreground/60">checking…</span>
                            : d.flags.length ? <LayaFlagChips flags={d.flags as LayaFlag[]} /> : <span className="text-foreground/60">nothing flagged</span>}
                      {d.latency_ms != null && <span className="text-foreground/40">{d.latency_ms} ms</span>}
                      {d.review_status && <span className="ml-auto text-foreground/60">{d.review_status}</span>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
