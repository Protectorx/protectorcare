// Bank and super details from the phone. They go to the same manager-approved change requests as
// the web portal — nothing changes pay until a manager approves it.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { bankProblems, superProblems } from "@/lib/worker-mobile";
import { useRequestProfileChange } from "@/hooks/use-worker-mobile";

export function BankForm({ onDone }: { onDone?: () => void }) {
  const change = useRequestProfileChange();
  const [v, setV] = useState({ bsb: "", account: "", name: "" });
  const [touched, setTouched] = useState(false);
  const problems = bankProblems(v);
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault(); setTouched(true);
      if (problems.length) return;
      change.mutate({ section: "bank", changes: { bank_bsb: v.bsb.trim(), bank_account_number: v.account.trim(), bank_account_name: v.name.trim() } }, { onSuccess: () => onDone?.() });
    }}>
      <div className="grid grid-cols-[1fr_2fr] gap-2">
        <div className="space-y-1.5"><Label htmlFor="wm-bsb">BSB</Label><Input id="wm-bsb" inputMode="numeric" autoComplete="off" value={v.bsb} onChange={(e) => setV({ ...v, bsb: e.target.value })} placeholder="062-000" /></div>
        <div className="space-y-1.5"><Label htmlFor="wm-acc">Account number</Label><Input id="wm-acc" inputMode="numeric" autoComplete="off" value={v.account} onChange={(e) => setV({ ...v, account: e.target.value })} /></div>
      </div>
      <div className="space-y-1.5"><Label htmlFor="wm-accname">Account name</Label><Input id="wm-accname" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
      {touched && problems.length > 0 && <ul className="list-disc pl-5 text-xs text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <Button type="submit" className="w-full" disabled={change.isPending}>{change.isPending ? "Sending…" : "Send bank details"}</Button>
    </form>
  );
}

export function SuperForm({ onDone }: { onDone?: () => void }) {
  const change = useRequestProfileChange();
  const [v, setV] = useState({ fund: "", member: "", usi: "" });
  const [touched, setTouched] = useState(false);
  const problems = superProblems(v);
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault(); setTouched(true);
      if (problems.length) return;
      const changes: Record<string, string> = { super_fund_name: v.fund.trim(), super_member_number: v.member.trim() };
      if (v.usi.trim()) changes.super_usi = v.usi.trim().toUpperCase();
      change.mutate({ section: "super", changes }, { onSuccess: () => onDone?.() });
    }}>
      <div className="space-y-1.5"><Label htmlFor="wm-fund">Super fund</Label><Input id="wm-fund" value={v.fund} onChange={(e) => setV({ ...v, fund: e.target.value })} placeholder="e.g. Hostplus" /></div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5"><Label htmlFor="wm-member">Member number</Label><Input id="wm-member" autoComplete="off" value={v.member} onChange={(e) => setV({ ...v, member: e.target.value })} /></div>
        <div className="space-y-1.5"><Label htmlFor="wm-usi">USI (optional)</Label><Input id="wm-usi" autoComplete="off" value={v.usi} onChange={(e) => setV({ ...v, usi: e.target.value })} /></div>
      </div>
      {touched && problems.length > 0 && <ul className="list-disc pl-5 text-xs text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <Button type="submit" className="w-full" disabled={change.isPending}>{change.isPending ? "Sending…" : "Send super details"}</Button>
      <p className="text-[11px] text-muted-foreground">No fund? Your employer pays into their default fund until you choose one.</p>
    </form>
  );
}
