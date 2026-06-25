/**
 * Sanitize navigation links to prevent open redirect attacks.
 * Only allows relative paths starting with '/'.
 */
export function sanitizeInternalLink(link: string | null | undefined): string | null {
  if (!link) return null;
  // Only allow relative paths
  if (link.startsWith("/") && !link.startsWith("//")) {
    // Strip any protocol-like patterns
    return link.replace(/[^\w\-/?=&#.@]/g, "");
  }
  // Block absolute URLs, javascript:, data:, etc.
  return null;
}
