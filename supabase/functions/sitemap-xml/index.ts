// Public sitemap generator for the NDIS Knowledge Hub. Emits a single urlset of core public pages
// plus every published public knowledge article, using each article's own sitemap_metadata
// (canonical_url, priority, changefreq). No auth (verify_jwt=false in config.toml); GET only.
// Wire the domain's /sitemap.xml to this function at go-live (e.g. a Vercel rewrite).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const SITE = "https://prtcas.com.au";

// Every path below is a live route in src/App.tsx — never list a URL that 404s (search engines
// treat dead sitemap entries as a quality signal). NDIS-provider standard coverage: services,
// referral/intake conversion pages, participant action pages, complaints/feedback/incident
// pathways (NDIS Practice Standards expect these to be publicly discoverable), and legal pages.
const CORE_PAGES: Array<{ path: string; priority: string; changefreq: string }> = [
  { path: "/", priority: "1.0", changefreq: "weekly" },
  { path: "/knowledge", priority: "0.9", changefreq: "weekly" },
  { path: "/pricing", priority: "0.8", changefreq: "monthly" },
  // Referral + intake (primary conversion pages)
  { path: "/refer", priority: "0.9", changefreq: "monthly" },
  { path: "/refer/intakes", priority: "0.8", changefreq: "monthly" },
  // Services
  { path: "/services/support-coordination", priority: "0.8", changefreq: "monthly" },
  { path: "/services/plan-management", priority: "0.8", changefreq: "monthly" },
  { path: "/services/self-managed-support", priority: "0.8", changefreq: "monthly" },
  // NDIS guides
  { path: "/ndis/getting-started", priority: "0.7", changefreq: "monthly" },
  { path: "/ndis/plan-management-types", priority: "0.7", changefreq: "monthly" },
  { path: "/ndis/support-categories", priority: "0.7", changefreq: "monthly" },
  { path: "/ndis/plan-budget-calculator", priority: "0.7", changefreq: "monthly" },
  { path: "/ndis/price-search", priority: "0.7", changefreq: "monthly" },
  { path: "/ndis/reviews-and-reassessments", priority: "0.7", changefreq: "monthly" },
  // Company & participant-facing
  { path: "/about-us", priority: "0.6", changefreq: "monthly" },
  { path: "/our-team", priority: "0.5", changefreq: "monthly" },
  { path: "/our-partners", priority: "0.6", changefreq: "monthly" },
  { path: "/participants-hub", priority: "0.6", changefreq: "monthly" },
  { path: "/reimbursement", priority: "0.6", changefreq: "monthly" },
  { path: "/bills", priority: "0.5", changefreq: "monthly" },
  { path: "/plan-review", priority: "0.5", changefreq: "monthly" },
  { path: "/submit-a-provider", priority: "0.5", changefreq: "monthly" },
  { path: "/provider-resources", priority: "0.5", changefreq: "monthly" },
  { path: "/provider-invoice", priority: "0.5", changefreq: "monthly" },
  { path: "/faqs", priority: "0.6", changefreq: "monthly" },
  { path: "/careers", priority: "0.5", changefreq: "weekly" },
  { path: "/jobs/listings", priority: "0.5", changefreq: "weekly" },
  { path: "/events", priority: "0.4", changefreq: "weekly" },
  // Feedback, complaints & safeguarding pathways (publicly discoverable per NDIS Practice Standards)
  { path: "/feedback", priority: "0.5", changefreq: "yearly" },
  { path: "/complaints", priority: "0.5", changefreq: "yearly" },
  { path: "/incidents", priority: "0.4", changefreq: "yearly" },
  { path: "/whistleblower", priority: "0.3", changefreq: "yearly" },
  { path: "/privacy-complaints", priority: "0.3", changefreq: "yearly" },
  // Legal & governance
  { path: "/conflict-of-interest", priority: "0.5", changefreq: "yearly" },
  { path: "/privacy", priority: "0.3", changefreq: "yearly" },
  { path: "/terms-and-conditions", priority: "0.3", changefreq: "yearly" },
  { path: "/contact", priority: "0.6", changefreq: "yearly" },
];

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

function urlNode(loc: string, lastmod: string | null, changefreq: string, priority: string): string {
  return `  <url>\n    <loc>${xmlEscape(loc)}</loc>\n${lastmod ? `    <lastmod>${lastmod.slice(0, 10)}</lastmod>\n` : ""}    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
}

serveWithSentry("sitemap-xml", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok");
  const headers = { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" };
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data } = await admin
      .from("knowledge_articles")
      .select("slug, url_path, updated_at, published_at, sitemap_metadata")
      .eq("is_public", true).eq("is_published", true).is("deleted_at", null)
      .order("published_at", { ascending: false })
      .limit(5000);

    const nodes: string[] = CORE_PAGES.map((p) => urlNode(`${SITE}${p.path}`, null, p.changefreq, p.priority));
    for (const a of data ?? []) {
      // deno-lint-ignore no-explicit-any
      const meta = (a.sitemap_metadata ?? {}) as any;
      const loc = (typeof meta.canonical_url === "string" && meta.canonical_url) || `${SITE}${a.url_path ?? `/knowledge/${a.slug}`}`;
      const lastmod = (a.updated_at as string | null) ?? (a.published_at as string | null);
      nodes.push(urlNode(loc, lastmod, typeof meta.changefreq === "string" ? meta.changefreq : "monthly", typeof meta.priority === "string" ? meta.priority : "0.7"));
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${nodes.join("\n")}\n</urlset>`;
    return new Response(xml, { status: 200, headers });
  } catch (err) {
    console.error("[sitemap-xml] fatal", err);
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`, { status: 200, headers });
  }
});
