// Worker design → Invitation / onboarding: the invite-link preview (worker_mobile_invite_preview).
import { useQuery } from "@tanstack/react-query";
import { rpc } from "@/hooks/use-worker-mobile";
import type { InvitePreview } from "@/lib/worker-auth";

export function useInvitePreview(token: string | undefined) {
  return useQuery({
    queryKey: ["wm-invite", token],
    enabled: !!token,
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await rpc<InvitePreview>("worker_mobile_invite_preview", { _token: token });
      if (error || !data) throw new Error(error?.message ?? "invalid_or_expired");
      return data;
    },
  });
}
