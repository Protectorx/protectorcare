import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { ShieldCheck, Copy, CheckCircle2, AlertTriangle, Heart } from "lucide-react";

export default function FamilyVerificationForm() {
  const [form, setForm] = useState({
    client_name: "",
    ndis_number: "",
    aged_care_number: "",
    date_of_birth: "",
    address: "",
    family_name: "",
    family_email: "",
    relationship: "",
  });
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ token: string; client_name: string; message: string } | null>(null);
  const [error, setError] = useState("");
  const [idType, setIdType] = useState<"ndis" | "aged_care">("ndis");

  const handleVerify = async () => {
    setLoading(true);
    setError("");
    setResult(null);

    try {
      const { data, error: fnError } = await supabase.functions.invoke("family-verify", {
        body: {
          client_name: form.client_name,
          ndis_number: idType === "ndis" ? form.ndis_number : undefined,
          aged_care_number: idType === "aged_care" ? form.aged_care_number : undefined,
          date_of_birth: form.date_of_birth,
          address: form.address || undefined,
          family_name: form.family_name,
          family_email: form.family_email,
          relationship: form.relationship || undefined,
        },
      });

      if (fnError) {
        setError(fnError.message || "Verification failed.");
        return;
      }

      if (data?.error) {
        setError(data.error);
        return;
      }

      if (data?.success) {
        setResult(data);
        toast.success("Verification successful!");
      }
    } catch (err: any) {
      setError("An error occurred. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const copyToken = () => {
    if (result?.token) {
      navigator.clipboard.writeText(result.token);
      toast.success("Portal token copied to clipboard");
    }
  };

  const isValid =
    form.client_name &&
    form.date_of_birth &&
    form.family_name &&
    form.family_email &&
    (idType === "ndis" ? form.ndis_number : form.aged_care_number);

  if (result) {
    return (
      <Card className="max-w-lg mx-auto border-primary/20 bg-primary/5">
        <CardContent className="py-8 text-center space-y-4">
          <CheckCircle2 className="h-12 w-12 text-primary mx-auto" />
          <h3 className="text-lg font-semibold">{result.message}</h3>
          <p className="text-sm text-muted-foreground">
            Client: <strong>{result.client_name}</strong>
          </p>
          <div className="bg-muted rounded-lg p-4 flex items-center justify-between gap-2">
            <code className="text-xs font-mono break-all">{result.token}</code>
            <Button variant="ghost" size="icon" onClick={copyToken}>
              <Copy className="h-4 w-4" />
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Save this token. Use it to access the Family Portal for read-only shift schedules, care notes, and incident summaries.
          </p>
          <Button variant="outline" onClick={() => { setResult(null); setForm({ client_name: "", ndis_number: "", aged_care_number: "", date_of_birth: "", address: "", family_name: "", family_email: "", relationship: "" }); }}>
            Verify Another Client
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="max-w-lg mx-auto">
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-primary" />
          <CardTitle className="text-lg">Family Portal — Self-Service Verification</CardTitle>
        </div>
        <CardDescription>
          Verify your identity to get read-only access to your family member's care information.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="border rounded-lg p-3 bg-muted/30 space-y-3">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Client Details</p>
          <div>
            <Label>Client's Full Name *</Label>
            <Input
              value={form.client_name}
              onChange={(e) => setForm((p) => ({ ...p, client_name: e.target.value }))}
              placeholder="As registered"
            />
          </div>

          <div>
            <Label htmlFor="family-verify-care-type">Which programme is your family member supported under? *</Label>
            <Select value={idType} onValueChange={(v: "ndis" | "aged_care") => setIdType(v)}>
              <SelectTrigger id="family-verify-care-type" aria-label="Programme"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ndis">NDIS</SelectItem>
                <SelectItem value="aged_care">Aged care (Support at Home)</SelectItem>
              </SelectContent>
            </Select>
            <p className="mt-1 text-xs text-muted-foreground">
              We match the details below against the record, so the ID must be the one on their plan or My Aged Care letter.
            </p>
          </div>

          {idType === "ndis" ? (
            <div>
              <Label htmlFor="family-verify-ndis">NDIS number *</Label>
              <Input
                id="family-verify-ndis"
                value={form.ndis_number}
                onChange={(e) => setForm((p) => ({ ...p, ndis_number: e.target.value }))}
                placeholder="9 digits starting with 43"
                inputMode="numeric"
                maxLength={9}
              />
            </div>
          ) : (
            <div>
              <Label htmlFor="family-verify-mac">My Aged Care ID *</Label>
              <Input
                id="family-verify-mac"
                value={form.aged_care_number}
                onChange={(e) => setForm((p) => ({ ...p, aged_care_number: e.target.value }))}
                placeholder="e.g. AC12345678 — on the My Aged Care letter or app"
              />
            </div>
          )}

          <div>
            <Label>Client's Date of Birth *</Label>
            <Input
              type="date"
              value={form.date_of_birth}
              onChange={(e) => setForm((p) => ({ ...p, date_of_birth: e.target.value }))}
            />
          </div>

          <div>
            <Label>Client's Address (optional — improves match)</Label>
            <Input
              value={form.address}
              onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))}
              placeholder="Street address"
            />
          </div>
        </div>

        <div className="border rounded-lg p-3 bg-muted/30 space-y-3">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1">
            <Heart className="h-3 w-3" /> Your Details
          </p>
          <div>
            <Label>Your Name *</Label>
            <Input
              value={form.family_name}
              onChange={(e) => setForm((p) => ({ ...p, family_name: e.target.value }))}
            />
          </div>
          <div>
            <Label>Your Email *</Label>
            <Input
              type="email"
              value={form.family_email}
              onChange={(e) => setForm((p) => ({ ...p, family_email: e.target.value }))}
            />
          </div>
          <div>
            <Label>Relationship to Client</Label>
            <Input
              value={form.relationship}
              onChange={(e) => setForm((p) => ({ ...p, relationship: e.target.value }))}
              placeholder="e.g. Parent, Sibling, Guardian"
            />
          </div>
        </div>

        <Button className="w-full" onClick={handleVerify} disabled={!isValid || loading}>
          {loading ? "Verifying…" : "Verify & Get Access"}
        </Button>

        <p className="text-xs text-center text-muted-foreground">
          Max 5 attempts per hour. Access is read-only and can be revoked by an administrator.
        </p>
      </CardContent>
    </Card>
  );
}
