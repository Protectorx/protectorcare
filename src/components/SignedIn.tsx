import { Navigate, useLocation } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { isDevBypass } from "@/components/ProtectedRoute";

// A page for signed-in visitors only, which a signed-out visitor is sent away from BEFORE it mounts (Q60). The
// provider-portal pages start their queries as they render, so redirecting from inside them (SubcontractorShell) let
// anon calls fail first, and the query-error toast ("permission denied for ...") showed over the login page. Signed-in
// visitors pass straight through; the page still does its own routing.
export function SignedIn({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();
  if (isDevBypass()) return <>{children}</>;
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}
