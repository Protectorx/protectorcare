import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { useBusinessProfile, type BusinessProfile } from "@/hooks/useBusinessProfile";

const schema = z.object({
  business_name: z.string().trim().min(1, "Required").max(200),
  trading_name: z.string().trim().max(200).optional().or(z.literal("")),
  abn: z.string().trim().min(1, "Required").max(20),
  ndis_provider_no: z.string().trim().max(40).optional().or(z.literal("")),
  address_line1: z.string().trim().min(1, "Required").max(200),
  address_line2: z.string().trim().max(200).optional().or(z.literal("")),
  suburb: z.string().trim().min(1, "Required").max(100),
  state: z.string().trim().min(1, "Required").max(20),
  postcode: z.string().trim().min(1, "Required").max(10),
  phone: z.string().trim().min(1, "Required").max(30),
  email_contact: z.string().trim().email("Invalid email").max(255),
  website: z.string().trim().max(255).optional().or(z.literal("")),
  contact_person: z.string().trim().min(1, "Required").max(150),
  contact_role: z.string().trim().max(150).optional().or(z.literal("")),
});

interface Props {
  /** Verified email (for prefilling the contact field / display only). */
  email: string;
  /** Guest flow: compliance session token. Omit when the user is signed in (JWT). */
  token?: string;
  onSaved?: (profile: BusinessProfile) => void;
  submitLabel?: string;
}

export function BusinessDetailsForm({ email, token, onSaved, submitLabel = "Save details" }: Props) {
  const { profile, isLoading, save, uploadLogo } = useBusinessProfile({
    token,
    emailHint: email,
    enabled: !!token || !!email,
  });
  const [form, setForm] = useState<Record<string, string>>({});
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (profile) {
      setForm({
        business_name: profile.business_name ?? "",
        trading_name: profile.trading_name ?? "",
        abn: profile.abn ?? "",
        ndis_provider_no: profile.ndis_provider_no ?? "",
        address_line1: profile.address_line1 ?? "",
        address_line2: profile.address_line2 ?? "",
        suburb: profile.suburb ?? "",
        state: profile.state ?? "",
        postcode: profile.postcode ?? "",
        phone: profile.phone ?? "",
        email_contact: profile.email_contact ?? email,
        website: profile.website ?? "",
        contact_person: profile.contact_person ?? "",
        contact_role: profile.contact_role ?? "",
      });
    } else if (email) {
      setForm((f) => ({ email_contact: email, ...f }));
    }
  }, [profile, email]);

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const handleSave = async () => {
    const parsed = schema.safeParse(form);
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "Please complete required fields");
      return;
    }
    try {
      // email/identity is resolved server-side from token or JWT — not sent here.
      const saved = await save.mutateAsync({ prefill_enabled: true, ...(parsed.data as any) });
      toast.success("Business details saved");
      onSaved?.(saved);
    } catch (e: any) {
      toast.error(e.message || "Save failed");
    }
  };

  const handleLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast.error("Logo must be under 2MB"); return; }
    setUploading(true);
    try {
      await uploadLogo.mutateAsync({ file });
      toast.success("Logo uploaded");
    } catch (err: any) {
      toast.error(err.message || "Logo upload failed");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  if (isLoading) {
    return <div className="py-8 text-center text-sm text-muted-foreground"><Loader2 className="inline h-4 w-4 animate-spin mr-2" />Loading details…</div>;
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Legal business name *" id="business_name" value={form.business_name} onChange={set("business_name")} />
        <Field label="Trading name" id="trading_name" value={form.trading_name} onChange={set("trading_name")} />
        <Field label="ABN *" id="abn" value={form.abn} onChange={set("abn")} placeholder="11 digits" />
        <Field label="NDIS Provider #" id="ndis_provider_no" value={form.ndis_provider_no} onChange={set("ndis_provider_no")} />
        <Field label="Address line 1 *" id="address_line1" value={form.address_line1} onChange={set("address_line1")} className="sm:col-span-2" />
        <Field label="Address line 2" id="address_line2" value={form.address_line2} onChange={set("address_line2")} className="sm:col-span-2" />
        <Field label="Suburb *" id="suburb" value={form.suburb} onChange={set("suburb")} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="State *" id="state" value={form.state} onChange={set("state")} />
          <Field label="Postcode *" id="postcode" value={form.postcode} onChange={set("postcode")} />
        </div>
        <Field label="Phone *" id="phone" value={form.phone} onChange={set("phone")} />
        <Field label="Contact email *" id="email_contact" value={form.email_contact} onChange={set("email_contact")} type="email" />
        <Field label="Website" id="website" value={form.website} onChange={set("website")} placeholder="https://" className="sm:col-span-2" />
        <Field label="Primary contact *" id="contact_person" value={form.contact_person} onChange={set("contact_person")} />
        <Field label="Contact role" id="contact_role" value={form.contact_role} onChange={set("contact_role")} />
      </div>

      <div className="rounded-lg border bg-muted/30 p-3">
        <Label className="text-sm font-medium">Logo (optional, PNG/JPG, &lt;2MB)</Label>
        <div className="mt-2 flex items-center gap-3">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg" onChange={handleLogo} className="hidden" id="logo-upload" />
          <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={uploading} className="gap-1.5">
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {profile?.logo_path ? "Replace logo" : "Upload logo"}
          </Button>
          {profile?.logo_path && <span className="text-xs text-muted-foreground truncate">Current: {profile.logo_path.split("/").pop()}</span>}
        </div>
      </div>

      <Button onClick={handleSave} disabled={save.isPending} className="w-full">
        {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : submitLabel}
      </Button>
    </div>
  );
}

function Field({ label, id, value, onChange, type = "text", placeholder, className }: {
  label: string; id: string; value?: string; onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  type?: string; placeholder?: string; className?: string;
}) {
  return (
    <div className={className}>
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Input id={id} type={type} value={value ?? ""} onChange={onChange} placeholder={placeholder} className="mt-1" />
    </div>
  );
}
