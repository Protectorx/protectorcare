// Server-side half of the AI learning loop (mirror of src/lib/ai-learning.ts buildCorrectionHint).
// Edge functions can't call ai_extraction_stats (it needs auth.uid()), so they read recent
// reviewer corrections straight from public.ai_extraction_feedback and format them as an
// in-context prompt hint. Works with either a user-JWT client (the aief_staff_read RLS policy
// allows same-tenant SELECT) or a service-role client (bypasses RLS).

// deno-lint-ignore no-explicit-any
export async function fetchCorrectionHint(
  client: any,
  tenantId: string | null | undefined,
  flow: string,
  label = "past reviewer corrections",
): Promise<string> {
  if (!tenantId) return "";
  try {
    const { data } = await client
      .from("ai_extraction_feedback")
      .select("notes")
      .eq("tenant_id", tenantId)
      .eq("flow", flow)
      .eq("action", "rejected")
      .not("notes", "is", null)
      .order("created_at", { ascending: false })
      .limit(5);
    const notes: string[] = (data ?? [])
      // deno-lint-ignore no-explicit-any
      .map((r: any) => r.notes)
      .filter((n: unknown): n is string => typeof n === "string" && n.trim().length > 0);
    if (!notes.length) return "";
    return `\n\nLEARN FROM ${label.toUpperCase()} — do NOT repeat these mistakes:\n${notes
      .map((n, i) => `${i + 1}. ${n}`)
      .join("\n")}`;
  } catch {
    return "";
  }
}

/**
 * Notes of the tenant's most recent 'rejected' help_answer verdicts ("<question> → <screen ids>", written by
 * the help assistant's "No" button). They feed helpFeedbackSignal (help-answer-ai.ts), which keeps ONLY
 * screen ids among the screens offered in the request — the raw notes, which hold colleagues' questions,
 * never go into a prompt. Needs a service-role client (or one the aief_staff_read policy lets read).
 * [] when there are none, for a caller with no tenant, or when the read fails (logged): the signal is
 * optional, so a failed read must not block an answer.
 */
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a supabase-js client (service role)
export async function fetchHelpAnswerRejections(client: any, tenantId: string | null | undefined, limit = 50): Promise<string[]> {
  if (!tenantId) return [];
  try {
    const { data, error } = await client
      .from("ai_extraction_feedback")
      .select("notes")
      .eq("tenant_id", tenantId)
      .eq("flow", "help_answer")
      .eq("action", "rejected")
      .not("notes", "is", null)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) {
      console.warn("help_answer feedback not read:", String(error.message ?? error).slice(0, 200));
      return [];
    }
    return (Array.isArray(data) ? data : []).map((r: { notes?: unknown } | null) => r?.notes).filter((n: unknown): n is string => typeof n === "string");
  } catch (e) {
    console.warn("help_answer feedback not read:", String((e as Error)?.message ?? e).slice(0, 200));
    return [];
  }
}
