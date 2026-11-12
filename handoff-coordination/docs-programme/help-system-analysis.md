# In-app help system: how its knowledge is stored and used (repo `/home/claude/protectorcare-docs` @ 681b95a)

I read the files only and changed nothing. I ran `npx vitest run` on `help-guides`, `help-capabilities`, `help-library-honesty` and `help-screens`: **233 tests passed**.

**Childcare:** nothing in the help system mentions childcare. `/settings/educator-qualifications` is in `src/App.tsx`, but no guide or capture screen uses it. I skipped it.

**Correction to the brief:** the library has **26 guides, not 31** (20 desktop, 6 mobile). `HELP_LIBRARY_VERSION = 2`, and the guides carry 117 `checks` entries. There is also a second, separate set of worker help content (11 articles plus FAQs, described in §6). The assistant does not use it and no test covers it.

---

## 1. Guide schema and the rules the tests enforce

### Schema (`src/lib/help/guides.ts`)

- **`HelpGuide` fields:**
  - `id`
  - `version`
  - `title`
  - `summary`
  - `keywords[]`
  - `roles: HelpRole[]`
  - `modules[]` (module ids)
  - `surface: "desktop" | "mobile"`
  - `route`
  - `lead?` (one line shown above the steps)
  - `steps: {text, route?}[]` (`route` gives the step a "Take me there" link)
  - `notes?[]`
  - `checks: {file, text}[]`
- **`HelpRole`** is `"platform_admin" | "company_admin" | "manager" | "employee" | "viewer"`. These are web `user_roles` only. There is no persona field.
- **Role shorthands:**
  - `STAFF` = all five roles
  - `MANAGERS` = platform_admin, company_admin, manager
  - `ADMINS` = platform_admin, company_admin
- **Rendering** (`GuideCard` in `src/components/help/HelpAssistant.tsx`):
  - title and summary
  - `lead` in a grey box
  - numbered steps, each with a **Take me there** link when it has a `route`
  - `notes`
  - a **Take me there** button
  - "Was this helpful?" thumbs, which call `submit_help_guide_feedback(_guide_id, _guide_version, _library_version, _helpful, _surface:"desktop", _query)`
  - after a vote: "Thanks — glad it helped." or "Thanks — we'll use that to improve this guide."

### Rules in `src/test/help-guides.test.ts`

| Rule | Exactly how it is checked |
|---|---|
| Library size | `HELP_LIBRARY_VERSION >= 1`. At least 15 guides. |
| id | Matches `^[a-z0-9][a-z0-9-]{1,79}$` (the same as the DB `help_guide_feedback_guide_chk`). Unique. |
| version | An integer ≥ 1. DB `help_guide_feedback_versions_chk` allows 1–10000. |
| Text lengths | Title > 5 characters. Summary > 10. At least 1 keyword. At least 1 role, each in `HELP_ROLES`. At least 2 steps, each > 5 characters. |
| Surface | `mobile` ⇒ the route starts `/m/` **and** `roles` is exactly `["employee"]`. `desktop` ⇒ the route does not start `/m/`. |
| checks | At least 1 per guide. **Every `{file, text}` must exist, and the raw source of `file` must contain `text`.** This is a substring match, so text must be written as it appears in source (for example `Profile &amp; settings`, `" Install</>"`, `'<TabsTrigger value="security">Security</TabsTrigger>'`). |
| modules | Each one must be in `MODULE_REGISTRY`. |
| Links resolve | The guide `route` and every step `route` (path before `?`) must be a `<Route path=…>` in `src/App.tsx`. Relative paths are read as `/m/<path>`. |
| Role gate | Desktop guides only. The test parses the route line: `roles={MANAGER_ROLES}` or `requiredRoles|roles={[…]}`. Every guide role must be admitted. Mobile guides are skipped (PIN session). |
| Module gate | If the route has a `moduleId` that is **not core**, `g.modules` must contain it. Core modules are exempt: `settings`, `app-store`, `client-management`, `worker-portal`, `dashboard`, `admin`, `install`. |
| Deep-linked tabs | Checked for two pages only. `/settings?tab=x` needs `value="x"` in `Settings.tsx`. `/client-management?tab=x` needs `id: "x"` in `ClientManagement.tsx`. No other page's tabs are checked. |
| Filtering tests | An employee sees account guides but not manager guides. A manager sees module guides only when the module is on. `enabledModules: null` hides module guides. A platform admin sees every desktop guide. auditor, client and family see none. The phone gets only mobile guides (more than 3). |
| Search pins | 12 question → top-guide pairs (for example "how to add rates" → `add-prices`, "activate two-factor" → `turn-on-mfa`). "what is the weather in Perth" → no result. Tests also cover redaction and the AI picker's catalogue handling. |

### Versioning

- The rule ("bump `version` when steps change, bump `HELP_LIBRARY_VERSION` when guides are added or removed") is **only a comment. No test enforces it.**
- Feedback is unique per `(user_id, guide_id, guide_version)`, so changing steps without bumping the version mixes old votes in with new.
- Misses and feedback also store `library_version`.
- Suggestion: commit a lock file of `{id: {version, sha(steps+lead+notes)}}`. The test fails when the hash changes without a version bump, or when the set of ids changes without a library bump.

**Not checked at all:** whether a step's wording actually uses its `checks` text; `lead` and `notes` wording; tab parameters on other pages (`/worker?tab=`, `/entity?s=`, `/m/...?sec=`).

---

## 2. How a question is answered

The steps are in `HelpAssistant.ask`, in this order.

0. **Asking for a person.** A question matching `WANTS_PERSON` ("talk to a person", "real human", "contact support"…) opens the hand-over. No AI is called.

1. **Nothing to answer from.** When `!offer.canAnswer`, the reply is `helpNoAnswer`, the hand-over composer opens, and `submit_help_guide_miss('no_answer')` is logged.

2. **Keyword search over guides.** `searchGuides(question, visible, 3)` in `src/lib/help/search.ts`. It works with no network and no AI.
   - **`visible`** = `guidesFor({roles, enabledModules, surface:"desktop"})`, filtered to:
     - the same surface
     - a role in common with the person
     - modules: a platform admin sees all; a guide with no modules always shows; otherwise every module must be enabled, and `null` (unknown) hides the guide
   - **Tokenising:**
     - lower-case
     - "two factor" / "two-factor" → `mfa`
     - punctuation removed
     - stop words dropped: how do i to a an the my can where is what in of for and or me we our you it with set up
     - plurals stemmed (`ies`→`y`, trailing `s`)
     - synonyms mapped to one word (price/rate/cost…, client/participant…, add/create/new…, on/enable…, off/disable…, employee/worker/staff/carer…, assign/allocate…)
   - **Typo fix:** words of 5+ letters with no match become a vocabulary word one edit away.
   - **Scoring:** each question word scores the best of title (3), keyword (2), summary (1). **Steps and notes are not searched.**
   - **Match threshold:** a guide counts only if at least one matching word is not generic (add, edit, on, off, turn, see, find, get, use, help), **and** at least 34% of the question's words hit.
   - **Result:** shown as "Here's the guide:" or "These guides match — the best match is first:". The first card is expanded, the rest collapsed. A **Yes / No** prompt follows; **No** logs `not_answered`.

3. **Written answer from captured screens.** Runs only when `offer.writtenAnswers` is true: not read-only, the person has at least one captured screen, and written answers weren't switched off earlier this session.
   - **Today this never runs, because `src/lib/help/screens.json` has `screens: []`.**
   - **Which screens are offered** (at most 6, `HELP_ANSWER_MAX_SCREENS`):
     - Ranked by `searchScreens`: title words ×3, plus label words capped at 4, plus coverage. The same "not generic" rule applies.
     - The screens of the last written answer are added, so follow-up questions work.
   - **Request:** `ai-assistant` `{mode:"help_answer", question (redacted), screens:[{id,title,route,labels[]}], history (last 2 turns)}`.
   - **Server checks** (`supabase/functions/ai-assistant/help.ts`):
     - auditor → `forbidden`
     - no persona (`helpPersonaOf`) → `persona_required`
     - empty library → 422 `screens_not_captured`
     - the screens sent are cut down to the server's own copy (`screen-allowlist.data.ts`, generated from screens.json); none left → `screens_not_captured`
     - rate limit: 20 per 300 s per user
     - the model must reply with **structure only**: `{screen_id, steps:[{label, action ∈ open|click|select|type|check|uncheck|review}]}`, at most 8 steps, every label copied exactly from that screen; anything else is refused as `unverified`
   - **The browser re-checks the structure** against its own library (`readStructuredAnswer` in `src/lib/help/written-answer.ts`) and **writes every sentence itself**:
     - first step: "On the {screen title} screen, {verb} **{label}**."
     - later steps: "Then {verb} **{label}**."
     - verbs: open, click, select, fill in, tick, untick, look over
   - **What the card shows:**
     - header "Steps chosen by AI from this app's screens"
     - one screenshot per step with that control boxed (`AnnotatedScreenshot`)
     - "Based on: {title}" link
   - **Limit:** a written answer covers **one screen only**. Tasks that span several pages need a guide.
   - **When the answer is unverified:** "I couldn't find a sure answer." plus "I couldn't put together a reliable answer from this app's screens. This is the closest screen — or try asking another way.", the closest screen, and an **Open {title}** button.

4. **AI guide picker.** Runs only when **all** of these hold:
   - no keyword match
   - no written answer was attempted
   - the person is **staff** (staff_admin or staff_employee)
   - not read-only
   - the tenant's `ai` module is on
   - `visible.length > 0`
   - the picker hasn't been switched off this session
   - `help_status` says `guide_picker_available`: an AI provider is configured, the tenant connection isn't failing in a lasting way, not an auditor, module on, `check_billing_limit` allowed

   **Request:** `{mode:"help_guide", question, catalogue: visible.map({id,title,summary,keywords})}`.

   **Server checks:**
   - a tenant id is present
   - not an auditor
   - `tenant_modules.ai` is on
   - `sanitiseCatalogue`: 1–**80** entries with valid, unique ids; otherwise **null → 400 `invalid_help_request`**
   - billing allowance
   - `atomic_rate_check`: 30 per 60 s per tenant
   - then the model (Claude Haiku 4.5, or the tenant's own connection)

   **Reply:** `{guide_ids}`, at most 3, only ids from the catalogue sent. The model never writes steps.

   **What the person sees:**
   - guides picked: "AI picked this guide / these guides for your question:"
   - nothing picked: "I don't have a guide for that." and a `no_answer` miss is logged
   - call failed: `helpAiFailureText(code,"guide")` plus "No guide matched your words — try other words, or browse the guides below." If the failure can't be fixed by retrying, the picker is switched off for the session.

5. Otherwise: "I don't have a guide for that." Staff also see "Try other words, or browse all guides below." A `no_answer` miss is logged.

### What the panel says for each AI error

From `src/lib/help/ai-errors.ts`. Server HTTP status is in brackets.

| Code | Text shown (written answer / picker wording) |
|---|---|
| `ai_not_configured` (503) | "AI answers / AI search isn't set up yet, so the AI wasn't asked." |
| `ai_module_off` (403, picker only) | "…switched off for your organisation (the AI Assistant module)." |
| `platform_ai_unavailable` (503) | "…isn't working on ProtectorCare at the moment — ProtectorCare's AI provider is refusing its requests until ProtectorCare fixes its AI account." |
| `screens_not_captured` (422) | "Written answers haven't been set up for these pages, so the AI wasn't asked." |
| `tenant_ai_unavailable` (503) | "Your organisation's own AI connection isn't working, so nothing was sent to the AI. An admin can check it under Settings → AI connection." |
| `rate_limited` (429) | "…paused for now — too many questions went to the AI in a short time. You can ask again {when}." This is the only error offered a retry, apart from timeout, provider error and offline. |
| `usage_limit` (429) | "Your organisation's monthly AI allowance is used up. It resets {when}." |
| `ai_timeout` (504) | "The AI didn't answer in time. Asking again may work." |
| `ai_provider_error` (503) | "The AI service had a problem just now. Asking again in a little while may work." |
| `persona_required` (403) | "Written answers are only for people who work in ProtectorCare, and this account isn't set up as one yet." |
| `forbidden` (403) | "AI answers aren't available to this account." |
| `invalid_help_request` (400) | Not in the list of known codes, so it shows as "unknown": "Something went wrong getting an AI answer." It does **not** switch the picker off. |

Timeouts are 25 s on the server and 30 s in the browser. Questions are capped at 300 characters (`maxLength=300`) and redacted by the shared `redactPii` (emails, dates, phone and ID numbers, BSB and account numbers).

---

## 3. Why non-staff personas get nothing today, and the smallest correct fix

### Who the panel is for

Personas come from `src/lib/help/personas.ts` `helpPersonasFor` and depend on the page:

| Page | Persona |
|---|---|
| `/entity*` | plan_manager / support_coordinator (only for firms that aren't rejected or exited) |
| `/provider-portal*` | provider |
| `/worker` | worker |
| Any other page, with a tenant | staff_admin (a manager-type role) or staff_employee (employee or viewer) |

### Why there are no answers

There are three separate reasons:

1. **The guides are switched off for them by name.** In `HelpAssistant.tsx`: `const visible = staff ? guidesFor(...) : []`. Here `staff` means staff_admin or staff_employee, so worker, provider, plan_manager and support_coordinator always get 0 guides. Removing that check alone would not be enough:
   - `HelpGuide.roles` holds web roles only, and `guidesFor` throws away any role not in `HELP_ROLE_SET`. A `provider` role is dropped, and PM/SC logins usually have no role at all.
   - On `/worker` the persona is only `worker`, so even the 6 account guides (MFA and so on) are hidden.
2. **No captured screens.** `screens.json` is empty, so `screensFor` returns [] and written answers are never offered. The server would answer `screens_not_captured` anyway.
3. **The picker is staff-only.** `helpOffer.guidePickerPossible` requires `o.staff`. `help_status` answers `forbidden` for non-staff, and `help_guide` requires a tenant id.

**Result for non-staff:** `cantAnswer = "nothing_written"`.
- Description: "Nothing has been written for these pages yet, so the assistant can't answer questions here. It can pass your question to a person."
- Opening line: "I can't answer questions on this page yet — nothing has been written for it, so I won't guess. A person can help instead." with a **Talk to a person** button.
- A members of an active firm on `/entity` whose firm isn't active (invited, onboarding, suspended) gets "Your organisation isn't active on ProtectorCare…" instead.

**staff_employee is not empty:** they get the 6 STAFF account guides. They have no task guides, though (for example `/time-off` or `/attendances`).

**The phone app (`/m`)** has its own page, `src/pages/mobile/Help.tsx` at `/m/help`:
- title "Help & how-to", search field "Search the guides"
- it lists the 6 mobile guides with local search only, no AI and no feedback
- when nothing matches: "No guide matches those words. Try different words, or ask your manager."
- the floating assistant is hidden on `/m`

### Server side already accepts every persona

No database migration is needed for guide-only support:
- `help_conversations_persona_chk`, `platform_support_tickets_persona_chk` and `help_conversation_start` accept all six personas.
- `_help_persona_for` checks the claimed persona against `_help_personas` / `_help_applicant_personas`.
- `submit_help_guide_feedback` and `submit_help_guide_miss` accept any logged-in user who isn't an auditor.

### Smallest correct change

**1. Schema** (`src/lib/help/guides.ts`). Add to `HelpGuide`:
```ts
/** Portal guides only. Absent = organisation staff, gated by `roles` exactly as today. */
personas?: Array<"worker" | "provider" | "plan_manager" | "support_coordinator">;
/** /entity guides: the section the task happens in (src/lib/entity-sections.ts). */
entitySection?: EntitySectionId;
```
Portal guides use `roles: []`. Export `HELP_PERSONAS` from `screens.ts` so tests can check against it.

**2. Filtering** (`src/lib/help/search.ts` `guidesFor`). Add `personas?` and `entitySections?` options:
- A guide **with** `personas` shows only if it shares a persona with the caller's portal personas, and its `entitySection` is in the caller's sections. No web-role or module check: portal routes have neither, and `/worker`'s module `client-management` is core.
- A guide **without** `personas` keeps today's role and module logic, but only when the caller has a staff persona, or passed no personas (this keeps the 12 search pins and the platform-admin test unchanged).

**3. Panel** (`HelpAssistant.tsx`):
- Replace `staff ? guidesFor(...) : []` with:
  ```ts
  guidesFor({ personas: answerPersonas, roles, enabledModules, surface: "desktop", entitySections: entitySections(caps).map(s => s.id) })
  ```
- Use **`answerPersonas`** (active firms only), so the existing `firm_not_active` behaviour stays.
- Keep `member_role` in the `get_my_entities` mapping (today it keeps only `{entity_type, status}`). Then work out caps the way `EntityPortal`/`AppSidebar` do: `pmAdmin` = owner or admin of an active plan-management firm; `owner` = owner or admin of any active firm. Without this, plain members would be shown guides for owner/admin-only sections such as `invoices`, `validation`, `submissions` or `team`.

**4. Leave alone:** `capabilities.ts`. The picker stays staff-only, so non-staff get keyword search, the same as `/m`. Extending the picker to non-staff is an owner decision and needs server work:
- `help_status` refuses non-staff
- `help_guide` needs a tenant, the tenant's `ai` module and the tenant's billing and rate limits, and PM/SC firms often have no tenant
- the natural model is the `help_answer` gate: persona check plus a per-user limit

Optional: per-persona `EXAMPLES` / `STARTERS` (both are hard-coded staff guide ids today).

### Tests that would need to change

**`help-guides.test.ts`:**
- Schema: if `personas` is present, it is non-empty, each value is in the four portal personas, `roles` equals `[]`, and the surface is desktop. Otherwise the current role rule applies.
- New persona ↔ route check: for every link, `helpPersonasFor({pathname, roles:…, hasTenant:true, entityTypes:["plan_management","support_coordination"]})` must include each persona of the guide, and staff guides must map to staff personas. This catches a provider guide linking to `/settings`, or a staff guide linking to `/worker`.
- `/entity` links: the **`s`** parameter must be a section id in `entity-sections.ts`, equal to `g.entitySection`, and that section's `when` must admit the persona's caps.
- `/worker?tab=` must be one of the `<TabsTrigger value="…">` values in `src/pages/WorkerPortal.tsx` (today, help and others).
- `guidesFor` cases for each persona, including a plain PM member not seeing pmAdmin-only sections.

**`help-library-honesty.test.tsx`:**
- `guidesOf` hard-codes 0 for non-staff. Change it to the new `guidesFor` with `personas: [p]`.
- Add: a persona with guides but no screens shows exactly "Step-by-step guides for this app.", a matching question returns a guide card, and `invoke` is never called.

**`help-capabilities.test.ts`:** add `helpOffer({guides:3, staff:false,…})` → `canAnswer: true`, `guidePickerPossible: false`.

**`help-assistant.test.tsx` (lines ~334–401) will break.** The `/worker` and `/provider-portal` tests in "personas with nothing to answer from (empty screen library)" use the real guide library and expect "Nothing has been written…". They must be rewritten once worker or provider guides exist.

---

## 4. Screen capture (`scripts/help-capture/`)

### What it needs

**A demo-only organisation.** Create it through normal sign-up. Onboarding fills it with demo data flagged `is_demo_data`. Its tenant MFA policy must be off: `PortalMfaGate` sends anyone who needs MFA to `/mfa`.

**One login per persona, each with MFA off:**

| Persona | Account | Env prefix |
|---|---|---|
| staff_admin | company admin of the demo organisation | `HELP_CAPTURE_ADMIN` |
| staff_employee | an employee of the demo organisation | `HELP_CAPTURE_EMPLOYEE` |
| plan_manager | member of a demo plan-management firm | `HELP_CAPTURE_PM` |
| support_coordinator | member of a demo support-coordination firm | `HELP_CAPTURE_SC` |
| provider | member of a demo provider / subcontractor | `HELP_CAPTURE_PROVIDER` |
| worker | a demo worker with a web login | `HELP_CAPTURE_WORKER` |

For a useful library, each login needs the right access:
- **worker:** `employee` role, an `employees` row with `user_id`, and the `client-management` module (`/worker` admits employee, company_admin and platform_admin).
- **provider:** the `provider` role.
- **plan_manager / support_coordinator:** an active membership of an **active** firm. To capture the owner/admin-only sections, the membership must be owner or admin.

**Environment variables:**
- Required: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.
- One pair per persona: `<PREFIX>_EMAIL` and `<PREFIX>_PASSWORD`. A persona without a pair is skipped.
- Optional: `HELP_CAPTURE_BASE_URL`, default `https://protectorcare.vercel.app` (production).
- The `HELP_CAPTURE_*` variables are **not in `.env.example`**.

**Browser:** `npx playwright install chromium` (`playwright` 1.64.1 is in package.json).

### How to run it

```
npm run help:capture        # = node --env-file=.env scripts/help-capture/capture.mjs
npm run help:capture -- --persona staff_admin
npm run help:capture -- --only clients,schedule-add-shift
```

After capturing:
1. `npx vitest run src/test/help-screens.test.ts`
2. **Also** `npx vitest run src/test/help-screen-allowlist.test.ts -u`, which regenerates `supabase/functions/ai-assistant/screen-allowlist.data.ts`. **The README leaves this step out.** Without it the allowlist test fails and the server refuses the new screens.
3. Commit `public/help/screens/`, `screens.json` and the allowlist data together, then deploy `ai-assistant`.

### What it produces

**Screenshots:** `public/help/screens/<id>.jpg` (JPEG quality 72, 1280×800, scale 1, en-AU, Australia/Sydney). The help button, toasts and Intercom are hidden and animations are off. The test limits each image to 200 KB or less. `public/help` does not exist yet.

**Library:** `src/lib/help/screens.json`:
```
{version:1, capturedAt, commit (git short sha), baseUrl, viewport,
 screens:[{id, persona, route, title, roles, modules, image, labels:[{text, kind, box:[x%,y%,w%,h%]}]}]}
```
- `roles` is the route's role gate from App.tsx; `modules` comes from the route's `moduleId`.
- The run merges with existing entries, drops ids that are no longer in the manifest, and sorts by manifest order.
- **Which labels are kept:** buttons, links, tabs, menu items, comboboxes, switches, checkboxes, inputs, selects, textareas, labels and h1–h3 headings. The name is taken from aria-label, then the matching `label[for]`, then placeholder, then the first line of text. Names must be 2–80 characters; a trailing `*` is removed. **A label is kept only if its text appears literally in `src/`**, so data values (names, amounts) and dynamic text are dropped.

**Manifest:** about 120 screens:
- 42 staff_admin, 3 staff_employee
- 11 plan_manager, 13 support_coordinator
- 11 provider, 17 worker tabs (`/worker?tab=…`)

### Safety features, and where the code doesn't match the description

**What the code does:**
- **Demo-only check:** for each persona, using that persona's own session, it queries `clients`, `employees`, `client_shifts`, `crm_contacts` and `invoices` for `is_demo_data=false`, with the employee's own row excluded. Any row found, or any HTTP error, stops the run.
- **Write blocking:** POST/PUT/PATCH/DELETE to the Supabase host's `/rest/v1`, `/storage/v1` and `/functions/v1` are aborted.
- **Clicks:** only tabs, or buttons whose name starts Add / New / Open / View / Show.

**Discrepancies:**
- **(a) Write RPCs are not blocked.** The comment and README say "only sign-in and read RPCs go through", but the code lets through **every** POST to `/rest/v1/rpc/*`. Any write RPC a page calls on load would run against the demo organisation.
- **(b) The plan-manager and support-coordinator screens would all be the wrong page.** The manifest builds `/entity?section=<id>`, but `EntityPortal` reads **`?s=`** (`resolveEntitySection(params.get("s"), caps)`; `AppSidebar` links to `/entity?s=${id}`). Every PM/SC screenshot would be the default section while titled as the requested one, so its labels and "Take me there" link would be wrong. `help-screens.test.ts` checks `?section=` too, so it repeats the mistake, and the test fixtures in `help-assistant-answers.test.tsx` use `?section=`. Fix both together.

**Guides are hand-written.** Capturing builds only the screen library used for written answers.

---

## 5. Can a long-form documentation set feed the AI safely?

The current design rule is that **the model never writes text the reader sees**:
- the guide picker returns ids only
- written answers return `{screen_id, steps[{label, action}]}`, and the browser writes every sentence

`help-answer-ai.ts` gives the reason: filtering bad phrases was got round 30 ways in an earlier review, while a reply with no free text can't carry any. Any use of `docs/platform/*.md` has to keep that rule. (`docs/platform/` does not exist yet; `docs/business-rules.md` has nothing about help.)

**Option A (recommended): docs are the source, and guides are built from them.**
- **How it works:**
  - Each task in `docs/platform/<persona>/<area>.md` carries a structured `help-guide` block: id, version, personas or roles, modules, entitySection or tab, route, title, summary, keywords, lead, steps with routes, notes and checks.
  - Long-form prose sits around the block (what it is for, when you can do it, preconditions, the exact refusal messages and what they mean).
  - A build step generates `src/lib/help/guides.generated.ts`. Use the existing snapshot pattern (`vitest -u`, as `screen-allowlist.data.ts` does), so the build fails while the two differ.
  - `HELP_GUIDES` = hand-written + generated, so **every test in §1 applies to documentation-derived guides**.
  - Optionally add verbatim-rendered fields `when` (preconditions) and `errors[{message, meaning, fix}]`. Each `message` is a `checks` entry, so the exact UI text is verified. Add `errors[].message` to the search so pasting an error finds its guide.
  - Concept or rule questions ("what is X") become an "explainer" kind: authored paragraphs shown verbatim, no steps. This needs a schema exception, because 2 steps are required today.
  - The AI contract doesn't change (ids only).
- **Pros:** no new way for the model to invent anything; docs and guides can't drift apart; feedback per guide version keeps working.
- **Cons:** authoring is more structured; concepts need the explainer kind.

**Option B: search over doc sections, with the AI choosing section ids.**
- **How it works:**
  - Doc sections get stable ids (heading slugs) plus persona, role and module tags, filtered by the same rules as guides.
  - Keyword search first, then a picker that returns section ids only (the `help_guide` contract with a section catalogue).
  - The app shows the authored section text with "Based on: {doc} › {section}".
- **Pros:** uses the prose directly; finer-grained answers.
- **Cons:**
  - Every UI label in the prose needs a check, for example inline markup like `[New Client](check:src/components/client-management/ClientsTab.tsx)` or a per-section checks list. Otherwise the prose can describe controls that don't exist.
  - The panel needs safe markdown rendering (plain text or an allowlist).
  - Shipping the docs to the browser grows the bundle; the alternative is a new endpoint.

**Option C (reject): the AI writes the answer, citing the docs.** Generated steps can't be verified. It breaks the "model writes no reader text" rule (RA-5) and the honesty tests, and a citation doesn't make a generated step true.

**Option D (complement): docs → screen hints.** Doc sections name capture screen ids, so `searchScreens` picks better screens. The written-answer contract doesn't change.

### Limits to fix before scaling up

- **Catalogue size.** The browser sends **all** visible guides as the catalogue, and `sanitiseCatalogue` rejects anything over **80** entries (`HELP_AI_MAX_CATALOGUE`) with 400 `invalid_help_request`. A platform admin, who sees every desktop guide, would then get "Something went wrong getting an AI answer." on every picker call. Either send a pre-ranked top-N (for example keyword-ranked with a looser threshold), or raise the cap with a token budget. Each entry is trimmed to title 120, summary 240 and 20 keywords × 40 characters.
- **Matching depends on title, summary and keywords only.** Steps aren't searched, so documentation must supply good keywords.
- **Placement of documentation text.** Anything from the docs must go into the user message as data. The system prompts are fixed text owned in code.
- **Written answers stay single-screen.** Guides stay the only way to answer tasks that span several pages.

---

## 6. The existing guides

Route gates from `src/App.tsx`:
- `/settings`: ModuleRoute `settings` (core), no role gate
- `/app-store`: `app-store` (core)
- `/client-management`: `client-management` (core) + MANAGER_ROLES
- `/hr`: `hr` + MANAGER_ROLES
- `/recruitment`: `recruitment` + MANAGER_ROLES
- `/helpdesk`: `helpdesk` + MANAGER_ROLES
- `/admin/timesheet-approvals`: platform_admin, company_admin, manager
- `/m/*`: no role gate (PIN session)

| # | id | v | Title | Roles | Modules | Surface | Route |
|---|---|---|---|---|---|---|---|
| 1 | turn-on-mfa | 2 | Turn on two-factor authentication (MFA) | STAFF | – | desktop | /settings?tab=security |
| 2 | turn-off-mfa | 2 | Turn off two-factor authentication (MFA) | STAFF | – | desktop | /settings?tab=security |
| 3 | require-mfa-organisation | 1 | Require MFA for your organisation | ADMINS | – | desktop | /settings?tab=security |
| 4 | update-my-details | 1 | Edit or update your details | STAFF | – | desktop | /settings?tab=profile |
| 5 | change-password | 1 | Change your password | STAFF | – | desktop | /settings?tab=security |
| 6 | notification-preferences | 1 | Choose which notifications you get | STAFF | – | desktop | /settings?tab=notifications |
| 7 | dark-mode | 1 | Switch to dark mode | STAFF | – | desktop | /settings?tab=appearance |
| 8 | update-company-details | 1 | Update your company details and ABN | ADMINS | – | desktop | /settings?tab=company |
| 9 | invite-team-member | 1 | Invite a team member | ADMINS | – | desktop | /settings?tab=team |
| 10 | enable-module | 1 | Switch on a module | ADMINS | – | desktop | /app-store |
| 11 | add-prices | 1 | Add prices (NDIS price guide items) | MANAGERS | client-management | desktop | /client-management?tab=pricing |
| 12 | create-client | 1 | Create a client | MANAGERS | client-management | desktop | /client-management?tab=clients&create=1 |
| 13 | create-shift | 2 | Roster a shift | MANAGERS | client-management | desktop | /client-management?tab=schedule |
| 14 | cancel-shift | 1 | Cancel a shift | MANAGERS | client-management | desktop | /client-management?tab=schedule |
| 15 | remove-client | 1 | Delete a client, or mark them inactive | MANAGERS | client-management | desktop | /client-management?tab=clients |
| 16 | add-employee | 1 | Add an employee | MANAGERS | hr | desktop | /hr |
| 17 | approve-leave | 1 | Approve or reject a leave request | MANAGERS | hr | desktop | /hr |
| 18 | approve-timesheets | 1 | Approve or reject timesheets | MANAGERS | – | desktop | /admin/timesheet-approvals |
| 19 | create-job-position | 2 | Create a job position | MANAGERS | recruitment | desktop | /recruitment |
| 20 | log-helpdesk-request | 1 | Log a support request on someone's behalf | MANAGERS | helpdesk | desktop | /helpdesk |
| 21 | mobile-change-bank | 1 | Change your bank or super details | employee | – | mobile | /m/profile?sec=bank |
| 22 | mobile-upload-qualification | 1 | Upload a renewed qualification | employee | – | mobile | /m/profile?sec=quals |
| 23 | mobile-request-leave | 1 | Request leave | employee | – | mobile | /m/work?tab=leave |
| 24 | mobile-expense-claim | 1 | Claim an expense | employee | – | mobile | /m/work?tab=expenses |
| 25 | mobile-fingerprint | 1 | Unlock the app with your fingerprint | employee | – | mobile | /m/profile |
| 26 | mobile-my-details | 1 | Check or correct your details (worker app) | employee | – | mobile | /m/profile?sec=details |

**Desktop guides each role can see (all modules on):**
- employee / viewer: 6 (rows 1, 2, 4–7)
- manager: 16
- company_admin / platform_admin: 20

**The panel's starter chips** (`STARTERS`, filtered to the person's guides): add-prices, create-client, turn-on-mfa, update-my-details, invite-team-member, change-password.

**Separate worker help content (not part of the assistant, not tested):**
- `src/components/worker/help-content.ts` (`HELP_ARTICLES`, 11 articles: welcome, clock-on-off, shift-offers, timesheets, unavailability, leave, expenses, payslips, documents, profile-bank, offline; plus `HELP_FAQS`).
- It is shown in the worker portal's **Help** tab (`/worker?tab=help`, `WorkerHelpTab`).
- It has no `checks` and no route validation. It is a ready starting point for worker-persona guides, but its UI labels need verifying first.

**Where feedback goes:**
- `help_guide_feedback` and `help_guide_misses` (reasons `no_answer` / `not_answered` / `ai_unavailable`; 30 per hour per login for each of real and outage misses; kept 180 days) are read by the PRTCAS-only summaries.
- They are shown at `/admin/support-inbox` → **"Unanswered questions & guide feedback"** (`HelpInsights`).
- Conversations are kept 180 days ("Questions you ask are kept here for 180 days."), with at most 100 started per login per 24 hours.

### Files I read
- /home/claude/protectorcare-docs/src/lib/help/guides.ts
- /home/claude/protectorcare-docs/src/lib/help/search.ts
- /home/claude/protectorcare-docs/src/lib/help/personas.ts
- /home/claude/protectorcare-docs/src/lib/help/capabilities.ts
- /home/claude/protectorcare-docs/src/lib/help/screens.ts
- /home/claude/protectorcare-docs/src/lib/help/screens.json
- /home/claude/protectorcare-docs/src/lib/help/written-answer.ts
- /home/claude/protectorcare-docs/src/lib/help/ai-errors.ts
- /home/claude/protectorcare-docs/src/lib/help/ai-model.ts
- /home/claude/protectorcare-docs/src/lib/help/handover.ts
- /home/claude/protectorcare-docs/src/lib/help/history.ts
- /home/claude/protectorcare-docs/src/lib/help/surface.ts
- /home/claude/protectorcare-docs/src/components/help/HelpAssistant.tsx
- /home/claude/protectorcare-docs/src/components/help/HelpInsights.tsx
- /home/claude/protectorcare-docs/src/pages/mobile/Help.tsx
- /home/claude/protectorcare-docs/src/components/worker/help-content.ts
- /home/claude/protectorcare-docs/src/lib/entity-sections.ts
- /home/claude/protectorcare-docs/src/pages/EntityPortal.tsx (lines 80–100: reads `s`, not `section`)
- /home/claude/protectorcare-docs/supabase/functions/ai-assistant/help.ts
- /home/claude/protectorcare-docs/supabase/functions/ai-assistant/screen-allowlist.ts
- /home/claude/protectorcare-docs/supabase/functions/_shared/help-answer-ai.ts
- /home/claude/protectorcare-docs/supabase/functions/_shared/help-guide-ai.ts
- /home/claude/protectorcare-docs/scripts/help-capture/README.md
- /home/claude/protectorcare-docs/scripts/help-capture/manifest.mjs
- /home/claude/protectorcare-docs/scripts/help-capture/capture.mjs
- /home/claude/protectorcare-docs/src/test/help-guides.test.ts
- /home/claude/protectorcare-docs/src/test/help-library-honesty.test.tsx
- /home/claude/protectorcare-docs/src/test/help-capabilities.test.ts
- /home/claude/protectorcare-docs/src/test/help-screens.test.ts
- /home/claude/protectorcare-docs/src/test/help-screen-allowlist.test.ts
- /home/claude/protectorcare-docs/src/test/help-assistant.test.tsx (lines 334–401)
- /home/claude/protectorcare-docs/supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql (`_help_personas`, `_help_persona_for`, `submit_help_guide_miss` / `submit_help_guide_feedback`)
