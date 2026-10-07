// Sales enquiries — PRTCAS platform admin only. Every public "Book a demo" and Pricing "Contact sales"
// submission becomes a lead in the PRTCAS CRM (20261002010000_sales_enquiries) and PRTCAS operators are
// notified; this is where they work them: new → contacted → qualified → converted / lost, with notes.
// Status changes and notes are audit-logged server-side (prtcas_set_enquiry_status).
import { Fragment, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, StatCard, StatGrid, TableEmpty } from "@/components/admin/design";
import { QueryError } from "@/components/QueryError";
import { dbRpc } from "@/integrations/supabase/db";
import { rpcMessage } from "@/lib/admin-design";
import { ENQUIRY_STATUS_LABEL, enquiryActions, enquirySourceLabel, type EnquiryStatus } from "@/lib/public-sales";

type Enquiry = {
  id: string; name: string; email: string | null; phone: string | null; company: string | null; message: string | null;
  source: string | null; plan_interest: string | null; status: EnquiryStatus; created_at: string; status_changed_at: string | null;
  notes: { body: string; created_at: string; author: string | null }[];
};
type Payload = { counts: { new: number; open: number; closed: number }; enquiries: Enquiry[] };

const FILTERS: { key: "open" | "closed" | "all"; label: string }[] = [
  { key: "open", label: "Open" }, { key: "closed", label: "Converted / lost" }, { key: "all", label: "All" },
];
const fmt = (iso: string) => new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default function SalesEnquiries() {
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<"open" | "closed" | "all">("open");
  const [openId, setOpenId] = useState<string | null>(params.get("lead"));
  const [note, setNote] = useState("");

  const q = useQuery({
    queryKey: ["prtcas_sales_enquiries", filter],
    queryFn: async () => {
      const { data, error } = await dbRpc<Payload>("prtcas_sales_enquiries", { _status: filter });
      if (error) throw new Error(rpcMessage(error.message));
      return data as Payload;
    },
    meta: { errorInline: true },
  });

  const setStatus = useMutation({
    mutationFn: async ({ id, status, withNote }: { id: string; status: EnquiryStatus; withNote: boolean }) => {
      const { error } = await dbRpc("prtcas_set_enquiry_status", { _lead_id: id, _status: status, _note: withNote ? note : null });
      if (error) throw new Error(error.message === "no_change" ? "Nothing to change." : rpcMessage(error.message));
      return status;
    },
    onSuccess: (s) => {
      toast.success(`Marked ${ENQUIRY_STATUS_LABEL[s].toLowerCase()} — recorded in the audit log.`);
      setNote("");
      qc.invalidateQueries({ queryKey: ["prtcas_sales_enquiries"] });
      qc.invalidateQueries({ queryKey: ["admin_nav_badges"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rows = q.data?.enquiries ?? [];

  return (
    <div className="space-y-5">
      <Helmet><title>Sales enquiries — ProtectorCare</title></Helmet>
      <ModuleHeader title="Sales enquiries" description="Demo requests and Contact-sales enquiries from the public site — each is a lead in the PRTCAS CRM." />

      {q.isLoading ? <Loading /> : q.isError ? (
        <QueryError what="sales enquiries" error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : (
        <>
          <StatGrid>
            <StatCard k="New" v={q.data!.counts.new} sub="not contacted yet" />
            <StatCard k="Open" v={q.data!.counts.open} sub="new, contacted or qualified" />
            <StatCard k="Closed" v={q.data!.counts.closed} sub="converted or lost" />
          </StatGrid>
          <div className="flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <button key={f.key} onClick={() => setFilter(f.key)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${filter === f.key ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground hover:bg-secondary/70"}`}>
                {f.label}
              </button>
            ))}
          </div>
          <DesignTable cols={["Enquiry", "Type", "Received", "Status", ""]}
            empty={rows.length === 0 ? <TableEmpty>{filter === "open" ? "No open enquiries." : "No enquiries here."}</TableEmpty> : null}>
            {rows.map((r) => {
              const open = openId === r.id;
              return (
                <Fragment key={r.id}>
                  <tr>
                    <td><div className="font-semibold">{r.name}</div><div className="text-[11px] text-foreground/60">{r.company ?? "—"}</div></td>
                    <td>{enquirySourceLabel(r.source, r.plan_interest)}</td>
                    <td className="whitespace-nowrap">{fmt(r.created_at)}</td>
                    <td><Tag tone={r.status === "new" ? "accent" : r.status === "converted" || r.status === "lost" ? "neutral" : "outline"}>{ENQUIRY_STATUS_LABEL[r.status] ?? r.status}</Tag></td>
                    <td className="text-right"><Button size="sm" variant="outline" onClick={() => { setOpenId(open ? null : r.id); setNote(""); }}>{open ? "Close" : "Open"}</Button></td>
                  </tr>
                  {open && (
                    <tr><td colSpan={5} className="bg-muted/30">
                      <div className="grid gap-3 text-sm sm:grid-cols-2">
                        <p><span className="text-muted-foreground">Email: </span>{r.email ? <a className="text-primary hover:underline" href={`mailto:${r.email}`}>{r.email}</a> : "—"}</p>
                        <p><span className="text-muted-foreground">Phone: </span>{r.phone ? <a className="text-primary hover:underline" href={`tel:${r.phone}`}>{r.phone}</a> : "—"}</p>
                      </div>
                      {r.message && <p className="mt-3 whitespace-pre-wrap break-words text-sm">{r.message}</p>}
                      {r.notes.length > 0 && (
                        <ul className="mt-3 space-y-1.5 text-sm">
                          {r.notes.map((n, i) => <li key={i} className="border-l-2 border-border pl-2"><span className="text-xs text-muted-foreground">{fmt(n.created_at)} · {n.author ?? "PRTCAS"}</span><br />{n.body}</li>)}
                        </ul>
                      )}
                      <div className="mt-3 space-y-2">
                        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional) — e.g. called, demo booked for Tuesday" aria-label="Note" />
                        <div className="flex flex-wrap gap-2">
                          {enquiryActions(r.status).map((a) => (
                            <Button key={a.status} size="sm" variant={a.variant ?? "default"} disabled={setStatus.isPending}
                              onClick={() => setStatus.mutate({ id: r.id, status: a.status, withNote: note.trim().length > 0 })}>{a.label}</Button>
                          ))}
                          {note.trim() && <Button size="sm" variant="ghost" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: r.id, status: r.status, withNote: true })}>Add note only</Button>}
                        </div>
                      </div>
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
          </DesignTable>
        </>
      )}
    </div>
  );
}
