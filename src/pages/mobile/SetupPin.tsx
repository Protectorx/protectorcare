import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PinInput } from "@/components/mobile/PinInput";
import { toast } from "sonner";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";

const FN_BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/worker-mobile-setup`;
const ANON = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

type Step = "enter" | "confirm" | "submitting" | "done";

export default function SetupPin() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { setSession } = useWorkerSession();
  const [step, setStep] = useState<Step>("enter");
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [error, setError] = useState<string | null>(null);

  const current = step === "enter" ? first : second;

  function handleChange(next: string) {
    setError(null);
    if (step === "enter") setFirst(next);
    else setSecond(next);

    if (next.length === 4) {
      if (step === "enter") {
        setTimeout(() => setStep("confirm"), 150);
      } else if (step === "confirm") {
        setTimeout(() => submit(first, next), 150);
      }
    }
  }

  async function submit(pin1: string, pin2: string) {
    if (pin1 !== pin2) {
      setError("PINs didn't match. Try again.");
      setSecond("");
      setFirst("");
      setStep("enter");
      return;
    }
    setStep("submitting");
    try {
      const res = await fetch(`${FN_BASE}/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: ANON,
          Authorization: `Bearer ${ANON}`,
        },
        body: JSON.stringify({
          token,
          pin: pin1,
          device_info: {
            user_agent: navigator.userAgent,
            screen: `${window.screen.width}x${window.screen.height}`,
          },
        }),
      });
      const body = await res.json();
      if (!res.ok || body.error) {
        toast.error(body.error || "Setup failed. Please try again.");
        setStep("enter");
        setFirst("");
        setSecond("");
        return;
      }
      try {
        setSession({
          token: body.session_token,
          employee_id: body.employee_id,
          expires_at: body.expires_at,
        });
      } catch {
        /* ignore storage errors */
      }
      setStep("done");
      setTimeout(() => navigate("/m/setup-details"), 800);
    } catch {
      toast.error("Couldn't reach the server. Try again.");
      setStep("enter");
    }
  }

  function back() {
    if (step === "confirm") {
      setSecond("");
      setStep("enter");
      setError(null);
    } else {
      navigate(`/m/setup/${token}`);
    }
  }

  return (
    <div className="min-h-screen flex flex-col px-6 py-8 bg-background">
      <button
        type="button"
        onClick={back}
        disabled={step === "submitting" || step === "done"}
        className="self-start text-muted-foreground hover:text-foreground flex items-center gap-1 text-sm disabled:opacity-40"
      >
        <ArrowLeft className="h-4 w-4" /> Back
      </button>

      <div className="flex-1 flex flex-col items-center justify-center max-w-sm mx-auto w-full gap-10">
        <div className="text-center space-y-2">
          <h1 className="text-2xl font-bold">
            {step === "confirm" ? "Confirm your PIN" : step === "done" ? "All set!" : "Choose a 4-digit PIN"}
          </h1>
          <p className="text-muted-foreground text-sm">
            {step === "confirm"
              ? "Enter the same 4 digits again."
              : step === "done"
              ? "Taking you to your shifts…"
              : "You'll use this every time you open the app."}
          </p>
        </div>

        {step === "submitting" || step === "done" ? (
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        ) : (
          <PinInput value={current} onChange={handleChange} />
        )}

        {error && <p className="text-destructive text-sm">{error}</p>}
      </div>
    </div>
  );
}
