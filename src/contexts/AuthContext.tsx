import { createContext, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { User, Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { setSentryUser } from "@/lib/sentry";
import { setReadOnlyMode } from "@/lib/readonly-mode";
import { cacheSession } from "@/lib/offline/auth-cache";
import { refreshAllCaches, prefetchDailyShifts, isAnyCacheStale } from "@/lib/offline/cache";
import { rolesRequireMfa } from "@/lib/mfa";

// Routes where a "session_expired" redirect would loop or be wrong.
const PUBLIC_AUTH_PATHS = new Set([
  "/", "/login", "/signup", "/reset-password", "/forgot-password",
  "/auth/callback", "/family", "/family-portal", "/auditor",
]);

type AppRole = "platform_admin" | "company_admin" | "manager" | "employee" | "viewer" | "auditor" | "family" | "client" | "partner" | "provider";

interface Profile {
  id: string;
  tenant_id: string | null;
  full_name: string | null;
  avatar_url: string | null;
}

interface Tenant {
  id: string;
  name: string;
  slug: string;
  plan: "free" | "starter" | "professional" | "business" | "enterprise";
  // 30-day trial clock (set by the DB default at creation; NULL = exempt). Enforced by TrialGate
  // against tenant_trial_status(); expire_trials() drops entitlements to free when it lapses.
  trial_ends_at?: string | null;
  trial_expired_at?: string | null;
  org_status?: string;
  deletion_requested_at?: string;
  deletion_requested_by?: string;
  // True only for the PRTCAS umbrella tenant. Gates platform-operator-only surfaces
  // (e.g. the App Store / module marketplace) that onboarded Professional-plan tenants don't get.
  is_platform?: boolean;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  tenant: Tenant | null;
  tenantId: string | null;
  roles: AppRole[];
  isLoading: boolean;
  isReadOnly: boolean;
  // Session Authenticator Assurance Level + whether the current user must step up to AAL2 (MFA).
  aal: { current: string | null; next: string | null } | null;
  mfaRequired: boolean;
  refreshMfa: () => Promise<void>;
  signOut: () => Promise<void>;
  hasRole: (role: AppRole) => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [roles, setRoles] = useState<AppRole[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  // Mirrors the enforced read-only mode (auditor role OR active assignment) so UI and
  // the mutation chokepoint read the same source.
  const [isReadOnly, setIsReadOnly] = useState(false);
  // Session Authenticator Assurance Level ('aal1' = password only, 'aal2' = password + MFA).
  const [aal, setAal] = useState<{ current: string | null; next: string | null } | null>(null);

  // Remember whether we previously had an authenticated session so a
  // null-session event can be distinguished from "never had one".
  const hadSessionRef = useRef(false);

  useEffect(() => {
    // Set up auth state listener.
    //
    // Supabase emits these events: INITIAL_SESSION, SIGNED_IN,
    // SIGNED_OUT, TOKEN_REFRESHED, USER_UPDATED, PASSWORD_RECOVERY,
    // MFA_CHALLENGE_VERIFIED. When the refresh token is rejected
    // (revoked, user deleted, server-side invalidation) the SDK
    // silently emits SIGNED_OUT with a null session — the user has no
    // way to know what happened. Differentiate by checking whether we
    // previously had a session.
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        setSession(session);
        setUser(session?.user ?? null);

        if (session?.user) {
          hadSessionRef.current = true;

          // Cache session for offline access
          cacheSession({
            user_id: session.user.id,
            tenant_id: (session.user.user_metadata as any)?.tenant_id,
            access_token: session.access_token,
            refresh_token: session.refresh_token,
            expires_at: session.expires_at || 0,
          }).catch((e) => console.warn("[auth] cacheSession failed:", e));

          // Warm offline caches if tenant is known from metadata
          const metaTenantId = (session.user.user_metadata as any)?.tenant_id;
          if (metaTenantId) {
            refreshAllCaches(metaTenantId);
            prefetchDailyShifts();
            isAnyCacheStale().then((stale) => {
              if (stale && navigator.onLine) refreshAllCaches(metaTenantId);
            });
          }

          // Defer data fetching to avoid recursive supabase calls
          // inside the auth-state callback. setTimeout(0) breaks the
          // synchronous chain; fetchUserData then awaits its work and
          // clears isLoading itself.
          setTimeout(() => {
            void fetchUserData(session.user.id);
          }, 0);
        } else {
          const wasAuthenticated = hadSessionRef.current;
          hadSessionRef.current = false;

          setProfile(null);
          setTenant(null);
          setRoles([]);
          setAal(null);
          setSentryUser(null);
          setIsLoading(false);

          // If we were authenticated and we're now not, treat the
          // event as a session-expiry (refresh-token reject, deleted
          // user, password change in another tab, etc.) and route the
          // user to login with a hint. Skip the redirect on public
          // routes so the family portal and login pages don't loop.
          if (
            wasAuthenticated &&
            typeof window !== "undefined" &&
            !PUBLIC_AUTH_PATHS.has(window.location.pathname) &&
            !window.location.pathname.startsWith("/family") &&
            !window.location.pathname.startsWith("/auditor")
          ) {
            const next = encodeURIComponent(
              window.location.pathname + window.location.search,
            );
            window.location.assign(`/login?reason=session_expired&next=${next}`);
          }
        }
      },
    );

    // Check initial session
    supabase.auth.getSession().then(({ data: { session } }) => {
      // Only bootstrap if onAuthStateChange hasn't already fired
      if (!user && !session) {
        setIsLoading(false);
      }
      // onAuthStateChange will handle the rest
    });

    return () => subscription.unsubscribe();
  }, []);

  const fetchUserData = async (userId: string) => {
    try {
      // Fetch profile. A brand-new, tenant-less user may be unable to read
      // their own row yet (the tenant-scoped RLS SELECT policy can't match a
      // null tenant_id), which surfaces as PGRST116 / HTTP 406. That is an
      // expected case: log a warning and leave profile = null so that
      // ProtectedRoute can route the user into onboarding.
      const { data: profileData, error: profileError } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", userId)
        .single();

      if (profileError) {
        if (profileError.code === "PGRST116" || profileError.code === "406") {
          console.warn(
            "[auth] No readable profile row (likely tenant-less user pending onboarding)",
            { userId, code: profileError.code, message: profileError.message },
          );
        } else {
          console.error("[auth] Failed to fetch profile", profileError);
        }
      }

      if (profileData) {
        setProfile(profileData as Profile);

        // Fetch tenant if profile has tenant_id
        if (profileData.tenant_id) {
          const { data: tenantData } = await supabase
            .from("tenants")
            .select("*")
            .eq("id", profileData.tenant_id)
            .single();

          if (tenantData) {
            setTenant(tenantData as Tenant);
          }

          // Link this login to its staff record (employees.user_id) by email, once. Staff created
          // in HR or by CSV invite are never linked otherwise, which blocked check-in, the worker
          // portal and shift completion for them — including the admin who signed up. Idempotent
          // and best-effort; the DB function only ever links the caller's own uid.
          dbUntyped.rpc("link_my_employee_record").then(({ error }: { error: { message: string } | null }) => {
            if (error) console.warn("link_my_employee_record:", error.message);
          });
        }
      }

      // Fetch user roles
      const { data: rolesData } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", userId);

      const userRoles = rolesData ? rolesData.map((r) => r.role as AppRole) : [];
      if (rolesData) {
        setRoles(userRoles);
      }

      // Authenticator Assurance Level — drives MFA enforcement for privileged roles (A.8.5).
      try {
        const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        setAal(aalData ? { current: aalData.currentLevel, next: aalData.nextLevel } : null);
      } catch (e) {
        console.warn("[auth] AAL check failed", e);
        setAal(null);
      }

      // Auditors run in global read-only mode. Detect via their own active
      // assignment (RLS-scoped self-read — returns empty for non-auditors), NOT by
      // self-granting a role. The 'auditor' role + profile tenant are provisioned
      // server-side in auditor_begin_session() on deliberate entry to the auditor
      // portal (retired the claim_auditor_access every-login self-fire).
      let hasActiveAuditorAssignment = false;
      try {
        const { data: aa } = await supabase
          .from("auditor_assignments")
          .select("id")
          .eq("auditor_user_id", userId)
          // A live audit = active OR result_submitted (auditor keeps read-only access to review the
          // provider's responses until PRTCAS confirms the pass/fail). 'completed'/'revoked' end access.
          .in("status", ["active", "result_submitted"])
          .limit(1);
        hasActiveAuditorAssignment = !!(aa && aa.length > 0);
      } catch (_) { /* best-effort */ }

      // Global read-only mode for auditors (the mutation chokepoint reads this). Keyed on a LIVE
      // assignment, NOT the 'auditor' role: a minted auditor keeps the role permanently as its account
      // identity, but access ends when PRTCAS confirms the result (assignment → completed), so the role
      // alone must not imply read-only access.
      const readOnly = hasActiveAuditorAssignment;
      setReadOnlyMode(readOnly);
      setIsReadOnly(readOnly);

      // Identify user to Sentry (no PII — just IDs and tags).
      if (profileData?.tenant_id) {
        setSentryUser({
          id: userId,
          tenant_id: profileData.tenant_id,
          role: userRoles[0],
        });
      }
    } catch (error) {
      console.error("Error fetching user data:", error);
    } finally {
      setIsLoading(false);
    }
  };

  const refreshMfa = async () => {
    try {
      const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      setAal(data ? { current: data.currentLevel, next: data.nextLevel } : null);
    } catch { setAal(null); }
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    setReadOnlyMode(false);
    setSentryUser(null);
    // Hard reload so no cached tenant-scoped data (incl. participant PII) can bleed into
    // a subsequent login in the same tab. Mirrors the session-expiry path.
    window.location.assign("/login");
  };

  const hasRole = (role: AppRole): boolean => {
    return roles.includes(role);
  };

  // Privileged roles must reach AAL2. Fail-open when AAL is unknown (null) so a broken MFA subsystem
  // never locks an admin out — enforcement applies only when we can positively read AAL1.
  const mfaRequired = rolesRequireMfa(roles) && !!aal && aal.current !== "aal2";

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        tenant,
        tenantId: tenant?.id ?? profile?.tenant_id ?? null,
        roles,
        isLoading,
        isReadOnly,
        aal,
        mfaRequired,
        refreshMfa,
        signOut,
        hasRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
