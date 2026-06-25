import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PinInput } from "@/components/mobile/PinInput";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { toast } from "sonner";

const FN = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/worker-mobile-pin-verify`;
const ANON = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

type Step = "email" | "pin" | "submitting";

export default function MobileLogin() {
  const navigate = useNavigate();
  const { setSession } = useWorkerSession();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);

  function next(e: React.FormEvent) {
    e.preventDefault();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setError("Enter a valid email address.");
      return;
    }
    setError(null);
    setStep("pin");
  }

  async function submit(value: string) {
    setStep("submitting");
    setError(null);
    try {
      const res = await fetch(FN, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: ANON,
          authorization: `Bearer ${ANON}`,
        },
        body: JSON.stringify({ email: email.trim(), pin: value }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body.error || "Login failed.");
        setPin("");
        setStep("pin");
        return;
      }
      if (body.ok && body.session) {
        setSession({
          token: body.session.token,
          employee_id: body.session.employee_id,
          expires_at: body.session.expires_at,
        });
        toast.success("Welcome back");
        navigate("/m/today", { replace: true });
        return;
      }
      if (body.reason === "locked") {
        const until = body.locked_until ? new Date(body.locked_until).toLocaleTimeString() : "later";
        setError(`Too many wrong attempts. Try again at ${until} or ask your manager for a new invite link.`);
      } else {
        const left = body.remaining_attempts ?? 0;
        setError(`Wrong PIN — ${left} ${left === 1 ? "attempt" : "attempts"} left.`);
      }
      setPin("");
      setStep("pin");
    } catch (err) {
      console.error(err);
      setError("Network error. Try again.");
      setPin("");
      setStep("pin");
    }
  }

  function handlePinChange(v: string) {
    setError(null);
    setPin(v);
    if (v.length === 4) setTimeout(() => submit(v), 120);
  }

  return (
    <div className="min-h-dvh flex flex-col p-6 max-w-md mx-auto w-full">
      <header className="pt-6 pb-8">
        {step === "pin" && (
          <button onClick={() => { setStep("email"); setPin(""); setError(null); }} className="flex items-center gap-2 text-sm text-muted-foreground mb-4">
            <ArrowLeft className="h-4 w-4" /> Change email
          </button>
        )}
        <h1 className="text-2xl font-semibold">Sign in</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {step === "email" ? "Enter your work email." : `Enter the 4-digit PIN for ${email}`}
        </p>
      </header>

      {step === "email" && (
        <form onSubmit={next} className="flex flex-col gap-4">
          <div className="space-y-2">
            <Label htmlFor="email">Work email</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoFocus
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <Button type="submit" size="lg">Continue</Button>
        </form>
      )}

      {(step === "pin" || step === "submitting") && (
        <div className="flex-1 flex flex-col">
          <PinInput value={pin} onChange={handlePinChange} disabled={step === "submitting"} />
          {step === "submitting" && (
            <div className="flex justify-center mt-6">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          )}
          {error && <p className="text-sm text-destructive text-center mt-4">{error}</p>}
        </div>
      )}
    </div>
  );
}
