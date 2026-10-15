// White-label — Desktop design → Tenant Admin. The provider's name and logo run the experience:
// app header, worker app, portals, invoices and statements. Branding shows to workers and clients
// only once the provider's registration is verified (the mobile invite and login read the same
// fields), so the verification tag here is the real state, not a label.
import { QueryError } from "@/components/QueryError";
import { useEffect, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tag } from "@/components/workspace/primitives";
import { Loading, SectionLabel } from "@/components/admin/design";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { rpcMessage } from "@/lib/admin-design";

type Branding = { name: string; logo_url: string | null; verified: boolean; registration_number: string | null };

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const LOGO_URL_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;

export default function WhiteLabel() {
  const { tenantId, hasRole } = useAuth();
  const qc = useQueryClient();
  const canEdit = hasRole("company_admin") || hasRole("platform_admin");
  const [name, setName] = useState("");
  const [logo, setLogo] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const { data: brand, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["tenant_branding", tenantId],
    queryFn: async () => {
      const { data, error } = await dbRpc<Branding>("get_tenant_branding");
      if (error) throw new Error(rpcMessage(error.message));
      return data;
    },
    enabled: !!tenantId,
  });
  useEffect(() => { if (brand) { setName(brand.name); setLogo(brand.logo_url); } }, [brand]);

  const save = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("set_tenant_branding", { _name: name, _logo_url: logo });
      if (error) throw new Error(rpcMessage(error.message));
    },
    onSuccess: () => {
      toast.success("Branding saved — audit-logged. The logo shows in the app header now; the new name appears on your next page load.");
      qc.invalidateQueries({ queryKey: ["tenant_branding"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const upload = async (file: File | undefined) => {
    if (!file || !tenantId) return;
    if (!file.type.startsWith("image/")) { toast.error("Choose an image file."); return; }
    if (file.size > MAX_LOGO_BYTES) { toast.error("Logos must be 2 MB or smaller."); return; }
    setUploading(true);
    try {
      const ext = (file.name.split(".").pop() || "png").toLowerCase().replace(/[^a-z0-9]/g, "");
      // A new object per upload: the files bucket has no UPDATE policy, so overwriting would fail.
      const path = `${tenantId}/branding/logo-${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from("files").upload(path, file, { contentType: file.type });
      if (error) throw error;
      // The files bucket is private, so a "public" URL would 400. The logo is shown before sign-in
      // (worker app login) and on printed invoices, so it gets a long-lived signed URL for this one
      // object — it grants nothing beyond the logo itself.
      const { data, error: signErr } = await supabase.storage.from("files").createSignedUrl(path, LOGO_URL_TTL_SECONDS);
      if (signErr || !data?.signedUrl) throw signErr ?? new Error("sign");
      setLogo(data.signedUrl);
      toast.success("Logo uploaded — save to apply it.");
    } catch {
      toast.error("Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const dirty = !!brand && (name.trim() !== brand.name || (logo ?? null) !== (brand.logo_url ?? null));
  const shown = name.trim() || brand?.name || "Your organisation";

  return (
    <div className="space-y-5">
      <Helmet><title>White-label — ProtectorCare</title></Helmet>
      <ModuleHeader title="White-label" description="The tenant provider’s brand runs the whole experience — app, portals, documents." />
      {error ? <QueryError what="your branding" error={error} onRetry={() => void refetch()} retrying={isFetching} /> : isLoading ? <Loading /> : (
        <div className="grid max-w-[900px] items-start gap-6 md:grid-cols-[360px_1fr]">
          <div>
            <SectionLabel>Provider logo</SectionLabel>
            <label className="flex h-[120px] w-[120px] cursor-pointer items-center justify-center overflow-hidden border-2 border-dashed border-border bg-muted text-center text-[11px] text-foreground/60">
              {logo ? <img src={logo} alt="Provider logo" className="h-full w-full object-contain" /> : uploading ? "Uploading…" : "Drop provider logo"}
              <input type="file" accept="image/*" className="sr-only" disabled={!canEdit || uploading} onChange={(e) => upload(e.target.files?.[0])} />
            </label>
            {logo && canEdit && <button type="button" className="mt-1 text-xs underline" onClick={() => setLogo(null)}>Remove logo</button>}
            <div className="mt-4">
              <Label htmlFor="wl-name">Provider name</Label>
              <Input id="wl-name" value={name} disabled={!canEdit} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="mb-1.5 mt-3.5 text-[11px] uppercase tracking-[0.12em] text-foreground/60">Verification</div>
            <Tag tone={brand?.verified ? "accent" : "outline"}>{brand?.verified ? "Verified with ProtectorCare" : "Verification pending"}</Tag>
            <p className="mt-2.5 text-xs leading-relaxed text-foreground/60">
              Once the provider completes onboarding and verification, this branding flows to every portal and the mobile app — login, headers,
              invoices, statements and reports.{!brand?.verified && " Until then workers and clients see ProtectorCare."}
            </p>
            {canEdit && (
              <Button className="mt-4" disabled={!dirty || save.isPending || uploading} onClick={() => save.mutate()}>Save branding</Button>
            )}
          </div>
          <div className="border-2 border-border bg-card p-[18px]">
            <div className="text-[10px] uppercase tracking-[0.1em] text-primary">Live preview</div>
            <div className="mt-2.5 flex items-center justify-between border-2 border-border px-4 py-3.5">
              <span className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.14em] text-primary">
                {logo && <img src={logo} alt="" className="h-6 w-6 object-contain" />}{shown}
              </span>
              <Tag>App header</Tag>
            </div>
            <div className="border-2 border-t-0 border-border px-4 py-3.5">
              <div className="text-[11px] uppercase tracking-[0.12em] text-foreground/60">Tax invoice</div>
              <div className="mt-1 text-base font-bold">{shown}</div>
              <div className="mt-0.5 text-xs text-foreground/60">Issued via ProtectorCare · white-label</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
