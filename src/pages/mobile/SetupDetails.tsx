// Worker design → onboarding, last step: bank and super, so the first pay isn't held up. Skippable —
// the worker can add them later from Profile.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { BankForm, SuperForm } from "@/components/mobile/BankSuperForms";

export default function SetupDetails() {
  const navigate = useNavigate();
  const [step, setStep] = useState<"bank" | "super">("bank");
  const next = () => (step === "bank" ? setStep("super") : navigate("/m/today", { replace: true }));
  return (
    <div className="p-4 max-w-md mx-auto w-full">
      <header className="py-4">
        <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-primary">Almost done · {step === "bank" ? "1" : "2"} of 2</div>
        <h1 className="mt-1 text-2xl font-semibold">{step === "bank" ? "Where should we pay you?" : "Your super fund"}</h1>
        <p className="mt-1 text-sm text-muted-foreground">Your manager checks these before your first pay.</p>
      </header>
      {step === "bank" ? <BankForm key="bank" onDone={next} /> : <SuperForm key="super" onDone={next} />}
      <Button variant="ghost" className="mt-3 w-full" onClick={next}>Skip for now</Button>
    </div>
  );
}
