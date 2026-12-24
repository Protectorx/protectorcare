import { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { Loader2, Lock } from "lucide-react";
import { OnboardingWizard } from "@/components/OnboardingWizard";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { MODULE_REGISTRY } from "@/lib/modules";
import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";
import { landingRouteForRoles } from "@/pages/Login";
import { pendingInvitation } from "@/lib/staff-invitations";

interface ProtectedRouteProps {
  children: ReactNode;
  requiredRoles?: ("platform_admin" | "company_admin" | "manager" | "employee" | "viewer" | "auditor" | "family" | "client" | "partner" | "provider")[];
  moduleId?: string;
}

export function isDevBypass(): boolean {
  if (typeof window === "undefined") return false;
  if (import.meta.env.PROD) return false; // NEVER allow dev bypass in production
  const params = new URLSearchParams(window.location.search);
  return params.get("dev_bypass") === "true";
}

function ModuleDisabled({ moduleId }: { moduleId: string }) {
  const mod = MODULE_REGISTRY.find((m) => m.id === moduleId);
  return (
    <div className="flex flex-col items-center justify-center h-[60vh] text-center p-8">
      <Lock className="h-12 w-12 text-muted-foreground mb-4" />
      <h2 className="text-xl font-bold mb-2">{mod?.name || "Module"} is not switched on</h2>
      <p className="text-muted-foreground mb-6 max-w-md">
        An admin can switch it on in Modules if your plan includes it. If it isn't in your plan yet, upgrading
        in Subscription unlocks it — free to switch during your trial.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button asChild>
          <Link to="/app-store">Open Modules</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/settings/subscription">Upgrade plan</Link>
        </Button>
      </div>
    </div>
  );
}

function ModuleComingSoon({ moduleId }: { moduleId: string }) {
  const mod = MODULE_REGISTRY.find((m) => m.id === moduleId);
  return (
    <div className="flex flex-col items-center justify-center h-[60vh] text-center p-8">
      <Lock className="h-12 w-12 text-muted-foreground mb-4" />
      <h2 className="text-xl font-bold mb-2">{mod?.name || "Module"} — Coming Soon</h2>
      <p className="text-muted-foreground mb-6 max-w-md">
        This module is planned for a future release and is not available yet.
      </p>
      <Button asChild>
        <Link to="/dashboard">Back to Dashboard</Link>
      </Button>
    </div>
  );
}

export function ProtectedRoute({ children, requiredRoles, moduleId }: ProtectedRouteProps) {
  const { user, isLoading, roles, tenant, isReadOnly, mfaRequired, loadError, retryUserData, signOut } = useAuth();
  const location = useLocation();
  const { isModuleEnabled, isLoading: modulesLoading, error: modulesError, refetch: refetchModules } = useTenantModules();

  // Dev bypass mode
  if (isDevBypass()) {
    return <>{children}</>;
  }

  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  // The account's profile / organisation / roles could not be loaded. That is an error — not
  // "this user has no workspace" — so never fall through to the onboarding wizard or role gates.
  if (loadError) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-background p-6 text-center">
        <h1 className="text-xl font-semibold">We couldn't load your account</h1>
        <p className="max-w-md text-sm text-muted-foreground">{loadError}</p>
        <div className="flex gap-2">
          <Button onClick={retryUserData}>Try again</Button>
          <Button variant="outline" onClick={() => void signOut()}>Sign out</Button>
        </div>
      </div>
    );
  }

  // MFA enforcement (A.8.5): privileged roles must reach AAL2 before using any protected route.
  // The /mfa page is exempt so the enrol/challenge flow itself is reachable (no redirect loop).
  if (mfaRequired && location.pathname !== "/mfa") {
    return <Navigate to="/mfa" state={{ from: location }} replace />;
  }

  // Auditors with a LIVE assignment (isReadOnly) get read-only access to everything: skip onboarding,
  // role, and module gating. Every write is blocked globally by read-only mode (migrate-mutation +
  // readonly-mode). Gate on isReadOnly, not roles.includes("auditor"): a minted auditor keeps the
  // 'auditor' role permanently as its identity, but access must END when PRTCAS confirms the result
  // (assignment → completed → isReadOnly false). A completed/terminated auditor is handled below.
  if (isReadOnly) {
    return <>{children}</>;
  }
  // Terminated auditor (has the 'auditor' role but no live assignment → no tenant): let /auditor render
  // (its "access ended" screen), and pin every other route back to /auditor. This runs BEFORE the
  // !tenant OnboardingWizard branch so a locked-out auditor can never fall into onboarding and
  // self-promote to company_admin.
  if (roles.includes("auditor") && !tenant) {
    return location.pathname === "/auditor" ? <>{children}</> : <Navigate to="/auditor" replace />;
  }

  // Portal-only users (family/client) intentionally have NO staff tenant. If one
  // lands on a staff route, send them to their own portal — NOT into the
  // onboarding wizard below. Without this, the `!tenant` branch would offer a
  // portal user the onboarding flow, letting them create a tenant and
  // self-promote to company_admin, escaping portal-only status.
  // Qualified with !tenant (like partner/provider below) so a dual-role user —
  // staff who is ALSO a family guardian/client — keeps their staff access
  // instead of being permanently bounced out of every staff route.
  if (roles.includes("family") && !tenant) {
    return <Navigate to="/family" replace />;
  }
  if (roles.includes("client") && !tenant) {
    return <Navigate to="/client" replace />;
  }
  // Entity members (PM/SC partners) are tenant-less UNTIL approved. Pre-approval (no tenant) they get
  // the scoped onboarding portal BEFORE the onboarding guard, so they can never self-promote. Once
  // PRTCAS approves them, record_onboarding_review mints their OWN tenant + company_admin, and they
  // fall through to the full business app (participant/family features remain reachable at /entity).
  // Subcontractor providers: tenant-less, they use the provider portal. Since BR-1 (owner decision 2) an
  // approved care-provider subcontractor gets a PRTCAS-managed space there — no tenant of its own — so it
  // stays on /provider-portal; only legacy subcontractors approved before that have an own tenant. The
  // self-provision route (atomic-onboard) is still guarded server-side. Checked BEFORE 'partner' (E2E #2):
  // an approved subcontractor owner may still hold the applicant-stage 'partner' role.
  if (roles.includes("provider") && !tenant) {
    return <Navigate to="/provider-portal" replace />;
  }
  if (roles.includes("partner") && !tenant) {
    return <Navigate to="/entity" replace />;
  }

  // Show onboarding whenever a logged-in user has no tenant.
  // We gate on `!tenant` alone (not on `profile`): a brand-new, tenant-less
  // user often cannot read their own profile row yet (the tenant-scoped RLS
  // SELECT policy can't match a null tenant_id), so `profile` may be null
  // here. Gating on `profile` would skip onboarding entirely and strand the
  // user on a platform page (e.g. /app-store) with no workspace. `user` is
  // guaranteed non-null at this point (handled by the !user guard above).
  if (user && !tenant) {
    // Someone who opened a staff invitation link before signing up or in goes back to it, to join that
    // organisation, rather than setting up a new workspace (the link is remembered in this browser).
    const invitation = pendingInvitation();
    if (invitation) return <Navigate to={`/join-team/${invitation}`} replace />;
    return <OnboardingWizard onComplete={() => window.location.reload()} />;
  }

  // Check role requirements
  if (requiredRoles && requiredRoles.length > 0) {
    const params = new URLSearchParams(location.search);
    const adminPreview = params.get("admin_preview") === "1";
    const isAdmin = roles.includes("company_admin") || roles.includes("platform_admin");

    // Worker portal special case: only employees may enter, unless admin_preview=1
    const workerOnly = requiredRoles.length === 1 && requiredRoles[0] === "employee";
    if (workerOnly && adminPreview && isAdmin) {
      // allow through
    } else {
      const hasRequiredRole = requiredRoles.some((role) => roles.includes(role));
      if (!hasRequiredRole) {
        // Audit fix: "/" is the public MARKETING homepage — a role mismatch used to eject an
        // authenticated user out of the app entirely. Send them to their own home instead.
        return <Navigate to={landingRouteForRoles(roles)} replace />;
      }
    }
  }

  // Block coming_soon modules at route level
  if (moduleId) {
    const mod = MODULE_REGISTRY.find((m) => m.id === moduleId);
    if (mod?.status === "coming_soon") {
      return <ModuleComingSoon moduleId={moduleId} />;
    }
  }

  // Module gating — a failed module read is an error, not "this module is switched off".
  if (moduleId && modulesError) {
    return (
      <div className="flex h-[60vh] flex-col items-center justify-center gap-3 p-8 text-center">
        <h2 className="text-xl font-bold">Couldn't check which modules are switched on</h2>
        <p className="max-w-md text-sm text-muted-foreground">{(modulesError as Error).message}</p>
        <Button onClick={() => void refetchModules()}>Try again</Button>
      </div>
    );
  }

  // Module gating — wait for modules to load, then check
  if (moduleId && !modulesLoading && !isModuleEnabled(moduleId)) {
    return <ModuleDisabled moduleId={moduleId} />;
  }

  return <>{children}</>;
}
