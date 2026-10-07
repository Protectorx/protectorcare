// Work › Roster → "Ask to swap": pick a colleague who is free for the shift, optionally one of their
// shifts to take in return, add a note, send. The colleague accepts first, then the manager approves or
// declines; nothing moves until then.
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useRequestSwap, useSwapColleagues, useSwapReturnOptions } from "@/hooks/use-worker-work";
import { swapError } from "@/lib/shift-swap";
import { LoadError } from "@/components/mobile/ds";

export function ShiftSwapForm({ shiftId, label, onDone }: { shiftId: string; label: string; onDone: () => void }) {
  const [target, setTarget] = useState("");
  const [ret, setRet] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const colleagues = useSwapColleagues(shiftId);
  const returns = useSwapReturnOptions(shiftId, target || null);
  const req = useRequestSwap();

  return (
    <form className="card" style={{ padding: 14, marginTop: 8, display: "flex", flexDirection: "column", gap: 10 }}
      onSubmit={(e) => {
        e.preventDefault(); setErr(null);
        req.mutate({ shiftId, target, returnShift: ret || null, note }, { onSuccess: onDone, onError: (x) => setErr(swapError((x as Error).message)) });
      }}>
      <div className="card-kicker">Ask to swap · {label}</div>
      {colleagues.isError ? <LoadError what="who can take this shift" onRetry={() => colleagues.refetch()} busy={colleagues.isFetching} />
        : colleagues.isLoading ? <div style={{ display: "flex", justifyContent: "center", padding: 8 }}><Loader2 className="h-5 w-5 animate-spin" /></div>
        : (colleagues.data ?? []).length === 0 ? <div style={{ fontSize: 13, color: "var(--color-neutral-600)" }}>No colleague is free and cleared for this shift. Message your coordinator instead.</div>
        : (
          <div className="field"><label htmlFor="sw-who">Who could take it?</label>
            <select id="sw-who" className="input" value={target} disabled={req.isPending} onChange={(e) => { setTarget(e.target.value); setRet(""); }}>
              <option value="">Choose a colleague…</option>
              {colleagues.data!.map((c) => <option key={c.employee_id} value={c.employee_id}>{c.full_name}</option>)}
            </select>
          </div>
        )}
      {target && (
        returns.isError ? <LoadError what="their shifts" onRetry={() => returns.refetch()} busy={returns.isFetching} />
          : (
            <div className="field"><label htmlFor="sw-ret">Take one of their shifts in return? (optional)</label>
              <select id="sw-ret" className="input" value={ret} disabled={req.isPending || returns.isLoading} onChange={(e) => setRet(e.target.value)}>
                <option value="">{returns.isLoading ? "Loading…" : "No — just hand this shift over"}</option>
                {(returns.data ?? []).map((r) => <option key={r.shift_id} value={r.shift_id}>{r.label}</option>)}
              </select>
            </div>
          )
      )}
      <div className="field"><label htmlFor="sw-note">Note for your colleague and manager (optional)</label><input id="sw-note" className="input" value={note} maxLength={500} disabled={req.isPending} onChange={(e) => setNote(e.target.value)} /></div>
      {err && <div role="alert" style={{ fontSize: 13, color: "var(--color-accent-700)", fontWeight: 600 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit" className="btn btn-primary" disabled={!target || req.isPending} style={{ flex: 1, minHeight: 44 }}>{req.isPending ? "Sending…" : "Send request"}</button>
        <button type="button" className="btn btn-ghost" disabled={req.isPending} onClick={onDone} style={{ minHeight: 44 }}>Cancel</button>
      </div>
      <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>Your colleague accepts first, then your manager decides. You keep the shift until it’s approved.</div>
    </form>
  );
}
