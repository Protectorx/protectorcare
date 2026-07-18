import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { checkRateLimit } from "@/lib/rate-limit";
import { passwordSchema } from "@/lib/password-schema";
import { getSignupRedirectUrl } from "@/lib/auth-config";
import { planCodeSchema } from "@/lib/plan-schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loader2, Boxes, CheckCircle } from "lucide-react";

const TERMS_VERSION = "v1";
const PRIVACY_VERSION = "v1";

const signupSchema = z.object({
  fullName: z.string().min(2, "Full name is required"),
  companyName: z.string().min(2, "Company name is required"),
  email: z.string().email("Please enter a valid email"),
  password: passwordSchema,
});

type SignupFormData = z.infer<typeof signupSchema>;

export default function Signup() {
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [searchParams] = useSearchParams();
  const [selectedPlan, setSelectedPlan] = useState<string | null>(null);
  const [agreedToTerms, setAgreedToTerms] = useState(false);

  // Capture ?plan=<code> from URL or fall back to sessionStorage (set by /pricing).
  useEffect(() => {
    const fromUrl = searchParams.get("plan");
    const fromSession = typeof window !== "undefined"
      ? window.sessionStorage.getItem("protectorcare:selected_plan")
      : null;
    const candidate = fromUrl ?? fromSession;
    const parsed = planCodeSchema.safeParse(candidate);
    if (parsed.success) {
      setSelectedPlan(parsed.data);
      // Persist for the post-verify onboarding step (survives email round-trip).
      try { window.sessionStorage.setItem("protectorcare:selected_plan", parsed.data); } catch {}
    }
  }, [searchParams]);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SignupFormData>({
    resolver: zodResolver(signupSchema),
  });

  const onSubmit = async (data: SignupFormData) => {
    setIsLoading(true);
    setError(null);

    const allowed = await checkRateLimit("signup", data.email);
    if (!allowed) {
      setError("Too many signup attempts. Please wait a minute and try again.");
      setIsLoading(false);
      return;
    }

    try {
      // Only sign up the user — store company name + full name in metadata.
      // Tenant, profile link, roles, and modules are created AFTER email
      // verification inside the OnboardingWizard to prevent orphaned data.
      const { data: authData, error: authError } = await supabase.auth.signUp({
        email: data.email,
        password: data.password,
        options: {
          emailRedirectTo: getSignupRedirectUrl(),
          data: {
            full_name: data.fullName,
            company_name: data.companyName,
            terms_accepted_at: new Date().toISOString(),
            terms_version: TERMS_VERSION,
            privacy_version: PRIVACY_VERSION,
            ...(selectedPlan ? { selected_plan_code: selectedPlan } : {}),
          },
        },
      });

      if (authError) {
        // Surface the real reason (e.g. "User already registered", weak password)
        setError(authError.message);
        return;
      }

      // Supabase returns identities=[] when the email is already in use but
      // confirmation is pending — treat that as an error so users aren't told
      // to "check their email" when nothing was sent.
      if (authData?.user && Array.isArray(authData.user.identities) && authData.user.identities.length === 0) {
        setError("An account with this email already exists. Try signing in or resetting your password.");
        return;
      }

      setIsSuccess(true);
    } catch (err: any) {
      setError(err.message ?? "Signup failed. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  if (isSuccess) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-success/10 text-success">
              <CheckCircle className="h-6 w-6" />
            </div>
            <CardTitle className="text-2xl">Check your email</CardTitle>
            <CardDescription>
              We've sent you a confirmation link. Please check your email to verify your account.
            </CardDescription>
          </CardHeader>
          <CardFooter>
            <Button asChild className="w-full" variant="outline">
              <Link to="/login">Back to login</Link>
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
          <CardTitle className="text-2xl">Create your account</CardTitle>
          <CardDescription>Free during beta — sign up your organisation</CardDescription>
        </CardHeader>
        <form onSubmit={handleSubmit(onSubmit)}>
          <CardContent className="space-y-4">
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {selectedPlan && (
              <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
                Selected plan: <span className="font-semibold capitalize">{selectedPlan.replace("_", " ")}</span>
                {" · "}
                <Link to="/software/pricing" className="text-primary hover:underline">change</Link>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="fullName">Full name</Label>
              <Input id="fullName" placeholder="John Doe" {...register("fullName")} />
              {errors.fullName && <p className="text-sm text-destructive">{errors.fullName.message}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="companyName">Company name</Label>
              <Input id="companyName" placeholder="Acme Inc" {...register("companyName")} />
              {errors.companyName && <p className="text-sm text-destructive">{errors.companyName.message}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Work email</Label>
              <Input id="email" type="email" placeholder="you@company.com" {...register("email")} />
              {errors.email && <p className="text-sm text-destructive">{errors.email.message}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" placeholder="At least 8 characters" {...register("password")} />
              <p className="text-xs text-muted-foreground">
                Must be at least 8 characters, include 1 uppercase letter and 1 number.
              </p>
              {errors.password && <p className="text-sm text-destructive">{errors.password.message}</p>}
            </div>
            <div className="flex items-start gap-2 pt-2">
              <Checkbox
                id="agreeToTerms"
                checked={agreedToTerms}
                onCheckedChange={(checked) => setAgreedToTerms(checked === true)}
                className="mt-0.5"
              />
              <Label htmlFor="agreeToTerms" className="text-sm font-normal leading-snug cursor-pointer">
                I agree to the{" "}
                <Link to="/terms" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                  Terms of Service
                </Link>{" "}
                and{" "}
                <Link to="/privacy" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                  Privacy Policy
                </Link>
                .
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">
              By creating an account, you confirm you've read and agree to both documents.
            </p>
          </CardContent>
          <CardFooter className="flex flex-col gap-4">
            <Button type="submit" className="w-full" disabled={isLoading || !agreedToTerms}>
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Create account
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              Already have an account?{" "}
              <Link to="/login" className="text-primary hover:underline">Sign in</Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
