import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { loadTurnstile, turnstileSiteKey, TURNSTILE_UNCONFIGURED_MESSAGE, type TurnstileApi } from "@/lib/turnstile";

export interface TurnstileHandle {
  /** Tokens are single-use: reset after every submit attempt. */
  reset(): void;
}

interface Props {
  /** Must match the action the server expects (e.g. "demo_request", "signup"). */
  action: string;
  onToken(token: string | null): void;
}

/**
 * Cloudflare Turnstile widget. Without VITE_TURNSTILE_SITE_KEY it renders the "form closed" notice
 * and never yields a token, so the form cannot submit.
 */
export const TurnstileWidget = forwardRef<TurnstileHandle, Props>(function TurnstileWidget({ action, onToken }, ref) {
  const siteKey = turnstileSiteKey();
  const el = useRef<HTMLDivElement>(null);
  const api = useRef<TurnstileApi | null>(null);
  const widgetId = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const [loadError, setLoadError] = useState<string | null>(null);

  useImperativeHandle(ref, () => ({
    reset() {
      onTokenRef.current(null);
      if (api.current && widgetId.current) api.current.reset(widgetId.current);
    },
  }), []);

  useEffect(() => {
    if (!siteKey || !el.current) return;
    let cancelled = false;
    loadTurnstile()
      .then((t) => {
        if (cancelled || !el.current) return;
        api.current = t;
        widgetId.current = t.render(el.current, {
          sitekey: siteKey,
          action,
          theme: "auto",
          callback: (token: string) => { setLoadError(null); onTokenRef.current(token); },
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => {
            onTokenRef.current(null);
            setLoadError("The verification check hit an error. Reload the page and try again.");
          },
        });
      })
      .catch(() => {
        if (!cancelled) setLoadError("The verification check couldn't load. Check your connection or content blocker, then reload the page.");
      });
    return () => {
      cancelled = true;
      if (api.current && widgetId.current) {
        try { api.current.remove(widgetId.current); } catch { /* already gone */ }
      }
      widgetId.current = null;
    };
  }, [siteKey, action]);

  if (!siteKey) {
    return (
      <p role="alert" data-testid="turnstile-unconfigured" className="flex items-start gap-2 border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
        <span>{TURNSTILE_UNCONFIGURED_MESSAGE}</span>
      </p>
    );
  }
  return (
    <div className="space-y-1">
      <div ref={el} data-testid="turnstile-widget" />
      {loadError && (
        <p role="alert" className="text-xs text-destructive">{loadError}</p>
      )}
    </div>
  );
});
