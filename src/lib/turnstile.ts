// Cloudflare Turnstile (bot check) for public forms: demo request, signup, business registration.
// The site key is public (VITE_TURNSTILE_SITE_KEY); the server verifies every token with
// TURNSTILE_SECRET_KEY. Turnstile is OPTIONAL while unconfigured: with no site key the widget is not
// rendered, no token is required and the forms submit (the server skips the check while
// TURNSTILE_SECRET_KEY is unset; rate limits still apply). Once the site key is set the widget renders
// and a token is required before submit — no code change needed.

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

/** True when the bot check is configured, i.e. the form must collect a Turnstile token before submitting. */
export function turnstileRequired(): boolean {
  return turnstileSiteKey() !== null;
}

/** Whether the captcha part of a form is satisfied: always when unconfigured, otherwise once a token exists. */
export function captchaSatisfied(token: string | null | undefined): boolean {
  return !turnstileRequired() || !!token;
}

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
