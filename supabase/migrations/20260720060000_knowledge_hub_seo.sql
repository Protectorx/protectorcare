-- Public SEO Knowledge Hub — extend knowledge_articles (extend-don't-duplicate) with the SEO fields
-- the enrich-knowledge-article pipeline produces, and open a PUBLIC read path for published hub
-- articles. The existing table is an internal tenant KB (RLS: tenant isolation); public hub articles
-- are the same table flagged is_public=true, which anon/any authenticated user may read when published.

ALTER TABLE public.knowledge_articles
  ADD COLUMN IF NOT EXISTS slug                   text,
  ADD COLUMN IF NOT EXISTS url_path               text,
  ADD COLUMN IF NOT EXISTS seo_title              text,
  ADD COLUMN IF NOT EXISTS meta_description       text,
  ADD COLUMN IF NOT EXISTS focus_keyword          text,
  ADD COLUMN IF NOT EXISTS secondary_keywords     jsonb,
  ADD COLUMN IF NOT EXISTS search_intent          text,
  ADD COLUMN IF NOT EXISTS excerpt                text,
  ADD COLUMN IF NOT EXISTS reading_time_min       integer,
  ADD COLUMN IF NOT EXISTS word_count             integer,
  ADD COLUMN IF NOT EXISTS hero_image_alt         text,
  ADD COLUMN IF NOT EXISTS table_of_contents      jsonb,
  ADD COLUMN IF NOT EXISTS key_takeaways          jsonb,
  ADD COLUMN IF NOT EXISTS content_html           text,
  ADD COLUMN IF NOT EXISTS faqs                   jsonb,
  ADD COLUMN IF NOT EXISTS faq_schema             jsonb,
  ADD COLUMN IF NOT EXISTS article_schema         jsonb,
  ADD COLUMN IF NOT EXISTS breadcrumb_schema      jsonb,
  ADD COLUMN IF NOT EXISTS local_business_schema  jsonb,
  ADD COLUMN IF NOT EXISTS sitemap_metadata       jsonb,
  ADD COLUMN IF NOT EXISTS related_article_topics jsonb,
  ADD COLUMN IF NOT EXISTS cta_service_pages      jsonb,
  ADD COLUMN IF NOT EXISTS target_suburbs         jsonb,
  ADD COLUMN IF NOT EXISTS target_states          jsonb,
  ADD COLUMN IF NOT EXISTS target_regions         jsonb,
  ADD COLUMN IF NOT EXISTS content_quality_flags  jsonb,
  ADD COLUMN IF NOT EXISTS author_placeholder     jsonb,
  ADD COLUMN IF NOT EXISTS target_geography       jsonb,
  ADD COLUMN IF NOT EXISTS seo_mode               text,      -- enrich | location_variant
  ADD COLUMN IF NOT EXISTS base_article_slug      text,
  ADD COLUMN IF NOT EXISTS is_public              boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS published_at           timestamptz,
  ADD COLUMN IF NOT EXISTS enriched_at            timestamptz,
  ADD COLUMN IF NOT EXISTS enrichment_source      text;

-- One live public article per slug. Partial: internal KB rows (slug null) are unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS knowledge_articles_slug_key
  ON public.knowledge_articles (slug) WHERE slug IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS knowledge_articles_public_idx
  ON public.knowledge_articles (is_public, is_published) WHERE is_public AND deleted_at IS NULL;

-- Public read: anyone (anon or signed-in) may read a PUBLISHED PUBLIC article. Additive/permissive —
-- it never exposes internal (is_public=false) or unpublished rows, and the existing tenant-isolation
-- ALL policy still governs writes and internal reads.
DROP POLICY IF EXISTS knowledge_public_read ON public.knowledge_articles;
CREATE POLICY knowledge_public_read ON public.knowledge_articles FOR SELECT TO anon, authenticated
  USING (is_public AND is_published AND deleted_at IS NULL);

-- Public list feed for the hub (no tenant leakage — only whitelisted public columns, published only).
CREATE OR REPLACE FUNCTION public.list_public_knowledge_articles(_q text DEFAULT NULL, _category text DEFAULT NULL, _limit int DEFAULT 100)
RETURNS TABLE (slug text, title text, category text, excerpt text, hero_image_alt text,
               reading_time_min int, published_at timestamptz, seo_title text, meta_description text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT a.slug, a.title, a.category, a.excerpt, a.hero_image_alt,
         a.reading_time_min, a.published_at, a.seo_title, a.meta_description
  FROM public.knowledge_articles a
  WHERE a.is_public AND a.is_published AND a.deleted_at IS NULL AND a.slug IS NOT NULL
    AND (_category IS NULL OR a.category = _category)
    AND (_q IS NULL OR a.title ILIKE '%'||_q||'%' OR a.excerpt ILIKE '%'||_q||'%' OR a.focus_keyword ILIKE '%'||_q||'%')
  ORDER BY a.published_at DESC NULLS LAST
  LIMIT LEAST(COALESCE(_limit,100), 200);
$$;
GRANT EXECUTE ON FUNCTION public.list_public_knowledge_articles(text,text,int) TO anon, authenticated;
