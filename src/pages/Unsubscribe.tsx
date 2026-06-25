import { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { MailX, CheckCircle, AlertTriangle, Loader2 } from "lucide-react";

type State = "loading" | "valid" | "already" | "invalid" | "success" | "error";

export default function Unsubscribe() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token");
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) { setState("invalid"); return; }
    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    const anonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    fetch(`${supabaseUrl}/functions/v1/handle-email-unsubscribe?token=${token}`, {
      headers: { apikey: anonKey },
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.valid === false && d.reason === "already_unsubscribed") setState("already");
        else if (d.valid) setState("valid");
        else setState("invalid");
      })
      .catch(() => setState("invalid"));
  }, [token]);

  const handleConfirm = async () => {
    if (!token) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("handle-email-unsubscribe", { body: { token } });
      if (data?.success) setState("success");
      else if (data?.reason === "already_unsubscribed") setState("already");
      else setState("error");
    } catch { setState("error"); }
    setBusy(false);
  };

  const content: Record<State, { icon: any; title: string; desc: string }> = {
    loading: { icon: Loader2, title: "Verifying…", desc: "Please wait while we verify your request." },
    valid: { icon: MailX, title: "Unsubscribe", desc: "Click confirm to stop receiving emails from us." },
    already: { icon: CheckCircle, title: "Already Unsubscribed", desc: "You've already unsubscribed from our emails." },
    invalid: { icon: AlertTriangle, title: "Invalid Link", desc: "This unsubscribe link is invalid or has expired." },
    success: { icon: CheckCircle, title: "Unsubscribed", desc: "You've been successfully unsubscribed." },
    error: { icon: AlertTriangle, title: "Something Went Wrong", desc: "Please try again later." },
  };

  const c = content[state];
  const Icon = c.icon;

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="max-w-md w-full">
        <CardContent className="pt-8 pb-8 flex flex-col items-center text-center gap-4">
          <Icon className={`h-12 w-12 ${state === "loading" ? "animate-spin text-muted-foreground" : state === "success" || state === "already" ? "text-success" : state === "valid" ? "text-primary" : "text-destructive"}`} />
          <h1 className="text-xl font-semibold">{c.title}</h1>
          <p className="text-muted-foreground text-sm">{c.desc}</p>
          {state === "valid" && (
            <Button onClick={handleConfirm} disabled={busy} className="mt-2">
              {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Confirm Unsubscribe
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
