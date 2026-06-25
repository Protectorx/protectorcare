import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Link, useNavigate } from "react-router-dom";
import { LogOut, Loader2, FileCheck, ChevronRight } from "lucide-react";

interface SelfRow {
  employee_id: string;
  full_name: string | null;
  email: string | null;
  job_position: string | null;
}

export default function Profile() {
  const { session, signOut } = useWorkerSession();
  const navigate = useNavigate();

  const { data: me, isLoading } = useQuery({
    queryKey: ["worker-mobile-self", session?.employee_id],
    queryFn: async (): Promise<SelfRow | null> => {
      if (!session) return null;
      const { data, error } = await supabase.rpc("worker_mobile_get_self", {
        _session_token: session.token,
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : null;
      return (row as SelfRow) ?? null;
    },
    enabled: !!session,
  });

  return (
    <div className="p-4 max-w-md mx-auto w-full">
      <header className="py-4 mb-2">
        <h1 className="text-2xl font-semibold">Profile</h1>
      </header>

      {isLoading && (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {me && (
        <Card>
          <CardContent className="pt-4 space-y-4">
            <Field label="Name" value={me.full_name ?? "—"} />
            <Field label="Email" value={me.email ?? "—"} />
            <Field label="Role" value={me.job_position ?? "Support worker"} />
          </CardContent>
        </Card>
      )}

      <Card className="mt-3">
        <Link to="/m/qualifications" className="flex items-center justify-between p-4 hover:bg-muted/30 rounded-lg">
          <div className="flex items-center gap-3">
            <FileCheck className="h-5 w-5 text-muted-foreground" />
            <span className="font-medium">My qualifications</span>
          </div>
          <ChevronRight className="h-4 w-4 text-muted-foreground" />
        </Link>
      </Card>

      <Card className="mt-3">
        <CardContent className="pt-4 text-sm space-y-1">
          <p>
            Need help? Email{" "}
            <a className="underline" href="mailto:hello@protectorcare.com.au">hello@protectorcare.com.au</a>
          </p>
          <p className="text-muted-foreground text-xs">
            To update your details, contact your manager.
          </p>
        </CardContent>
      </Card>

      <Button
        variant="destructive"
        size="lg"
        className="w-full mt-6"
        onClick={() => {
          signOut();
          navigate("/m/login", { replace: true });
        }}
      >
        <LogOut className="h-4 w-4 mr-2" /> Sign out
      </Button>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-sm font-medium">{value}</p>
    </div>
  );
}
