-- Harden the public Knowledge Hub read path (care-sentinel finding). The broad anon SELECT policy
-- knowledge_public_read let anon read EVERY column of a published public row (tenant_id, created_by,
-- internal flags) even though the article pages only need a whitelist. Replace it with a definer RPC
-- that returns only the safe, public-facing columns, and drop the anon table policy entirely — anon
-- now reaches knowledge_articles through exactly two purpose-built read RPCs (list + detail), never
-- the table. Registered in ANON_ALLOWLIST + security-definer-triage.md.

CREATE OR REPLACE FUNCTION public.get_public_knowledge_article(_slug text)
RETURNS TABLE (
  slug text, title text, category text, seo_title text, meta_description text, excerpt text,
  content_html text, url_path text, reading_time_min int, key_takeaways jsonb, table_of_contents jsonb,
  hero_image_alt text, published_at timestamptz, article_schema jsonb, faq_schema jsonb,
  breadcrumb_schema jsonb, local_business_schema jsonb
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT a.slug, a.title, a.category, a.seo_title, a.meta_description, a.excerpt,
         a.content_html, a.url_path, a.reading_time_min, a.key_takeaways, a.table_of_contents,
         a.hero_image_alt, a.published_at, a.article_schema, a.faq_schema, a.breadcrumb_schema, a.local_business_schema
  FROM public.knowledge_articles a
  WHERE a.slug = _slug AND a.is_public AND a.is_published AND a.deleted_at IS NULL
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.get_public_knowledge_article(text) FROM public;
GRANT EXECUTE ON FUNCTION public.get_public_knowledge_article(text) TO anon, authenticated;

-- Anon no longer needs any direct table access — the two definer feeds are the whole public surface.
DROP POLICY IF EXISTS knowledge_public_read ON public.knowledge_articles;
