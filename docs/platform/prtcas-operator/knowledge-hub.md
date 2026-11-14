---
title: Public Knowledge Hub
personas: [prtcas_operator]
roles: [platform_admin, company_admin]
modules: []
routes: [/knowledge-admin]
sources:
  - src/pages/KnowledgeHubAdmin.tsx
  - src/components/AppSidebar.tsx
  - src/App.tsx
  - supabase/functions/enrich-knowledge-article/index.ts
  - supabase/functions/_shared/tenant-ai.ts
  - src/pages/public/KnowledgeArticle.tsx
  - supabase/migrations/20260720060000_knowledge_hub_seo.sql
  - supabase/migrations/20260720080000_knowledge_public_read_rpc.sql
  - supabase/migrations/20261002010200_knowledge_hub_metrics.sql
  - supabase/functions/sitemap-xml/index.ts
  - src/lib/public-sales.ts
  - src/components/QueryError.tsx
  - src/lib/edge-function-error.ts
covers: [op-knowledge-hub]
gaps: [NEW-prtcas-operator-91, NEW-prtcas-operator-92]
status: current
last_verified: 444becf
---

# Public Knowledge Hub

The Knowledge Hub is the set of public NDIS articles on the PRTCAS website, there to bring in referrals
from people searching the web. There is one hub for the whole platform, and only the PRTCAS workspace
writes to it. On the **Knowledge Hub (SEO)** page you paste an article's text, AI rewrites it into a
search-ready page (headings, FAQs, page title, description and web address), and the result is saved as
a draft. You then publish it, and later unpublish it if you need to. The page also shows how many people
read each article and how many referrals came from it. It is not the Knowledge Base, where an
organisation keeps its own procedures for its staff. This page has no editor and doesn't show a draft's
text: before publishing you can check only the draft's web address, SEO score and SEO hints, and after
publishing you read the article on the public website.

## Publish a public Knowledge Hub article

### What it's for
Paste your NDIS article text, let AI turn it into a search-ready Knowledge Hub page, check its SEO score, then publish it on the public website.
Drafts stay off the public website until you click **Publish**.

### Who can do this
- Platform admins and company admins whose own workspace is the PRTCAS workspace. The page checks the workspace, not just the role: an admin of any other organisation who opens its address, a platform admin signed in to another organisation included, lands on the dashboard, and the enrichment service refuses them with the same rule. Managers, employees and viewers are sent to their own home page.
- The **Knowledge Hub (SEO)** link shows only in the PRTCAS view of the sidebar.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**. The **Knowledge Hub (SEO)** link is hidden in the tenant-admin view. Expand the sidebar if you can't see **Signed in as**.
- Have the article text ready to paste. It needs at least 40 characters, and only the first 24,000 characters are used.

### Where
| You are | How to get there |
|---|---|
| Platform admin or company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **Communications** → **Knowledge Hub (SEO)** |

Page: `/knowledge-admin`

### Steps
1. In the sidebar, under **Communications**, click **Knowledge Hub (SEO)**. `→ /knowledge-admin`
2. Click **Enrich article**.
3. Leave **Mode** on **Enrich base article**.
4. Choose the article's **Category**.
5. Type the article's **Title**.
6. Paste the article text into **Base content**.
7. Leave **Geography** on **National** for an article that covers all of Australia.
8. Leave **Publish immediately (skip review)** unticked, so the article is saved as a draft.
9. Click **Enrich** and wait. The box closes when the draft is saved.
10. On the new **Draft** row, check the web address under the title, the **SEO score** and the hints under the score.
11. Click **Publish** on the row.
12. Click **Open** on the row to read the article on the public website.

### What you see after
- “Enriched "{slug}" as a draft — review, then publish” — the article is saved as a **Draft**, with the web address the AI chose shown under its title. It isn't on the public website yet.
- "Updated" — after **Publish**, the row's **Status** changes to **Published**. The article now shows in the public Knowledge Hub list, on its own public page and in the sitemap.
- The **Published** count and the **Avg SEO score** update. The box keeps what you typed until you reload the page, so replace the entries before you enrich the next article.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Title required" | The title has fewer than 3 characters. Nothing was sent. | Type the full title, then click **Enrich** again. |
| "Provide the base article content (min 40 chars)" | **Base content** has fewer than 40 characters, not counting spaces at the start and end. Nothing was sent. | Paste the whole article, then click **Enrich** again. |
| "Edge Function returned a non-2xx status code" | The enrichment service refused or failed, and the page doesn't say why. In the code, the causes are: your workspace isn't the PRTCAS workspace; your login has no admin role, or holds both the platform admin and company admin roles; the AI service is busy, out of credits or failed; the AI's answer couldn't be used; or the save failed, for example because another organisation's article already uses that web address. Nothing was saved, and the box stays open with what you typed. | Wait a minute and click **Enrich** again. If it keeps happening, report it to the people who run the platform. |
| "Failed to send a request to the Edge Function" | The page couldn't reach the enrichment service. Nothing was saved. | Check your connection, then click **Enrich** again. |
| "Article not found" | You clicked **Open** on a draft. The public page shows published articles only. | Check the draft on its row in the table, and click **Open** again after you publish it. |
| "Couldn't update the article." | **Publish** didn't save. When the database gives a reason, that reason shows instead of this message. | Reload the page and click **Publish** again. |
| "Couldn't load {list}" | The list of articles, or the article views and referrals, didn't load. This is a loading error, not an empty list. | Click **Try again**. |

### Rules behind it
- The page opens only when your own workspace is the PRTCAS workspace. Anyone else goes to the dashboard. — *Source:* `src/App.tsx` · `"if (!tenant?.is_platform) return <Navigate to="/dashboard" replace />;"`
- The enrichment service checks the same thing on the server, and also needs a company admin or platform admin role. — *Source:* `supabase/functions/enrich-knowledge-article/index.ts` · `"if (!callerTenant?.is_platform) return json(403, { error: "platform_tenant_required" });"` ; `supabase/functions/enrich-knowledge-article/index.ts` · `"in("role", ["company_admin", "platform_admin"]).maybeSingle()"`
- The sidebar link is shown to admins of the PRTCAS workspace, and only in the PRTCAS view. — *Source:* `src/components/AppSidebar.tsx` · `"const isPlatformAdmin = isAdmin && (devBypass || !!tenant?.is_platform);"` ; `src/components/AppSidebar.tsx` · `".filter((l) => !l.prtcasOnly || prtcasView)"`
- The AI writes the article and chooses its web address (slug), page title, description and focus keyword. You can't change them on this page. — *Source:* `supabase/functions/enrich-knowledge-article/index.ts` · `"const slug = typeof e?.slug === "string" ? e.slug.toLowerCase()"`
- Only the first 24,000 characters of **Base content** are sent to the AI. — *Source:* `supabase/functions/enrich-knowledge-article/index.ts` · `"input.raw_content.slice(0, 24_000)"`
- The AI is given up to 12 of your existing articles and four service pages, so it can link to them. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"rows.filter((r) => r.slug).slice(0, 12)"` ; `src/pages/KnowledgeHubAdmin.tsx` · `"const INTERNAL_PAGES = ["/services/support-coordination""`
- Enrichment runs on the PRTCAS workspace's own AI connection if one is connected, and on the platform's otherwise. — *Source:* `supabase/functions/enrich-knowledge-article/index.ts` · `"chatFor(admin, tenantId, {"` ; `supabase/functions/_shared/tenant-ai.ts` · `"their own account if they have connected one, ours otherwise"`
- An enriched article is saved as a draft unless **Publish immediately (skip review)** is ticked. — *Source:* `supabase/functions/enrich-knowledge-article/index.ts` · `"is_published: autoPublish,"`
- Every web address is used once across the whole hub. If another organisation's article already has the address the AI chose, the save fails instead of taking that article over. — *Source:* `supabase/migrations/20260720060000_knowledge_hub_seo.sql` · `"CREATE UNIQUE INDEX IF NOT EXISTS knowledge_articles_slug_key"` ; `supabase/functions/enrich-knowledge-article/index.ts` · `"a cross-tenant collision now surfaces as a loud"`
- **Open** goes to the public article page, which shows published articles only. — *Source:* `supabase/migrations/20260720080000_knowledge_public_read_rpc.sql` · `"WHERE a.slug = _slug AND a.is_public AND a.is_published AND a.deleted_at IS NULL"`
- **Publish** saves straight to the article and sets its publish date to now. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"published_at: next ? new Date().toISOString() : null"`
- Published articles are listed in the sitemap. Search engines are pinged (IndexNow) only when you tick **Publish immediately (skip review)**, and only if the server holds an IndexNow key. **Publish** on the table pings no one. — *Source:* `supabase/functions/sitemap-xml/index.ts` · `".eq("is_public", true).eq("is_published", true)"` ; `supabase/functions/enrich-knowledge-article/index.ts` · `"if (autoPublish) await pingIndexNow([canonical]);"` ; `supabase/functions/enrich-knowledge-article/index.ts` · `"if (!key || urlList.length === 0) return;"`
- The SEO score is worked out on the page from the article itself: a page title of 30 to 60 characters, a description of 120 to 160 characters, at least 2 H2 sections and no H1, 600 words or more, and the focus keyword in the title and the opening. Up to three hints show under the score. — *Source:* `src/lib/public-sales.ts` · `"if (tl >= 30 && tl <= 60) score += 20;"` ; `src/pages/KnowledgeHubAdmin.tsx` · `"sc.hints.slice(0, 3)"`
- The box closes only when the enrichment succeeds, and it isn't cleared afterwards. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"qc.invalidateQueries({ queryKey: ["kh_admin"] }); setOpen(false);"`

### Not available
> You can't read a draft's text before you publish it. The page shows only the draft's web address, SEO score and hints, and **Open** shows "Article not found" until the article is published. If you need to read the text first, keep your own copy of what you pasted. (NEW-prtcas-operator-92)
>
> When enrichment fails, the page shows the same message whatever the reason, so you can't tell a busy AI service from a refused login or a web address that is already taken. (NEW-prtcas-operator-91)

### Related
- [Write a location version of an article](#write-a-location-version-of-an-article)
- [Unpublish a Knowledge Hub article](#unpublish-a-knowledge-hub-article)
- [Check how Knowledge Hub articles are doing](#check-how-knowledge-hub-articles-are-doing)
- [Switch between the PRTCAS and tenant-admin views](access-views-and-staff.md#switch-between-the-prtcas-and-tenant-admin-views)

### Help guide
```help-guide
id: op-knowledge-hub-publish
version: 1
keywords: [knowledge hub, seo, article, publish, enrich, enrich article, public article, draft, sitemap, ndis article]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /knowledge-admin
```

## Write a location version of an article

### What it's for
Have AI write a version of an article for one state, city or remote area, so people searching for help in that place find it.
It is saved as its own article, with its own web address.

### Who can do this
- Platform admins and company admins whose own workspace is the PRTCAS workspace, as for any Knowledge Hub article.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**, so the **Knowledge Hub (SEO)** link shows.
- Have the base article's text ready to paste. If the base article is already in the hub, note its web address, shown under its title in the table.

### Where
| You are | How to get there |
|---|---|
| Platform admin or company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **Communications** → **Knowledge Hub (SEO)** |

Page: `/knowledge-admin`

### Steps
1. In the sidebar, under **Communications**, click **Knowledge Hub (SEO)**. `→ /knowledge-admin`
2. Click **Enrich article**.
3. Set **Mode** to **Location variant**.
4. Choose the **Category**, and type the **Title**.
5. Paste the base article's text into **Base content**.
6. Set **Geography** to **State**, **City** or **Remote / regional**.
7. Choose the **State**.
8. For **City**, type the city in the **City** box. For **Remote / regional**, type a number from 1 to 7 in **MMM classification (1–7)**.
9. If the base article is already in the hub, type its web address in **Base article slug (optional)**, without the leading slash.
10. Leave **Publish immediately (skip review)** unticked, and click **Enrich**.
11. On the new row, check that "location variant" shows after the web address, then click **Publish**.

### What you see after
- “Enriched "{slug}" as a draft — review, then publish” — the variant is saved as a **Draft** row of its own. The base article isn't changed, unless the AI gave the variant the base article's web address (see the rules below).
- "Updated" — after **Publish**, the variant's **Status** changes to **Published** and it shows on the public website.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Title required" | The title has fewer than 3 characters. | Type the full title, then click **Enrich** again. |
| "Provide the base article content (min 40 chars)" | **Base content** has fewer than 40 characters. | Paste the base article's text, then click **Enrich** again. |
| "Edge Function returned a non-2xx status code" | The enrichment service refused or failed, and the page doesn't say why. The causes are the same as for a base article: workspace or role, the AI service, an unusable AI answer, or a failed save. Nothing was saved. | Wait a minute and click **Enrich** again. If it keeps happening, report it to the people who run the platform. |

### Rules behind it
- The state is sent for every choice except **National**. The city is sent only for **City**, and the MMM number only for **Remote / regional**. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"state: f.scope === "national" ? null : f.state"` ; `src/pages/KnowledgeHubAdmin.tsx` · `"city: f.scope === "city" ? f.city : null"` ; `src/pages/KnowledgeHubAdmin.tsx` · `"mmm_classification: f.scope === "remote" && f.mmm ? Number(f.mmm) : null"`
- The base article's web address is sent only in **Location variant** mode. It is given to the AI and saved with the variant as you typed it. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"base_article_slug: f.mode === "location_variant" ? (f.base_article_slug || null) : null"` ; `supabase/functions/enrich-knowledge-article/index.ts` · `"base_article_slug: modelInput.base_article_slug,"`
- The AI is told to localise the article, not copy the base. — *Source:* `supabase/functions/enrich-knowledge-article/index.ts` · `"Do NOT copy-paste the base."`
- The AI chooses the variant's web address. If you already have an article at that address, whatever its mode, the new text replaces it, and it goes back to draft unless **Publish immediately (skip review)** was ticked. — *Source:* `supabase/functions/enrich-knowledge-article/index.ts` · `".eq("slug", slug).eq("tenant_id", tenantId)"` ; `supabase/functions/enrich-knowledge-article/index.ts` · `"is_published: autoPublish,"`
- A variant is marked in the table with "location variant" after its web address. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"r.seo_mode === "location_variant" ? " · location variant" : """`

### Related
- [Publish a public Knowledge Hub article](#publish-a-public-knowledge-hub-article)
- [Unpublish a Knowledge Hub article](#unpublish-a-knowledge-hub-article)

## Unpublish a Knowledge Hub article

### What it's for
Take an article off the public website. It stays in the table as a draft, and you can publish it again at any time.

### Who can do this
- Platform admins and company admins whose own workspace is the PRTCAS workspace.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**, so the **Knowledge Hub (SEO)** link shows.

### Where
| You are | How to get there |
|---|---|
| Platform admin or company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **Communications** → **Knowledge Hub (SEO)** |

Page: `/knowledge-admin`

### Steps
1. In the sidebar, under **Communications**, click **Knowledge Hub (SEO)**. `→ /knowledge-admin`
2. Find the article. Its **Status** shows **Published**.
3. Click **Unpublish** on its row. There is no confirmation step.

### What you see after
- "Updated" — the row's **Status** changes to **Draft**. The article leaves the public Knowledge Hub list and the sitemap, and its public page shows "Article not found".
- Its views stop being counted, and its **Views (30 d)** cell shows a dash while it is a draft.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't update the article." | The change didn't save. When the database gives a reason, that reason shows instead of this message. | Reload the page and click **Unpublish** again. |
| "Couldn't load {list}" | The list of articles didn't load. This is a loading error, not an empty list. | Click **Try again**. |

### Rules behind it
- **Unpublish** saves straight to the article and clears its publish date. If you publish it again, it gets a new publish date. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"published_at: next ? new Date().toISOString() : null"`
- The public list, the public article page and the sitemap show published articles only. — *Source:* `supabase/migrations/20260720060000_knowledge_hub_seo.sql` · `"WHERE a.is_public AND a.is_published AND a.deleted_at IS NULL AND a.slug IS NOT NULL"` ; `supabase/migrations/20260720080000_knowledge_public_read_rpc.sql` · `"WHERE a.slug = _slug AND a.is_public AND a.is_published AND a.deleted_at IS NULL"` ; `supabase/functions/sitemap-xml/index.ts` · `".eq("is_public", true).eq("is_published", true)"`
- Views are counted only for a published article. — *Source:* `supabase/migrations/20261002010200_knowledge_hub_metrics.sql` · `"where a.slug = _slug and a.is_public and a.is_published and a.deleted_at is null limit 1;"`
- The page has no button to delete an article. Unpublishing is the way to take one down. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"{r.is_published ? "Unpublish" : "Publish"}"`

### Related
- [Publish a public Knowledge Hub article](#publish-a-public-knowledge-hub-article)

## Check how Knowledge Hub articles are doing

### What it's for
See how many people read the hub's articles, how many arrived from a search engine, how many referrals followed, and how well each article is set up for search.

### Who can do this
- Platform admins and company admins whose own workspace is the PRTCAS workspace. The views and referrals come from a server check that only PRTCAS operators pass.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**, so the **Knowledge Hub (SEO)** link shows.

### Where
| You are | How to get there |
|---|---|
| Platform admin or company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **Communications** → **Knowledge Hub (SEO)** |

Page: `/knowledge-admin`

### Steps
1. In the sidebar, under **Communications**, click **Knowledge Hub (SEO)**. `→ /knowledge-admin`
2. Read the four figures at the top: **Published**, **Views (30 d)**, **Referral enquiries** and **Avg SEO score**.
3. In the table, read each article's **Views (30 d)**, **Referrals (30 d)** and **SEO score**, with up to three hints under the score.

### What you see after
- Under **Views (30 d)**: how many of the views came from search, and the change against the 30 days before, shown as "{change}% vs previous 30 days". It says "first 30 days of data" when there were no views in the 30 days before, and "no views yet" when there are none at all.
- **Referral enquiries** counts this month's referrals from articles. **Avg SEO score** averages the published articles only, against a target of 80.
- If the views and referrals can't be loaded, their figures show a dash and the words "couldn't load", and the rest of the page still works.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {list}" | The list of articles, or the article views and referrals, didn't load. This is a loading error, not an empty list. | Click **Try again**. |
| "No SEO articles yet. Enrich one to start building the hub." | Your workspace has no Knowledge Hub articles yet. | Enrich the first article. |

### Rules behind it
- A view is counted each time someone opens a published article's public page, at most once per visitor (by internet address) per article every 30 minutes. — *Source:* `supabase/migrations/20261002010200_knowledge_hub_metrics.sql` · `"check_rate_limit_window(v_ip, 'kh-view:' || _slug, 1, 1800)"`
- A view counts as from search when the visitor arrived from a search engine. — *Source:* `src/lib/public-sales.ts` · `"True when the visitor arrived from a search engine (document.referrer)."`
- A referral is a referral, intake or enquiry form sent by a visitor who read an article first. The top figure covers this calendar month (Sydney time). The table covers the last 30 days. — *Source:* `supabase/migrations/20261002010200_knowledge_hub_metrics.sql` · `"s.form_type::text in ('participant_referral','ndis_intake','enquiry')"` ; `supabase/migrations/20261002010200_knowledge_hub_metrics.sql` · `"date_trunc('month', now() at time zone 'Australia/Sydney')"` ; `supabase/migrations/20261002010200_knowledge_hub_metrics.sql` · `"s.submitted_at > now() - interval '30 days'"`
- Only PRTCAS operators can read the views and referrals. — *Source:* `supabase/migrations/20261002010200_knowledge_hub_metrics.sql` · `"perform public._require_prtcas();"`
- The table lists only your workspace's public articles, newest enriched first. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"eq("tenant_id", tenant!.id).eq("is_public", true)"`
- A draft's **Views (30 d)** cell shows a dash, and **Avg SEO score** averages published articles only. — *Source:* `src/pages/KnowledgeHubAdmin.tsx` · `"r.is_published ? nf(perArticle.get(r.id)?.views_30d ?? 0) : "—""` ; `src/pages/KnowledgeHubAdmin.tsx` · `"const avgSeo = published.length ?"`

### Related
- [Publish a public Knowledge Hub article](#publish-a-public-knowledge-hub-article)
