import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { LockScreen } from "./LockScreen";
import { markActive, shouldLock } from "@/lib/biometric-unlock";
import { Navigate, Outlet, useLocation, useNavigate, Link } from "react-router-dom";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Loader2, Calendar, Briefcase, MessageSquare, User, Cloud, CloudOff } from "lucide-react";
import { PWAInstallPrompt } from "./PWAInstallPrompt";
import { cn } from "@/lib/utils";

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
  const { data: selfEmail = null } = useQuery({
    queryKey: ["wm-self-email", session?.token],
    enabled: !!session && locked,
    queryFn: async () => {
      const { data } = await supabase.rpc("worker_mobile_get_self", { _session_token: session!.token });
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

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!session && !isPublic) {
    return <Navigate to="/m/login" replace state={{ from: location.pathname }} />;
  }

  const showNav = !!session && !isPublic;

  return (
    <div className="min-h-dvh flex flex-col bg-background">
      {showNav && (
        <header className="sticky top-0 z-30 border-b-2 border-border bg-background">
          <div className="mx-auto flex h-14 max-w-md items-center justify-between px-4">
            <span className="text-[13px] font-extrabold uppercase tracking-[0.14em] text-primary">ProtectorCare</span>
            <span
              className={cn("flex h-9 w-9 items-center justify-center border-2", online ? "border-border text-muted-foreground" : "border-primary text-primary")}
              role="status"
              aria-label={online ? "Online" : "Offline — changes will sync when you reconnect"}
              title={online ? "Online" : "Offline — changes will sync when you reconnect"}
            >
              {online ? <Cloud className="h-4 w-4" /> : <CloudOff className="h-4 w-4" />}
            </span>
          </div>
        </header>
      )}
      <main className={cn("flex-1", showNav && "pb-20")}>
        <Outlet />
      </main>

      {showNav && (
        <nav className="fixed bottom-0 left-0 right-0 z-30 border-t-2 border-border bg-background pb-[env(safe-area-inset-bottom)]">
          <div className="grid grid-cols-4 max-w-md mx-auto">
            <NavTab to="/m/today" icon={<Calendar className="h-5 w-5" />} label="Today" active={location.pathname.startsWith("/m/today")} />
            <NavTab to="/m/work" icon={<Briefcase className="h-5 w-5" />} label="Work" active={location.pathname.startsWith("/m/work")} />
            <NavTab to="/m/messages" icon={<MessageSquare className="h-5 w-5" />} label="Messages" active={location.pathname.startsWith("/m/messages")} />
            <NavTab to="/m/profile" icon={<User className="h-5 w-5" />} label="Profile" active={location.pathname.startsWith("/m/profile")} />
          </div>
        </nav>
      )}

      {showNav && <PWAInstallPrompt />}

      {showNav && locked && (
        <LockScreen
          email={selfEmail}
          onUnlock={(fresh) => { if (fresh) setSession(fresh); markActive(); setLocked(false); }}
          onSignOut={() => { setLocked(false); signOut(); }}
        />
      )}
    </div>
  );
}

function NavTab({ to, icon, label, active }: { to: string; icon: React.ReactNode; label: string; active: boolean }) {
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] transition-colors",
        active ? "font-bold text-primary" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {active && <span aria-hidden className="absolute inset-x-0 -top-[2px] h-[3px] bg-primary" />}
      {icon}
      <span>{label}</span>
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
