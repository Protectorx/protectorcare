import { supabase } from "@/integrations/supabase/client";

/**
 * Client-side rate limit check. Call before sensitive operations.
 * Returns true if the request is allowed.
 */
export async function checkRateLimit(action: string, identifier?: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.functions.invoke("rate-limit", {
      body: { action, identifier: identifier || "anonymous" },
    });
    if (error) return true; // fail open on infrastructure error
    return data?.allowed !== false;
  } catch {
    return true; // fail open
  }
}
