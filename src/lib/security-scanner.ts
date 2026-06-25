import { z } from "zod";

/**
 * Common validation schemas for security-critical inputs.
 */
export const emailSchema = z.string().trim().email().max(255);
export const phoneSchema = z.string().trim().min(8).max(20).regex(/^[+\d\s()-]+$/);
export const nameSchema = z.string().trim().min(1).max(200);
export const uuidSchema = z.string().uuid();
export const urlSchema = z.string().url().max(2048);

/**
 * Sanitize a string to prevent XSS.
 */
export function sanitizeInput(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

/**
 * Validate webhook HMAC signature.
 */
export async function verifyWebhookSignature(
  payload: string,
  signature: string,
  secret: string
): Promise<boolean> {
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
    const computed = Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return computed === signature;
  } catch {
    return false;
  }
}

/**
 * Check if a URL is safe (not internal/private IP).
 */
export function isSafeUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname;
    // Block private IPs, localhost, metadata endpoints
    const blocked = [
      /^localhost$/i,
      /^127\./,
      /^10\./,
      /^172\.(1[6-9]|2\d|3[01])\./,
      /^192\.168\./,
      /^169\.254\./,
      /^0\./,
      /metadata\.google/i,
    ];
    return !blocked.some((pattern) => pattern.test(hostname));
  } catch {
    return false;
  }
}

/**
 * Detect potential PII fields that need encryption/masking.
 */
export const PII_FIELD_PATTERNS = [
  "ndis_number",
  "medicare_number",
  "tax_file_number",
  "bank_account",
  "bsb",
  "date_of_birth",
  "medical_conditions",
  "medications",
];

export function containsPII(data: Record<string, unknown>): string[] {
  const found: string[] = [];
  for (const key of Object.keys(data)) {
    if (PII_FIELD_PATTERNS.some((p) => key.toLowerCase().includes(p))) {
      found.push(key);
    }
  }
  return found;
}
