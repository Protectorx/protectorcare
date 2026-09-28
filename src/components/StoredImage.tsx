import { useState, type ReactNode } from "react";
import { useStorageUrl } from "@/lib/storage-refs";

/**
 * An <img> for a stored image reference (private bucket path or legacy URL): signs it on render
 * and shows `fallback` while signing, when there is nothing stored, or when the image fails.
 */
export function StoredImage({ value, className, alt = "", fallback = null }: {
  value: string | null | undefined;
  className?: string;
  alt?: string;
  fallback?: ReactNode;
}) {
  const { data: url } = useStorageUrl(value);
  const [broken, setBroken] = useState<string | null>(null);
  if (!url || broken === url) return <>{fallback}</>;
  return <img src={url} alt={alt} className={className} onError={() => setBroken(url)} />;
}
