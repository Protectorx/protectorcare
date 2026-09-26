// Worker design → Work › Expenses: claims for client activities, consumables and parking (travel km
// from checkouts is claimed automatically and isn't listed here).
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useExpenses, useSubmitOrQueue } from "@/hooks/use-worker-work";
import { useQueue } from "@/lib/worker-queue";
import { EXPENSE_CATS, money, statusTag } from "@/lib/worker-work";
import { ListHead, Seg, TagRow, smallCaps, LoadError } from "@/components/mobile/ds";

const CAT_LABEL: Record<string, string> = { participant_activity: "Client activity", supplies: "Consumables", travel: "Parking" };

export function Expenses() {
  const { data = [], isLoading, isError, refetch, isFetching } = useExpenses();
  const waiting = useQueue("expense");
  const submit = useSubmitOrQueue();
  const [open, setOpen] = useState(false);
  const [cat, setCat] = useState<(typeof EXPENSE_CATS)[number][0] | null>(null);
  const [amt, setAmt] = useState("");
  const [note, setNote] = useState("");

  const save = () => {
    const amount = Number(amt.replace(/[$,\s]/g, ""));
    if (!cat) { toast.error("Choose a category."); return; }
    if (!(amount > 0)) { toast.error("Enter the amount."); return; }
    const code = EXPENSE_CATS.find(([l]) => l === cat)![1];
    submit.mutate({
      kind: "expense", fn: "worker_mobile_add_expense", args: { _category: code, _amount: amount, _note: note.trim() || null },
      display: { title: `${cat} · ${money(amount)}`, sub: `${note.trim() || "No note"} · receipt required` },
    }, { onSuccess: (r) => { setOpen(false); setCat(null); setAmt(""); setNote(""); toast(r === "queued" ? "Saved — will sync when online" : "Expense claim submitted"); } });
  };

  if (isError) return <LoadError what="your expenses" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;
  const rows = [
    ...waiting.map((q) => ({ key: q.id, title: q.display.title, sub: q.display.sub, st: "queued" as const })),
    ...data.map((x) => {
      const note = x.description.includes(" — ") ? x.description.split(" — ").slice(1).join(" — ") : "No note";
      return {
        key: x.id, title: `${CAT_LABEL[x.category] ?? x.description.split(" — ")[0]} · ${money(x.amount)}`,
        sub: `${note}${x.has_receipt ? " · receipt attached" : " · receipt required"}`,
        st: (x.status === "approved" || x.status === "posted" ? "approved" : x.status === "rejected" ? "declined" : "pending") as "approved" | "declined" | "pending",
      };
    }),
  ];
  return (
    <div data-screen-label="Expenses">
      <ListHead title="Expense claims" open={open} onToggle={() => setOpen(!open)} openLabel="+ Claim" />
      {open && (
        <div className="card" style={{ padding: 14, marginBottom: 14 }}>
          <div className="card-kicker">New expense claim</div>
          <div style={{ ...smallCaps, margin: "10px 0 6px" }}>Category</div>
          <Seg<(typeof EXPENSE_CATS)[number][0]> options={EXPENSE_CATS.map(([l]) => l)} value={cat} onChange={setCat} />
          <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
            <div className="field" style={{ flex: 1 }}><label htmlFor="ex-amt">Amount ($)</label><input id="ex-amt" className="input" value={amt} onChange={(e) => setAmt(e.target.value)} inputMode="decimal" /></div>
          </div>
          <div className="field" style={{ marginTop: 10 }}><label htmlFor="ex-note">Note</label><input id="ex-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Activity entry fee for Sarah" /></div>
          <button className="btn btn-primary btn-block" disabled={submit.isPending} onClick={save} style={{ marginTop: 12, minHeight: 44 }}>Submit claim</button>
        </div>
      )}
      {rows.length === 0 && <div style={{ fontSize: 13, color: "var(--color-neutral-600)", padding: "8px 0" }}>No expense claims yet. Travel km from shift checkouts claim automatically.</div>}
      {rows.map((r) => { const [tag, cls] = statusTag(r.st); return <TagRow key={r.key} title={r.title} sub={r.sub} tag={tag} cls={cls} />; })}
    </div>
  );
}
