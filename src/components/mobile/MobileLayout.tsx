import { useEffect } from "react";
import { Navigate, Outlet, useLocation, useNavigate, Link } from "react-router-dom";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Loader2, Calendar, User } from "lucide-react";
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
  const { session, loading } = useWorkerSession();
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
      <main className={cn("flex-1", showNav && "pb-20")}>
        <Outlet />
      </main>

      {showNav && (
        <nav className="fixed bottom-0 left-0 right-0 z-30 bg-card border-t border-border">
          <div className="grid grid-cols-2 max-w-md mx-auto">
            <NavTab to="/m/today" icon={<Calendar className="h-5 w-5" />} label="Today" active={location.pathname.startsWith("/m/today")} />
            <NavTab to="/m/profile" icon={<User className="h-5 w-5" />} label="Profile" active={location.pathname.startsWith("/m/profile")} />
          </div>
        </nav>
      )}

      {showNav && <PWAInstallPrompt />}
    </div>
  );
}

function NavTab({ to, icon, label, active }: { to: string; icon: React.ReactNode; label: string; active: boolean }) {
  return (
    <Link
      to={to}
      className={cn(
        "flex flex-col items-center justify-center gap-1 py-3 text-xs transition-colors",
        active ? "text-primary" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {icon}
      <span>{label}</span>
    </Link>
  );
}
