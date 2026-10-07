import { describe, expect, it } from "vitest";
import { brandHeaderHtml, docBrand } from "../../supabase/functions/print-document/branding";

describe("printed-document white-label (G14)", () => {
  const url = "https://x.supabase.co/storage/v1/object/sign/files/t/branding/logo.png?token=abc";
  it("prints the verified organisation's logo above its name", () => {
    const b = docBrand("Harbour Care", { show_logo: true, logo_url: url, verified: true });
    expect(b.logoUrl).toBe(url);
    const html = brandHeaderHtml(b);
    expect(html).toContain(`src="${url}"`);
    expect(html).toContain('<div class="company">Harbour Care</div>');
  });
  it("prints the name only until verified, when branding is unavailable, or for a non-https URL", () => {
    expect(docBrand("Harbour Care", { show_logo: false, logo_url: url }).logoUrl).toBeNull();
    expect(docBrand("Harbour Care", null).logoUrl).toBeNull();
    expect(docBrand("Harbour Care", { show_logo: true, logo_url: "http://evil.test/x.png" }).logoUrl).toBeNull();
    expect(docBrand("Harbour Care", { show_logo: true, logo_url: 'https://x.test/a.png" onerror="alert(1)' }).logoUrl).toBeNull();
    expect(brandHeaderHtml(docBrand("Harbour Care", null))).not.toContain("<img");
  });
  it("escapes the organisation name", () => {
    expect(brandHeaderHtml({ name: "<b>A&B</b>", logoUrl: null })).toContain("&lt;b&gt;A&amp;B&lt;/b&gt;");
  });
});
