import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { checkRateLimit } from "@/lib/rate-limit";
import { sanitizeInternalLink } from "@/lib/url-sanitizer";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useAuth } from "@/contexts/AuthContext";
import { SsoSignIn } from "@/components/auth/SsoSignIn";
import { Loader2, Boxes } from "lucide-react";
import { employeeHomeRoute, type CoordinationAccess } from "@/lib/coordination";
import { useCoordinationAccess } from "@/hooks/use-coordination";

/**
 * Home route for a role set. `coordination` (my_coordination_access) refines the employee case: a
 * coordinator who is not also a support worker lands on /coordination instead of the worker portal.
 */
export function landingRouteForRoles(roles: string[], coordination?: Pick<CoordinationAccess, "active_assignments" | "is_support_worker"> | null): string {
  const isAdminish =
    roles.includes("platform_admin") ||
    roles.includes("company_admin") ||
    roles.includes("manager");
  // Portal roles land on their own portal (checked before generic staff).
  if (!isAdminish) {
    if (roles.includes("family")) return "/family";
    if (roles.includes("client")) return "/client";
    // 'provider' before 'partner' (E2E #2): an approved care-provider subcontractor's owner works in its
    // PRTCAS-managed space (BR-1) — 'partner' is only the applicant-stage / PM-SC entity-portal role, and
    // a login approved before 20261019130000 can still hold both. PM / SC members never hold 'provider'.
    if (roles.includes("provider")) return "/provider-portal";
    if (roles.includes("partner")) return "/entity";
    if (roles.includes("auditor")) return "/auditor";
    if (roles.includes("employee")) return employeeHomeRoute(coordination);
  }
  return "/dashboard";
}

const loginSchema = z.object({
  email: z.string().email("Please enter a valid email"),
  password: z.string().min(1, "Password is required"),
});

type LoginFormData = z.infer<typeof loginSchema>;

export default function Login() {
  const navigate = useNavigate();
  const { user, isLoading: authLoading, roles, isReadOnly, loadError } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  // Only an employee-only account's home depends on coordination (see landingRouteForRoles).
  const employeeOnly = roles.includes("employee")
    && !roles.some((r) => r === "manager" || r === "company_admin" || r === "platform_admin");
  const { data: coordination, isLoading: coordinationLoading } = useCoordinationAccess();

  useEffect(() => {
    // Wait for roles. If the account failed to load, go to the app anyway: ProtectedRoute shows the
    // "couldn't load your account" screen with a retry instead of guessing a home from roles = [].
    if (!authLoading && user && loadError) {
      navigate("/dashboard", { replace: true });
      return;
    }
    if (!authLoading && user) {
      // Wait for the coordination lookup before choosing an employee's home. If it fails the
      // employee goes to the worker portal, which links to (or redirects to) Coordination itself.
      if (employeeOnly && coordinationLoading) return;
      const params = new URLSearchParams(window.location.search);
      // Validate the post-login redirect to prevent open redirects: only accept
      // internal paths beginning with a single "/" (rejects "//host" and full URLs).
      const next = sanitizeInternalLink(params.get("next"));
      // A live-audit session (read-only, minted by PRTCAS) goes straight to the auditor portal — the
      // 'auditor' role isn't stamped until the portal runs auditor_begin_session(), so roles-based
      // routing alone would land them on the ops dashboard.
      const home = isReadOnly ? "/auditor" : landingRouteForRoles(roles, coordination);
      navigate(next ?? home, { replace: true });
    }
  }, [user, authLoading, roles, isReadOnly, loadError, navigate, employeeOnly, coordinationLoading, coordination]);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
  });

  const onSubmit = async (data: LoginFormData) => {
    setIsLoading(true);
    setError(null);

    const allowed = await checkRateLimit("login", data.email);
    if (!allowed) {
      setError("Too many login attempts. Please wait a minute and try again.");
      setIsLoading(false);
      return;
    }

    const { error } = await supabase.auth.signInWithPassword({
      email: data.email,
      password: data.password,
    });

    if (error) {
      setError(error.message);
      setIsLoading(false);
    }
    // Post-login redirect handled by the useEffect above once roles load.
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <Link
            to="/"
            className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-opacity"
            aria-label="Back to home"
          >
            <Boxes className="h-6 w-6" />
          </Link>
          <CardTitle className="text-2xl">Welcome back</CardTitle>
          <CardDescription>Sign in to your ProtectorCare account</CardDescription>
          <Link to="/" className="mt-2 inline-block text-xs text-muted-foreground hover:text-primary hover:underline">
            ← Back to home
          </Link>
        </CardHeader>
        <form onSubmit={handleSubmit(onSubmit)}>
          <CardContent className="space-y-4">
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                placeholder="you@company.com"
                {...register("email")}
              />
              {errors.email && (
                <p className="text-sm text-destructive">{errors.email.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">Password</Label>
                <Link
                  to="/forgot-password"
                  className="text-sm text-primary hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
              <Input
                id="password"
                type="password"
                {...register("password")}
              />
              {errors.password && (
                <p className="text-sm text-destructive">{errors.password.message}</p>
              )}
            </div>
          </CardContent>
          <CardFooter className="flex flex-col gap-4">
            <Button type="submit" className="w-full" disabled={isLoading}>
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Sign in
            </Button>
            <SsoSignIn />
            <p className="text-center text-sm text-muted-foreground">
              Don't have an account?{" "}
              <Link to="/signup" className="text-primary hover:underline">
                Sign up
              </Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
