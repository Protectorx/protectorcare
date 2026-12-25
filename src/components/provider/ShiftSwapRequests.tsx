// Roster builder → Shift swap requests (G21): swaps the named colleague has already accepted on their
// phone (a request the colleague hasn't answered never shows here), with anything that would stop the
// swap right now (leave, a clash, compliance, the shift having changed). Approve moves the shift(s) in
// the roster; decline needs a reason. Both workers get an app notice and a text; "Recent outcomes"
// says how each was actually told (a text that couldn't go says why). Hidden when there is nothing
// to show; a load error is shown, not hidden.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tag } from "@/components/workspace/primitives";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { swapError, swapNoticeText, type SwapNotice } from "@/lib/shift-swap";
import { useRegisterFindings } from "@/hooks/use-register-findings";
import { swapRegisterWarnings } from "@/lib/register-findings";

interface SwapWorkers { id: string; requester_employee_id: string; target_employee_id: string }

interface SwapRequest {
  id: string; status: string; created_at: string; requester: string; target: string;
  shift_id: string; shift_label: string; client_name: string | null; return_shift_id: string | null; return_label: string | null; return_client: string | null;
  note: string | null; decision_reason: string | null; blocker: string | null; decided_at: string | null; notices: SwapNotice[];
}

export function ShiftSwapRequests({ readOnly }: { readOnly: boolean }) {
  const qc = useQueryClient();
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const list = useQuery({
    queryKey: ["shift_swap_requests", "pending"],
    queryFn: async () => {
      const { data, error } = await dbRpc<SwapRequest[]>("list_shift_swap_requests", { _status: "pending" });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const recent = useQuery({
    queryKey: ["shift_swap_requests", "recent"],
    queryFn: async () => {
      const { data, error } = await dbRpc<SwapRequest[]>("list_shift_swap_requests", { _status: "recent" });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  // Q22: who would take each shift, so a register record that does not block shows as a warning. Staff can read the
  // requests' worker ids (shift_swap_read); the list function returns names only.
  const registerFindings = useRegisterFindings();
  const pendingIds = (list.data ?? []).map((r) => r.id);
  const workers = useQuery({
    queryKey: ["shift_swap_requests", "workers", pendingIds],
    enabled: pendingIds.length > 0 && registerFindings.size > 0,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("shift_swap_requests").select("id, requester_employee_id, target_employee_id").in("id", pendingIds);
      if (error) throw new Error(error.message);
      return new Map(((data ?? []) as SwapWorkers[]).map((w) => [w.id, w]));
    },
  });
  const decide = useMutation({
    mutationFn: async (v: { id: string; approve: boolean; reason?: string }) => {
      const { data, error } = await dbRpc<{ sms_queued?: number }>("decide_shift_swap", { _request_id: v.id, _approve: v.approve, _reason: v.reason ?? null });
      if (error) throw new Error(swapError(error.message));
      return { approved: v.approve, texts: data?.sms_queued ?? 0 };
    },
    onSuccess: ({ approved, texts }) => {
      for (const k of ["shift_swap_requests", "roster_week_shifts", "roster_week_flags", "client_shifts", "worker_capacity_week"]) qc.invalidateQueries({ queryKey: [k] });
      setDeclining(null); setReason("");
      const told = texts > 0 ? ` — app notices sent, ${texts} text${texts === 1 ? "" : "s"} queued (see Recent outcomes)` : " — app notices sent; no text could be queued (see Recent outcomes)";
      toast.success((approved ? "Swap approved, roster updated" : "Swap declined") + told);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (list.isError) return <p role="alert" className="text-sm text-destructive">Couldn’t load shift swap requests: {(list.error as Error).message} <button className="underline" onClick={() => list.refetch()}>Retry</button></p>;
  const done = recent.data ?? [];
  if (list.isLoading || ((list.data ?? []).length === 0 && done.length === 0 && !recent.isError)) return null;
  return (
    <section className="border-2 border-border bg-card p-3.5" aria-label="Shift swap requests">
      <div className="text-[10px] uppercase tracking-[0.1em] text-primary">Shift swap requests · {list.data!.length} accepted by the colleague, awaiting you</div>
      {list.data!.length === 0 && <p className="mt-2 text-xs text-foreground/60">Nothing to decide. Requests appear here once the named colleague accepts on their phone.</p>}
      {list.data!.map((r) => (
        <div key={r.id} className="mt-3 border-t border-border pt-3 first:mt-2 first:border-0 first:pt-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 text-[13px]">
              <span className="font-bold">{r.requester}</span> asks <span className="font-bold">{r.target}</span> to take {r.shift_label}{r.client_name ? ` (${r.client_name})` : ""}
              {r.return_label && <> — and takes {r.target}’s {r.return_label}{r.return_client ? ` (${r.return_client})` : ""}</>}
              {r.note && <div className="text-xs text-foreground/60">“{r.note}”</div>}
              {r.blocker ? <div className="mt-1"><Tag tone="accent">Can’t approve: {r.blocker}</Tag></div> : null}
              {swapRegisterWarnings(r, workers.data?.get(r.id), registerFindings).map((w) => (
                <div key={w} role="status" className="mt-1 text-xs text-warning-emphasis">{w}. You can still approve; review it first.</div>
              ))}
            </div>
            {!readOnly && (
              <span className="inline-flex shrink-0 gap-2">
                <Button size="sm" disabled={decide.isPending || !!r.blocker} onClick={() => decide.mutate({ id: r.id, approve: true })}>Approve</Button>
                <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => { setDeclining(declining === r.id ? null : r.id); setReason(""); }}>Decline</Button>
              </span>
            )}
          </div>
          {declining === r.id && (
            <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); decide.mutate({ id: r.id, approve: false, reason }); }}>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (the workers see this)" aria-label="Reason for declining" maxLength={300} />
              <Button type="submit" size="sm" variant="destructive" disabled={decide.isPending || reason.trim().length < 3}>Decline swap</Button>
            </form>
          )}
        </div>
      ))}
      {recent.isError ? (
        <p role="alert" className="mt-3 text-xs text-destructive">Couldn’t load recent swap outcomes: {(recent.error as Error).message} <button className="underline" onClick={() => recent.refetch()}>Retry</button></p>
      ) : done.length > 0 && (
        <details className="mt-3 border-t border-border pt-2">
          <summary className="cursor-pointer text-[11px] uppercase tracking-[0.1em] text-foreground/70">Recent outcomes · {done.length}</summary>
          {done.map((r) => (
            <div key={r.id} className="mt-2 text-xs">
              <div><span className="font-bold">{r.status === "approved" ? "Approved" : "Declined"}</span> — {r.requester} → {r.target}, {r.shift_label}{r.return_label ? ` ⇄ ${r.return_label}` : ""}</div>
              <ul className="ml-3 list-disc text-foreground/70">
                {r.notices.filter((n) => n.event === r.status).map((n, i) => (
                  <li key={i} className={n.status === "failed" || n.status === "pending" ? "text-destructive" : undefined}>{swapNoticeText(n)}</li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
