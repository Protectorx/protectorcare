import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { passwordSchema, PASSWORD_PLACEHOLDER, PASSWORD_RULE } from "@/lib/password-schema";
import { consumeResetLinkAtBoot, forgetResetSession, isRecoverySession, rememberResetSession, resetLinkAtBoot, resetLinkError, resetSessionRemembered } from "@/lib/reset-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loader2, Boxes, CheckCircle } from "lucide-react";

const resetPasswordSchema = z.object({
  password: passwordSchema,
  confirmPassword: z.string(),
}).refine((data) => data.password === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});

type ResetPasswordFormData = z.infer<typeof resetPasswordSchema>;

export default function ResetPassword() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  // checking until the link is known: a reset link (or the recovery session it opened) makes the form; an expired or
  // used link, or an ordinary signed-in session, does not.
  const [linkState, setLinkState] = useState<"checking" | "valid" | "invalid">("checking");

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ResetPasswordFormData>({
    resolver: zodResolver(resetPasswordSchema),
  });

  useEffect(() => {
    // An error from the auth server (otp_expired, access_denied) wins, even when the browser is signed in: a spent
    // link must not open the form on the strength of some other session.
    if (resetLinkError(window.location.hash, window.location.search)) {
      forgetResetSession();
      setLinkState("invalid");
      return;
    }
    let live = true;
    (async () => {
      try {
        const boot = resetLinkAtBoot();
        if (boot.hadCode && boot.path === "/reset-password") {
          // The page loaded from a reset link's one-time code, which the auth client exchanges while the app loads.
          // initialize() waits for that. The client removes the code from the address only after a successful
          // exchange: a spent code, a hand-made one, or a reload after a failed exchange leaves it there (and no
          // exchange may even be tried, which initialize() does not report as an error).
          const { error } = await supabase.auth.initialize();
          const exchanged = !new URLSearchParams(window.location.search).has("code");
          const { data: { session } } = await supabase.auth.getSession();
          const ok = !error && exchanged && !!session;
          if (!live) return; // a remount decides instead (React's strict mode runs effects twice)
          consumeResetLinkAtBoot();
          if (ok) rememberResetSession(session.access_token);
          setLinkState(ok ? "valid" : "invalid");
          return;
        }
        // No code in this page load: only the reset link's own session opens the form, by its "recovery" mark or
        // because this tab remembered that session (a reload after the exchange). An ordinary session does not.
        const { data: { session } } = await supabase.auth.getSession();
        const ok = !!session && (isRecoverySession(session.access_token) || resetSessionRemembered(session.access_token));
        if (live) setLinkState(ok ? "valid" : "invalid");
      } catch {
        if (live) setLinkState("invalid");
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const onSubmit = async (data: ResetPasswordFormData) => {
    setIsLoading(true);
    setError(null);

    const { error } = await supabase.auth.updateUser({
      password: data.password,
    });

    if (error) {
      setError(error.message);
    } else {
      // End the reset link's session here, so "Sign in with new password" is what happens next.
      forgetResetSession();
      await supabase.auth.signOut({ scope: "local" });
      setIsSuccess(true);
    }
    setIsLoading(false);
  };

  if (linkState === "checking") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4" role="status" aria-live="polite">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
        <span className="sr-only">Checking your reset link</span>
      </div>
    );
  }

  if (linkState === "invalid") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <CardTitle className="text-2xl">Invalid or expired link</CardTitle>
            <CardDescription>
              This password reset link is invalid or has expired. Please request a new one.
            </CardDescription>
          </CardHeader>
          <CardFooter>
            <Button asChild className="w-full">
              <Link to="/forgot-password">Request new link</Link>
            </Button>
          </CardFooter>
        </Card>
      </div>
    );
  }

  if (isSuccess) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-success/10 text-success">
              <CheckCircle className="h-6 w-6" />
            </div>
            <CardTitle className="text-2xl">Password updated</CardTitle>
            <CardDescription>
              Your password has been reset successfully.
            </CardDescription>
          </CardHeader>
          <CardFooter>
            <Button asChild className="w-full">
              <Link to="/login">Sign in with new password</Link>
            </Button>
          </CardFooter>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Boxes className="h-6 w-6" />
          </div>
          <CardTitle className="text-2xl">Set new password</CardTitle>
          <CardDescription>
            Choose a strong password for your account
          </CardDescription>
        </CardHeader>
        <form onSubmit={handleSubmit(onSubmit)}>
          <CardContent className="space-y-4">
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="password">New password</Label>
              <Input
                id="password"
                type="password"
                placeholder={PASSWORD_PLACEHOLDER}
                aria-describedby="password-rule"
                {...register("password")}
              />
              <p id="password-rule" className="text-xs text-muted-foreground">{PASSWORD_RULE}</p>
              {errors.password && (
                <p className="text-sm text-destructive">{errors.password.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirmPassword">Confirm password</Label>
              <Input
                id="confirmPassword"
                type="password"
                {...register("confirmPassword")}
              />
              {errors.confirmPassword && (
                <p className="text-sm text-destructive">{errors.confirmPassword.message}</p>
              )}
            </div>
          </CardContent>
          <CardFooter>
            <Button type="submit" className="w-full" disabled={isLoading}>
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Update password
            </Button>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
