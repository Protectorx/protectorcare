import { useQuery } from "@tanstack/react-query";
import { fetchHelpStatus } from "./ai-model";

/**
 * ai-assistant's help_status for the signed-in person — what the help assistant's AI runs on, decided by
 * the same code path its calls use. Shared by Settings' "Help assistant AI" card and AI connection; both
 * show a failed check as an error, never a guess.
 */
export function useHelpStatus(enabled = true) {
  return useQuery({
    queryKey: ["help-status"],
    queryFn: fetchHelpStatus,
    enabled,
    // Shown where it is used; the app-wide toast would only repeat it.
    meta: { errorInline: true },
  });
}
