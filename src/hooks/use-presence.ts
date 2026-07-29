import { useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isReadOnlyMode } from "@/lib/readonly-mode";

type PresenceStatus = "online" | "away" | "busy" | "in_call" | "offline";

export function usePresence() {
  const { user, tenant } = useAuth();
  const queryClient = useQueryClient();

  // Upsert presence. Written DIRECTLY via the supabase client, not through
  // migrateMutation/executeModuleAction: presence is pure telemetry, and the
  // mutation pipeline would rate-check, session-log, audit-log and emit a
  // `user.upserted` system_event (→ pg_net → agent-trigger → workflow lookup)
  // for every 30s heartbeat from every open tab.
  const updatePresence = useCallback(async (status: PresenceStatus) => {
    if (!user || !tenant) return;
    if (isReadOnlyMode()) return; // auditor sessions never write presence
    try {
      // Skip when the auth session is gone (sign-out/unload race, expired
      // long-idle tab): the write would go out under the anon key, which has
      // no INSERT/UPDATE grant, and flood postgres logs with
      // "permission denied for table user_presence".
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      await supabase.from("user_presence").upsert({
        user_id: user.id,
        tenant_id: tenant.id,
        status,
        last_seen_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as any, {
        // user_presence has a UNIQUE(user_id); without this the upsert defaults
        // to the primary key and inserts, hitting user_presence_user_id_key (409).
        onConflict: "user_id",
      });
    } catch (err) {
      // Presence is best-effort telemetry and is called fire-and-forget from
      // mount, visibility/unload listeners and a 30s heartbeat. Never let a
      // failed upsert surface as an unhandled rejection.
      console.warn("presence update failed:", err);
    }
  }, [user, tenant]);

  // Set online on mount, offline on unmount
  useEffect(() => {
    if (!user || !tenant) return;

    updatePresence("online");

    const handleVisibility = () => {
      updatePresence(document.hidden ? "away" : "online");
    };
    const handleBeforeUnload = () => updatePresence("offline");

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("beforeunload", handleBeforeUnload);

    // Heartbeat every 30s
    const interval = setInterval(() => {
      if (!document.hidden) updatePresence("online");
    }, 30_000);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      clearInterval(interval);
      updatePresence("offline");
    };
  }, [user, tenant, updatePresence]);

  // Subscribe to realtime presence changes
  useEffect(() => {
    if (!tenant) return;
    const channel = supabase
      .channel("presence-updates")
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "user_presence",
      }, () => {
        queryClient.invalidateQueries({ queryKey: ["team_presence"] });
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [tenant, queryClient]);

  return { updatePresence };
}

export function useTeamPresence() {
  const { tenant } = useAuth();

  return useQuery({
    queryKey: ["team_presence", tenant?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_presence")
        .select("*")
        .order("last_seen_at", { ascending: false });
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: !!tenant,
    refetchInterval: 30_000,
  });
}
