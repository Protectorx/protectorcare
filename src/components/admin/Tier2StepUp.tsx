import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { rpcMessage } from "@/lib/admin-design";

/** Whether the platform dual-factor override is on (get_tier2_policy, readable by tenant staff). */
export function useTier2Policy() {
  return useQuery({
    queryKey: ["tier2_policy"],
    queryFn: async () => {
      const { data, error } = await dbRpc<{ dual_factor: boolean }>("get_tier2_policy");
      if (error) throw new Error(rpcMessage(error.message));
      if (!data) throw new Error("No policy returned.");
      return data;
    },
    staleTime: 60_000,
  });
}

/**
 * Step-up prompt for a Tier 2 action that needs a second factor. MFA is optional per user, so this
 * never forces enrolment: it offers to verify now (returning here) or to set it up in Settings → Security.
 * Renders nothing once the session is at aal2.
 */
export function Tier2StepUp({ action }: { action: string }) {
  const { aal } = useAuth();
  const location = useLocation();
  if (aal?.current === "aal2") return null;
  return (
    <p className="border-l-2 border-primary pl-3 text-xs text-foreground/70" role="note">
      {action} needs your second factor.{" "}
      <Link to="/mfa" state={{ from: location }} className="underline">Verify with MFA</Link>
      {" "}— or, if you haven't set it up, turn it on in{" "}
      <Link to="/settings?tab=security" className="underline">Settings → Security</Link>.
    </p>
  );
}
