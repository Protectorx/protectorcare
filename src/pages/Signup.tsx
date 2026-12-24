import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useForm, type Resolver } from "react-hook-form";
import { pendingInvitation } from "@/lib/staff-invitations";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { passwordSchema, PASSWORD_PLACEHOLDER, PASSWORD_RULE } from "@/lib/password-schema";
import { getSignupRedirectUrl } from "@/lib/auth-config";
import { planCodeSchema } from "@/lib/plan-schemas";
import { readSignupPrefill } from "@/lib/subcontractor-eligibility";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loader2, Boxes, CheckCircle } from "lucide-react";
import { TurnstileWidget, type TurnstileHandle } from "@/components/security/TurnstileWidget";
import { captchaSatisfied } from "@/lib/turnstile";
import { TERMS_VERSION } from "@/lib/terms";

const PRIVACY_VERSION = "v1";

const signupSchema = z.object({
  fullName: z.string().min(2, "Full name is required"),
  companyName: z.string().min(2, "Company name is required"),
  email: z.string().email("Please enter a valid email"),
  password: passwordSchema,
});

type SignupFormData = z.infer<typeof signupSchema>;
// Signing up to accept a staff invitation (Q05): no company name is asked for (the invitee joins the organisation
// that invited them); the sign-up still needs one, so their own name is sent. If they end up in the new-workspace
// wizard after all, it is pre-filled with their name, not the inviting organisation's.
const invitedSignupSchema = signupSchema.extend({ companyName: z.string().optional().default("") });

export default function Signup() {
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [searchParams] = useSearchParams();
  const invited = searchParams.get("invited") === "1" && !!pendingInvitation();
  const [selectedPlan, setSelectedPlan] = useState<string | null>(null);
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const captcha = useRef<TurnstileHandle>(null);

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
    resolver: zodResolver(invited ? invitedSignupSchema : signupSchema) as Resolver<SignupFormData>,
    // A registered provider routed from /join (BR-1) keeps the details they already typed.
    defaultValues: (() => {
      const p = readSignupPrefill();
      return p ? { companyName: p.trading_name || p.legal_name, email: p.contact_email } : undefined;
    })(),
  });

  const onSubmit = async (data: SignupFormData) => {
    if (!captchaSatisfied(captchaToken)) { setError("Please complete the verification check."); return; }
    setIsLoading(true);
    setError(null);

    try {
      // Only sign up the user — store company name + full name in metadata.
      // Tenant, profile link, roles, and modules are created AFTER email
      // verification inside the OnboardingWizard to prevent orphaned data.
      // public-signup verifies the Turnstile token server-side and rate-limits per IP before it
      // calls Supabase Auth's signUp (same confirmation email as before).
      const { data: res, error: fnError } = await supabase.functions.invoke("public-signup", {
        body: {
          email: data.email,
          password: data.password,
          full_name: data.fullName,
          company_name: invited ? data.fullName : data.companyName,
          terms_accepted: true,
          terms_version: TERMS_VERSION,
          privacy_version: PRIVACY_VERSION,
          redirect_to: getSignupRedirectUrl(),
          turnstile_token: captchaToken ?? undefined,
          ...(selectedPlan ? { selected_plan_code: selectedPlan } : {}),
        },
      });

      if (fnError || !(res as { ok?: boolean } | null)?.ok) {
        // Surface the real reason (e.g. "User already registered", weak password, failed check).
        let message = "";
        try {
          const ctx = (fnError as { context?: Response } | null)?.context;
          const body = ctx ? await ctx.clone().json() : res;
          message = String((body as { message?: string } | null)?.message ?? "");
        } catch { /* no body */ }
        setError(message || fnError?.message || "Signup failed. Please try again.");
        return;
      }

      // Supabase returns identities=[] when the email is already in use but
      // confirmation is pending — treat that as an error so users aren't told
      // to "check their email" when nothing was sent.
      if ((res as { already_registered?: boolean }).already_registered) {
        setError("An account with this email already exists. Try signing in or resetting your password.");
        return;
      }

      setIsSuccess(true);
    } catch (err: unknown) {
      setError((err as Error)?.message ?? "Signup failed. Please try again.");
    } finally {
      // Turnstile tokens are single-use.
      captcha.current?.reset();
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
          <CardDescription>Start your 30-day free trial — no card needed to begin</CardDescription>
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
            {invited ? (
              <p className="text-xs text-muted-foreground" data-testid="signup-invited">
                You are signing up to accept an invitation. After you confirm your email, sign in in this browser and you
                go back to your invitation. If you open the confirmation link somewhere else, open your invitation link
                again there.
              </p>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="companyName">Company name</Label>
                <Input id="companyName" placeholder="Acme Inc" {...register("companyName")} />
                {errors.companyName && <p className="text-sm text-destructive">{errors.companyName.message}</p>}
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="email">Work email</Label>
              <Input id="email" type="email" placeholder="you@company.com" {...register("email")} />
              {errors.email && <p className="text-sm text-destructive">{errors.email.message}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" placeholder={PASSWORD_PLACEHOLDER} aria-describedby="password-rule" {...register("password")} />
              <p id="password-rule" className="text-xs text-muted-foreground">{PASSWORD_RULE}</p>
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
            <TurnstileWidget ref={captcha} action="signup" onToken={setCaptchaToken} />
          </CardContent>
          <CardFooter className="flex flex-col gap-4">
            <Button type="submit" className="w-full" disabled={isLoading || !agreedToTerms || !captchaSatisfied(captchaToken)}>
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
