// Magic-byte file-type detection + SHA-256, for the upload quarantine gate.
// Extension/content-type checks are trivially spoofable; this inspects the actual leading bytes so a
// file named `x.pdf` whose contents are something else is caught. Returns a canonical family; the
// caller cross-checks it against the declared extension.

export type DetectedType = "pdf" | "jpeg" | "png" | "webp" | "gif" | "zip" | "msoffice" | "unknown";

/** Canonical family expected for each declared upload extension. */
export const EXT_FAMILY: Record<string, DetectedType> = {
  pdf: "pdf",
  jpg: "jpeg", jpeg: "jpeg",
  png: "png",
  webp: "webp",
  gif: "gif",
  // DOCX is a ZIP container; legacy DOC is an OLE compound file (msoffice).
  docx: "zip", doc: "msoffice",
};

function starts(bytes: Uint8Array, sig: number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[offset + i] !== sig[i]) return false;
  return true;
}

/** Sniff the file family from its magic bytes. Returns "unknown" if nothing matches. */
export function detectFileType(bytes: Uint8Array): DetectedType {
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46])) return "pdf";                 // %PDF
  if (starts(bytes, [0xff, 0xd8, 0xff])) return "jpeg";                       // JPEG
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (starts(bytes, [0x47, 0x49, 0x46, 0x38])) return "gif";                  // GIF8
  // RIFF....WEBP — "RIFF" at 0, "WEBP" at 8
  if (starts(bytes, [0x52, 0x49, 0x46, 0x46]) && starts(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04]) || starts(bytes, [0x50, 0x4b, 0x05, 0x06])) return "zip"; // PK.. (docx/xlsx/zip)
  if (starts(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "msoffice";                // legacy OLE (.doc)
  return "unknown";
}

/**
 * True when the file's real bytes match the family implied by its declared extension.
 * `.docx` is a zip, so a zip signature is the correct match; any non-matching or unknown
 * signature fails and the upload is rejected before it is ever stored/served.
 */
export function extMatchesBytes(ext: string, bytes: Uint8Array): boolean {
  const want = EXT_FAMILY[ext.toLowerCase()];
  if (!want) return false;
  return detectFileType(bytes) === want;
}

/** Lowercase hex SHA-256 of the buffer (for dedup, takedown, known-malware tracing). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
