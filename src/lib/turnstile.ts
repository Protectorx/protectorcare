// Cloudflare Turnstile (bot check) for public forms: demo request, signup, business registration.
// The site key is public (VITE_TURNSTILE_SITE_KEY); the server verifies every token with
// TURNSTILE_SECRET_KEY. With no site key the forms stay closed — they never submit unprotected.

export const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

export interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  reset(widgetId?: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window { turnstile?: TurnstileApi }
}

export function turnstileSiteKey(): string | null {
  const k = (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined)?.trim();
  return k ? k : null;
}

export const TURNSTILE_UNCONFIGURED_MESSAGE =
  "This form is temporarily closed because spam protection isn't configured. Please email hello@prtcas.com.au and we'll help directly.";

let loading: Promise<TurnstileApi> | null = null;

/** Load the Turnstile script once. Rejects (and allows a retry) if it can't load. */
export function loadTurnstile(doc: Document = document): Promise<TurnstileApi> {
  if (typeof window !== "undefined" && window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<TurnstileApi>((resolve, reject) => {
    const s = doc.createElement("script");
    s.src = TURNSTILE_SCRIPT_URL;
    s.async = true;
    s.defer = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not initialise")));
    s.onerror = () => reject(new Error("Turnstile script failed to load"));
    doc.head.appendChild(s);
  }).catch((e) => { loading = null; throw e; });
  return loading;
}

/** Server error codes from the captcha check → whether the widget needs a fresh token. */
export function isCaptchaError(code: string | undefined | null): boolean {
  return code === "captcha_required" || code === "captcha_failed" || code === "captcha_unavailable" || code === "captcha_not_configured";
}
