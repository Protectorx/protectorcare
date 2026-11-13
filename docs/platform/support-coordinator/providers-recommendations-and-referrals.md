---
title: Providers, recommendations and referrals
personas: [support_coordinator]
roles: []
modules: []
routes: [/entity?s=providers]
sources:
  - src/components/entities/sc/ScSections.tsx
  - src/components/entities/ScRecommendationHistory.tsx
  - src/components/entities/ScRecommendationDialog.tsx
  - src/components/ProviderChoicePanel.tsx
  - src/hooks/use-sc-workspace.ts
  - src/lib/sc-workspace.ts
  - src/lib/entity-sections.ts
  - src/pages/EntityPortal.tsx
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/components/AppSidebar.tsx
  - src/components/QueryError.tsx
  - src/hooks/use-entity-participant.ts
  - src/App.tsx
  - supabase/functions/score-sc-reasoning/index.ts
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260805091000_sc_affiliation_server_authoritative.sql
  - supabase/migrations/20260720040000_fairness_entity_wiring.sql
  - supabase/migrations/20260804102000_persona_audit_low_findings.sql
  - supabase/migrations/20260805092000_sc_recommendations_include_options.sql
  - supabase/migrations/20260928100000_sc_design.sql
  - supabase/migrations/20260926110000_sc_workspace.sql
  - supabase/migrations/20260926120000_pm_workspace.sql
covers: [SC-07, SC-08, SC-09]
gaps: [NEW-support-coordinator-41, NEW-support-coordinator-42, NEW-support-coordinator-43, NEW-support-coordinator-45]
status: current
last_verified: 444becf
---

# Providers, recommendations and referrals

This page is for support-coordination firms. The **Provider directory** section lists NDIS providers.
From it you send a provider a referral for a participant, and you recommend a choice of at least three
providers for a participant to choose from. Under **Recommendations sent** you see every recommendation
your firm has made, and you record the participant's choice when they tell you which provider they
picked. Nothing here books a service. A provider that isn't on ProtectorCare isn't contacted for you:
the referral is recorded and you contact them yourself.

## Recommend providers to a participant

### What it's for
Offer a participant a choice of at least 3 providers for a service, with your reasoning, so they can choose freely.
The server keeps the options, your reasoning and whether you disclosed a related provider, as evidence of a fair choice.

### Who can do this
- Any active member of a support-coordination firm, not only owners and admins. **Provider directory**
  is shown to everyone in a support-coordination firm.
- The participant must have engaged your firm for support coordination. The server refuses a
  recommendation for anyone else, and **Recommend providers** on **Participants** appears only for
  those participants.

### Before you start
- The participant has chosen your firm for support coordination. Only those participants are in the row of names on **Provider directory**.
- You have at least 3 different providers to offer. If one carries the **Affiliated** badge, tell the participant about the affiliation before you save.
- Your reasoning needs at least 40 characters and should be about this participant. If the participant has a portal login, they can read it there.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace, on a computer | Left-hand rail → **Provider directory**, or **Participants** → **Recommend providers** |
| Member of a firm without its own workspace, on a phone | Pick **Provider directory** in the **Section** picker at the top of the screen |
| Member of a firm with its own workspace | Sidebar → **Coordination** → **Provider directory** |

Page: `/entity?s=providers`

### Steps
1. Open **Provider directory**. `→ /entity?s=providers`
2. Click the participant's name in the row of names at the top.
3. Click **Recommend options**. The button ends with the participant's name.
4. Type the service in **Service type**.
5. Type the support category in **Category**.
6. Under **Provider options**, tick at least 3 providers. Type in **Filter providers…** to find one by name.
7. In **Reasoning**, write why these options suit this participant, in at least 40 characters.
8. Optional: click **Check reasoning with AI**, read the verdict, and improve your reasoning if it is flagged.
9. Optional: in **Excluded options note (optional)**, say why an obvious provider was left out.
10. If any option you ticked shows **Affiliated**, tick the box that starts "An affiliated provider is among the options".
11. Click **Save recommendation**.

### What you see after
- "Recommendation saved" — the window closes and the recommendation is kept with its options, your reasoning and whether you confirmed a disclosure.
- After you save, your reasoning is scored by AI. The result shows in the **Reasoning** column of **Recommendations sent**, or "not checked" if the scoring didn't run.
- If the participant has a portal login, they see the options and your full reasoning in their web portal under "Choose your provider", and can choose there. Saving doesn't send them a message, so tell them yourself.
- **Check reasoning with AI** shows "Specific & participant-centred", "Reads as generic" or "Looks templated", with a score and a list of issues. If the check can't run, an error message appears instead. The check is optional: you can still save.
- **Save recommendation** stays greyed out until you have ticked 3 providers, written 40 characters of reasoning and, if an affiliated provider is ticked, ticked the disclosure box.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {list}" | The list of providers in the window couldn't be loaded. | Click **Try again**. If it keeps happening, close the window and reload the page. |
| "not authorised for this participant" | Your firm's support-coordination engagement with this participant has ended, or your membership of the firm isn't active. | Reload the page. If the participant should still be yours, contact ProtectorCare support. |
| `affiliation_disclosure_required_before_save` | A provider you ticked was recorded as related to Protector & Care after the window opened, so the server needs the disclosure. | Close the window, open it again, tick the providers again and tick the disclosure box. |

### Rules behind it
- A recommendation needs at least 3 different providers. The server refuses fewer, or the same provider twice. — *Source:* `supabase/migrations/20260805091000_sc_affiliation_server_authoritative.sql` · `"IF v_distinct < 3 THEN RAISE EXCEPTION 'three_options_must_be_distinct_providers'; END IF;"`
- The reasoning needs at least 40 characters. The browser doesn't count spaces at the start or end; the server checks the length again. — *Source:* `src/components/entities/ScRecommendationDialog.tsx` · `"if (reasoning.trim().length < 40)"` ; `supabase/migrations/20260805091000_sc_affiliation_server_authoritative.sql` · `"RAISE EXCEPTION 'recommendation_reasoning_too_brief'"`
- *Affiliated* means Protector & Care records the provider as related to it (an umbrella or marketplace relationship). — *Source:* `supabase/migrations/20260720040000_fairness_entity_wiring.sql` · `"a.category IN ('umbrella_self','marketplace')"`
- The server works out for itself which options are affiliated, and refuses to save without the disclosure when any is. — *Source:* `supabase/migrations/20260805091000_sc_affiliation_server_authoritative.sql` · `"Server-derived affiliation, OR-ed with the caller"` ; `supabase/migrations/20260805091000_sc_affiliation_server_authoritative.sql` · `"IF v_affiliated > 0 AND NOT NEW.disclosure_shown THEN RAISE EXCEPTION 'affiliation_disclosure_required_before_save'; END IF;"`
- Only a member of a firm with an active support-coordination engagement with the participant can save one. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF NOT (v_is_staff OR v_is_member) THEN RAISE EXCEPTION 'not authorised for this participant'; END IF;"`
- A blank **Service type** is saved as "unspecified", and **Category** can be left blank. — *Source:* `src/components/entities/ScRecommendationDialog.tsx` · `"serviceType || "unspecified", _service_category: serviceCategory || null"`
- The AI verdict is advice only: whether you can save depends on the options, the reasoning length and the disclosure, never on the verdict. — *Source:* `src/components/entities/ScRecommendationDialog.tsx` · `"disabled={submit.isPending || selectedList.length < 3 || reasoning.trim().length < 40 || (anyAffiliated && !disclosure)}"`
- **Check reasoning with AI** needs at least 5 characters of reasoning. — *Source:* `src/components/entities/ScRecommendationDialog.tsx` · `"disabled={check.isPending || reasoning.trim().length < 5}"`
- The score made after saving is stored on the recommendation by the coordinator who made it. Scoring is best effort: if it fails, the recommendation is still saved and shows "not checked". — *Source:* `src/components/entities/ScRecommendationDialog.tsx` · `"Persist the authoritative AI score onto the new row (best-effort)."` ; `supabase/functions/score-sc-reasoning/index.ts` · `"if (recommendationId && isCoordinator) {"`
- If the AI flagged your reasoning, changing it before you save counts as accepting the critique, and saving it unchanged counts as overriding it. Either way your response is recorded to improve the check. — *Source:* `src/components/entities/ScRecommendationDialog.tsx` · `"if the AI flagged the reasoning and the SC revised it, the critique was"`
- The participant's web portal shows your reasoning in full. — *Source:* `src/components/ProviderChoicePanel.tsx` · `"{c.options_reasoning && ("`

### Not available
> After you save, each option shows as "Provider" instead of the provider's name, both under **Recommendations sent** and in the participant's portal (NEW-support-coordinator-41). Until this is fixed, name each provider in your **Reasoning**, in the order they appear in the list: the participant sees your reasoning in full.

> A new recommendation doesn't appear under **Recommendations sent** straight away. Reload the page to see it before you make another one (NEW-support-coordinator-42).

### Related
- [Record the participant's provider choice](#record-the-participants-provider-choice)
- Guide `sc-send-referral` · [Send a referral to a provider](#send-a-referral-to-a-provider)

### Help guide
```help-guide
id: sc-recommend-providers
version: 1
keywords: [recommend, recommend providers, providers, options, three options, 3 options, choice of providers, reasoning, check reasoning, affiliated, disclosure, conflict of interest, provider choice]
personas: [support_coordinator]
entitySection: providers
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=providers
```

## Record the participant's provider choice

### What it's for
Record which of the offered providers a participant chose when they tell you by phone or in person.
The choice is stamped as recorded by a coordinator, so it is never mistaken for one the participant made in their own portal.

### Who can do this
- Any active member of a support-coordination firm that coordinates the participant.
- **Recommendations sent** lists every recommendation your firm has made, but the server records a
  choice only for a participant your firm still coordinates.

### Before you start
- The participant has told you which provider they chose.
- The recommendation's row still shows option buttons in **Participant chose**.
- A recorded choice can't be changed, so be sure which provider it is before you click.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace, on a computer | Left-hand rail → **Provider directory** → **Recommendations sent**, below the provider cards |
| Member of a firm without its own workspace, on a phone | Pick **Provider directory** in the **Section** picker, then scroll to **Recommendations sent** |
| Member of a firm with its own workspace | Sidebar → **Coordination** → **Provider directory** → **Recommendations sent** |

Page: `/entity?s=providers`

### Steps
1. Open **Provider directory**. `→ /entity?s=providers`
2. Scroll down to **Recommendations sent**.
3. Find the participant's row. The newest recommendations are at the top.
4. In **Participant chose**, click the button for the provider they chose.

### What you see after
- "Participant's choice recorded." — the row shows the chosen provider's name, the date and "recorded by coordinator". The buttons are gone.
- If the provider is related to Protector & Care, the row also shows "related", and the server records a conflict-of-interest disclosure for the choice.
- At the top, **Awaiting a choice** goes down by one, and **Chose a related provider** goes up by one when the provider is related.
- A choice the participant made in their own portal shows "chosen by participant" instead.
- **Missing disclosure** counts recommendations with a related provider and no disclosure. When it isn't zero, the note under the table says "Recommendations marked NOT disclosed are a reportable conflict-of-interest gap."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "a choice is already recorded for this recommendation" | The participant chose in their portal, or someone in your firm recorded a choice, after your list loaded. | Reload the page to see the choice. A choice can't be changed: to offer a different choice, make a new recommendation. |
| "not authorised for this recommendation" | Your firm's support-coordination engagement with this participant has ended, or your membership of the firm isn't active. | Reload the page. If the participant should still be yours, contact ProtectorCare support. |
| "Couldn't load your recommendations: {message}" | The list couldn't be loaded. | Reload the page. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- The choice must be one of the options that were offered. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"that provider was not one of the options offered to the participant"`
- A choice is recorded once. Changing it means making a new recommendation, so the record can't be rewritten later. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"Changing one is a new recommendation, not an edit"`
- A choice you record is stamped as recorded by a coordinator; one the participant makes in their portal is stamped as theirs. — *Source:* `src/components/entities/ScRecommendationHistory.tsx` · `"_method: "recorded_by_coordinator","` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"WHEN v_is_participant THEN 'participant_portal'"`
- Choosing a related provider records a conflict-of-interest disclosure, and every choice goes into the audit log. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"'affiliated_provider_selected'"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"'participant_provider_choice', 'sc_recommendations',"`
- Only a member of a firm with an active support-coordination engagement with the participant can record the choice. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"RAISE EXCEPTION 'not authorised for this recommendation'"`
- **Recommendations sent** shows every recommendation made by anyone in a firm you are an active member of, not only the ones you made. — *Source:* `supabase/migrations/20260805092000_sc_recommendations_include_options.sql` · `"WHERE m.user_id = auth.uid() AND m.active AND m.entity_id = r.entity_id"`
- The option buttons are in the order the providers had in the recommendation window, which lists providers by name. — *Source:* `supabase/migrations/20260804102000_persona_audit_low_findings.sql` · `"ORDER BY p.entity_name;"` ; `src/components/entities/ScRecommendationDialog.tsx` · `"providers.filter((p) => selected[p.provider_id])"`
- Each option is saved with its name in a field the list doesn't read, so every button falls back to "Provider". — *Source:* `src/components/entities/ScRecommendationDialog.tsx` · `"provider_name: p.entity_name"` ; `src/components/entities/ScRecommendationHistory.tsx` · `"{o.name || "Provider"}"`

### Not available
> Each button in **Participant chose** reads "Provider" instead of the provider's name, and the row doesn't list the providers that were offered (NEW-support-coordinator-41). The buttons are in the order the providers had in the recommendation window, sorted by name. Click one only when you are sure which provider it is, because a choice can't be changed. If you aren't sure, contact ProtectorCare support.

### Related
- Guide `sc-recommend-providers` · [Recommend providers to a participant](#recommend-providers-to-a-participant)

## Send a referral to a provider

### What it's for
Send a provider a short summary of what a participant needs, once the participant has agreed to share their information with providers.
A provider on ProtectorCare is notified in the app. For any other provider the referral is recorded, and you contact them yourself.

### Who can do this
- Any active member of an active support-coordination firm that coordinates the participant. The server
  checks your membership, your firm and the engagement each time you send.

### Before you start
- The participant's consent to share their information with providers is on record. A consent limited to someone else, such as family or a plan manager, doesn't count, and neither does the referrer's word. Check the **Consents** row on **Participants**.
- Your firm hasn't referred this participant to this provider before. Once it has, the card shows **Referral sent ✓**.
- Know what the provider needs to know. The summary needs at least 5 characters and holds up to 2,000.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace, on a computer | Left-hand rail → **Provider directory** |
| Member of a firm without its own workspace, on a phone | Pick **Provider directory** in the **Section** picker at the top of the screen |
| Member of a firm with its own workspace | Sidebar → **Coordination** → **Provider directory** |

Page: `/entity?s=providers`

### Steps
1. Open **Provider directory**. `→ /entity?s=providers`
2. Click the participant's name in the row of names at the top.
3. Type part of the provider's name, address or email in **Search providers**.
4. On the provider's card, click **Send referral**. The card's tag shows **On the platform**, **Independent** or **Affiliated — disclose**.
5. In **Participant summary (what the provider needs to know)**, write what the provider needs to know.
6. Click **Send referral**.

### What you see after
- "Referral sent with consented participant summary" — the owners and admins of the provider's firm on ProtectorCare, and the provider's own linked logins, get a notification titled "New referral from a support coordinator". It names your firm and the participant and includes your summary.
- "Referral recorded — this provider isn’t on the platform yet, so contact them directly with the details shown" — nobody was notified. Use the email address and phone number on the provider's card.
- The button on the provider's card changes to **Referral sent ✓** for this participant.
- The notification has no link and is cut off at 1,000 characters, so put the most important details first.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No consent to share is on record for this participant — request it first." | There is no current consent to share the participant's information with providers. A consent limited to someone else, such as family or a plan manager, doesn't count, and neither does the referrer's word. | Ask the participant's provider to record the consent. You can ask for it from **Agreements & consents**. |
| "You referred this participant to that provider in the last 24 hours." | Someone in your firm sent this referral less than 24 hours ago, after your page loaded. | Reload the page. The card now shows **Referral sent ✓**. |
| "That provider is no longer in the directory." | The provider's record has been removed since the page loaded. | Reload the page and choose another provider. |
| "You don’t have access to this request." | Despite the wording, this means your firm no longer coordinates this participant, or your membership or your firm isn't active. | Reload the page. If the participant should still be yours, contact ProtectorCare support. |
| "Couldn’t load the provider directory." | The directory couldn't be loaded. | Reload the page. If it keeps happening, contact ProtectorCare support. |
| "No providers match." | No provider's name, address or email contains what you typed. With nothing typed, your firm isn't active, so the directory is empty. | Clear or change your search. If the list is empty with no search, contact ProtectorCare support. |

### Rules behind it
- Only a current consent to share information with providers (or with no one named) counts. A consent limited to someone else, such as family or a plan manager, doesn't, and neither does a referrer's attestation. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"coalesce(cc.source, '') <> 'referral_attestation'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"(cc.share_with_kind is null or cc.share_with_kind in ('provider', 'other'))"`
- You can refer only a participant your firm coordinates, through an active firm and an active membership. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"where pe.participant_id = _participant_id and pe.service_kind = 'sc' and pe.status = 'active'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"if v_entity is null then raise exception 'not_authorised'; end if;"`
- The server refuses a second referral of the same participant to the same provider from your firm within 24 hours. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"r.created_at > now() - interval '24 hours'"`
- The card shows **Referral sent ✓** once your firm has ever referred the participant to that provider, with no time limit. — *Source:* `src/components/entities/sc/ScSections.tsx` · `"const sent = !!forId && p.referred_participants.includes(forId);"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"coalesce((select array_agg(distinct r.participant_id) from public.sc_provider_referrals r"`
- Only owners and admins of the provider's firm are notified, plus logins linked to the provider record. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"left(v_msg, 1000), 'info', null, true);"` ; `supabase/migrations/20260926120000_pm_workspace.sql` · `"(not _admins_only or m.role in ('owner','admin'))"`
- A provider is *on the platform* when it has an active firm on ProtectorCare or logins linked to its record. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"exists (select 1 from public.business_entities be where be.provider_id = p.id and be.status = 'active')"`
- The directory is shown only to active members of an active support-coordination firm. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"b.entity_type = 'support_coordination' and b.status = 'active') then"`
- The directory shows 60 providers at a time, and the search looks at the name, address and email. — *Source:* `src/components/entities/sc/ScSections.tsx` · `"[p.entity_name, p.address, p.email].some((x) => x?.toLowerCase().includes(t))) : all).slice(0, 60)"`
- The summary needs at least 5 characters and holds up to 2,000. — *Source:* `src/components/entities/sc/ScSections.tsx` · `"summary.trim().length < 5"` ; `src/components/entities/sc/ScSections.tsx` · `"maxLength={2000}"`

### Not available
> Once your firm has referred a participant to a provider, that card's button stays on **Referral sent ✓** for the participant, even after the 24 hours the server waits before it accepts another referral. You can't send a follow-up referral to the same provider from here: contact the provider directly (NEW-support-coordinator-43).
>
> "Referral recorded — this provider isn’t on the platform yet, so contact them directly with the details shown" appears whenever nobody was notified. That includes a provider that is on ProtectorCare but has no active owner or admin to notify. Either way, contact the provider directly (NEW-support-coordinator-45).

### Related
- Guide `sc-recommend-providers` · [Recommend providers to a participant](#recommend-providers-to-a-participant)
- [Chase an agreement or request a consent](agreements-approvals-and-job-board.md#chase-an-agreement-or-request-a-consent) (guide `sc-chase-agreement`): ask the participant's provider for a consent from **Agreements & consents**.

### Help guide
```help-guide
id: sc-send-referral
version: 1
keywords: [referral, send referral, refer provider, refer, provider referral, consent to share, referral sent, provider directory, participant summary]
personas: [support_coordinator]
entitySection: providers
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=providers
```
