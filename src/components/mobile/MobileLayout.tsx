import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { LockScreen } from "./LockScreen";
import { markActive, shouldLock } from "@/lib/biometric-unlock";
import { Navigate, Outlet, useLocation, useNavigate, Link } from "react-router-dom";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Loader2 } from "lucide-react";
import { PWAInstallPrompt } from "./PWAInstallPrompt";
import { rpc, useWorkerBrand } from "@/hooks/use-worker-mobile";
import { flushQueue, queued, useQueue } from "@/lib/worker-queue";
import { workerMobileError } from "@/lib/worker-mobile";
import { brandVars as brandStyle, rememberBrand } from "@/lib/worker-auth";
import { ProviderLogo } from "./auth-kit";
import "./worker-ds.css";

const PUBLIC_MOBILE_PREFIXES = ["/m/setup", "/m/login"];

function isMobileViewport(): boolean {
  if (typeof navigator === "undefined") return true;
  const ua = navigator.userAgent;
  const isIPad = /iPad/.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
  if (isIPad) return false;
  const phoneUaPattern = /iPhone|Android.*Mobile|Windows Phone|BlackBerry|IEMobile|Opera Mini/i;
  if (phoneUaPattern.test(ua)) return true;
  return window.innerWidth <= 767 && navigator.maxTouchPoints > 0;
}

export function MobileLayout() {
  const { session, loading, setSession, signOut } = useWorkerSession();
  const [locked, setLocked] = useState(false);

  // Biometric app lock: lock on open and on return after the idle window; remember activity.
  useEffect(() => {
    if (!session) return;
    if (shouldLock(session.employee_id)) setLocked(true); else markActive();
    const onVis = () => {
      if (document.visibilityState === "hidden") markActive();
      else if (shouldLock(session.employee_id)) setLocked(true);
    };
    const onAct = () => { if (!document.hidden) markActive(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pointerdown", onAct);
    return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("pointerdown", onAct); };
  }, [session]);

  const online = useOnline();
  const waiting = useQueue();
  const qc = useQueryClient();

  // Send what was saved offline once the phone is back online.
  useEffect(() => {
    if (!session || !online || queued().length === 0) return;
    flushQueue(session.token, rpc).then(({ sent, refused }) => {
      if (sent.length) toast(`Back online — ${sent.length} saved ${sent.length === 1 ? "item" : "items"} sent`);
      refused.forEach(({ item, message }) => toast.error(`${item.display.title}: ${workerMobileError(message)}`));
      if (sent.length || refused.length) qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("wm-") });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.token, online]);
  // A revoked or expired session makes every worker RPC fail; sign out once instead of leaving
  // each screen stuck on an error.
  useEffect(() => {
    if (!session) return;
    return qc.getQueryCache().subscribe((e) => {
      const err = e.type === "updated" ? e.query.state.error : null;
      if (err instanceof Error && err.message.includes("Invalid or expired session")) {
        toast.error(workerMobileError(err.message), { id: "wm-session-ended" });
        qc.removeQueries();
        signOut();
      }
    });
  }, [session, qc, signOut]);
  const { data: brand } = useWorkerBrand();
  const { data: selfEmail = null } = useQuery({
    queryKey: ["wm-self-email", session?.token],
    enabled: !!session && locked,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("worker_mobile_get_self", { _session_token: session!.token });
      if (error) throw error;
      return (Array.isArray(data) ? data[0]?.email : null) ?? null;
    },
  });
  const location = useLocation();
  const navigate = useNavigate();
  const isPublic = PUBLIC_MOBILE_PREFIXES.some((p) => location.pathname.startsWith(p));
  const isSetupFlow = location.pathname.startsWith("/m/setup/");

  // Desktop visitors (not on /m/setup/:token) get redirected to standard /login.
  useEffect(() => {
    if (!isSetupFlow && !isMobileViewport()) {
      navigate("/login", { replace: true });
    }
  }, [location.pathname, navigate, isSetupFlow]);

  // The worker app is its own installable PWA: while the mobile shell is mounted, point the
  // manifest link at /mobile.webmanifest (start_url /m/today, its own id) so "Add to Home
  // Screen" here installs the worker app, not the back-office app whose manifest the build
  // generates at /manifest.webmanifest. Restored on unmount.
  useEffect(() => {
    if (typeof document === "undefined") return;
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const created = !link;
    if (!link) {
      link = document.createElement("link");
      link.rel = "manifest";
      document.head.appendChild(link);
    }
    const previous = link.getAttribute("href");
    link.setAttribute("href", "/mobile.webmanifest");
    return () => {
      if (created) link!.remove();
      else if (previous) link!.setAttribute("href", previous);
    };
  }, []);

  // Sign-in steps that run with a session but full-screen: PIN creation and fingerprint.
  const isAuthStep = location.pathname === "/m/pin" || location.pathname === "/m/bio";
  const showNav = !!session && !isPublic && !isAuthStep && !location.pathname.startsWith("/m/shift/");

  // Sign-in shows the provider next time.
  useEffect(() => { if (brand) rememberBrand(brand); }, [brand]);

  // The design's toast (dark bar above the tab bar) — sonner toasts restyled while the app is open.
  useEffect(() => {
    document.body.classList.add("wds-body");
    return () => document.body.classList.remove("wds-body");
  }, []);

  if (loading) {
    return (
      <div className="wds" style={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--color-neutral-600)" }} />
      </div>
    );
  }

  if (!session && !isPublic) {
    return <Navigate to="/m/login" replace state={{ from: location.pathname }} />;
  }

  const brandVars = brandStyle(brand?.brand_color);
  const path = location.pathname;

  return (
    <div className="wds" style={{ position: "relative", height: "100dvh", display: "flex", flexDirection: "column", overflow: "hidden", ...brandVars }}>
      {showNav && (
        <>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 20px 10px", borderBottom: "2px solid var(--color-divider)", paddingTop: "calc(12px + env(safe-area-inset-top))" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <ProviderLogo url={brand?.logo_url} size={24} />
              <span style={{ fontFamily: "var(--font-heading)", fontSize: 13, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--color-accent-700)", fontWeight: 600 }}>
                {brand?.provider_name ?? "ProtectorCare"}
              </span>
            </div>
            <span
              role="status"
              title={online ? "Online" : "Offline — changes saved to this device"}
              aria-label={online ? "Online" : "Offline — changes saved to this device"}
              style={{ background: "none", border: `2px solid ${online ? "var(--color-divider)" : "var(--color-text)"}`, color: online ? "var(--color-neutral-600)" : "var(--color-text)", width: 40, height: 36, display: "inline-flex", alignItems: "center", justifyContent: "center" }}
            >
              {online ? (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" /></svg>
              ) : (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m2 2 20 20" /><path d="M5.782 5.782A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.307-.193" /><path d="M21.532 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7 7 0 0 0 8.6 4.6" /></svg>
              )}
            </span>
          </div>
          {!online && (
            <div style={{ background: "var(--color-neutral-800)", color: "var(--color-neutral-100)", fontSize: 12, padding: "7px 20px", display: "flex", justifyContent: "space-between" }}>
              <span>Offline — changes saved to this device</span><span>{waiting.length ? `${waiting.length} queued` : "Saved locally"}</span>
            </div>
          )}
        </>
      )}

      <div style={showNav ? { flex: 1, overflow: "auto", padding: 20, display: "flex", flexDirection: "column" } : { flex: 1, overflow: "auto", display: "flex", flexDirection: "column" }}>
        <Outlet />
      </div>

      {showNav && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", borderTop: "2px solid var(--color-divider)", background: "var(--color-bg)", paddingBottom: "env(safe-area-inset-bottom)" }}>
          <NavTab to="/m/today" active={path.startsWith("/m/today")} label="Today"
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 2v4" /><path d="M16 2v4" /><rect width="18" height="18" x="3" y="4" rx="0" /><path d="M3 10h18" /></svg>} />
          <NavTab to="/m/work" active={path.startsWith("/m/work")} label="Work"
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" /><rect width="20" height="14" x="2" y="6" rx="0" /></svg>} />
          <NavTab to="/m/messages" active={path.startsWith("/m/messages")} label="Messages"
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /></svg>} />
          <NavTab to="/m/profile" active={path.startsWith("/m/profile") || path.startsWith("/m/qualifications")} label="Profile"
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="5" /><path d="M20 21a8 8 0 0 0-16 0" /></svg>} />
        </div>
      )}

      {showNav && <PWAInstallPrompt />}

      {!!session && !isPublic && !isAuthStep && locked && (
        <LockScreen
          email={selfEmail}
          onUnlock={(fresh) => { if (fresh) setSession(fresh); markActive(); setLocked(false); }}
          onSignOut={() => { setLocked(false); signOut(); }}
        />
      )}
    </div>
  );
}

const tabBase: React.CSSProperties = { display: "flex", flexDirection: "column", alignItems: "center", gap: 3, padding: "10px 0 12px", background: "none", border: 0, borderTop: "3px solid transparent", cursor: "pointer", color: "var(--color-neutral-600)", fontFamily: "var(--font-body)", minHeight: 44, textDecoration: "none" };
const tabOn: React.CSSProperties = { ...tabBase, color: "var(--color-accent-700)", borderTopColor: "var(--color-accent)", fontWeight: 600 };

function NavTab({ to, icon, label, active }: { to: string; icon: React.ReactNode; label: string; active: boolean }) {
  return (
    <Link to={to} aria-current={active ? "page" : undefined} style={active ? tabOn : tabBase}>
      {icon}
      <span style={{ fontSize: 11 }}>{label}</span>
    </Link>
  );
}

function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  return online;
}
