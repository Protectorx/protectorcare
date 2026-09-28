import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Wrench, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

const STORAGE_KEY = "beta_banner_dismissed_session";

export function BetaIntegrationsBanner() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setDismissed(sessionStorage.getItem(STORAGE_KEY) === "1");
  }, []);

  const { data: count = 0 } = useQuery({
    queryKey: ["beta_integration_count"],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("integration_status")
        .select("*", { count: "exact", head: true })
        .in("state", ["manual", "beta", "planned"]);
      if (error) throw error;
      return count ?? 0;
    },
    enabled: isAdmin,
  });

  if (!isAdmin || dismissed || count === 0) return null;

  const dismiss = () => {
    sessionStorage.setItem(STORAGE_KEY, "1");
    setDismissed(true);
  };

  return (
    <div className="flex items-center gap-2 px-4 py-2 bg-warning/15 border-b border-warning/15 text-xs text-warning-emphasis">
      <Wrench className="h-3.5 w-3.5 shrink-0" />
      <span className="flex-1">
        Beta: {count} integration{count === 1 ? " is" : "s are"} running in manual mode during beta.{" "}
        <Link to="/settings/integrations" className="underline font-medium">
          See current status
        </Link>
      </span>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss banner"
        className="hover:bg-warning/15 rounded p-0.5"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
