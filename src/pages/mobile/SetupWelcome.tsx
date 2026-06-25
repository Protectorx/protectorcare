import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ValidateResult {
  ok: true;
  employee_name: string;
  email_sent_to: string;
  tenant_name: string | null;
  expires_at: string;
}

const FN_BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/worker-mobile-setup`;
const ANON = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

export default function SetupWelcome() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "ok"; data: ValidateResult }
    | { kind: "error"; message: string }
  >({ kind: "loading" });

  useEffect(() => {
    if (!token) {
      setState({ kind: "error", message: "Missing invite token." });
      return;
    }
    (async () => {
      try {
        const res = await fetch(`${FN_BASE}/validate?token=${encodeURIComponent(token)}`, {
          headers: { apikey: ANON, Authorization: `Bearer ${ANON}` },
        });
        const body = await res.json();
        if (!res.ok || body.error) {
          setState({
            kind: "error",
            message: "This invite link has expired or been used. Ask your manager for a new one.",
          });
          return;
        }
        setState({ kind: "ok", data: body });
      } catch {
        setState({ kind: "error", message: "Couldn't reach the server. Check your connection and try again." });
      }
    })();
  }, [token]);

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 bg-background">
      <div className="w-full max-w-sm flex flex-col items-center text-center gap-8">
        <div className="h-16 w-16 rounded-2xl bg-primary/10 flex items-center justify-center">
          <Smartphone className="h-8 w-8 text-primary" />
        </div>

        {state.kind === "loading" && (
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        )}

        {state.kind === "error" && (
          <>
            <h1 className="text-2xl font-bold">Invite unavailable</h1>
            <p className="text-muted-foreground text-balance">{state.message}</p>
          </>
        )}

        {state.kind === "ok" && (
          <>
            <div className="space-y-2">
              <h1 className="text-3xl font-bold">Welcome, {state.data.employee_name.split(" ")[0]}</h1>
              <p className="text-muted-foreground">
                You're setting up mobile access
                {state.data.tenant_name ? ` for ${state.data.tenant_name}` : ""}.
              </p>
            </div>

            <div className="rounded-xl bg-muted/40 px-4 py-3 text-sm text-muted-foreground w-full">
              Next, choose a 4-digit PIN. You'll use it to unlock the app each day.
            </div>

            <Button
              size="lg"
              className="w-full h-12 text-base"
              onClick={() => navigate(`/m/setup/${token}/pin`)}
            >
              Continue
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
