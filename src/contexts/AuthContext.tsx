import { createContext, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { setOrgTimeZone } from "@/lib/org-date";
import { User, Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { setSentryUser } from "@/lib/sentry";
import { setReadOnlyMode } from "@/lib/readonly-mode";
import { cacheSession } from "@/lib/offline/auth-cache";
import { refreshAllCaches, prefetchDailyShifts, isAnyCacheStale } from "@/lib/offline/cache";
import { clearReadCachesAtSignOut } from "@/lib/offline/own-data";
import { mfaReason, mfaStepRequired, normaliseMfaOptIn, normaliseTenantMfaPolicy, type Aal, type MfaOptIn } from "@/lib/mfa";
import { AuthBootstrapError, isNoProfileRow, mayLinkEmployeeRecord, redirectsOnSessionLoss, startsNewSession, withRetry } from "@/lib/auth-bootstrap";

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
  /** IANA timezone the organisation's calendar runs in (tenants.timezone); "today" is read in it (lib/org-date). */
  timezone?: string | null;
  deletion_requested_at?: string;
  deletion_requested_by?: string;
  // True only for the PRTCAS umbrella tenant. Gates platform-operator-only surfaces
  // (e.g. the App Store / module marketplace) that onboarded Professional-plan tenants don't get.
  is_platform?: boolean;
  // Organisation MFA policy chosen by a company admin (Settings → Security). Default 'off'.
  mfa_policy?: string | null;
  // PRODA1: "Send claims to NDIA from the app", chosen by a company admin (Settings, Company). Default off.
  ndia_claiming_enabled?: boolean | null;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  tenant: Tenant | null;
  tenantId: string | null;
  roles: AppRole[];
  isLoading: boolean;
  /** Set when the profile / tenant / roles could not be loaded (never read as "no tenant"). */
  loadError: string | null;
  retryUserData: () => void;
  isReadOnly: boolean;
  // Session Authenticator Assurance Level + whether the current user must step up to AAL2 (MFA).
  aal: { current: string | null; next: string | null } | null;
  /** The user's own MFA choice + whether the organisation requires it (my_mfa_status()); null = unknown. */
  mfaOptIn: MfaOptIn;
  mfaRequired: boolean;
  /** Why mfaRequired is set: a code is due ("challenge": MFA turned on or org policy, authenticator
   *  enrolled) or the org policy requires set-up ("tenant"). */
  mfaReason: "challenge" | "tenant" | "none";
  refreshMfa: () => Promise<void>;
  signOut: () => Promise<void>;
  hasRole: (role: AppRole) => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/** The tenant id a session's user metadata names, if any (warms the offline caches before the profile loads). */
const metadataTenantId = (user: User): string | undefined => (user.user_metadata as { tenant_id?: string } | undefined)?.tenant_id;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [roles, setRoles] = useState<AppRole[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The user whose profile/tenant/roles are loaded, and a sequence number so an older fetch that
  // finishes late can neither overwrite newer data nor clear the loader early.
  const loadedUserIdRef = useRef<string | null>(null);
  const fetchSeqRef = useRef(0);
  // Mirrors the enforced read-only mode (auditor role OR active assignment) so UI and
  // the mutation chokepoint read the same source.
  const [isReadOnly, setIsReadOnly] = useState(false);
  // Session Authenticator Assurance Level ('aal1' = password only, 'aal2' = password + MFA).
  const [aal, setAal] = useState<{ current: string | null; next: string | null } | null>(null);
  // The user's explicit MFA opt-in (user_mfa_settings) — an enrolled authenticator alone is not "MFA on".
  const [mfaOptIn, setMfaOptIn] = useState<MfaOptIn>(null);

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
        // A new sign-in keeps the app in its loading state until roles are known, so Login's
        // redirect (and ProtectedRoute's tenant check) never run against roles = [].
        if (startsNewSession(event, session?.user?.id ?? null, loadedUserIdRef.current)) {
          setIsLoading(true);
        }
        setSession(session);
        setUser(session?.user ?? null);

        if (session?.user) {
          hadSessionRef.current = true;

          // Cache session for offline access
          cacheSession({
            user_id: session.user.id,
            tenant_id: metadataTenantId(session.user),
            access_token: session.access_token,
            refresh_token: session.refresh_token,
            expires_at: session.expires_at || 0,
          }).catch((e) => console.warn("[auth] cacheSession failed:", e));

          // Warm offline caches if tenant is known from metadata
          const metaTenantId = metadataTenantId(session.user);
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
          loadedUserIdRef.current = null;
          fetchSeqRef.current++;
          setLoadError(null);

          setProfile(null);
          setTenant(null);
          setOrgTimeZone(null);
          setRoles([]);
          setAal(null);
          setMfaOptIn(null);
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
            redirectsOnSessionLoss(window.location.pathname)
          ) {
            const next = encodeURIComponent(
              window.location.pathname + window.location.search,
            );
            // Empty the signed-out user's offline read caches first, so whoever signs in next on this
            // device never reads them (task #12 H2; their queued work stays, kept for them).
            void clearReadCachesAtSignOut().then(() => {
              window.location.assign(`/login?reason=session_expired&next=${next}`);
            });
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
    // Subscribes once for the provider's lifetime (unchanged); the callback keeps what it needs across
    // events in refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchUserData = async (userId: string) => {
    const seq = ++fetchSeqRef.current;
    const stale = () => seq !== fetchSeqRef.current;
    try {
      // Fetch profile. A brand-new, tenant-less user may be unable to read
      // their own row yet (the tenant-scoped RLS SELECT policy can't match a
      // null tenant_id), which surfaces as PGRST116 / HTTP 406. That is an
      // expected case: log a warning and leave profile = null so that
      // ProtectedRoute can route the user into onboarding.
      // A missing profile row is the only "no workspace yet" answer; any other failure is retried
      // and then surfaced as loadError — never treated as "no tenant" (that opened the onboarding
      // wizard for established staff on a network blip).
      const profileData = await withRetry(async () => {
        const { data, error } = await supabase
          .from("profiles")
          .select("*")
          .eq("id", userId)
          .single();
        if (error && !isNoProfileRow(error)) throw new AuthBootstrapError("profile", error);
        if (error) {
          console.warn(
            "[auth] No readable profile row (likely tenant-less user pending onboarding)",
            { userId, code: error.code, message: error.message },
          );
        }
        return data;
      });
      if (stale()) return;

      if (profileData) {
        setProfile(profileData as Profile);

        // Fetch tenant if profile has tenant_id
        if (profileData.tenant_id) {
          const tenantData = await withRetry(async () => {
            const { data, error } = await supabase
              .from("tenants")
              .select("*")
              .eq("id", profileData.tenant_id)
              .maybeSingle();
            if (error) throw new AuthBootstrapError("tenant", error);
            // The profile names a tenant the user cannot read: that is an error, not "no tenant".
            if (!data) throw new AuthBootstrapError("tenant", new Error("your organisation's record could not be read"));
            return data;
          });
          if (stale()) return;
          setTenant(tenantData as Tenant);
          // Q10: every "today" in the app is the organisation's date, not the UTC date
          setOrgTimeZone((tenantData as Tenant | null)?.timezone);
        }
      }

      // Fetch user roles (a failure here must not leave roles = [] as if the user had none).
      const rolesData = await withRetry(async () => {
        const { data, error } = await supabase
          .from("user_roles")
          .select("role")
          .eq("user_id", userId);
        if (error) throw new AuthBootstrapError("roles", error);
        return data ?? [];
      });
      if (stale()) return;

      const userRoles = rolesData.map((r) => r.role as AppRole);
      setRoles(userRoles);

      // Link this login to its staff record (employees.user_id) by email, once. Staff created
      // in HR or by CSV invite are never linked otherwise, which blocked check-in, the worker
      // portal and shift completion for them — including the admin who signed up. Idempotent
      // and best-effort; the DB function only ever links the caller's own uid. Not for auditors or
      // participant / family logins, who have no staff record (E2E #5: an auditor's call was refused
      // with a 403 on every page load).
      if (profileData?.tenant_id && mayLinkEmployeeRecord(userRoles)) {
        dbUntyped.rpc("link_my_employee_record").then(({ error }: { error: { message: string } | null }) => {
          if (error) console.warn("link_my_employee_record:", error.message);
        });
      }

      // Authenticator Assurance Level + the user's MFA opt-in — drive the MFA step-up (A.8.5).
      await loadMfaState();
      if (stale()) return;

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
      loadedUserIdRef.current = userId;
      setLoadError(null);
    } catch (error) {
      if (stale()) return;
      console.error("Error fetching user data:", error);
      // A background re-fetch (token refresh, USER_UPDATED) for a user whose account is ALREADY
      // loaded keeps the data it has: replacing a working screen with an error page mid-task because
      // one refresh hit a network blip would lose unsaved work. Only a first load sets loadError.
      if (loadedUserIdRef.current === userId) return;
      const msg = error instanceof Error ? error.message : String(error);
      setLoadError(/Failed to fetch|NetworkError|Load failed/i.test(msg)
        ? "The server could not be reached. Check your connection and try again."
        : `Your account details could not be loaded (${msg}).`);
    } finally {
      if (!stale()) setIsLoading(false);
    }
  };

  const retryUserData = () => {
    const uid = session?.user?.id ?? user?.id;
    if (!uid) return;
    setLoadError(null);
    setIsLoading(true);
    void fetchUserData(uid);
  };

  const loadMfaState = async () => {
    // Read both, then set both in the same tick: rendering a fresh AAL next to a stale opt-in for even
    // one frame would send someone with a legacy (not opted-in) authenticator to /mfa and back.
    const [aalRes, optRes] = await Promise.allSettled([
      supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
      dbUntyped.rpc("my_mfa_status"),
    ]);
    let nextAal: Aal = null;
    if (aalRes.status === "fulfilled" && aalRes.value.data) {
      nextAal = { current: aalRes.value.data.currentLevel, next: aalRes.value.data.nextLevel };
    } else {
      console.warn("[auth] AAL check failed", aalRes.status === "rejected" ? aalRes.reason : aalRes.value.error);
    }
    // Unreadable → null, and mfaStepRequired then challenges any enrolled authenticator (fail closed
    // for people who chose MFA) instead of silently skipping it.
    let nextOptIn: MfaOptIn = null;
    if (optRes.status === "fulfilled" && !optRes.value.error) {
      nextOptIn = normaliseMfaOptIn(optRes.value.data);
    } else {
      console.warn("[auth] MFA status check failed", optRes.status === "rejected" ? optRes.reason : optRes.value.error);
    }
    setAal(nextAal);
    setMfaOptIn(nextOptIn);
  };

  const refreshMfa = loadMfaState;

  const signOut = async () => {
    await supabase.auth.signOut();
    setReadOnlyMode(false);
    setSentryUser(null);
    // The offline read caches (IndexedDB) outlive the reload: empty them first, so the next login on this
    // device never reads this user's cached rows (task #12 H2). Their queued unsent work is kept for them.
    await clearReadCachesAtSignOut();
    // Hard reload so no cached tenant-scoped data (incl. participant PII) can bleed into
    // a subsequent login in the same tab. Mirrors the session-expiry path.
    window.location.assign("/login");
  };

  const hasRole = (role: AppRole): boolean => {
    return roles.includes(role);
  };

  // MFA is the user's choice (src/lib/mfa.ts): a step-up is needed when the user turned MFA on, or
  // when the organisation's own policy requires it. Fail-open when AAL is unknown (null).
  const mfaInput = { roles, aal, tenantPolicy: normaliseTenantMfaPolicy(tenant?.mfa_policy), optIn: mfaOptIn };
  const mfaRequired = mfaStepRequired(mfaInput);
  const mfaWhy = mfaReason(mfaInput);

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
        loadError,
        retryUserData,
        isReadOnly,
        aal,
        mfaOptIn,
        mfaRequired,
        mfaReason: mfaWhy,
        refreshMfa,
        signOut,
        hasRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components -- the hook lives with its provider
export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
