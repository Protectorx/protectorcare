// Reportable incidents — Desktop design → Tenant Admin. The NDIS Commission reportable-incident
// builder: pick the type (the notice window follows from it), the participant, describe what
// happened, preview the report, then record it. Recording starts the statutory clock through the
// incident routing triggers and opens the notice in the regulatory queue, where the s20 content is
// completed and the Commission reference recorded once lodged in the Commission's portal.
import { QueryError } from "@/components/QueryError";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ExternalLink } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tag } from "@/components/workspace/primitives";
import { Chip, DesignTable, Loading, SectionLabel, TableEmpty } from "@/components/admin/design";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { formatDate } from "@/lib/display-format";
import { INCIDENT_TYPES, noticeWindow, rpcMessage, type IncidentCode } from "@/lib/admin-design";

const COMMISSION_PORTAL = "https://www.ndiscommission.gov.au/providers/incident-management-and-reportable-incidents";

type Recorded = { incident_id: string; notification_id: string | null; notification_due_at: string | null; priority: number };
type Row = {
  incident_id: string; client_name: string; category: string; created_at: string;
  notification_id: string | null; notification_status: string | null; due_at: string | null; reference_number: string | null;
};

const localNow = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
const fmtDue = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

export default function ReportableIncidents() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [type, setType] = useState<IncidentCode | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [desc, setDesc] = useState("");
  const [aware, setAware] = useState(localNow);
  const [preview, setPreview] = useState(false);
  const [recorded, setRecorded] = useState<Recorded | null>(null);

  const { data: clients = [], error: clientsError } = useQuery({
    queryKey: ["ri_clients", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("clients").select("id, name").eq("status", "active").order("name").limit(500);
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
    enabled: !!tenantId,
  });

  const { data: brand } = useQuery({
    queryKey: ["tenant_branding", tenantId],
    queryFn: async () => {
      const { data, error } = await dbRpc<{ name: string; registration_number: string | null }>("get_tenant_branding");
      if (error) throw new Error(error.message);
      return data;
    },
    enabled: !!tenantId,
  });

  const { data: rows = [], isLoading, error: rowsError, refetch: refetchRows, isFetching: rowsFetching } = useQuery({
    queryKey: ["reportable_incidents", tenantId],
    queryFn: async () => {
      const { data, error } = await dbRpc<Row[]>("list_reportable_incidents", { _limit: 50 });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? clients.filter((c) => c.name.toLowerCase().includes(q)) : clients;
    const picked = clients.find((c) => c.id === clientId);
    const top = list.slice(0, 12);
    return picked && !top.some((c) => c.id === picked.id) ? [picked, ...top] : top;
  }, [clients, search, clientId]);

  const typeMeta = INCIDENT_TYPES.find((t) => t.code === type) ?? null;
  const participant = clients.find((c) => c.id === clientId) ?? null;

  const record = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<Recorded>("create_reportable_incident", {
        _client_id: clientId, _category: type, _description: desc.trim(),
        _immediate_actions: null, _became_aware_at: new Date(aware).toISOString(),
      });
      if (error) throw new Error(rpcMessage(error.message));
      return data!;
    },
    onSuccess: (d) => {
      setRecorded(d);
      qc.invalidateQueries({ queryKey: ["reportable_incidents"] });
      toast.success(`Recorded — notify the Commission by ${fmtDue(d.notification_due_at)}. Audit-logged.`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const build = () => {
    if (!type || !clientId) { toast.error("Pick a type and participant first"); return; }
    if (!desc.trim()) { toast.error("Describe what happened first"); return; }
    setPreview(true);
  };
  const reset = () => { setType(null); setClientId(null); setDesc(""); setAware(localNow()); setPreview(false); setRecorded(null); };

  return (
    <div className="space-y-6">
      <Helmet><title>Reportable incidents — ProtectorCare</title></Helmet>
      <ModuleHeader title="Reportable incidents" description="NDIS Commission reportable-incident builder with the statutory notice windows." />

      <div className="max-w-[680px]">
        <SectionLabel>Incident type</SectionLabel>
        <div className="mb-2 flex flex-wrap gap-1.5">
          {INCIDENT_TYPES.map((t) => (
            <Chip key={t.code} active={type === t.code} onClick={() => { setType(t.code); setPreview(false); }}>{t.label}</Chip>
          ))}
        </div>
        <div className="mb-3.5 text-xs font-bold text-primary">{noticeWindow(typeMeta?.priority ?? null)}</div>

        <SectionLabel>Participant</SectionLabel>
        <Input className="mb-2 max-w-xs" placeholder="Search participants…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search participants" />
        <div className="mb-3.5 flex flex-wrap gap-1.5">
          {clientsError ? <QueryError compact what="participants" error={clientsError} />
            : shown.length === 0 ? <span className="text-sm text-muted-foreground">No active participants match.</span>
            : shown.map((c) => <Chip key={c.id} active={clientId === c.id} onClick={() => { setClientId(c.id); setPreview(false); }}>{c.name}</Chip>)}
        </div>

        <label className="mb-1 block text-[11px] uppercase tracking-[0.12em] text-foreground/60" htmlFor="ri-aware">When you became aware</label>
        <Input id="ri-aware" type="datetime-local" className="mb-3.5 max-w-xs" value={aware} max={localNow()} onChange={(e) => { setAware(e.target.value); setPreview(false); }} />

        <Textarea
          value={desc}
          onChange={(e) => { setDesc(e.target.value); setPreview(false); }}
          placeholder="What happened, when, who was involved, immediate actions taken…"
          className="min-h-[120px] text-sm"
          aria-label="Incident description"
        />
        <Button className="mt-3 min-h-11" onClick={build} disabled={!!recorded}>Build Commission report</Button>

        {preview && typeMeta && participant && (
          <div className="mt-4 border-2 border-border bg-card p-5">
            <div className="text-[10px] uppercase tracking-[0.1em] text-primary">NDIS Commission — reportable incident</div>
            {[
              ["Incident type", typeMeta.label],
              ["Participant", participant.name],
              ["Notice window", typeMeta.priority === 1 ? "24 hours + 5-day report" : "5 business days"],
              ["Provider", `${brand?.name ?? "—"}${brand?.registration_number ? ` · reg ${brand.registration_number}` : ""}`],
              ["Became aware", new Date(aware).toLocaleString("en-AU")],
              ["Immediate actions", desc.trim().length > 60 ? `${desc.trim().slice(0, 60)}…` : desc.trim()],
              ["Linked records", "Participant record · regulatory notice queue · audit log"],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 border-b border-border py-2 text-[13px]">
                <span className="shrink-0 text-foreground/60">{k}</span><span className="text-right font-semibold">{v}</span>
              </div>
            ))}
            {!recorded ? (
              <Button variant="outline" className="mt-3.5 min-h-[42px]" disabled={record.isPending} onClick={() => record.mutate()}>
                Record & start the notice clock
              </Button>
            ) : (
              <div className="mt-3.5 space-y-2">
                <p className="text-[13px]">
                  Recorded. Notify the Commission by <b>{fmtDue(recorded.notification_due_at)}</b>. The Commission portal takes the notification
                  directly — lodge it there, then record the Commission reference on the notice.
                </p>
                <div className="flex flex-wrap gap-2.5">
                  <Button asChild><a href={COMMISSION_PORTAL} target="_blank" rel="noreferrer">Open the Commission portal <ExternalLink className="ml-1 h-3.5 w-3.5" /></a></Button>
                  {recorded.notification_id && (
                    <Button variant="outline" asChild><Link to={`/regulatory-notifications/${recorded.notification_id}`}>Complete notice & record lodgement</Link></Button>
                  )}
                  <Button variant="ghost" onClick={reset}>New report</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <section className="space-y-2">
        <SectionLabel>Recorded reportable incidents</SectionLabel>
        {rowsError ? <QueryError what="recorded incidents" error={rowsError} onRetry={() => void refetchRows()} retrying={rowsFetching} /> : isLoading ? <Loading /> : (
          <DesignTable cols={["Participant", "Type", "Recorded", "Notice due", "Status", ""]}
            empty={rows.length === 0 ? <TableEmpty>No reportable incidents recorded.</TableEmpty> : null}>
            {rows.map((r) => {
              const overdue = r.notification_status === "pending" && r.due_at && new Date(r.due_at).getTime() < Date.now();
              const status = r.notification_status === "submitted" ? `Lodged${r.reference_number ? ` · ${r.reference_number}` : ""}`
                : r.notification_status === "acknowledged" ? "Acknowledged"
                : overdue ? "Overdue" : r.notification_status === "pending" ? "Notice pending" : "Needs triage";
              return (
                <tr key={r.incident_id}>
                  <td className="font-semibold">{r.client_name}</td>
                  <td>{INCIDENT_TYPES.find((t) => t.code === r.category)?.label ?? r.category}</td>
                  <td>{formatDate(r.created_at)}</td>
                  <td className="tabular-nums">{fmtDue(r.due_at)}</td>
                  <td><Tag tone={overdue || !r.notification_status ? "accent" : r.notification_status === "pending" ? "outline" : "neutral"}>{status}</Tag></td>
                  <td className="text-right">
                    <Button size="sm" variant="outline" asChild>
                      <Link to={r.notification_id ? `/regulatory-notifications/${r.notification_id}` : "/regulatory-notifications"}>Open</Link>
                    </Button>
                  </td>
                </tr>
              );
            })}
          </DesignTable>
        )}
      </section>
    </div>
  );
}
