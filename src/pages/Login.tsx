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
import { GoogleOAuthButton } from "@/components/GoogleOAuthButton";
import { SSOLoginButton } from "@/components/SSOLoginButton";
import { useAuth } from "@/contexts/AuthContext";
import { Loader2, Boxes } from "lucide-react";

function landingRouteForRoles(roles: string[]): string {
  const isAdminish =
    roles.includes("platform_admin") ||
    roles.includes("company_admin") ||
    roles.includes("manager");
  // Portal roles land on their own portal (checked before generic staff).
  if (!isAdminish) {
    if (roles.includes("family")) return "/family";
    if (roles.includes("client")) return "/client";
    if (roles.includes("auditor")) return "/auditor";
    if (roles.includes("employee")) return "/worker";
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
  const { user, isLoading: authLoading, roles } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [ssoEnforced, setSsoEnforced] = useState(false);
  const [emailValue, setEmailValue] = useState("");

  useEffect(() => {
    if (!authLoading && user) {
      const params = new URLSearchParams(window.location.search);
      // Validate the post-login redirect to prevent open redirects: only accept
      // internal paths beginning with a single "/" (rejects "//host" and full URLs).
      const next = sanitizeInternalLink(params.get("next"));
      navigate(next ?? landingRouteForRoles(roles), { replace: true });
    }
  }, [user, authLoading, roles, navigate]);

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
                {...register("email", {
                  onChange: (e) => setEmailValue(e.target.value),
                })}
              />
              {errors.email && (
                <p className="text-sm text-destructive">{errors.email.message}</p>
              )}
            </div>
            {!ssoEnforced && (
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
            )}
          </CardContent>
          <CardFooter className="flex flex-col gap-4">
            {!ssoEnforced && (
              <Button type="submit" className="w-full" disabled={isLoading}>
                {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Sign in
              </Button>
            )}

            <SSOLoginButton email={emailValue} onEnforced={setSsoEnforced} />

            {!ssoEnforced && (
              <>
                <div className="relative w-full">
                  <div className="absolute inset-0 flex items-center"><span className="w-full border-t" /></div>
                  <div className="relative flex justify-center text-xs uppercase"><span className="bg-card px-2 text-muted-foreground">or</span></div>
                </div>
                <GoogleOAuthButton />
              </>
            )}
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
