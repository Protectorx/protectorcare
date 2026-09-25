// Profile → pay: extra super (salary sacrifice), bank and super details, biometric unlock.
import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SUPER_OPTIONS } from "@/lib/worker-mobile";
import { usePaySettings, useSetVoluntarySuper } from "@/hooks/use-worker-mobile";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { biometricEnrolled, disableBiometric, enrolBiometric, platformAuthenticatorAvailable } from "@/lib/biometric-unlock";
import { BankForm, SuperForm } from "./BankSuperForms";
import { toast } from "sonner";

export function PaySettingsCard({ name }: { name: string }) {
  const pay = usePaySettings();
  const setSuper = useSetVoluntarySuper();
  const [editing, setEditing] = useState<"bank" | "super" | null>(null);
  const p = pay.data;
  const pending = new Set(p?.pending_changes ?? []);

  return (
    <>
      <Card className="mt-3">
        <CardContent className="pt-4 space-y-3">
          <div className="font-medium">Extra super</div>
          <p className="text-xs text-muted-foreground">Put part of your pay into super before tax (salary sacrifice). It lowers your take-home pay and starts from your next pay run. Check your concessional cap before choosing a high amount.</p>
          <div role="radiogroup" aria-label="Extra super" className="grid grid-cols-4 gap-1.5">
            {SUPER_OPTIONS.map((pct) => (
              <button key={pct} type="button" role="radio" aria-checked={p?.voluntary_super_pct === pct} disabled={setSuper.isPending || !p}
                onClick={() => setSuper.mutate(pct)}
                className={cn("min-h-11 border-2 text-sm font-bold", p?.voluntary_super_pct === pct ? "border-foreground bg-foreground text-background" : "border-border bg-background")}>
                {pct === 0 ? "None" : `+${pct}%`}
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card className="mt-3">
        <CardContent className="pt-4 space-y-3 text-sm">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium">Bank account</div>
              <div className="text-xs text-muted-foreground">{pending.has("bank") ? "Change waiting for approval" : p?.bank_mask ? `Account ${p.bank_mask}` : "Not on file — you can’t be paid until it is"}</div>
            </div>
            <Button size="sm" variant="outline" onClick={() => setEditing(editing === "bank" ? null : "bank")}>{editing === "bank" ? "Close" : "Update"}</Button>
          </div>
          {editing === "bank" && <BankForm onDone={() => setEditing(null)} />}
          <div className="flex items-center justify-between border-t border-border pt-3">
            <div>
              <div className="font-medium">Super fund</div>
              <div className="text-xs text-muted-foreground">{pending.has("super") ? "Change waiting for approval" : p?.super_fund_name ?? "Employer’s default fund"}</div>
            </div>
            <Button size="sm" variant="outline" onClick={() => setEditing(editing === "super" ? null : "super")}>{editing === "super" ? "Close" : "Update"}</Button>
          </div>
          {editing === "super" && <SuperForm onDone={() => setEditing(null)} />}
        </CardContent>
      </Card>

      <BiometricCard name={name} />
    </>
  );
}

function BiometricCard({ name }: { name: string }) {
  const { session } = useWorkerSession();
  const [available, setAvailable] = useState(false);
  const [on, setOn] = useState(false);
  useEffect(() => { void platformAuthenticatorAvailable().then(setAvailable); }, []);
  useEffect(() => { if (session) setOn(biometricEnrolled(session.employee_id)); }, [session]);
  if (!available || !session) return null;

  const toggle = async () => {
    if (on) { disableBiometric(); setOn(false); toast.success("Biometric unlock turned off"); return; }
    try {
      await enrolBiometric(session.employee_id, name);
      setOn(true);
      toast.success("Biometric unlock on — the app locks after 5 minutes away");
    } catch {
      toast.error("Biometric setup didn’t finish.");
    }
  };

  return (
    <Card className="mt-3">
      <CardContent className="pt-4 flex items-center justify-between gap-3">
        <div>
          <div className="font-medium">Unlock with Face ID / fingerprint</div>
          <div className="text-xs text-muted-foreground">Locks the app when you’ve been away; your PIN always works too.</div>
        </div>
        <Button size="sm" variant={on ? "outline" : "default"} onClick={toggle}>{on ? "Turn off" : "Turn on"}</Button>
      </CardContent>
    </Card>
  );
}
