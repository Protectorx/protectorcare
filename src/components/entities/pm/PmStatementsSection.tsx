// Plan Manager → Statements (Desktop design): participant picker, period chips, "Build statement",
// then a plain-language, itemised statement to print / save as PDF or download.
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dbRpc } from "@/integrations/supabase/db";
import { cn } from "@/lib/utils";
import { downloadCsv, toCsv } from "@/lib/csv";
import { periodOptions, planStart, statementBlocks, type StatementData } from "@/lib/pm-statement";
import { ParticipantPicker, type PickerParticipant } from "@/components/entities/sc/ParticipantPicker";
import { deliveryLabel, useSendStatement, useStatementSends } from "@/hooks/use-pm-gaps";
import { whenImagesReady } from "@/lib/print-images";

const aud = (n: number) => Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD" });

async function fetchStatement(participantId: string, from: string | null, to: string) {
  const { data, error } = await dbRpc<StatementData>("get_participant_plan_statement", { _participant_id: participantId, _from: from, _to: to });
  if (error) throw new Error(error.message);
  return data;
}

type DocBranding = { name: string; logo_url: string | null; show_logo: boolean };

export function PmStatementsSection({ participants, selected, onSelect, firmName, entityId, participantsError }: {
  participants: PickerParticipant[]; selected: string | null; onSelect: (id: string) => void; firmName: string;
  /** The plan-management firm sending statements (any active member may send); its verified logo heads the statement (G14). */
  entityId: string | null;
  participantsError?: Error | null;
}) {
  const periods = periodOptions();
  const [periodKey, setPeriodKey] = useState(periods[0].key);
  const [built, setBuilt] = useState<{ pid: string; key: string } | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const period = periods.find((p) => p.key === periodKey)!;
  const showing = built && built.pid === selected && built.key === periodKey;

  const statement = useQuery({
    queryKey: ["pm_statement", selected, periodKey],
    enabled: !!showing,
    queryFn: async () => {
      // "Full plan to date" starts at the plan start the platform holds (earliest live budget category).
      let from = period.from;
      if (!from) {
        const probe = await fetchStatement(selected!, null, period.to);
        from = planStart(probe) ?? probe?.period.from ?? null;
      }
      return fetchStatement(selected!, from, period.to);
    },
  });

  // White-label: the firm's logo, only when its own organisation is verified (get_document_branding).
  const branding = useQuery({
    queryKey: ["document_branding", entityId],
    enabled: !!entityId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await dbRpc<DocBranding>("get_document_branding", { _entity_id: entityId });
      if (error) throw new Error(error.message);
      return data;
    },
  });
  const logo = branding.data?.show_logo && branding.data.logo_url?.startsWith("https://") ? branding.data.logo_url : null;

  const sends = useStatementSends(entityId, selected);
  const send = useSendStatement(entityId);

  if (participantsError) return <p className="text-sm text-destructive">Couldn’t load your participants: {participantsError.message}</p>;
  if (participants.length === 0) return <p className="text-sm text-muted-foreground">No plan-managed participants yet.</p>;
  const name = participants.find((p) => p.id === selected)?.name ?? "Participant";
  const d = showing ? statement.data : null;

  const print = () => {
    const html = previewRef.current?.innerHTML;
    const w = html ? window.open("", "_blank") : null;
    if (!w || !html) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Statement — ${name.replace(/[<>&"]/g, "")}</title>
      <style>body{font-family:Archivo,Arial,sans-serif;color:#201e1d;padding:32px;max-width:760px}button{display:none}
      table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:4px 6px;border-bottom:1px solid #ccc}</style></head>
      <body>${html}</body></html>`);
    w.document.close();
    w.focus();
    void whenImagesReady(w.document).then(() => w.print());
  };

  const csv = () => {
    if (!d) return;
    downloadCsv(`statement-${name.replace(/\W+/g, "-").toLowerCase()}-${d.period.from}-to-${d.period.to}.csv`, toCsv([
      ["Statement for", name], ["Period", `${d.period.from} to ${d.period.to}`], [],
      ["Date", "Provider", "Invoice", "Charged to", "Amount", "Status", "Paid"],
      ...d.transactions.map((t) => [t.date, t.provider_name, t.invoice_number ?? "", t.budget_category ?? "", Number(t.amount).toFixed(2), t.status, t.paid_at ? t.paid_at.slice(0, 10) : ""]),
    ]));
  };

  return (
    <div>
      <ParticipantPicker participants={participants} value={selected} onChange={onSelect} />
      <div role="radiogroup" aria-label="Period" className="mb-3.5 flex flex-wrap gap-1.5">
        {periods.map((p) => (
          <button key={p.key} type="button" role="radio" aria-checked={p.key === periodKey} onClick={() => setPeriodKey(p.key)}
            className={cn("min-h-10 border-2 px-3.5 py-2 text-left text-[13px] font-semibold transition-colors",
              p.key === periodKey ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground hover:bg-accent")}>
            {p.label}
          </button>
        ))}
      </div>
      <Button className="min-h-[44px]" disabled={!selected} onClick={() => selected && setBuilt({ pid: selected, key: periodKey })}>Build statement</Button>

      {showing && (
        <div className="mt-[18px] max-w-[760px] bg-card px-8 py-7 shadow-sm">
          {statement.isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : statement.error ? <p className="text-sm text-destructive">{(statement.error as Error).message}</p>
          : d && (
            <>
              <div ref={previewRef}>
                <div className="border-t-2 border-foreground pt-3">
                  {logo && <img src={logo} alt={`${firmName} logo`} style={{ maxHeight: 44, maxWidth: 160, objectFit: "contain", display: "block", marginBottom: 6 }} />}
                  <div className="text-[11px] uppercase tracking-[0.14em] text-sidebar-primary">{firmName} · Participant statement</div>
                  <div className="mt-1.5 text-2xl font-bold">Statement — {d.participant.name ?? name}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {period.label} ({format(parseISO(d.period.from), "d MMM yyyy")} – {format(parseISO(d.period.to), "d MMM yyyy")}) · {firmName} · plain-language summary
                  </div>
                </div>
                {statementBlocks(d).map((b) => (
                  <div key={b.h} className="mt-4">
                    <div className="border-b border-border pb-1 text-[15px] font-bold">{b.h}</div>
                    <div className="mt-1.5 text-[13px] leading-relaxed">{b.body}</div>
                  </div>
                ))}
                {d.transactions.length > 0 && (
                  <div className="mt-4">
                    <div className="border-b border-border pb-1 text-[15px] font-bold">Itemised</div>
                    <Table>
                      <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Provider</TableHead><TableHead>Invoice</TableHead><TableHead>Charged to</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {d.transactions.map((t) => (
                          <TableRow key={t.invoice_id}>
                            <TableCell className="whitespace-nowrap text-xs">{format(parseISO(t.date), "d MMM yyyy")}</TableCell>
                            <TableCell className="text-xs">{t.provider_name}</TableCell>
                            <TableCell className="text-xs">{t.invoice_number ?? "—"}</TableCell>
                            <TableCell className="text-xs">{t.budget_category ?? "Not charged"}</TableCell>
                            <TableCell className="text-right text-xs tabular-nums">{aud(t.amount)}</TableCell>
                            <TableCell className="text-xs capitalize">{t.paid_at ? `Paid ${format(parseISO(t.paid_at), "d MMM")}` : t.status}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
              {branding.error && <p className="mt-3 text-xs text-destructive">Couldn't load your firm's logo ({(branding.error as Error).message}) — the statement prints under the firm's name only.</p>}
              <div className="mt-5 flex flex-wrap gap-2.5">
                <Button className="min-h-[42px]" disabled={!entityId || send.isPending}
                  onClick={() => selected && send.mutate({ participantId: selected, from: d.period.from, to: d.period.to })}>
                  {send.isPending ? "Sending…" : "Email to participant"}
                </Button>
                <Button variant="outline" className="min-h-[42px]" onClick={print}>Print / save as PDF</Button>
                <Button variant="ghost" className="min-h-[42px]" onClick={csv}>Download CSV</Button>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">Emailed to the address on the participant’s record, and kept here as sent. The participant app doesn’t show plan-managed statements.</p>
            </>
          )}
        </div>
      )}

      {selected && entityId && (
        <div className="mt-6 max-w-[760px]">
          <h2 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Sent to {name}</h2>
          {sends.isLoading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          : sends.error ? <p className="text-sm text-destructive">Couldn’t load sent statements: {(sends.error as Error).message}</p>
          : (sends.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No statements sent yet.</p>
          : (
            <div className="divide-y border-2 border-border">
              {(sends.data ?? []).map((x) => (
                <div key={x.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[13px]">
                  <span>{format(parseISO(x.period_from), "d MMM yyyy")} – {format(parseISO(x.period_to), "d MMM yyyy")} · to {x.sent_to_email}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {format(parseISO(x.sent_at), "d MMM yyyy, h:mm a")}{x.sent_by_name ? ` · ${x.sent_by_name}` : ""} · {deliveryLabel(x.delivery_status)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
