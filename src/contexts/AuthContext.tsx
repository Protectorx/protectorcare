import { createContext, useContext, useEffect, useState, ReactNode } from "react";
import { User, Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { setSentryUser } from "@/lib/sentry";
import { cacheSession } from "@/lib/offline/auth-cache";
import { refreshAllCaches, prefetchDailyShifts, isAnyCacheStale } from "@/lib/offline/cache";

type AppRole = "platform_admin" | "company_admin" | "manager" | "employee" | "viewer";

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
  plan: "free" | "professional" | "enterprise";
  org_status?: string;
  deletion_requested_at?: string;
  deletion_requested_by?: string;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  tenant: Tenant | null;
  tenantId: string | null;
  roles: AppRole[];
  isLoading: boolean;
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

  useEffect(() => {
    // Set up auth state listener
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        setSession(session);
        setUser(session?.user ?? null);

        if (session?.user) {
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

          // Defer data fetching to avoid blocking auth state
          setTimeout(() => {
            fetchUserData(session.user.id);
          }, 0);
        } else {
          setProfile(null);
          setTenant(null);
          setRoles([]);
          setSentryUser(null);
          setIsLoading(false);
        }
      }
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
      // Fetch profile
      const { data: profileData } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", userId)
        .single();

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

  const signOut = async () => {
    await supabase.auth.signOut();
    setUser(null);
    setSession(null);
    setProfile(null);
    setTenant(null);
    setRoles([]);
    setSentryUser(null);
  };

  const hasRole = (role: AppRole): boolean => {
    return roles.includes(role);
  };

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
