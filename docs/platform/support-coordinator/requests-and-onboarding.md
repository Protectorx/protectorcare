---
title: Requests for service and onboarding
personas: [support_coordinator]
roles: []
modules: []
routes: [/entity?s=rfs, /entity?s=participants, /entity?s=onboarding]
sources:
  - src/components/entities/sc/ScWorkspaceSections.tsx
  - src/lib/entity-sections.ts
  - src/lib/sc-workspace.ts
  - src/pages/EntityPortal.tsx
  - src/components/entities/sc/ScSections.tsx
  - src/hooks/use-sc-workspace.ts
  - src/components/entities/sc/ScApprovalsSections.tsx
  - src/components/plan-extraction/PlanExtractPanel.tsx
  - src/lib/plan-extraction.ts
  - supabase/functions/ai-assistant/index.ts
  - supabase/migrations/20260926110000_sc_workspace.sql
  - supabase/migrations/20260928100000_sc_design.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - src/components/entities/ParticipantEngagementsTab.tsx
  - supabase/migrations/20260720030000_entity_portal_firewall.sql
  - src/lib/query-errors.ts
covers: [SC-02, SC-03, SC-04, SC-05]
gaps: [NEW-support-coordinator-11, NEW-support-coordinator-21, NEW-support-coordinator-22, NEW-support-coordinator-23]
status: current
last_verified: 444becf
---

# Requests for service and onboarding

This is where your support-coordination firm takes people on. The RFS inbox holds requests for
service ([RFS](../_glossary.md#rfs)). Referrals from providers on ProtectorCare arrive there by
themselves. PACE requests for service and My Aged Care referrals don't: ProtectorCare has no connection
to PACE or My Aged Care, so you log each one you are sent, and nothing you do here is sent back to them.
When you accept a request, or onboard a client who came to you directly, the person goes onto the
Onboarding board, where you track consent, the service agreement and bookings until they are active.
The board is your firm's own record. Only an accepted provider referral links the person to your firm;
anyone else appears under Participants once Protector & Care records your firm as their support coordinator.

## Accept or decline a request for service

### What it's for
Take on a person referred to your firm, or turn the request down with a reason.
Provider referrals arrive in your RFS inbox by themselves. Requests you log or import wait there too.

### Who can do this
- Any active member of an approved support-coordination firm, whatever their role in the firm. The RFS
  inbox is listed only for support-coordination firms, and the server checks that your membership and
  your firm are both active before it records a decision.

### Before you start
- Your firm must be approved. Until it is, the portal shows only your firm's onboarding form.
- Only a request tagged **New** can be accepted or declined.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace | Left-hand rail → **RFS inbox**. When there are new requests, a number beside it counts them. On a phone, pick **RFS inbox** from the section list at the top of the screen. |
| Member of a firm with its own workspace | Sidebar → **Coordination** → **RFS inbox** |
| Either | On **Home**, click the **new requests** count. |

Page: `/entity?s=rfs`

### Steps
1. Open **RFS inbox**. `→ /entity?s=rfs`
2. Read the card tagged **New**. Its first line says where the request came from and when it arrived; the lines under the name show the plan dates, amounts, region and what was asked for.
3. To take the person on, click **Accept — start onboarding**.
4. To turn the request down instead, click **Decline**.
5. Type your reason in the box under **Reason**. The label says whether the reason goes to the referring provider or is only recorded with the request.
6. Click **Decline** in the dialog.

### What you see after
- "Accepted — added to the onboarding board" — the card stays in the inbox tagged **Accepted**, and the person appears on the **Onboarding board** in the **Referral** column.
- "Declined — the referring provider is notified with your reason" — shown for a provider referral. The request moves to the **Declined** list with your reason.
- "Declined — the reason is recorded with the request" — shown for a request you logged or imported. Nobody is told, so let the NDIA, My Aged Care or the family know through their own channel.
- When you accept a provider referral, your firm becomes the participant's support coordinator, the person appears under **Participants**, and whoever made the referral gets the notification "Support coordination referral accepted". If you decline it, they get "Support coordination referral declined" with your reason.
- Accepting a request you logged or imported puts the person on the board only. It doesn't create a participant record or link them to your firm.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Someone in your team has already decided this request." | Another member of your firm accepted or declined it first. | Reload the page to see what they decided. |
| "You don’t have access to this request." | Your membership of the firm, or the firm itself, is no longer active. | Ask your firm's owner to check your membership, or contact Protector & Care. |
| "Couldn’t load requests: {reason}" | The inbox couldn't be loaded. | Reload the page. If it keeps happening, contact Protector & Care. |

### Rules behind it
- Only an active member of an active support-coordination firm can see or decide the firm's requests. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"where m.entity_id = _entity_id and m.user_id = _uid and m.active"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"if not public._is_sc_member(r.entity_id, v_uid) then raise exception 'not_authorised'; end if;"`
- Only a request that is still new can be decided, so the first decision in your team stands. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"if r.status <> 'new' then raise exception 'already_decided'; end if;"`
- A decline needs a reason. The dialog's **Decline** stays greyed out until the box has text, and the server refuses a blank reason. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"disabled={!reason.trim() || decide.isPending}"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"if nullif(btrim(_notes), '') is null then raise exception 'reason_required'; end if;"`
- Only a provider referral carries a participant record. Accepting one makes your firm the participant's support coordinator and ends any other firm's active support-coordination link for that participant. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"if r.source = 'tenant_referral' and r.participant_id is not null then"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"where participant_id = r.participant_id and service_kind = 'sc' and status = 'active' and entity_id <> r.entity_id;"`
- The decision is sent, as a ProtectorCare notification, only to the person who made a provider referral. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"perform public._notify_user(r.tenant_id, r.created_by, 'Support coordination referral declined',"`
- Provider referrals come from the provider's own staff, who refer a participant to your firm. A participant can have only one open referral with your firm at a time. — *Source:* `src/components/entities/ParticipantEngagementsTab.tsx` · `"refer.mutate({ participantId: c.id, entityId: e.id })"` ; `supabase/migrations/20260926110000_sc_workspace.sql` · `"create unique index if not exists scr_one_open_referral_idx"`
- The inbox shows every new request, then the 10 most recently accepted ones. Declined requests stay in the **Declined** list for 60 days. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"const cards = [...open, ...accepted.slice(0, 10)];"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"or r.decided_at > now() - interval '60 days')"`

### Not available
> **Accept — start onboarding** on a request you logged or imported puts the person on the **Onboarding board** only. It doesn't create a participant record or link them to your firm, and nothing links the card to a participant later, so the card can reach **Active** while the person never appears under **Participants**. Ask Protector & Care to record your firm as their support coordinator. (NEW-support-coordinator-21)

### Related
- [Log a PACE RFS or My Aged Care referral](#log-a-pace-rfs-or-my-aged-care-referral)
- [Move a client along the onboarding board](#move-a-client-along-the-onboarding-board)
- [Check why a participant or a detail isn't shown](participants-and-budgets.md#check-why-a-participant-or-a-detail-isnt-shown)
- Guide `sc-log-rfs` · Guide `sc-onboarding-board`

### Help guide
```help-guide
id: sc-accept-request
version: 1
keywords: [request for service, rfs, referral, accept, decline, rfs inbox, accept referral, decline referral, provider referral]
personas: [support_coordinator]
entitySection: rfs
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=rfs
```

## Log a PACE RFS or My Aged Care referral

### What it's for
Record a PACE request for service or a My Aged Care referral you were sent outside ProtectorCare, so it sits in your RFS inbox.
You can log a self or family referral the same way. Logging only records what you were sent: nothing goes
to the NDIA or My Aged Care.

### Who can do this
- Any active member of an approved, active support-coordination firm. **+ Log a request** is shown only
  when your firm is active, and the server makes the same check.

### Before you start
- Your firm must be approved and active.
- Have the request in front of you: the person's name is required, and everything else is optional.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace | Left-hand rail → **RFS inbox**. On a phone, pick **RFS inbox** from the section list at the top of the screen. |
| Member of a firm with its own workspace | Sidebar → **Coordination** → **RFS inbox** |

Page: `/entity?s=rfs`

### Steps
1. Open **RFS inbox**. `→ /entity?s=rfs`
2. Click **+ Log a request**.
3. In **Received from**, choose **NDIA RFS (PACE)**, **My Aged Care referral** or **Self / family referral**.
4. Type the **Person’s name**.
5. Type the **NDIS number** (for a My Aged Care referral, the **Aged care ID**) and the **Reference (RFS or referral code)**, if you have them.
6. Enter **Plan start** and **Plan end**.
7. Type the amounts in **Core $** and **Capacity Building $**, and choose the **Funding** type if the request states it.
8. Type the **Region**, and choose **Yes** or **No** in **Consent to share** if the request says.
9. Describe the request in **What was requested**.
10. Click **Add to inbox**.

### What you see after
- "Request logged in your inbox" — the dialog closes and the request appears in the **RFS inbox** tagged **New**.
- Accept or decline it like any other request. A decision on a request you logged is recorded only in ProtectorCare.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "The plan end is before its start." | **Plan end** is earlier than **Plan start**. **Add to inbox** stays greyed out. | Check both dates against the request. |
| "Amounts must be numbers." | **Core $** or **Capacity Building $** holds something other than a plain number, such as a $ sign or a comma. **Add to inbox** stays greyed out. | Type digits only, for example with a decimal point for cents. |
| "You don’t have access to this request." | The server refused it: your membership of the firm, or the firm itself, is no longer active. | Ask your firm's owner to check your membership, or contact Protector & Care. |

### Rules behind it
- You can log only an NDIA RFS (PACE), a My Aged Care referral or a self or family referral. Provider referrals arrive by themselves. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"if _source not in ('ndia_rfs','mac_referral','self_referral') then raise exception 'invalid_source'; end if;"`
- There is no connection to PACE or My Aged Care: logging records what your firm was sent. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"there is no PACE / MAC API; the firm records what it was sent"`
- **Add to inbox** stays greyed out until the name has at least 2 characters, the plan end isn't before the start and the amounts are numbers. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"disabled={f.name.trim().length < 2 || datesBad || amountBad || log.isPending}"`
- The server keeps the name to 2–120 characters, the reference to 60, the region to 80 and the details to 4,000. Amounts can't be negative. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"check (length(btrim(participant_name)) between 2 and 120)"` ; `supabase/migrations/20260926110000_sc_workspace.sql` · `"check (region is null or length(region) <= 80)"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"check (core_budget is null or core_budget >= 0)"`
- A logged request isn't linked to any participant record, even after you accept it. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"insert into public.sc_service_requests (entity_id, participant_name, source, reference, plan_start, plan_end, region, details,"`

### Not available
> The **RFS inbox** description reads "Requests for service from the NDIA (PACE payloads) and My Aged Care referrals.", and the text at the top of the inbox says logging puts a request "on the onboarding board". Neither happens by itself: ProtectorCare has no connection to PACE or My Aged Care, so you log each one, and a logged request reaches the **Onboarding board** only when you accept it. (NEW-support-coordinator-22)

### Related
- [Accept or decline a request for service](#accept-or-decline-a-request-for-service)
- [Import referrals or export your caseload](#import-referrals-or-export-your-caseload) (to add many requests at once)
- Guide `sc-accept-request`

### Help guide
```help-guide
id: sc-log-rfs
version: 1
keywords: [log request, pace, my aged care, referral, mac referral, log rfs, ndia rfs, self referral, family referral, add to inbox]
personas: [support_coordinator]
entitySection: rfs
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=rfs
lead: Logging records the request in ProtectorCare only. Nothing is sent to the NDIA or My Aged Care.
```

## Onboard a client yourself

### What it's for
Put a person who came to your firm directly onto your Onboarding board, without a request for service.
You can have ProtectorCare read their details from the NDIS plan or referral, and check them before
anything is saved.

### Who can do this
- Any active member of an approved, active support-coordination firm. **+ Onboard client** is shown only
  when your firm is active, and the server makes the same check.

### Before you start
- Your firm must be approved and active.
- To have the details read for you, have the plan or referral as a PDF or Word (.docx) file with real text in it, not a scan.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace | Left-hand rail → **Participants**. On a phone, pick **Participants** from the section list at the top of the screen. |
| Member of a firm with its own workspace | Sidebar → **Coordination** → **Participants** |

Page: `/entity?s=participants`

### Steps
1. Open **Participants**. `→ /entity?s=participants`
2. Click **+ Onboard client** at the top of the page.
3. To have the details read for you, choose the file in **NDIS plan or referral (PDF or DOCX)** and wait until the reading message goes away.
4. Check every field the plan filled in, then complete **Participant name** and **NDIS number / Aged care ID**.
5. Under **Funding**, choose **Plan-managed**, **NDIA-managed**, **Self-managed** or **Aged care**.
6. Enter **Plan start** and **Plan end**.
7. Add or correct anything else in **Supports & notes**.
8. Click **Onboard participant**.

### What you see after
- "Onboarding started — the client is on your Onboarding board" — the dialog closes and the person's card sits in the **Referral** column, marked **Onboarded by you**. It doesn't appear in the RFS inbox.
- The person isn't added under **Participants**: onboarding here creates no participant record and doesn't link them to your firm. They appear there once Protector & Care records your firm as their support coordinator.
- After a plan is read: "Extracted from {file} — review every field below. Nothing is saved until you confirm." It also shows how confident the reading was and any fields it was unsure about.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{file} is attached, but only PDF and DOCX plans can be read automatically — enter the details below by hand." | The file isn't a PDF or a Word (.docx) file, for example a photo. | Type the details yourself. |
| "Could not read any text from the plan. Try a text-based PDF/DOCX, or enter the details by hand." | The file has no text in it, for example a scanned plan. | Type the details yourself. |
| "Rate limit exceeded. Please try again later." | Too many plans were read in a short time, or your organisation's AI allowance is used up. | Wait a minute and choose the file again, or type the details yourself. |
| "AI extraction returned no data. Enter the details by hand, or try again shortly." | The reading service didn't answer. | Try again shortly, or type the details yourself. |
| "AI extraction returned an invalid format. Enter the details by hand." | The answer couldn't be used. | Type the details yourself, or choose the file again. |
| "The plan end is before its start." | **Plan end** is earlier than **Plan start**. **Onboard participant** stays greyed out. | Check both dates against the plan. |
| "You don’t have access to this request." | The server refused it: your membership of the firm, or the firm itself, is no longer active. | Ask your firm's owner to check your membership, or contact Protector & Care. |

### Rules behind it
- The server checks that you are an active member of an active support-coordination firm, then puts the person on the board as already accepted, at the Referral stage. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"'accepted', 'referral', v_uid, now(), v_uid)"`
- **Participants** lists only people with an active link to your firm. The link is made when you accept a provider's referral, or when Protector & Care, which holds your firm's record, records your firm as the participant's support coordinator. — *Source:* `supabase/migrations/20260720030000_entity_portal_firewall.sql` · `"JOIN public.participant_engagements pe ON pe.entity_id = b.id AND pe.status = 'active'"` ; `src/components/entities/ParticipantEngagementsTab.tsx` · `"set_participant_engagement"` ; `supabase/functions/register-business-entity/index.ts` · `"Attach to the platform/umbrella tenant"`
- The request holds only the name, number, funding, plan dates and notes. No participant record is created and the plan file isn't kept. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"insert into public.sc_service_requests (entity_id, participant_name, source, participant_number, funding_type, plan_start, plan_end,"` ; `src/components/plan-extraction/PlanExtractPanel.tsx` · `"nothing is saved until they press the dialog's own submit button"`
- Only PDF and Word (.docx) files are read. Their text, up to the first 18,000 characters, is sent to ProtectorCare's AI assistant. — *Source:* `src/components/plan-extraction/PlanExtractPanel.tsx` · `"if (!lower.endsWith(".pdf") && !lower.endsWith(".docx")) {"` ; `src/lib/plan-extraction.ts` · `"export const MAX_EXTRACTION_CHARS = 18000;"`
- What the plan gives replaces the name, number, funding and dates you typed; anything the plan doesn't give keeps what you typed. **Supports & notes** is replaced by a summary of the supports, goals, plan manager and support coordinator named in the plan, plus its notes, up to 4,000 characters. — *Source:* `src/components/entities/sc/ScSections.tsx` · `"name: data.client_name || cur.name,"` ; `src/lib/plan-extraction.ts` · `"export function supportsSummary(p: ExtractedData): string {"`
- For a firm without its own workspace, plan reading runs on ProtectorCare's own AI connection and is limited to 10 reads a minute for the firm. — *Source:* `supabase/functions/ai-assistant/index.ts` · `"_window_seconds: 60, _max_count: 10"`
- **Onboard participant** stays greyed out until the name has at least 2 characters and the plan end isn't before the start. — *Source:* `src/components/entities/sc/ScSections.tsx` · `"disabled={f.name.trim().length < 2 || datesBad || onboard.isPending}"`

### Not available
> Onboarding a client here doesn't create a participant record or link them to your firm, although the message reads "Onboarding started — the client is on your Onboarding board". Nothing links the card to a participant later. Until Protector & Care records your firm as their support coordinator, the person isn't under **Participants**, **Plan & budgets**, **Goals** or **Case notes**. (NEW-support-coordinator-21)

### Related
- [Move a client along the onboarding board](#move-a-client-along-the-onboarding-board)
- [Accept or decline a request for service](#accept-or-decline-a-request-for-service)
- [Check why a participant or a detail isn't shown](participants-and-budgets.md#check-why-a-participant-or-a-detail-isnt-shown)
- Guide `sc-onboarding-board`

### Help guide
```help-guide
id: sc-onboard-client
version: 1
keywords: [onboard client, new participant, new client, onboard participant, ndis plan, read plan, referral document]
personas: [support_coordinator]
entitySection: participants
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=participants
lead: This puts the person on your Onboarding board only. They appear under Participants once Protector & Care records your firm as their support coordinator.
```

## Import referrals or export your caseload

### What it's for
Bring requests from another system into your RFS inbox from a CSV file, or download your caseload as a CSV file.
Each imported row becomes a new request that you accept or decline. The export lists the participants
linked to your firm, with their plan and budget totals.

### Who can do this
- Import: any active member of an approved, active support-coordination firm. **Import records** is shown
  only when your firm is active.
- Export: any member of a support-coordination firm. The file lists the participants with an active
  link to any firm you are an active member of.

### Before you start
- To import, save the list as a CSV file whose first row holds the column names, with a `Name` column.
- Optional columns are `Source`, `NDIS number`, `Plan start`, `Plan end`, `Region` and `Details`. Write dates as YYYY-MM-DD.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace | Left-hand rail → **Participants**. On a phone, pick **Participants** from the section list at the top of the screen. |
| Member of a firm with its own workspace | Sidebar → **Coordination** → **Participants** |

Page: `/entity?s=participants`

### Steps
1. Open **Participants**. `→ /entity?s=participants`
2. To import, click **Import records** at the top of the page.
3. Choose your CSV file. The import starts straight away.
4. To export instead, click **Export caseload**. Your browser downloads a file named with today's date.

### What you see after
- "Import complete — {count} request{s} added to your RFS inbox" — each row is a new request tagged **New** in the **RFS inbox**. Its details end with "(imported)", or read "Imported from another system" when the row had none.
- "Caseload export ready — {rows} row{s} (CSV)" — the file has the columns Participant, Service, Engaged since, Plan start, Plan end, Funding, Plan total, Spent and Committed.
- People who are only on your RFS inbox or Onboarding board aren't in the export: it lists participants linked to your firm.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Add a “Name” column." | The first row of the file has no column the import recognises as the name. | Name the column `Name` and import again. |
| "The file is empty." | The file has no rows at all. | Check you chose the right file. |
| "Row {n}: no name." | That row's name is empty or shorter than 2 characters. The row is skipped; the others are imported. | Add the name and import that row again. |
| "Row {n}: dates must be YYYY-MM-DD." | A plan date on that row is written another way. The row is skipped. | Rewrite the date, for example as year-month-day with leading zeros. |
| "Row {n}: plan end is before its start." | The plan end on that row is earlier than the plan start. The row is skipped. | Correct the dates and import that row again. |
| "You don’t have access to this request." | The server refused a row because your membership of the firm, or the firm itself, is no longer active. Rows before it are already in your inbox. | Ask your firm's owner to check your membership, or contact Protector & Care. |
| "Couldn’t export the caseload." | The export failed. When the server gives a reason, you see that reason instead. | Try **Export caseload** again. If it keeps failing, contact Protector & Care. |

### Rules behind it
- A column is recognised by its name, ignoring capitals: the name column may also be called Participant, Participant name or Full name. — *Source:* `src/lib/sc-workspace.ts` · `"name: idx("name", "participant", "participant name", "full name"),"`
- A `Source` containing "aged" or "mac" makes a My Aged Care referral, one containing "self" or "family" a self or family referral, and anything else an NDIA RFS. — *Source:* `src/lib/sc-workspace.ts` · `"/aged|mac/.test(src) ? "mac_referral" : /self|family/.test(src) ? "self_referral" : "ndia_rfs""`
- Rows with a problem are skipped and reported, never guessed at. Row numbers count the column-name row as row 1, and only the first 3 problems are shown. — *Source:* `src/lib/sc-workspace.ts` · `"Bad rows are reported, never guessed at."` ; `src/components/entities/sc/ScSections.tsx` · `"errors.slice(0, 3)"`
- Rows are added one at a time. If the server refuses one, the import stops there: the rows before it stay in your inbox and the rest aren't added. — *Source:* `src/hooks/use-sc-workspace.ts` · `"for (const r of rows) { await rpc<string>("log_sc_request", logRequestArgs(r)); done++; }"`
- An imported request carries the name, source, number, plan dates, region and details only. — *Source:* `src/components/entities/sc/ScSections.tsx` · `"Imported from another system"`
- The export lists each participant with an active link to a firm you are an active member of, one row per firm. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"JOIN public.participant_engagements pe ON pe.entity_id = b.id AND pe.status = 'active'"`

### Not available
> If the server refuses a row partway through an import, for example a date that has the right pattern but doesn't exist, the import stops at that row and the message is the server's own wording. Check the **RFS inbox** to see which rows arrived before you import the rest again. (NEW-support-coordinator-23)

### Related
- [Log a PACE RFS or My Aged Care referral](#log-a-pace-rfs-or-my-aged-care-referral) (one request at a time)
- [Accept or decline a request for service](#accept-or-decline-a-request-for-service)
- Guide `sc-log-rfs`

### Help guide
```help-guide
id: sc-import-export-caseload
version: 1
keywords: [import, export, csv, caseload, import records, export caseload, spreadsheet, another system]
personas: [support_coordinator]
entitySection: participants
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=participants
```

## Move a client along the onboarding board

### What it's for
Track each person you have taken on through referral, consent, agreement, service booking and active by moving their card across the Onboarding board.
The board is your firm's record of where each person is up to. Moving a card changes nothing else.

### Who can do this
- Any active member of an approved, active support-coordination firm. The server checks your membership
  and your firm before it saves a move.

### Before you start
- The person must be on the board: accept their request in the RFS inbox, or onboard them from Participants.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace | Left-hand rail → **Onboarding board**. On a phone, pick **Onboarding board** from the section list at the top of the screen. |
| Member of a firm with its own workspace | Sidebar → **Coordination** → **Onboarding board** |

Page: `/entity?s=onboarding`

### Steps
1. Open **Onboarding board**. `→ /entity?s=onboarding`
2. Drag the person's card to another column: **Referral**, **Consent**, **Agreement**, **Service booking** or **Active**.
3. To use the keyboard instead, click the card (or Tab to it) and press the right arrow key to move it one column on, or the left arrow key to move it one column back.

### What you see after
- "Moved to {stage}" — the card is saved in its new column.
- A card for a provider-referred participant shows what their record is still missing before the next column: "No consent is recorded for this participant yet.", "No signed service agreement is on file yet." or "No supports are booked yet." You can still move it.
- Card tags: **New** (at Referral, within 3 days), **Awaiting consent**, **Docs complete** (consent and a signed agreement are on record) and **Complete** (in Active).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "You don’t have access to this request." | The server refused the move: your membership of the firm, or the firm itself, is no longer active. The card goes back to its column. | Ask your firm's owner to check your membership, or contact Protector & Care. |
| "Nothing is onboarding. Accept a request in the RFS inbox, or onboard a client from Participants." | No one is on the board yet, or the board couldn't be read. When it couldn't be read, the pop-up "Couldn't load some data on this page" appears as well. | Refresh the page and check the **RFS inbox** before you accept or onboard anyone again. If the board is still empty, accept a request in the **RFS inbox**, or use **+ Onboard client** on **Participants**. |
| "Couldn't load some data on this page" | The board couldn't be read, so it may look empty when it isn't. The line under the message gives the reason and warns that what you see may be incomplete. | Refresh the page before you accept or onboard anyone again. If it keeps happening, contact Protector & Care support and quote the message. |

### Rules behind it
- Only an accepted request can move, and it can move to any column in any order. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"if r.status <> 'accepted' then raise exception 'not_accepted'; end if;"`
- A missing step is flagged but never blocks a move, because instruments may be on paper. — *Source:* `src/lib/sc-workspace.ts` · `"Moving past a stage whose evidence is missing is allowed (paper instruments happen) but flagged."`
- Only provider-referred participants have a record to check, so requests you logged, imported or onboarded yourself show no warnings and never show **Awaiting consent** or **Docs complete**. — *Source:* `src/lib/sc-workspace.ts` · `"if (!r.participant_id) return null;"`
- Consent counts only when an active consent to share information is on record that isn't limited to family or a plan manager, and isn't just the referrer's word. A signed service agreement counts as the agreement, and any shift that isn't cancelled counts as a booking. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"and coalesce(cc.source, '') <> 'referral_attestation'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"(cc.share_with_kind is null or cc.share_with_kind in ('provider', 'other'))"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"and s.status not in ('cancelled')),"`
- The card lands in its new column straight away. If the server refuses the move, it goes back. — *Source:* `src/hooks/use-sc-workspace.ts` · `"The card lands in its new column straight away; the server confirms or the list refetches."`
- While a card is at Referral, it is tagged **New** for 3 days after the request was accepted or the person was onboarded. — *Source:* `src/lib/sc-workspace.ts` · `"now.getTime() - since < 3 * 86400000"`
- The board has no error message of its own: when the requests can't be read, it shows its empty message, and only the app-wide pop-up says a read failed. — *Source:* `src/components/entities/sc/ScWorkspaceSections.tsx` · `"const { data = [], isLoading } = useScRequests();"` ; `src/lib/query-errors.ts` · `"return !meta.errorInline;"`

### Not available
> When the board can't be read, it shows "Nothing is onboarding. Accept a request in the RFS inbox, or onboard a client from Participants.", just as when no one is on it. The only sign of the failure is the pop-up "Couldn't load some data on this page". Refresh the page before you accept or onboard anyone again, or you may create a second card for the same person. (NEW-support-coordinator-11)

### Related
- [Accept or decline a request for service](#accept-or-decline-a-request-for-service)
- [Onboard a client yourself](#onboard-a-client-yourself)
- Guide `sc-accept-request` · Guide `sc-onboard-client`

### Help guide
```help-guide
id: sc-onboarding-board
version: 1
keywords: [onboarding board, stage, consent, agreement, service booking, move card, drag, onboarding stage]
personas: [support_coordinator]
entitySection: onboarding
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=onboarding
```
