import { useState, useMemo } from "react";
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Shield, FileText, ClipboardCheck, BookOpen, ListChecks, FileInput, ShoppingCart, CheckCircle2, Search, ArrowLeft, Download, Sparkles, Mail, Loader2, Building2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { BusinessDetailsForm } from "@/components/BusinessDetailsForm";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { Link, Navigate } from "react-router-dom";
import { useComplianceDocsAccess } from "@/hooks/useComplianceDocsAccess";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { useComplianceDocCheckout } from "@/hooks/useComplianceDocCheckout";
import { PaymentTestModeBanner } from "@/components/PaymentTestModeBanner";

const MODULE_OPTIONS = [
  { value: "all", label: "All" },
  { value: "core", label: "Core" },
  { value: "sda", label: "SDA" },
] as const;

const CATEGORY_CONFIG: Record<string, { label: string; icon: typeof FileText; color: string }> = {
  policy: { label: "Policy", icon: BookOpen, color: "bg-primary/10 text-primary" },
  procedure: { label: "Procedure", icon: ListChecks, color: "bg-accent/80 text-accent-foreground" },
  template: { label: "Template", icon: FileText, color: "bg-secondary text-secondary-foreground" },
  checklist: { label: "Checklist", icon: ClipboardCheck, color: "bg-muted text-muted-foreground" },
  form: { label: "Form", icon: FileInput, color: "bg-primary/5 text-primary" },
};

type CheckoutTarget =
  | { type: "bundle_both" }
  | { type: "bundle_core" }
  | { type: "bundle_sda" }
  | { type: "document"; docId: string; title: string };

const fmt = (n: number) => `A$${n.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function ComplianceDocs() {
  const { user, tenant, isLoading: authLoading } = useAuth();
  const { eligible, isLoading: accessLoading, isError: accessError, error: accessErr, refetch: retryAccess } = useComplianceDocsAccess();
  const [moduleFilter, setModuleFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<CheckoutTarget | null>(null);
  const [emailInput, setEmailInput] = useState(user?.email ?? "");
  const [wantPrefill, setWantPrefill] = useState(false);
  const [step, setStep] = useState<"intent" | "details">("intent");
  // Profile identity is the signed-in user's JWT (resolved server-side). Only
  // enabled when logged in; guests capture details post-purchase.
  const { profile: existingProfile } = useBusinessProfile({ enabled: !!user, emailHint: user?.email });
  const { checkoutBundle, checkoutDocument, loading: checkingOut } = useComplianceDocCheckout();

  const { data: documents = [], isLoading, error: documentsError, refetch: refetchDocuments } = useQuery({
    queryKey: ["compliance-documents"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("compliance_documents")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true })
        .order("title", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
    // A signed-out visitor is sent to sign-in below; asking first failed as anon and put the query-error toast
    // ("permission denied for table compliance_documents") over the login page (Q60).
    enabled: !!user,
  });

  const { data: entitlements = [], error: entitlementsError, refetch: refetchEntitlements } = useQuery({
    queryKey: ["compliance-entitlements", user?.email],
    queryFn: async () => {
      if (!user?.email) return [];
      const { data, error } = await supabase
        .from("compliance_doc_entitlements")
        .select("*")
        .ilike("email", user.email)
        .eq("status", "active");
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!user?.email,
  });

  const ownedDocIds = useMemo(() => {
    const set = new Set<string>();
    const hasBoth = entitlements.some(e => e.scope === "bundle_both");
    const hasCore = hasBoth || entitlements.some(e => e.scope === "bundle_core");
    const hasSda  = hasBoth || entitlements.some(e => e.scope === "bundle_sda");
    for (const d of documents as any[]) {
      if (hasBoth) set.add(d.id);
      else if (hasCore && (d.module === "core" || d.module === "both")) set.add(d.id);
      else if (hasSda && (d.module === "sda" || d.module === "both")) set.add(d.id);
    }
    for (const e of entitlements) if (e.scope === "document" && e.document_id) set.add(e.document_id);
    return set;
  }, [entitlements, documents]);

  const filtered = (documents as any[]).filter((doc) => {
    const matchesModule = moduleFilter === "all" || doc.module === moduleFilter || doc.module === "both";
    const matchesSearch = !search || doc.title.toLowerCase().includes(search.toLowerCase()) || doc.description?.toLowerCase().includes(search.toLowerCase());
    return matchesModule && matchesSearch;
  });

  const grouped = filtered.reduce((acc: Record<string, any[]>, doc) => {
    const cat = doc.category || "policy";
    (acc[cat] ||= []).push(doc); return acc;
  }, {});

  const handleDownload = async (doc: any) => {
    try {
      const { data, error } = await supabase.functions.invoke("compliance-doc-download", {
        body: { documentId: doc.id }, // identity resolved from the signed-in user's JWT
      });
      if (error || !data?.url) throw new Error(data?.error || error?.message || "Download failed");
      window.open(data.url, "_blank");
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const startCheckout = (target: CheckoutTarget) => {
    setPending(target);
    setEmailInput(user?.email ?? emailInput);
    setWantPrefill(false);
    setStep("intent");
  };

  const launchPaddle = async () => {
    if (!pending) return;
    try {
      if (pending.type === "document") {
        await checkoutDocument(pending.docId, emailInput, user?.id, tenant?.id, { prefill: wantPrefill, invoiceEmail: emailInput });
      } else {
        await checkoutBundle(pending.type, emailInput, user?.id, tenant?.id, { prefill: wantPrefill, invoiceEmail: emailInput });
      }
      setPending(null);
    } catch (e: any) {
      toast.error(e.message || "Checkout failed");
    }
  };

  const confirmCheckout = async () => {
    if (!pending) return;
    if (!emailInput || !/.+@.+\..+/.test(emailInput)) { toast.error("Valid email required"); return; }
    if (wantPrefill && step === "intent") {
      // Business-details capture requires a verified identity. Signed-in users
      // save via their JWT in the details step; guests have no verifiable
      // identity before payment, so they skip straight to checkout and complete
      // details afterwards on the email-verified success page.
      const profileComplete = existingProfile?.business_name && existingProfile?.abn && existingProfile?.address_line1;
      if (user && !profileComplete) {
        setStep("details");
        return;
      }
      await launchPaddle();
      return;
    }
    await launchPaddle();
  };

  const totalItems = filtered.length;

  // Access is locked to registered NDIS/aged-care provider tenant admins. RLS + the
  // stripe-checkout gate enforce this server-side; this is the matching UI gate.
  // Wait for the session to be restored first: on a reload user is null until AuthContext has
  // loaded, and redirecting then bounced a signed-in admin to /login (E2E bug #4).
  if (authLoading || (user && accessLoading)) {
    return <div className="min-h-screen grid place-items-center bg-background"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }
  if (!user) return <Navigate to="/login?next=/compliance-docs" replace />;
  if (accessError) {
    return (
      <div className="min-h-screen grid place-items-center bg-background px-6">
        <div role="alert" className="max-w-md text-center">
          <h1 className="text-xl font-semibold mb-2">We couldn't check your access to the compliance library</h1>
          <p className="text-sm text-muted-foreground mb-6">
            {(accessErr as { message?: string } | null)?.message || "The access check failed."} Nothing has been decided about your account — try again.
          </p>
          <Button onClick={() => void retryAccess()}>Try again</Button>
        </div>
      </div>
    );
  }
  if (!eligible) {
    return (
      <div className="min-h-screen grid place-items-center bg-background px-6">
        <div className="max-w-md text-center">
          <div className="mx-auto mb-4 h-12 w-12 rounded-full bg-muted grid place-items-center">
            <Shield className="h-6 w-6 text-muted-foreground" />
          </div>
          <h1 className="text-xl font-semibold mb-2">Compliance documents aren't available on your account</h1>
          <p className="text-sm text-muted-foreground mb-6">
            The NDIS &amp; aged-care compliance document library is available only to the admin of a
            registered provider organisation. If you believe this is a mistake, contact your platform administrator.
          </p>
          <Link to="/dashboard"><Button>Back to dashboard</Button></Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <Helmet>
        <title>Compliance Documents | ProtectorCare</title>
        <meta name="description" content="Purchase NDIS compliance documents — Core or SDA bundles, or individual policies, procedures, templates and checklists." />
      </Helmet>

      <PaymentTestModeBanner />

      <div className="min-h-screen bg-background">
        <header className="border-b bg-card">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4 flex items-center justify-between">
            <Link to="/" className="flex items-center gap-2 text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-4 w-4" />
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
                  <Shield className="h-4 w-4 text-primary-foreground" />
                </div>
                <span className="font-bold">ProtectorCare</span>
              </div>
            </Link>
            <div className="flex items-center gap-3">
              <Link to="/compliance-docs/success"><Button variant="ghost" size="sm">My Library</Button></Link>
              {user ? (
                <Link to="/dashboard"><Button variant="outline" size="sm">Dashboard</Button></Link>
              ) : (
                <Link to="/login"><Button size="sm">Sign In</Button></Link>
              )}
            </div>
          </div>
        </header>

        {/* Hero with bundles */}
        <section className="border-b bg-gradient-to-b from-card/80 to-background">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-12">
            <div className="text-center mb-10">
              <div className="inline-flex items-center gap-2 rounded-full bg-primary/10 px-4 py-1.5 text-sm font-medium text-primary mb-4">
                <ClipboardCheck className="h-4 w-4" /> NDIS Compliance Library
              </div>
              <h1 className="text-3xl sm:text-4xl font-bold mb-3">Audit-ready policies, procedures & templates</h1>
              <p className="text-muted-foreground max-w-2xl mx-auto text-base sm:text-lg">
                Buy a bundle to unlock everything in a category, or pick individual documents at {fmt(65.99)} each. No account required.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <BundleCard
                loading={isLoading}
                title="Core" tagline="Full NDIS Core compliance pack"
                price={4399.50} count={(documents as any[]).filter(d => d.module === "core" || d.module === "both").length}
                onBuy={() => startCheckout({ type: "bundle_core" })} owned={entitlements.some((e: any) => e.scope === "bundle_core" || e.scope === "bundle_both")}
              />
              <BundleCard
                loading={isLoading}
                featured title="Core + SDA" tagline="Everything — best value" price={8799}
                count={(documents as any[]).length}
                onBuy={() => startCheckout({ type: "bundle_both" })} owned={entitlements.some((e: any) => e.scope === "bundle_both")}
              />
              <BundleCard
                loading={isLoading}
                title="SDA" tagline="Specialist Disability Accommodation"
                price={4399.50} count={(documents as any[]).filter(d => d.module === "sda" || d.module === "both").length}
                onBuy={() => startCheckout({ type: "bundle_sda" })} owned={entitlements.some((e: any) => e.scope === "bundle_sda" || e.scope === "bundle_both")}
              />
            </div>
          </div>
        </section>

        {/* Filters & individual docs */}
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-8">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-xl font-bold">Browse individual documents</h2>
            <span className="text-sm text-muted-foreground"><strong className="text-foreground">{totalItems}</strong> available</span>
          </div>

          <div className="flex flex-col sm:flex-row gap-4 mb-8">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Search documents..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
            </div>
            <Tabs value={moduleFilter} onValueChange={setModuleFilter}>
              <TabsList>
                {MODULE_OPTIONS.map((opt) => <TabsTrigger key={opt.value} value={opt.value}>{opt.label}</TabsTrigger>)}
              </TabsList>
            </Tabs>
          </div>

          {isLoading && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <Card key={i} className="animate-pulse">
                  <CardHeader className="space-y-2">
                    <div className="h-4 w-3/4 rounded bg-muted" />
                    <div className="h-3 w-1/2 rounded bg-muted" />
                  </CardHeader>
                </Card>
              ))}
            </div>
          )}

          {entitlementsError && (
            <div role="alert" className="mb-6 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm">
              <p className="font-medium text-destructive">We couldn't check which documents you already own.</p>
              <p className="text-muted-foreground mt-1">Documents you've bought may show as not owned until this loads. Don't buy them again — try again first.</p>
              <Button variant="outline" size="sm" className="mt-2" onClick={() => void refetchEntitlements()}>Try again</Button>
            </div>
          )}

          {documentsError && (
            <div role="alert" className="text-center py-16">
              <FileText className="h-12 w-12 text-muted-foreground/40 mx-auto mb-4" />
              <h3 className="text-lg font-semibold mb-1">The document library couldn't be loaded</h3>
              <p className="text-sm text-muted-foreground mb-4">{(documentsError as { message?: string }).message || "The request failed."}</p>
              <Button variant="outline" onClick={() => void refetchDocuments()}>Try again</Button>
            </div>
          )}

          {!isLoading && !documentsError && filtered.length === 0 && (
            <div className="text-center py-16">
              <FileText className="h-12 w-12 text-muted-foreground/40 mx-auto mb-4" />
              <h3 className="text-lg font-semibold mb-1">No documents found</h3>
              <p className="text-sm text-muted-foreground">Try a different search term.</p>
            </div>
          )}

          {!isLoading && Object.entries(grouped).map(([category, docs]) => {
            const config = CATEGORY_CONFIG[category] || CATEGORY_CONFIG.policy;
            const Icon = config.icon;
            return (
              <div key={category} className="mb-10">
                <div className="flex items-center gap-2 mb-4">
                  <div className={`p-1.5 rounded ${config.color}`}><Icon className="h-4 w-4" /></div>
                  <h3 className="text-lg font-semibold">{config.label}s</h3>
                  <Badge variant="outline" className="ml-1">{(docs as any[]).length}</Badge>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {(docs as any[]).map((doc) => {
                    const owned = ownedDocIds.has(doc.id);
                    return (
                      <Card key={doc.id} className="flex flex-col">
                        <CardHeader className="pb-3">
                          <div className="flex items-start justify-between gap-2">
                            <CardTitle className="text-base leading-snug">{doc.title}</CardTitle>
                            <Badge variant={doc.module === "sda" ? "destructive" : doc.module === "both" ? "secondary" : "default"} className="shrink-0 text-xs">
                              {doc.module === "both" ? "Core + SDA" : doc.module.toUpperCase()}
                            </Badge>
                          </div>
                          <CardDescription className="text-xs line-clamp-2">{doc.description}</CardDescription>
                        </CardHeader>
                        {doc.preview_text ? (
                          <CardContent className="pt-0 pb-3 flex-1">
                            <p className="text-xs text-muted-foreground italic line-clamp-3 border-l-2 border-muted pl-3">{doc.preview_text}</p>
                          </CardContent>
                        ) : <div className="flex-1" />}
                        <CardFooter className="pt-0 flex items-center justify-between">
                          <span className="text-sm font-semibold">{fmt(65.99)}</span>
                          {owned ? (
                            <Button size="sm" variant="outline" onClick={() => handleDownload(doc)} className="gap-1.5">
                              <Download className="h-4 w-4" /> Download
                            </Button>
                          ) : (
                            <Button size="sm" onClick={() => startCheckout({ type: "document", docId: doc.id, title: doc.title })} className="gap-1.5">
                              <ShoppingCart className="h-4 w-4" /> Buy
                            </Button>
                          )}
                        </CardFooter>
                      </Card>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <footer className="border-t bg-card mt-12">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-8 text-center text-xs text-muted-foreground">
            © {new Date().getFullYear()} Protector &amp; Care Advocacy Services Pty Ltd (ProtectorCare). All rights reserved.
            <span className="mx-2">·</span>
            <Link to="/terms" className="hover:text-foreground">Terms</Link>
            <span className="mx-2">·</span>
            <Link to="/privacy" className="hover:text-foreground">Privacy</Link>
          </div>
        </footer>
      </div>

      {/* Checkout email + prefill capture */}
      <Dialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{step === "details" ? "Your business details" : "Continue to checkout"}</DialogTitle>
            <DialogDescription>
              {pending?.type === "document" ? `Purchase "${pending.title}" for ${fmt(65.99)}` :
               pending?.type === "bundle_both" ? `Core + SDA Bundle — ${fmt(8799)}` :
               pending?.type === "bundle_core" ? `Core Bundle — ${fmt(4399.50)}` :
               pending?.type === "bundle_sda" ? `SDA Bundle — ${fmt(4399.50)}` : null}
            </DialogDescription>
          </DialogHeader>

          {step === "intent" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="checkout-email" className="flex items-center gap-1.5"><Mail className="h-3.5 w-3.5" /> Email for invoice & download links</Label>
                <Input id="checkout-email" type="email" value={emailInput} onChange={(e) => setEmailInput(e.target.value)} placeholder="you@example.com" />
                <p className="text-xs text-muted-foreground">We'll email your invoice and download links to this address. No account required.</p>
              </div>

              <div className="rounded-lg border p-3 bg-muted/30">
                <label htmlFor="prefill" className="flex items-start gap-3 cursor-pointer">
                  <Checkbox id="prefill" checked={wantPrefill} onCheckedChange={(v) => setWantPrefill(!!v)} className="mt-0.5" />
                  <div className="flex-1">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <Building2 className="h-4 w-4 text-primary" />
                      Pre-fill these documents with my business details & logo
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Ready-to-use documents personalised with your business name, ABN, address, contact details and logo on every page. Otherwise you'll receive blank templates to fill in yourself.
                    </p>
                  </div>
                </label>
              </div>
            </div>
          )}

          {step === "details" && (
            <div>
              <p className="text-sm text-muted-foreground mb-3">
                Enter your business details below — they'll be saved and used to personalise every document you download.
              </p>
              <BusinessDetailsForm email={emailInput} submitLabel="Save & continue to payment" onSaved={() => launchPaddle()} />
            </div>
          )}

          {step === "intent" && (
            <DialogFooter>
              <Button variant="outline" onClick={() => setPending(null)}>Cancel</Button>
              <Button onClick={confirmCheckout} disabled={checkingOut}>
                {checkingOut ? <Loader2 className="h-4 w-4 animate-spin" /> : wantPrefill ? "Next: business details" : "Continue to payment"}
              </Button>
            </DialogFooter>
          )}
          {step === "details" && (
            <DialogFooter>
              <Button variant="ghost" onClick={() => setStep("intent")}>Back</Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function BundleCard({ title, tagline, price, count, onBuy, owned, featured, loading }: {
  title: string; tagline: string; price: number; count: number; onBuy: () => void; owned?: boolean; featured?: boolean; loading?: boolean;
}) {
  const disabled = !!loading || count === 0;
  return (
    <Card className={featured ? "border-primary shadow-lg relative overflow-hidden" : ""}>
      {featured && (
        <div className="absolute top-0 right-0 bg-primary text-primary-foreground text-[10px] font-bold tracking-wider px-3 py-1 rounded-bl-lg">
          BEST VALUE
        </div>
      )}
      <CardHeader>
        <div className="flex items-center gap-2">
          <Sparkles className={`h-4 w-4 ${featured ? "text-primary" : "text-muted-foreground"}`} />
          <CardTitle>{title}</CardTitle>
        </div>
        <CardDescription>{tagline}</CardDescription>
      </CardHeader>
      <CardContent>
        <p className="text-3xl font-bold">{fmt(price)}</p>
        <p className="text-xs text-muted-foreground mt-1">
          {loading ? "Loading bundle…" : `Includes ${count} document${count === 1 ? "" : "s"} · one-time payment`}
        </p>
      </CardContent>
      <CardFooter>
        {owned ? (
          <Button variant="outline" className="w-full gap-1.5" disabled>
            <CheckCircle2 className="h-4 w-4" /> Owned
          </Button>
        ) : (
          <Button onClick={onBuy} disabled={disabled} className="w-full gap-1.5" variant={featured ? "default" : "outline"}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShoppingCart className="h-4 w-4" />}
            {loading ? "Loading…" : `Buy ${title}`}
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
