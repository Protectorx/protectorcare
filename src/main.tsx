import { createRoot } from "react-dom/client";
// Initialize Sentry as early as possible so subsequent imports' errors are captured.
import { initSentry, Sentry } from "./lib/sentry";
initSentry();
// Boot-time env validation — must NEVER crash the app. Wrapped defensively so
// a stale/old bundle that still throws here won't blank the page in production.
try {
  await import("./lib/env");
} catch (e) {
   
  console.warn("[boot] env validation skipped:", e);
}
import App from "./App.tsx";
import "./index.css";
import "./lib/error-logger"; // Initialize global error handlers (in-memory buffer)
import { initErrorMonitoring } from "./lib/errorMonitoring";
import { startSyncEngine } from "./lib/offline/sync-engine";
import { registerSW } from "virtual:pwa-register";

// Initialize dark mode from localStorage before render to prevent flash
const savedTheme = localStorage.getItem("theme");
if (savedTheme === "dark" || (!savedTheme && window.matchMedia("(prefers-color-scheme: dark)").matches)) {
  document.documentElement.classList.add("dark");
}

// Start offline sync engine (no Supabase auth dependency)
startSyncEngine();

// Initialize global error monitoring (forwards to system_events)
initErrorMonitoring();

// Unregister service workers in iframe/preview contexts
const isInIframe = (() => {
  try { return window.self !== window.top; } catch { return true; }
})();
if (isInIframe) {
  navigator.serviceWorker?.getRegistrations().then(regs => regs.forEach(r => r.unregister()));
} else {
  // Register the service worker through the plugin's helper rather than the bare
  // registerSW.js snippet: with registerType "autoUpdate" this one also reloads the page the
  // moment a newer worker takes control. Without it, a device that had cached a broken
  // build (the first Vercel deployment shipped without env vars and rendered blank) kept
  // showing that cached shell after the fix until the user reloaded twice (2026-09-25).
  registerSW({ immediate: true });
}

// Render with a last-resort fallback so a boot crash never leaves a blank page.
try {
  createRoot(document.getElementById("root")!).render(
    <Sentry.ErrorBoundary
      fallback={({ resetError }) => (
        <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "system-ui, -apple-system, sans-serif", padding: 24, background: "#f3f2f2", color: "#201e1d" }}>
          <div style={{ maxWidth: 480, textAlign: "center" }}>
            <h1 style={{ fontSize: 20, margin: "0 0 12px" }}>Something went wrong</h1>
            <p style={{ margin: "0 0 16px", color: "#5a5654" }}>We've logged the error and our team will look into it.</p>
            <button onClick={resetError} style={{ padding: "10px 20px", borderRadius: 8, border: 0, background: "#ec3013", color: "white", fontWeight: 600, cursor: "pointer" }}>Try again</button>
          </div>
        </div>
      )}
    >
      <App />
    </Sentry.ErrorBoundary>,
  );
} catch (err) {
   
  console.error("[boot] App failed to mount:", err);
  const root = document.getElementById("root");
  if (root) {
    root.innerHTML = `
      <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,sans-serif;padding:24px;background:#f8fafc;color:#0f172a">
        <div style="max-width:480px;text-align:center">
          <h1 style="font-size:20px;margin:0 0 12px">We hit a snag loading the app</h1>
          <p style="margin:0 0 16px;color:#475569">Please refresh. If the problem persists, contact support.</p>
          <button onclick="location.reload()" style="padding:10px 20px;border-radius:8px;border:0;background:#ec3013;color:white;font-weight:600;cursor:pointer">Reload</button>
        </div>
      </div>`;
  }
}
