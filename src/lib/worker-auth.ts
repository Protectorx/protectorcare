// Worker app sign-in / invite / onboarding plumbing (Worker design → Invitation, Worker onboarding,
// Login, PIN setup, Biometric). Edge-function calls, the onboarding draft, and small parsers.
import { parse, isValid, format } from "date-fns";

const FN = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
const ANON = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

async function post<T>(path: string, body: unknown): Promise<{ ok: boolean; status: number; body: T & { error?: string } }> {
  const res = await fetch(`${FN}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: ANON, authorization: `Bearer ${ANON}` },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body: json };
}

export interface PinVerifyResult { ok?: boolean; reason?: string; remaining_attempts?: number; locked_until?: string | null; session?: { token: string; employee_id: string; expires_at: string } }
// The worker this phone last signed in as. Kept through sign-out: when an email is on more than one worker's
// record, the server signs in only to the one the phone names (nobody else can set what this phone remembers).
const LAST_WORKER_KEY = "pc_wm_last_worker";
export function rememberWorker(employeeId: string) {
  try { localStorage.setItem(LAST_WORKER_KEY, employeeId); } catch { /* ignore */ }
}
export function rememberedWorker(): string | null {
  try { return localStorage.getItem(LAST_WORKER_KEY); } catch { return null; }
}
export const verifyPin = (email: string, pin: string) =>
  post<PinVerifyResult>("worker-mobile-pin-verify", { email, pin, last_employee_id: rememberedWorker() ?? undefined });
export const completeSetup = (token: string, pin: string) =>
  post<{ session_token: string; employee_id: string; expires_at: string }>("worker-mobile-setup/complete", {
    token, pin, device_info: { user_agent: navigator.userAgent, screen: `${window.screen.width}x${window.screen.height}` },
  });
export const setPin = (session_token: string, pin: string) => post<{ ok: boolean }>("worker-mobile-setup/set-pin", { session_token, pin });
export const sendCode = (token: string) => post<{ sent?: boolean; reason?: string }>("worker-mobile-setup/send-code", { token });
export const verifyCode = (token: string, code: string) => post<{ ok?: boolean }>("worker-mobile-setup/verify-code", { token, code });

export function pinVerifyMessage(r: { ok: boolean; body: PinVerifyResult & { error?: string } }): string {
  if (r.body.reason === "suspended") return "Your worker app access is suspended. Ask your manager to reactivate it.";
  if (!r.ok) return r.body.error === "pin must be 4 digits" ? "Your PIN is 4 digits." : "Couldn’t sign you in. Try again.";
  if (r.body.reason === "locked") {
    const until = r.body.locked_until ? new Date(r.body.locked_until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "later";
    return `Too many wrong attempts. Try again at ${until} or ask your manager for a new invite link.`;
  }
  if (r.body.reason === "rate_limited") return "Too many attempts from this network. Wait 15 minutes and try again.";
  return "Email or password isn’t right.";
}

// ── invite preview (worker_mobile_invite_preview) ──────────────────────────────────────────────
export interface InvitePreview {
  provider_name: string; logo_url: string | null; brand_color: string | null;
  first_name: string | null; full_name: string | null; email: string | null; date_of_birth: string | null;
  phone_mask: string | null; has_phone: boolean; mobile_verified: boolean;
  inviter_name: string | null; inviter_role: string | null; sent_at: string; expires_at: string; needs_payroll: boolean;
}

// ── the onboarding draft: held on this phone until the PIN creates the session, then saved ─────
export interface OnboardDraft { name: string; dob: string; email: string; phone: string; bsb: string; acct: string; superFund: string; mobileOk: boolean }
const draftKey = (token: string) => `pc_wm_onboard_${token.slice(0, 16)}`;
export function loadOnboard(token: string): OnboardDraft | null {
  try { return JSON.parse(sessionStorage.getItem(draftKey(token)) ?? "null"); } catch { return null; }
}
export function saveOnboard(token: string, d: OnboardDraft) {
  try { sessionStorage.setItem(draftKey(token), JSON.stringify(d)); } catch { /* private mode */ }
}
export function clearOnboard(token: string) {
  try { sessionStorage.removeItem(draftKey(token)); } catch { /* ignore */ }
}

// "14 Mar 1994", "14/03/1994", "1994-03-14" → "1994-03-14"; null when it isn't a date.
export function parseDob(s: string): string | null {
  const v = s.trim();
  if (!v) return null;
  for (const f of ["d MMM yyyy", "d MMMM yyyy", "d/M/yyyy", "d-M-yyyy", "d.M.yyyy", "yyyy-MM-dd"]) {
    const d = parse(v, f, new Date(2000, 0, 1));
    if (isValid(d) && d.getFullYear() >= 1900 && d.getFullYear() <= new Date().getFullYear()) return format(d, "yyyy-MM-dd");
  }
  return null;
}
export const dobLabel = (iso: string | null) => (iso ? format(new Date(`${iso}T00:00:00`), "d MMM yyyy") : "");

export function onboardProblems(step: 1 | 2 | 3, d: OnboardDraft): string[] {
  const out: string[] = [];
  if (step === 2) {
    if (d.name.trim().length < 2) out.push("Enter your full name.");
    if (!parseDob(d.dob)) out.push("Enter your date of birth, like 14 Mar 1994.");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email.trim())) out.push("Enter a valid email.");
    if (d.phone.trim() && !/^(\+?61|0)?4\d{8}$/.test(d.phone.replace(/[\s()-]/g, ""))) out.push("Enter an Australian mobile, like 0412 336 902.");
  }
  if (step === 3) {
    const any = d.bsb.trim() || d.acct.trim();
    if (any && !/^\d{3}-?\d{3}$/.test(d.bsb.trim())) out.push("BSB is 6 digits, like 062-000.");
    if (any && !/^\d{5,10}$/.test(d.acct.replace(/\s/g, ""))) out.push("Account number is 5–10 digits.");
  }
  return out;
}

// ── brand remembered on this phone so sign-in shows the provider after the first visit ─────────
const BRAND_KEY = "pc_wm_brand";
export interface RememberedBrand { provider_name: string; logo_url: string | null; brand_color: string | null }
export function rememberBrand(b: RememberedBrand) {
  try { localStorage.setItem(BRAND_KEY, JSON.stringify({ provider_name: b.provider_name, logo_url: b.logo_url, brand_color: b.brand_color })); } catch { /* ignore */ }
}
export function rememberedBrand(): RememberedBrand | null {
  try { return JSON.parse(localStorage.getItem(BRAND_KEY) ?? "null"); } catch { return null; }
}

/** The design's brandVars: the provider colour and its tints, once the provider is verified. */
export function brandVars(color: string | null | undefined): React.CSSProperties {
  if (!color) return {};
  return {
    "--color-accent": color,
    "--color-accent-100": `color-mix(in oklch, ${color} 12%, var(--color-bg))`,
    "--color-accent-300": `color-mix(in oklch, ${color} 32%, var(--color-bg))`,
    "--color-accent-600": `color-mix(in oklch, ${color} 88%, black)`,
    "--color-accent-700": `color-mix(in oklch, ${color} 75%, black)`,
    "--color-accent-900": `color-mix(in oklch, ${color} 55%, black)`,
  } as React.CSSProperties;
}
