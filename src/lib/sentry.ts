import * as Sentry from "@sentry/react";

// Patterns to scrub from event messages and breadcrumbs.
// Defence in depth on top of Sentry's own PII filters.
const PII_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, replacement: "[email]" },
  { pattern: /\b(?:\+?61|0)[\s-]?[2-478](?:[\s-]?\d){8}\b/g, replacement: "[phone]" },
  { pattern: /\b\d{10}\b/g, replacement: "[id]" },
  { pattern: /\b\d{4}\s?\d{5}\s?\d\b/g, replacement: "[medicare]" },
];

function scrubPii(input: string): string {
  let out = input;
  for (const { pattern, replacement } of PII_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function initSentry() {
  const dsn = import.meta.env.VITE_SENTRY_DSN;
  if (!dsn) {
    if (import.meta.env.PROD) {
       
      console.warn("Sentry DSN not configured for production build");
    }
    return;
  }

  if (!import.meta.env.PROD && import.meta.env.VITE_SENTRY_ENABLE !== "true") {
    return;
  }

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: import.meta.env.VITE_APP_VERSION || "dev",
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration({
        maskAllText: true,
        maskAllInputs: true,
        blockAllMedia: true,
      }),
    ],
    tracesSampleRate: 0.1,
    replaysSessionSampleRate: 0.0,
    replaysOnErrorSampleRate: 0.5,
    beforeSend(event) {
      if (event.message) event.message = scrubPii(event.message);
      if (event.exception?.values) {
        for (const ex of event.exception.values) {
          if (ex.value) ex.value = scrubPii(ex.value);
        }
      }
      if (event.breadcrumbs) {
        for (const b of event.breadcrumbs) {
          if (b.message) b.message = scrubPii(b.message);
          if (b.data) {
            for (const k of Object.keys(b.data)) {
              if (typeof b.data[k] === "string") {
                b.data[k] = scrubPii(b.data[k] as string);
              }
            }
          }
        }
      }
      return event;
    },
    ignoreErrors: [
      "ResizeObserver loop limit exceeded",
      "Non-Error promise rejection captured",
      /^chrome-extension:\/\//,
      /^moz-extension:\/\//,
    ],
  });
}

export function setSentryUser(
  user: { id: string; tenant_id: string; role?: string } | null,
) {
  if (user === null) {
    Sentry.setUser(null);
    return;
  }
  Sentry.setUser({ id: user.id });
  Sentry.setTag("tenant_id", user.tenant_id);
  if (user.role) Sentry.setTag("role", user.role);
}

export { Sentry };
