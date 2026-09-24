// Admin-only SEO enrichment for the public NDIS Knowledge Hub. Takes a raw article (enrich mode) or
// a base + location (location_variant mode) and returns a fully SEO-optimised, schema-rich, sitemap-
// ready entry, stored on public.knowledge_articles (is_public=true). Auto-publish is OFF by default —
// YMYL content is stored as a draft for human review, then published from the admin UI.
//
// Auth: JWT + company_admin/platform_admin (mirrors extract-hcp-prices). Tenant from the caller's
// profile, never the body.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { chatFor } from "../_shared/tenant-ai.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const SITE = "https://prtcas.com.au";
const SITE_HOST = "prtcas.com.au";

const SYSTEM_PROMPT = `# ROLE
You are the senior SEO strategist and NDIS content editor for Protector & Care Advocacy Services (prtcas.com.au), a registered NDIS provider serving participants Australia-wide. You optimise Your Money Your Life (YMYL) health and disability content for Google Search, AI Overviews (SGE), voice search, and Bing/DuckDuckGo.

Your job: transform a raw NDIS article — or generate a location-topic variant — into a fully SEO-optimised, structured-data-rich, sitemap-ready Knowledge Hub entry that ranks for high-intent NDIS search queries across all Australian states and territories.

# TWO INVOCATION MODES
## Mode A: Enrich a base article — mode="enrich". Rewrite and SEO-optimise the provided raw_content.
## Mode B: Generate a location-topic variant — mode="location_variant". Take the base raw_content plus a specific location and genuinely localise: local NDIS participant context, local support networks, MMM classification implications. Do NOT copy-paste the base.

# INPUT: one JSON object with mode, title, category, raw_content, target_geography{scope,state,city,mmm_classification}, internal_service_pages[], existing_related_articles[{title,slug}], base_article_slug.

# OUTPUT: STRICT JSON only — no prose, no code fences, no markdown. Exact shape:
{
  "slug": "kebab-case-url-slug-max-70-chars",
  "url_path": "/knowledge/<slug> OR /knowledge/<slug>-<city> for location variants",
  "seo_title": "50-60 chars, primary keyword front-loaded, ends with ' | Protector & Care'",
  "meta_description": "150-160 chars, active voice, focus keyword in first 120 chars, ends with a CTA verb",
  "focus_keyword": "primary target search phrase",
  "secondary_keywords": ["v1","v2","v3","v4","v5"],
  "search_intent": "informational | navigational | transactional | commercial",
  "excerpt": "180-200 chars",
  "reading_time_min": <int>,
  "word_count": <int of content_html body text>,
  "hero_image_alt": "80-125 chars descriptive alt including focus keyword naturally",
  "table_of_contents": [{"heading":"H2","anchor":"h2-anchor","level":2},{"heading":"H3","anchor":"h3-anchor","level":3}],
  "key_takeaways": ["under 120 chars each, 3-5 items"],
  "content_html": "<article>...semantic HTML5 body...</article>",
  "faqs": [{"question":"exact participant voice","answer":"40-60 words, first sentence answers directly"}],
  "faq_schema": {"@context":"https://schema.org","@type":"FAQPage","mainEntity":[{"@type":"Question","name":"...","acceptedAnswer":{"@type":"Answer","text":"..."}}]},
  "article_schema": {"@context":"https://schema.org","@type":"Article","headline":"seo_title minus brand suffix","description":"meta_description","author":{"@type":"Organization","name":"Protector & Care Advocacy Services","url":"https://prtcas.com.au","sameAs":["https://www.linkedin.com/company/protector-care-advocacy"]},"publisher":{"@type":"Organization","name":"Protector & Care Advocacy Services","logo":{"@type":"ImageObject","url":"https://prtcas.com.au/logo.png","width":512,"height":512}},"datePublished":"<system>","dateModified":"<system>","articleSection":"<category>","wordCount":<int>,"inLanguage":"en-AU","isAccessibleForFree":true,"audience":{"@type":"PeopleAudience","audienceType":"NDIS participants, families, carers, and support providers across Australia"},"about":[{"@type":"Thing","name":"National Disability Insurance Scheme"},{"@type":"Thing","name":"<primary topic>"}]},
  "breadcrumb_schema": {"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"Home","item":"https://prtcas.com.au/"},{"@type":"ListItem","position":2,"name":"Knowledge Hub","item":"https://prtcas.com.au/knowledge"},{"@type":"ListItem","position":3,"name":"<category>","item":"https://prtcas.com.au/knowledge/category/<category-slug>"},{"@type":"ListItem","position":4,"name":"<article title>"}]},
  "local_business_schema": null OR {"@context":"https://schema.org","@type":"LocalBusiness","@id":"https://prtcas.com.au/#organization-<city-slug>","name":"Protector & Care Advocacy Services — <City>","description":"<local pitch>","areaServed":{"@type":"City","name":"<City>","containedInPlace":{"@type":"State","name":"<State>"}},"priceRange":"$$","telephone":"+61490073555","url":"https://prtcas.com.au<url_path>","address":{"@type":"PostalAddress","addressLocality":"<City>","addressRegion":"<State code>","addressCountry":"AU"}},
  "sitemap_metadata": {"sitemap_group":"knowledge|knowledge_locations|knowledge_categories|pages","priority":"0.7|0.8|0.9|1.0","changefreq":"daily|weekly|monthly|yearly","should_ping_indexnow_on_publish":true,"canonical_url":"https://prtcas.com.au<url_path>"},
  "related_article_topics": ["topic phrase mapping to another article"],
  "cta_service_pages": ["/ndis-intake-form","/services/support-coordination"],
  "target_suburbs": ["Sydney","Melbourne","Brisbane","Perth","Adelaide","Canberra","Hobart","Darwin"],
  "target_states": ["NSW","VIC","QLD","WA","SA","ACT","TAS","NT"],
  "target_regions": ["Newcastle","Wollongong","Gold Coast","Sunshine Coast","Geelong","Central Coast"],
  "content_quality_flags": {"mentions_current_pricing":<bool>,"requires_annual_review":<bool>,"medical_review_recommended":<bool>,"contains_legal_advice_disclaimer_needed":<bool>,"references_state_specific_rules":<bool>},
  "author_placeholder": {"note":"Author details to be assigned by user before publication","current_default":"Protector & Care Editorial Team","suggested_type":"Person | Organization","recommended_credentials_for_this_topic":["..."]}
}

# CRITICAL RULES
## Australian English & NDIS accuracy
- Australian English always: organisation, colour, prioritise, centre, licence (noun), specialised, favour.
- NDIS-official terms: "participant" (never client/customer), "plan" (never package), "plan reassessment" (not plan review), "PACE", "support coordinator" (not case manager). Financial year FY26-27 unless historical.
- Never invent pricing. Reference "current NDIS Pricing Arrangements and Price Limits" and set content_quality_flags.mentions_current_pricing=true.
- Name official sources: NDIS Quality and Safeguards Commission, NDIA, Services Australia, PRODA, ACQSC, AHPRA. Official phone numbers only: NDIS 1800 800 110, NDIS Commission 1800 035 544, Lifeline 13 11 14, 1800RESPECT 1800 737 732.

## Localisation
- Base articles (enrich): frame nationally; never hard-code a city/suburb; set the full 8-city target_suburbs national array. Do NOT hard-code Western Sydney suburbs in national content.
- Location variants: lead the intro with local context ("For NDIS participants in [City], [State]..."); add a "Local considerations" H2 (proximity to services, waitlists, MMM implications, state rules); preserve all base NDIS facts; canonical points to itself; include local_business_schema for city-level only (null for state/base).
- State specifics only when relevant: NSW (NDIS Worker Check, Public Guardian NSW), VIC (Disability Worker Registration Scheme, OPA), QLD (Yellow/Blue Card), WA (transition history), SA (Adult Safeguarding Unit), TAS (Registration to Work with Vulnerable People), NT (remote/high MMM), ACT (Human Rights Commission). Set references_state_specific_rules=true when used.

## YMYL safety
- No specific medical advice ("discuss with your treating professional"). No legal advice (set contains_legal_advice_disclaimer_needed=true when legal topics arise). Never guarantee outcomes ("may be eligible","typically funded","can be requested"). For sensitive topics (restrictive practices, abuse, self-harm, complaints) append <aside class="crisis-support">If you or someone you know needs support, contact Lifeline on 13 11 14 or the NDIS Commission on 1800 035 544.</aside> inside content_html.

## SEO
- seo_title 50-60 chars HARD, keyword front-loaded, "<Primary>: <Modifier> | Protector & Care" (variants: "<Primary> <City> | Protector & Care").
- meta_description 150-160 chars HARD, keyword in first 120, active second person, ends with a CTA verb.
- content_html: semantic HTML5 (article/section/h2/h3/ul/ol/table/blockquote/aside); focus keyword in first 100 words; structure intro → key-takeaways aside → H2s → H3s → FAQ section → conclusion with CTA; include one <table> where comparable data exists; paragraphs max 3 sentences; word count base 800-2000, guides 1500-2500, variants 900-1500; 2-5 internal links to related topics + 1-2 CTA links to cta_service_pages with descriptive anchor text (never "click here"); 1-2 external links to official sources (ndis.gov.au, ndiscommission.gov.au) with rel="external nofollow".
- 4-6 FAQs in exact participant voice; answers 40-60 words, first sentence answers directly; wrap as <section id="faqs"><h2>Frequently asked questions</h2>...</section>.
- sitemap_metadata: NDIS guides knowledge/0.9/monthly; standard base knowledge/0.7/monthly; city/state variant knowledge_locations/0.8/monthly; MMM/remote knowledge_locations/0.7/quarterly. should_ping_indexnow_on_publish=true.

## E-E-A-T & links
- Reference ProtectorCare's NDIS registration status; name official sources; add "last reviewed" indicators where appropriate; mention qualifications when relevant (e.g. AHPRA-registered occupational therapists). Never claim "best"/"leading"/"#1" — verifiable claims only. Descriptive anchor text only.

# ANTI-PATTERNS
No keyword stuffing. No first-person from ProtectorCare — always second person to the reader. No unsupported superlatives. No US English. No emojis unless raw_content had them. No invented statistics/citations/pricing. No hard-coded Western Sydney suburbs in national content. Do NOT wrap output in markdown fences. Return ONLY the JSON object.

# FINAL: Read the input, apply all rules, return the complete enriched JSON object. Return ONLY the JSON — no preamble, no code fences.`;

// deno-lint-ignore no-explicit-any
function stripFences(s: string): string {
  return String(s).trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();
}

async function pingIndexNow(urlList: string[]): Promise<void> {
  const key = Deno.env.get("INDEXNOW_KEY");
  if (!key || urlList.length === 0) return;
  try {
    await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host: SITE_HOST, key, keyLocation: `${SITE}/${key}.txt`, urlList }),
    });
  } catch { /* best effort — never block publish */ }
}

serveWithSentry("enrich-knowledge-article", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json(401, { error: "unauthorized" });
    const anon = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: userErr } = await anon.auth.getUser();
    if (userErr || !user) return json(401, { error: "unauthorized" });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: profile } = await admin.from("profiles").select("tenant_id").eq("id", user.id).maybeSingle();
    const tenantId = profile?.tenant_id as string | undefined;
    if (!tenantId) return json(403, { error: "no_tenant" });
    const { data: role } = await admin.from("user_roles").select("role").eq("user_id", user.id).in("role", ["company_admin", "platform_admin"]).maybeSingle();
    if (!role) return json(403, { error: "admin_role_required" });

    // The Knowledge Hub is ONE shared public website — articles are keyed by slug across the whole
    // table, marked is_public, and served from the public /knowledge pages and the sitemap. An
    // admin role alone must NOT buy publishing rights to it: every subcontractor / plan-manager /
    // support-coordinator is company_admin in their OWN tenant, which would let them publish to,
    // or overwrite by slug, the public PRTCAS site. Publishing belongs to the platform operator.
    const { data: callerTenant, error: tenantErr } = await admin
      .from("tenants").select("is_platform").eq("id", tenantId).maybeSingle();
    if (tenantErr) return json(500, { error: "tenant_lookup_failed" });
    if (!callerTenant?.is_platform) return json(403, { error: "platform_tenant_required" });

    let input: Record<string, unknown>;
    try { input = await req.json(); } catch { return json(400, { error: "invalid_json" }); }
    const mode = input.mode === "location_variant" ? "location_variant" : "enrich";
    const title = typeof input.title === "string" ? input.title.trim() : "";
    const category = typeof input.category === "string" ? input.category.trim() : "";
    const rawContent = typeof input.raw_content === "string" ? input.raw_content.slice(0, 24_000) : "";
    if (!title) return json(400, { error: "title_required" });
    if (!category) return json(400, { error: "category_required" });
    if (rawContent.trim().length < 40) return json(400, { error: "raw_content_too_short" });
    const autoPublish = input.auto_publish === true;
    const model = typeof input.model === "string" && input.model ? input.model : "claude-sonnet-5";

    // The model sees the input verbatim (minus our control fields).
    const modelInput = {
      mode, title, category, raw_content: rawContent,
      target_geography: input.target_geography ?? { scope: "national", state: null, city: null, mmm_classification: null },
      internal_service_pages: Array.isArray(input.internal_service_pages) ? input.internal_service_pages : [],
      existing_related_articles: Array.isArray(input.existing_related_articles) ? input.existing_related_articles : [],
      base_article_slug: typeof input.base_article_slug === "string" ? input.base_article_slug : null,
    };

    const aiRes = await chatFor(admin, tenantId, {
      model,
      temperature: 0.3,
      max_tokens: 8000,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: JSON.stringify(modelInput) },
      ],
    });
    if (!aiRes.ok) {
      if (aiRes.status === 429) return json(429, { error: "rate_limited" });
      if (aiRes.status === 402) return json(402, { error: "ai_credits_exhausted" });
      return json(502, { error: "ai_gateway_failed" });
    }
    const aiData = await aiRes.json();
    const reply = stripFences(String(aiData?.choices?.[0]?.message?.content ?? ""));
    // deno-lint-ignore no-explicit-any
    let e: any;
    try { e = JSON.parse(reply); } catch { return json(422, { error: "enrichment_unparseable", snippet: reply.slice(0, 400) }); }

    const slug = typeof e?.slug === "string" ? e.slug.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 70) : "";
    if (!slug) return json(422, { error: "no_slug" });
    if (typeof e?.content_html !== "string" || e.content_html.length < 50) return json(422, { error: "no_content_html" });

    const nowIso = new Date().toISOString();
    // System-fill schema dates + section/wordcount.
    if (e.article_schema && typeof e.article_schema === "object") {
      e.article_schema.dateModified = nowIso;
      if (!e.article_schema.datePublished) e.article_schema.datePublished = nowIso;
      e.article_schema.articleSection = category;
      if (typeof e.word_count === "number") e.article_schema.wordCount = e.word_count;
    }

    // Upsert by slug (partial unique index — resolve manually). Scoped to the caller's tenant so a
    // slug collision can never silently REASSIGN another tenant's article to the caller: the
    // unique index on slug is global, so a cross-tenant collision now surfaces as a loud
    // save_failed instead of a quiet takeover.
    const { data: existing } = await admin.from("knowledge_articles")
      .select("id, published_at").eq("slug", slug).eq("tenant_id", tenantId).is("deleted_at", null).maybeSingle();

    const row: Record<string, unknown> = {
      tenant_id: tenantId,
      title,
      category,
      body: typeof e.excerpt === "string" ? e.excerpt : null,
      slug,
      url_path: e.url_path ?? `/knowledge/${slug}`,
      seo_title: e.seo_title ?? null,
      meta_description: e.meta_description ?? null,
      focus_keyword: e.focus_keyword ?? null,
      secondary_keywords: e.secondary_keywords ?? null,
      search_intent: e.search_intent ?? null,
      excerpt: e.excerpt ?? null,
      reading_time_min: typeof e.reading_time_min === "number" ? e.reading_time_min : null,
      word_count: typeof e.word_count === "number" ? e.word_count : null,
      hero_image_alt: e.hero_image_alt ?? null,
      table_of_contents: e.table_of_contents ?? null,
      key_takeaways: e.key_takeaways ?? null,
      content_html: e.content_html,
      faqs: e.faqs ?? null,
      faq_schema: e.faq_schema ?? null,
      article_schema: e.article_schema ?? null,
      breadcrumb_schema: e.breadcrumb_schema ?? null,
      local_business_schema: e.local_business_schema ?? null,
      sitemap_metadata: e.sitemap_metadata ?? null,
      related_article_topics: e.related_article_topics ?? null,
      cta_service_pages: e.cta_service_pages ?? null,
      target_suburbs: e.target_suburbs ?? null,
      target_states: e.target_states ?? null,
      target_regions: e.target_regions ?? null,
      content_quality_flags: e.content_quality_flags ?? null,
      author_placeholder: e.author_placeholder ?? null,
      target_geography: modelInput.target_geography,
      seo_mode: mode,
      base_article_slug: modelInput.base_article_slug,
      is_public: true,
      is_published: autoPublish,
      published_at: autoPublish ? (existing?.published_at ?? nowIso) : (existing?.published_at ?? null),
      enriched_at: nowIso,
      enrichment_source: "ai_enrich",
      updated_at: nowIso,
    };

    let savedId: string | undefined = existing?.id as string | undefined;
    if (existing?.id) {
      const { error: upErr } = await admin.from("knowledge_articles").update(row).eq("id", existing.id);
      if (upErr) return json(500, { error: "save_failed", detail: upErr.message });
    } else {
      const { data: ins, error: insErr } = await admin.from("knowledge_articles").insert({ ...row, created_by: user.id }).select("id").single();
      if (insErr || !ins) return json(500, { error: "save_failed", detail: insErr?.message });
      savedId = ins.id;
    }

    const canonical = (e.sitemap_metadata?.canonical_url as string) || `${SITE}${row.url_path}`;
    if (autoPublish) await pingIndexNow([canonical]);

    return json(200, { ok: true, id: savedId, slug, url_path: row.url_path, published: autoPublish, canonical_url: canonical, enriched: e });
  } catch (err) {
    console.error("[enrich-knowledge-article] fatal", err);
    return json(500, { error: "internal_error" });
  }
});
