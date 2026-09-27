import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * Private-bucket images (avatars, invoice logos) are stored as a bucket/path reference and turned
 * into a short-lived signed URL when rendered.
 *
 * Audit 2026-09: both uploads saved getPublicUrl() links, which answer 400 on the private
 * `avatars` and `files` buckets, so every avatar and every printed invoice logo was a broken image
 * after a "success" toast. Rows written before this fix are still understood: a legacy
 * `/object/public/<bucket>/<path>` or `/object/sign/<bucket>/<path>` URL is parsed back to its path
 * and re-signed; any other http(s) URL (an external logo) is used as-is.
 */
export const STORAGE_REF_PREFIX = "storage://";
const PRIVATE_BUCKETS = new Set(["avatars", "files"]);
const SIGNED_TTL_SECONDS = 60 * 60;

export function toStorageRef(bucket: string, path: string): string {
  return `${STORAGE_REF_PREFIX}${bucket}/${path.replace(/^\/+/, "")}`;
}

export type ParsedStorageValue =
  | { kind: "ref"; bucket: string; path: string }
  | { kind: "external"; url: string }
  | { kind: "empty" };

export function parseStorageValue(value: string | null | undefined): ParsedStorageValue {
  const v = (value ?? "").trim();
  if (!v) return { kind: "empty" };
  if (v.startsWith(STORAGE_REF_PREFIX)) {
    const rest = v.slice(STORAGE_REF_PREFIX.length);
    const slash = rest.indexOf("/");
    if (slash <= 0 || slash === rest.length - 1) return { kind: "empty" };
    return { kind: "ref", bucket: rest.slice(0, slash), path: rest.slice(slash + 1) };
  }
  // Legacy Supabase storage URLs for our private buckets → re-sign from the path.
  const m = /\/storage\/v1\/object\/(?:public|sign)\/([^/?#]+)\/([^?#]+)/.exec(v);
  if (m && PRIVATE_BUCKETS.has(m[1])) {
    return { kind: "ref", bucket: m[1], path: decodeURIComponent(m[2]) };
  }
  if (/^(https?:|data:|blob:|\/)/i.test(v)) return { kind: "external", url: v };
  return { kind: "empty" };
}

/** A URL the browser can load now, or null when there is nothing to show. Throws if signing fails. */
export async function resolveStorageUrl(value: string | null | undefined): Promise<string | null> {
  const parsed = parseStorageValue(value);
  if (parsed.kind === "empty") return null;
  if (parsed.kind === "external") return parsed.url;
  const { data, error } = await supabase.storage.from(parsed.bucket).createSignedUrl(parsed.path, SIGNED_TTL_SECONDS);
  if (error) throw error;
  return data?.signedUrl ?? null;
}

/** React hook: signed URL for a stored image reference (re-signed before it expires). */
export function useStorageUrl(value: string | null | undefined) {
  const parsed = parseStorageValue(value);
  return useQuery({
    queryKey: ["storage-url", value ?? null],
    queryFn: () => resolveStorageUrl(value),
    enabled: parsed.kind === "ref",
    staleTime: (SIGNED_TTL_SECONDS - 300) * 1000,
    refetchInterval: (SIGNED_TTL_SECONDS - 300) * 1000,
    // Avatars are decoration; a failure shows the initials fallback, not a global error toast.
    meta: { errorInline: true },
    initialData: parsed.kind === "external" ? parsed.url : undefined,
  });
}
