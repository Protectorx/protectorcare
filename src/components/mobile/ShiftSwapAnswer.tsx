// Work › Roster → a colleague's swap request that names this worker: accept (it goes to the manager)
// or decline (it ends; they keep the shift). Shows day and time only — never the colleague's client.
import { useState } from "react";
import { useAnswerSwap } from "@/hooks/use-worker-work";
import { swapError } from "@/lib/shift-swap";

export function ShiftSwapAnswer({ id }: { id: string }) {
  const answer = useAnswerSwap();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const send = (accept: boolean) => {
    setErr(null);
    answer.mutate({ id, accept, reason: accept ? undefined : reason }, { onError: (x) => setErr(swapError((x as Error).message)) });
  };
  return (
    <div style={{ marginTop: 6 }}>
      {declining ? (
        <form style={{ display: "flex", flexDirection: "column", gap: 6 }} onSubmit={(e) => { e.preventDefault(); send(false); }}>
          <label htmlFor={`sw-why-${id}`} style={{ fontSize: 12 }}>Reason (optional — your colleague sees it)</label>
          <input id={`sw-why-${id}`} className="input" value={reason} maxLength={300} disabled={answer.isPending} onChange={(e) => setReason(e.target.value)} />
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" className="btn btn-primary" disabled={answer.isPending} style={{ minHeight: 40 }}>{answer.isPending ? "Sending…" : "Decline"}</button>
            <button type="button" className="btn btn-ghost" disabled={answer.isPending} onClick={() => { setDeclining(false); setReason(""); }} style={{ minHeight: 40 }}>Back</button>
          </div>
        </form>
      ) : (
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn btn-primary" disabled={answer.isPending} onClick={() => send(true)} style={{ minHeight: 40 }}>{answer.isPending ? "Sending…" : "Accept"}</button>
          <button type="button" className="btn btn-ghost" disabled={answer.isPending} onClick={() => setDeclining(true)} style={{ minHeight: 40 }}>Decline</button>
        </div>
      )}
      {err && <div role="alert" style={{ fontSize: 13, color: "var(--color-accent-700)", fontWeight: 600, marginTop: 4 }}>{err}</div>}
    </div>
  );
}
