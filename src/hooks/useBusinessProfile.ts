import { supabase } from "@/integrations/supabase/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export interface BusinessProfile {
  id?: string;
  email: string;
  prefill_enabled?: boolean;
  business_name?: string | null;
  trading_name?: string | null;
  abn?: string | null;
  acn?: string | null;
  ndis_provider_no?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  suburb?: string | null;
  state?: string | null;
  postcode?: string | null;
  phone?: string | null;
  email_contact?: string | null;
  website?: string | null;
  contact_person?: string | null;
  contact_role?: string | null;
  logo_path?: string | null;
}

async function invoke<T>(body: any): Promise<T> {
  const { data, error } = await supabase.functions.invoke("compliance-business-profile", { body });
  if (error) throw new Error(error.message);
  if ((data as any)?.error) throw new Error(typeof (data as any).error === "string" ? (data as any).error : "Profile error");
  return data as T;
}

export function useBusinessProfile(email: string | undefined) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["compliance-business-profile", email?.toLowerCase()],
    queryFn: async () => {
      if (!email) return null;
      const r = await invoke<{ profile: BusinessProfile | null }>({ action: "get", email });
      return r.profile;
    },
    enabled: !!email,
  });

  const save = useMutation({
    mutationFn: async (profile: BusinessProfile) => {
      const r = await invoke<{ profile: BusinessProfile }>({ action: "upsert", ...profile });
      return r.profile;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance-business-profile"] }),
  });

  const uploadLogo = useMutation({
    mutationFn: async ({ file }: { file: File }) => {
      if (!email) throw new Error("Email required");
      const init = await invoke<{ path: string; token: string; signedUrl: string }>({
        action: "upload-logo",
        email,
        contentType: file.type,
        sizeBytes: file.size,
      });
      const up = await fetch(init.signedUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type },
        body: file,
      });
      if (!up.ok) throw new Error("Logo upload failed");
      await invoke({ action: "attach-logo", email, path: init.path });
      return init.path;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance-business-profile"] }),
  });

  return { profile: q.data, isLoading: q.isLoading, save, uploadLogo };
}
