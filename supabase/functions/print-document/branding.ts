// White-label header for printed documents (G14). Pure — no Deno or Supabase imports — so it is
// unit-tested from vitest (src/test/print-branding.test.ts).
//
// The logo comes from get_document_branding(): it is only offered when the organisation is verified
// (show_logo), and only an https URL is ever put in the page.

export type DocBrand = { name: string; logoUrl: string | null };

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Reduce a get_document_branding() payload to what a document may print. */
export function docBrand(tenantName: string, branding: unknown): DocBrand {
  const b = (branding && typeof branding === "object" ? branding : {}) as Record<string, unknown>;
  const url = typeof b.logo_url === "string" ? b.logo_url.trim() : "";
  const show = b.show_logo === true && /^https:\/\/[^\s"'<>]+$/.test(url);
  return { name: tenantName, logoUrl: show ? url : null };
}

/** The company block at the top-left of a printed document. */
export function brandHeaderHtml(brand: DocBrand): string {
  const logo = brand.logoUrl
    ? `<img class="brand-logo" src="${esc(brand.logoUrl)}" alt="${esc(brand.name)} logo" style="max-height:44px;max-width:160px;object-fit:contain;display:block;margin-bottom:6px">`
    : "";
  return `${logo}<div class="company">${esc(brand.name)}</div>`;
}
