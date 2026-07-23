-- NDIS Knowledge Hub — content batch 1. Genuine NDIS-provider articles for Protector & Care
-- (registered NDIS provider; fair, transparent, participant-first). Published + public, so they render
-- at /knowledge/<slug> and self-include in the sitemap-xml function. Aged-care URLs from the old site are
-- handled by 301 redirects in vercel.json, not by mislabelled content. tenant = PRTCAS umbrella.

INSERT INTO public.knowledge_articles
  (tenant_id, slug, url_path, title, seo_title, meta_description, excerpt, category,
   reading_time_min, key_takeaways, content_html, seo_mode, is_public, is_published, published_at)
VALUES
(
 '3db2f3f3-58b7-444b-a559-8bce95368eec',
 'ndis-plan-management-vs-self-vs-agency-managed',
 '/knowledge/ndis-plan-management-vs-self-vs-agency-managed',
 'Plan-Managed, Self-Managed or Agency-Managed: Which NDIS Option Is Right for You?',
 'NDIS Plan Management vs Self-Managed vs Agency-Managed | Protector & Care',
 'A plain-English comparison of the three ways to manage an NDIS plan — plan-managed, self-managed and agency-managed — so you can choose with confidence.',
 'The three ways to manage your NDIS funding, and how to pick the one that fits your life.',
 'Plan Management',
 6,
 '["Plan management is funded separately in your plan and costs you nothing from your support budget.","Self-management gives the most choice but the most admin.","Agency (NDIA) management limits you to registered providers.","You can change how your plan is managed at a review."]'::jsonb,
 $html$
<p>Every NDIS plan is managed in one of three ways. The choice affects which providers you can use, how invoices get paid, and how much paperwork lands on you. Here is the honest version.</p>
<h2>Plan-managed</h2>
<p>A plan manager (like Protector &amp; Care) pays your providers, tracks your budget and gives you clear statements. You can use both registered and unregistered providers, so your choice is wider. Plan management is funded as a <em>separate</em> line in your plan — it does not come out of your support budget, and it costs you nothing.</p>
<h2>Self-managed</h2>
<p>You receive and pay invoices yourself, claim from the NDIS portal, and keep the records. It offers the most flexibility and the widest provider choice, but it is also the most administration. It suits participants (or families) who are comfortable with budgets and record-keeping.</p>
<h2>Agency-managed (NDIA-managed)</h2>
<p>The NDIA pays your providers directly at NDIS price-guide rates. There is no admin for you, but you can only use <strong>registered</strong> providers, which narrows your options.</p>
<h2>How to choose</h2>
<ul>
<li>Want wide choice without the paperwork? <strong>Plan-managed.</strong></li>
<li>Want total control and don't mind admin? <strong>Self-managed.</strong></li>
<li>Want zero involvement and only need registered providers? <strong>Agency-managed.</strong></li>
</ul>
<p>You are not locked in — you can ask to change how your plan is managed at your next plan review. If you'd like a plan manager whose payment engine is deliberately neutral about who provides your supports, that's exactly how we're built.</p>
$html$,
 'standard', true, true, now()
),
(
 '3db2f3f3-58b7-444b-a559-8bce95368eec',
 'what-does-an-ndis-support-coordinator-do',
 '/knowledge/what-does-an-ndis-support-coordinator-do',
 'What Does an NDIS Support Coordinator Actually Do?',
 'What Does an NDIS Support Coordinator Do? | Protector & Care',
 'Support coordination explained: what a coordinator does, the levels of support, and how it differs from plan management.',
 'What support coordination is, the three levels, and how it differs from plan management.',
 'Support Coordination',
 5,
 '["Support coordination helps you understand and use your plan — it is not the same as plan management.","There are three levels, from support connection to specialist coordination.","A good coordinator builds your capacity to manage supports yourself over time."]'::jsonb,
 $html$
<p>Support coordination is funded under Capacity Building in your plan. A support coordinator helps you turn plan dollars into actual, working supports — and, importantly, helps you learn to do more of it yourself over time.</p>
<h2>What a coordinator does</h2>
<ul>
<li>Explains your plan and budgets in plain language.</li>
<li>Helps you find and connect with providers that fit your goals.</li>
<li>Sets up service agreements and bookings.</li>
<li>Helps resolve problems and prepares you for plan reviews.</li>
</ul>
<h2>The three levels</h2>
<p><strong>Support connection</strong> — short-term help to build your ability to connect with supports. <strong>Support coordination</strong> — ongoing help to design and manage a mix of supports. <strong>Specialist support coordination</strong> — for complex situations that need a higher-skilled coordinator.</p>
<h2>Coordination vs plan management</h2>
<p>They are different funding lines and different jobs. A <em>plan manager</em> handles the money — paying providers and tracking budgets. A <em>support coordinator</em> handles the <em>strategy</em> — helping you choose and connect supports. Many participants have both.</p>
<p>A coordinator worth their funding leaves you more capable each plan, not more dependent.</p>
$html$,
 'standard', true, true, now()
),
(
 '3db2f3f3-58b7-444b-a559-8bce95368eec',
 'ndis-core-capacity-capital-supports-explained',
 '/knowledge/ndis-core-capacity-capital-supports-explained',
 'Core, Capacity Building and Capital: Your NDIS Budget Explained',
 'NDIS Budget Categories: Core vs Capacity Building vs Capital | Protector & Care',
 'Understand the three NDIS budget types — Core, Capacity Building and Capital — including which are flexible and which are not.',
 'The three NDIS budget types, what each pays for, and which dollars are flexible.',
 'Getting Started',
 5,
 '["Core is the most flexible budget and usually the largest.","Capacity Building is split into fixed sub-categories you generally cannot move between.","Capital is strictly for approved items like assistive technology or home mods."]'::jsonb,
 $html$
<p>Your NDIS funding is split into three budgets. Knowing which dollars are flexible — and which are locked — is the difference between a plan that stretches and one that runs out.</p>
<h2>Core supports</h2>
<p>The everyday budget: assistance with daily life, social and community participation, consumables and transport. Core is usually the largest budget and the most <strong>flexible</strong> — you can generally move funding between most Core sub-categories.</p>
<h2>Capacity Building</h2>
<p>Funding to build your skills and independence — support coordination, improved daily living (therapies), finding and keeping a job, and more. Capacity Building is divided into fixed sub-categories, and you generally <strong>cannot</strong> move money between them.</p>
<h2>Capital</h2>
<p>For higher-cost items: assistive technology, equipment, and home modifications. Capital is the <strong>least</strong> flexible — funds are tied to specific approved items and quotes.</p>
<h2>Why it matters</h2>
<p>A clear statement that shows exactly where each dollar sits — and warns you before a category runs low — is one of the main reasons participants choose plan management. Transparency isn't a feature; it's the point.</p>
$html$,
 'standard', true, true, now()
),
(
 '3db2f3f3-58b7-444b-a559-8bce95368eec',
 'how-to-choose-an-ndis-provider',
 '/knowledge/how-to-choose-an-ndis-provider',
 'How to Choose an NDIS Provider (Without the Sales Pitch)',
 'How to Choose an NDIS Provider — A Practical Checklist | Protector & Care',
 'A practical, no-pressure checklist for choosing an NDIS provider: registration, transparency, fit with your goals, and the questions to ask.',
 'A practical checklist for choosing a provider you can actually trust.',
 'Getting Started',
 5,
 '["Registration matters for some supports and management types — check it.","Ask how they handle conflicts of interest and pricing transparency.","A provider should fit your goals, not just fill their roster."]'::jsonb,
 $html$
<p>Choosing a provider shouldn't feel like being sold to. Here's a checklist that puts you in control.</p>
<h2>Check the basics</h2>
<ul>
<li>Are they a <strong>registered</strong> NDIS provider? (Required if you're agency-managed, and reassuring either way.)</li>
<li>Do they work under the NDIS Practice Standards, with worker screening, incident and complaints processes?</li>
</ul>
<h2>Ask about transparency</h2>
<ul>
<li>Will you get clear statements showing every charge against the price guide?</li>
<li>How do they handle <strong>conflicts of interest</strong> — for example, if they both coordinate and deliver supports?</li>
</ul>
<h2>Check the fit</h2>
<ul>
<li>Do they understand <em>your</em> goals, or are they filling a roster?</li>
<li>Can you change or leave without penalty?</li>
</ul>
<h2>The one question that reveals a lot</h2>
<p>"How do you make sure the supports you recommend are the best for me, not the best for you?" A provider with a real answer — published pricing, a neutral payment engine, documented conflict-of-interest handling — is one worth keeping. That neutrality is the reason Protector &amp; Care exists.</p>
$html$,
 'standard', true, true, now()
),
(
 '3db2f3f3-58b7-444b-a559-8bce95368eec',
 'getting-started-with-the-ndis',
 '/knowledge/getting-started-with-the-ndis',
 'Getting Started with the NDIS: From Access Request to First Plan',
 'Getting Started with the NDIS — Access, Planning, First Plan | Protector & Care',
 'A step-by-step guide to starting with the NDIS: checking eligibility, making an access request, the planning meeting, and using your first plan.',
 'A step-by-step path from eligibility to your first working plan.',
 'Getting Started',
 6,
 '["Check eligibility before you apply — age, residency and disability requirements.","Come to the planning meeting with goals and evidence.","Your first plan is a starting point — it can be adjusted at review."]'::jsonb,
 $html$
<p>Starting with the NDIS can feel like a maze. Broken into steps, it's manageable.</p>
<h2>1. Check you're eligible</h2>
<p>Generally you must be under 65 at application, an Australian citizen or permanent/special-category visa holder, and have a permanent and significant disability that affects daily life. If you're unsure, the "Am I eligible?" checklist on ndis.gov.au is the place to start.</p>
<h2>2. Make an access request</h2>
<p>You can call the NDIS or submit an Access Request Form, with evidence from your treating professionals about your disability and its impact.</p>
<h2>3. Prepare for planning</h2>
<p>The planning conversation shapes your funding. Come with clear <strong>goals</strong> (what you want to do or work towards) and evidence of the supports you need. Think in terms of daily life, community, health and work.</p>
<h2>4. Use your first plan</h2>
<p>Your plan lists your budgets. Decide how it's managed (plan-managed, self-managed or agency-managed), connect with providers, and start. It's a starting point — not the final word.</p>
<h2>5. Review and adjust</h2>
<p>Plans are reviewed periodically. If something isn't working or your needs change, that's when it's adjusted. Keeping good records through the year makes reviews far easier.</p>
$html$,
 'standard', true, true, now()
),
(
 '3db2f3f3-58b7-444b-a559-8bce95368eec',
 'ndis-plan-reviews-and-reassessments',
 '/knowledge/ndis-plan-reviews-and-reassessments',
 'NDIS Plan Reviews and Reassessments: What to Expect and How to Prepare',
 'NDIS Plan Reviews & Reassessments — How to Prepare | Protector & Care',
 'What happens at an NDIS plan reassessment, how to prepare, and how to evidence what worked and what needs to change.',
 'How reassessments work and how to walk in prepared, not anxious.',
 'Plan Reviews',
 5,
 '["A reassessment sets your next plan — evidence is everything.","Track what worked, what didn''t, and what changed across the year.","You can request a review early if your circumstances change significantly."]'::jsonb,
 $html$
<p>A plan reassessment (often just called a "review") is where your next plan is decided. Preparation is what turns it from stressful to straightforward.</p>
<h2>What happens</h2>
<p>You'll discuss how the current plan went, whether your goals changed, and what supports you need next. The outcome is a new plan with updated budgets.</p>
<h2>How to prepare</h2>
<ul>
<li>Look back at your <strong>goals</strong> — which did you progress, and what got in the way?</li>
<li>Gather <strong>evidence</strong> — therapy reports, provider notes, and anything showing a support worked (or didn't).</li>
<li>Note anything that <strong>changed</strong> — health, living situation, informal support.</li>
</ul>
<h2>If things change sooner</h2>
<p>You don't always have to wait. If your circumstances change significantly, you can request a review earlier.</p>
<h2>The quiet advantage of good records</h2>
<p>Participants who keep clean statements and service records all year walk into reassessments with a story the planner can act on. That's why we log every statement, agreement and decision — so the evidence is already there when you need it.</p>
$html$,
 'standard', true, true, now()
)
ON CONFLICT DO NOTHING;
