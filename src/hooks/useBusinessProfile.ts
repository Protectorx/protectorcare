import { supabase } from "@/integrations/supabase/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export interface BusinessProfile {
  id?: string;
  email?: string; // server-derived from identity; not sent by the client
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

// The compliance-business-profile function resolves identity server-side from a
// compliance session token (guest) OR the signed-in user's JWT (sent
// automatically by supabase-js). A raw email is NEVER used as identity.
async function invoke<T>(body: any, token?: string): Promise<T> {
  const { data, error } = await supabase.functions.invoke("compliance-business-profile", {
    body: token ? { ...body, token } : body,
  });
  if (error) throw new Error(error.message);
  if ((data as any)?.error) throw new Error(typeof (data as any).error === "string" ? (data as any).error : "Profile error");
  return data as T;
}

interface Opts {
  /** Guest flow: token from compliance-verify-email. Omit for the signed-in (JWT) flow. */
  token?: string;
  /** Gate the read. Defaults to: enabled when a token exists. */
  enabled?: boolean;
  /** Display/cache-key hint only — never sent as identity. */
  emailHint?: string;
}

export function useBusinessProfile(opts?: Opts) {
  const token = opts?.token;
  const enabled = opts?.enabled ?? !!token;
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ["compliance-business-profile", token ?? opts?.emailHint ?? "jwt"],
    queryFn: async () => {
      const r = await invoke<{ profile: BusinessProfile | null }>({ action: "get" }, token);
      return r.profile;
    },
    enabled,
  });

  const save = useMutation({
    mutationFn: async (profile: Partial<BusinessProfile>) => {
      // email is server-derived from identity; strip it if a caller passes it.
      const { email: _drop, ...fields } = profile;
      const r = await invoke<{ profile: BusinessProfile }>({ action: "upsert", ...fields }, token);
      return r.profile;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance-business-profile"] }),
  });

  const uploadLogo = useMutation({
    mutationFn: async ({ file }: { file: File }) => {
      const init = await invoke<{ path: string; token: string; signedUrl: string }>({
        action: "upload-logo",
        contentType: file.type,
        sizeBytes: file.size,
      }, token);
      const up = await fetch(init.signedUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type },
        body: file,
      });
      if (!up.ok) throw new Error("Logo upload failed");
      await invoke({ action: "attach-logo", path: init.path }, token);
      return init.path;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance-business-profile"] }),
  });

  return { profile: q.data, isLoading: q.isLoading, save, uploadLogo };
}
