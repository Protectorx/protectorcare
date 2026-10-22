// What the demo banner says (E2E #3). The seed records its outcome on the tenant
// (tenant_settings.settings.demo_seed, written by atomic-onboard / seed-demo-data); the banner must
// never present a workspace the seed could not fill as a ready demo.

export interface DemoSeedRecord {
  status: "complete" | "partial" | "failed";
  message?: string | null;
  failed?: Record<string, string>;
  at?: string;
}

export interface DemoCounts { clients: number; shifts: number; invoices: number }

export interface DemoBannerState {
  show: boolean;
  tone: "info" | "warning";
  title: string;
  text: string;
}

export function readDemoSeedRecord(settings: unknown): DemoSeedRecord | null {
  const raw = (settings as { demo_seed?: unknown } | null | undefined)?.demo_seed as Partial<DemoSeedRecord> | undefined;
  if (!raw || (raw.status !== "complete" && raw.status !== "partial" && raw.status !== "failed")) return null;
  return { status: raw.status, message: raw.message ?? null, failed: raw.failed ?? {}, at: raw.at };
}

export function demoBannerState(
  counts: DemoCounts | null,
  countsError: string | null,
  seed: DemoSeedRecord | null,
): DemoBannerState {
  const total = counts ? counts.clients + counts.shifts + counts.invoices : 0;
  const incomplete = seed && seed.status !== "complete";

  if (incomplete) {
    return {
      show: true,
      tone: "warning",
      title: seed.status === "failed" ? "Demo data couldn't be loaded" : "Demo data only partly loaded",
      text: (seed.message || "Some sample records couldn't be created.") +
        (counts && total > 0 ? ` Loaded: ${counts.clients} clients · ${counts.shifts} shifts · ${counts.invoices} invoices (tagged DEMO).` : ""),
    };
  }
  if (countsError) {
    return { show: true, tone: "warning", title: "Demo mode", text: `Couldn't count the sample records: ${countsError}` };
  }
  if (!counts || total === 0) return { show: false, tone: "info", title: "", text: "" };
  return {
    show: true,
    tone: "info",
    title: "Demo mode active",
    text: `${counts.clients} clients · ${counts.shifts} shifts · ${counts.invoices} invoices are sample data and tagged DEMO. Safe to delete anytime.`,
  };
}

/** The onboarding toast after atomic-onboard: success only when the whole sample set landed. */
export function onboardingDemoToast(res: { demo_seeded?: boolean; seed_error?: string | null } | null | undefined):
  { kind: "success" | "warning"; title: string; description?: string } {
  if (res?.demo_seeded) return { kind: "success", title: "Demo workspace ready! Loading sample data…" };
  return {
    kind: "warning",
    title: "Workspace created, but the sample data didn't fully load",
    description: res?.seed_error || "The server didn't confirm that the sample data was created.",
  };
}

/**
 * Why a seed-demo-data call (load / clear) failed, in the server's words; null when it succeeded.
 * A refused clear answers 409 with { success:false, error }, which supabase.functions.invoke turns into a
 * generic "non-2xx" error: the reason is read from the response so the user sees what stopped it.
 */
export async function demoActionFailure(
  error: unknown,
  data: { success?: boolean; error?: string } | null | undefined,
): Promise<string | null> {
  if (!error) {
    if (data?.success === false || data?.error) return data?.error || "The server didn't confirm it.";
    return null;
  }
  const ctx = (error as { context?: unknown } | null)?.context as
    | { clone?: () => { json: () => Promise<unknown> }; body?: unknown }
    | undefined;
  try {
    let body: unknown = null;
    if (ctx && typeof ctx.clone === "function") body = await ctx.clone().json();
    else if (ctx && typeof ctx.body === "string") body = JSON.parse(ctx.body);
    const reason = (body as { error?: unknown } | null)?.error;
    if (typeof reason === "string" && reason) return reason;
  } catch { /* not a JSON answer: fall back to the transport error */ }
  return (error as { message?: string } | null)?.message || "The request failed.";
}
