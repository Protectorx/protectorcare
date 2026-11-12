# ProtectorCare platform documentation and help-guide programme: design

Repository: `/home/claude/protectorcare-docs` at `681b95a`. I read it to check the facts below. I changed nothing.
Childcare is parked. Nothing in this design documents `/childcare`, `/childcare/billing`, `/settings/educator-qualifications`, childcare segment options, educator qualification types or ACECQA routing.

## 0. Summary

**Two outputs, one source.**

1. **The documentation.** A detailed set at `docs/platform/`, one folder per persona.
   - Each page is a set of tasks. Every task answers what it is for, who can do it, when (preconditions), where (menu path → page → tab, given separately per role where they differ), the steps with exact labels, what you see afterwards, what each error means, and the rules behind it.
   - Every UI label and every quoted message in a page is pinned to a source file. CI fails the build if that text disappears from the code. This is the same guarantee the help guides have today, extended to the long-form text.

2. **The in-app guides, generated from the documentation.** A task becomes an in-app guide when it carries a small `help-guide` block.
   - A generator turns the task's own Steps list, error table and outcome into a `HelpGuide`.
   - Those guides go through every check in `src/test/help-guides.test.ts`, plus new checks for persona and section.
   - The model's role does not change: it only chooses guide ids from a catalogue. It never writes text the reader sees.

**Corrections to the inputs.**
- There are **26 guides, not 31**: 20 desktop and 6 mobile. `HELP_LIBRARY_VERSION = 2`.
- The inputs say "existing 31 guides". The keep/fix plan in §3.5 covers all 26.

**Size of the programme.**
- About 97 documentation pages across 11 folders.
- About 211 new guides:
  - staff_admin 82 (setup 28, people 15, operations 17, finance 16, compliance 6)
  - PRTCAS operator 22
  - shared and staff_employee 9
  - worker 20 web + 20 phone
  - plan_manager 14
  - support_coordinator 20
  - shared firm 5
  - provider 15
  - applicant 4 (owner decision D3)
- 11 of the 26 existing guides need fixes, and 6 more get the worker persona added.

**Two blockers that come before any guides are added.**
1. **Guide schema and filtering** (§3.2–3.4). Today worker, provider, plan-manager and support-coordinator logins are hard-coded to zero guides (`const visible = staff ? guidesFor(...) : []`, `HelpAssistant.tsx:243`).
2. **The 80-entry AI catalogue cap** (`HELP_AI_MAX_CATALOGUE`). Once a platform admin can see more than 80 guides, every AI-picker call fails with `invalid_help_request`. The browser must send a pre-ranked top 40.

---

## 1. Documentation architecture

### 1.1 Where it lives

~~~
docs/platform/
  README.md                     # static: what the set is, the folders, how to contribute (WP0)
  _template.md                  # the page template (§1.4)
  _glossary.md                  # PRTCAS, BR-1, SCHADS, SaH, HCP, PACE, PRODA, RFS, AAL2, Tier 2 …
  _gaps.md                      # the gap register (§5); pages cite GAP-nnn
  _forbidden.json               # promises the docs must never make outside a "Not available" callout
  _coverage.json                # every workflow id in the persona maps → must be covered by a page
  shared/                       # every signed-in staff login: navigation, sign-in, MFA, messages, help
  staff-admin/                  # company_admin + manager (help persona staff_admin)
    setup/                      #   sign-up, billing, modules, settings, users, security, integrations, data
    people/                     #   employees, qualifications, onboarding, timesheets, leave, payroll, portals
    operations/                 #   clients, care plans, schedule, completion, documents, helpdesk
    finance/                    #   invoicing, payments, claims, funding, subcontractor money, reports
    compliance/                 #   incidents, auditors, audit reports, dashboards
  staff-employee/               # employee / viewer in the back office (help persona staff_employee)
  worker/                       # phone app /m/* and web /worker (help persona worker)
  applicant/                    # firms before approval (PM, SC, provider)
  firms/                        # shared by approved PM and SC firms (Organisation, Team, family requests)
  plan-manager/                 # help persona plan_manager
  support-coordinator/          # help persona support_coordinator
  provider/                     # care-provider subcontractors (help persona provider)
  prtcas-operator/              # PRTCAS staff (help persona staff_admin + prtcasOnly)
  participant-family/           # /family, /client, /m/p, /m/f (no help assistant)
~~~

**What each folder holds:**
- a `README.md` index listing every page in the folder (tested)
- a "New gaps found" section in that README, for gaps the writers discover (ids `NEW-<folder>-n`)
- the pages themselves

**Generated guide files** live beside the help code, one per folder: `src/lib/help/generated/<folder-key>.ts` and `<folder-key>.lock.json`. Folder keys are `shared`, `staff-admin-setup`, `staff-admin-people`, `staff-admin-operations`, `staff-admin-finance`, `staff-admin-compliance`, `staff-employee`, `worker`, `applicant`, `firms`, `plan-manager`, `support-coordinator`, `provider`, `prtcas-operator`. `participant-family` produces no guides.

One file per folder means two work packages never write the same generated file. The library collects them with `import.meta.glob("./generated/*.ts", { eager: true })` (Vite and Vitest both support it), so adding a folder never requires an edit to an index.

### 1.2 Personas used by the documentation

| Doc persona | Help-assistant persona today | Who | Folder |
|---|---|---|---|
| `staff_admin` | staff_admin | company_admin ("Tenant Admin") and manager ("Provider Operations"). Their navigation differs; see §1.3 "Where" rule. | `staff-admin/`, `shared/` |
| `staff_employee` | staff_employee | employee or viewer using back-office pages (not `/worker`) | `staff-employee/`, `shared/` |
| `worker` | worker | support worker: phone app `/m/*` (PIN) and web `/worker` (staff login) | `worker/` |
| `plan_manager` | plan_manager | member of an **active** plan-management firm (`/entity`) | `plan-manager/`, `firms/` |
| `support_coordinator` | support_coordinator | member of an **active** support-coordination firm | `support-coordinator/`, `firms/` |
| `provider` | provider | care-provider subcontractor (`/provider-portal/*`) | `provider/` |
| `applicant` | none (panel shows "Your organisation isn't active…"; provider applicants get no panel) | firm before approval | `applicant/` |
| `prtcas_operator` | staff_admin, with the new `prtcasOnly` filter | platform_admin, or company_admin of the `is_platform` tenant | `prtcas-operator/` |
| `participant`, `family` | none (portal logins are refused by design) | `/client`, `/family`, `/m/p`, `/m/f` | `participant-family/` |

### 1.3 Page format

A page is one Markdown file. It has YAML front matter, then a page introduction, then one H2 per task.

**Front matter.** This is machine-checked (zod schema in the docs test):

~~~yaml
---
title: Approving worker onboarding           # page title
personas: [staff_admin]                      # doc personas (§1.2)
roles: [platform_admin, company_admin, manager]   # web roles, when the page is for staff
modules: [onboarding-approvals]              # registry module ids the page depends on
routes: [/hr/onboarding-approvals]           # every route the page sends people to (must exist in App.tsx)
sources:                                     # files the page's labels/messages/rules are pinned to
  - src/pages/OnboardingApprovals.tsx
  - src/components/hr/OnboardingReviewDrawer.tsx
covers: [review-onboarding]                  # workflow ids from the persona maps (§2 lists them)
gaps: [GAP-049]                              # gap ids cited on the page
status: current                              # current | reference (labels only, no steps yet)
last_verified: 681b95a                       # commit the writer checked against
---
~~~

**Task section.** Each task is an H2 followed by these H3 sections, in this order. Omit a section only where the template says it is optional.

| H3 | Content | Feeds the guide as |
|---|---|---|
| `What it's for` | 1–3 sentences. The first sentence is the summary. | `summary` |
| `Who can do this` | Roles or persona. Say how the app decides: route gate, module, firm role (owner/admin), MFA, Tier 2. | (docs only) |
| `Before you start` | Preconditions and time windows (for example "Check-in opens 2 hours before…"). | `when[]` (new field) |
| `Where` | A table with one row per role whose navigation differs. Then `Page:` route and `Tab:`. | first step text (author's choice) |
| `Steps` | A numbered list. Each step has one action. UI labels in **bold**. An optional trailing `` `→ /route` `` becomes the step's "Take me there". | `steps[]` |
| `What you see after` | Quoted toasts and statuses; who is notified. | `notes[]` (first 3) |
| `If something goes wrong` | Table: `You see` (quoted, verbatim) \| `What it means` \| `What to do` | `errors[]` (new field, searchable) |
| `Rules behind it` | Server rules in plain words. Each bullet ends with `— *Source:* `path` · `"snippet"``. | (docs only) |
| `Not available` (optional) | A callout for anything missing or misleading near this task, citing `GAP-nnn`. | appended to `notes[]` |
| `Related` | Other guides and pages. | (docs only) |
| `Help guide` (optional) | The `help-guide` block (§1.6). Present only for tasks that should be in-app guides. | guide metadata |

**Writing rules.** The docs test enforces the starred ones (\*).

- \* **Bold means "an exact UI label", and nothing else.** Every bold span in Where, Steps, What you see after and Not available must be found in one of the page's `sources`. For emphasis, use *italics*.
- \* **Quoted messages are verbatim.** Every `"…"` in the first column of an error table, and every quoted toast, must be found in a source file. Write dynamic parts as `{name}`, for example "Moved to {stage}". The test splits on placeholders, and each fragment of 3 or more characters must appear in one source file.
- \* **Routes are in code spans.** Every `` `/path` `` in front matter `routes`, a Where table or a step arrow must match a `<Route path>` in `src/App.tsx`. `:param` segments are matched.
- \* **Rules carry evidence.** Every `Rules behind it` bullet cites an existing file plus a snippet that is in it. Server facts (7-day invite, 24-hour cooling-off, 10-day grace, 50,000-row cap…) must be traceable.
- \* **Gaps are cited, never papered over.** A `GAP-nnn` id must exist in `_gaps.md`, or as `NEW-…` in the folder README. Patterns in `_forbidden.json` (for example `IP allow-?list`, `They get an email`, `Enforce SSO.{0,40}block`, `lodge.{0,20}PRODA`) may appear only inside a `Not available` callout.
- **Where differs by role.** The company_admin sidebar (`AppSidebar` groups) and the manager sidebar (`ProviderSidebarBody` / `src/lib/provider-workspace.ts`) are different.
  - Where a manager has no sidebar entry, the row must say how they actually get there: Ctrl/Cmd+K → "Navigation" (module pages), the notification link, or the guide's "Take me there" link (pages with no module, such as Billing Ops and Subcontractor Claims).
  - Never write "In the left sidebar, open X" for a role that has no such entry.
- **Plain Australian English, second person, present tense.** One action per step. No marketing words.
- **No tenant data, no invented examples.** Example values must be ones the UI itself shows (placeholders, hints).
- **When a map says "likely" or "not verified", resolve it in the source or a test before writing. Otherwise leave it out.** For example, the `/worker` leave balances (GAP-046) and Admin → Tenants (GAP-076).
- **Pages for screens that have no mapped workflow** (for example `/enterprise`, `/ops/costing`, `/sil`, `/approvals`) use `status: reference`. They describe what is on the screen (labels and purpose) with no Steps. Steps are added only after the writer has traced them in the source.

### 1.4 The page template (`docs/platform/_template.md`)

~~~markdown
---
title: <Area name, e.g. "Approving worker onboarding">
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: []
routes: []
sources: []
covers: []
gaps: []
status: current
last_verified: <short sha>
---

# <Area name>

<One paragraph: what this part of ProtectorCare is for and when people use it. State plainly what it
does NOT do if people commonly assume it does (cite the gap).>

## <Task, as an imperative: "Approve a worker's onboarding or ask for changes">

### What it's for
<First sentence = the in-app guide summary. Keep it under 160 characters.>

### Who can do this
- <Role or persona> — <how the app decides: route gate / module / firm owner-admin / MFA / Tier 2>.

### Before you start
- <Precondition or time window, with the exact label of anything the user must see first.>

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **<Group>** → **<Link>** |
| Manager | <Sidebar link, or Ctrl/Cmd+K → **Navigation** → **<Module>**, or the guide's Take me there link> |

Page: `<route>` · Tab: **<Tab label>** (`?tab=<value>`)

### Steps
1. <One action, exact labels in bold.> `→ <route if it moves page>`
2. …

### What you see after
- "<exact toast / status text>" — <what changed, who is notified, what happens next>.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "<exact message, {placeholders} for dynamic parts>" | <plain cause> | <fix, or who to ask> |

### Rules behind it
- <Rule in plain words.> — *Source:* `<path>` · `"<snippet present in that file>"`

### Not available
> <Only if something nearby is unbuilt, unwired or misleading. Say what to do instead.> (GAP-nnn)

### Related
- Guide `<id>` · [<page title>](<relative link>#<task-anchor>)

### Help guide
```help-guide
id: <kebab-id>
version: 1
keywords: [<words people type>]
roles: [<web roles>]            # staff guides; omit for portal guides
personas: [<worker|provider|plan_manager|support_coordinator>]   # portal guides
entitySection: <section id>     # /entity guides only (src/lib/entity-sections.ts)
entityCap: <pmAdmin|owner>      # optional: owner/admin-only actions inside a section
prtcasOnly: false               # true = only PRTCAS operators see it
modules: [<module ids>]
surface: desktop                # desktop | mobile
route: <route>
lead: <optional one line when the question assumes something false>
```
~~~

### 1.5 How a page stays true

**Blocking checks.** These are in `src/test/platform-docs.test.ts` and run by `npm test` in `.github/workflows/ci.yml`. They read `docs/platform/**/*.md`.

1. **Front matter schema** (zod). Personas, roles, module ids and gap ids must be known. `status` is `current` or `reference`.
2. **Sources exist.** Every `sources` path exists.
3. **Routes resolve and gates agree.**
   - Every route in front matter, Where tables and step arrows resolves in `src/App.tsx`.
   - The route parser is the one `help-guides.test.ts` uses, moved to a shared helper `src/test/helpers/app-routes.ts`.
   - The page's `roles` must all be admitted by each route's role gate, and its `modules` must include each route's non-core `moduleId`.
   - Pages under `prtcas-operator/` must route only to `PrtcasOnly` pages, `platform_admin` pages, or pages listed in the operator allow-list in the test.
4. **Labels exist.**
   - Every bold span in the tested sections must match one `sources` file.
   - Matching is a tolerant regex: `&amp;`↔`&`, `&apos;`/`&#39;`/curly↔straight apostrophes, JSX `{"…"}` string literals, collapsed whitespace, and a trailing `*` on required-field labels.
5. **Messages exist.** Quoted messages are matched fragment by fragment around `{placeholders}`, all fragments in one file. Messages can come from SQL migrations; add the migration to `sources`.
6. **Rules carry evidence.** Every `Rules behind it` bullet has a `*Source:*` path that exists and a snippet that is in that file.
7. **Gaps and forbidden promises.** Cited gaps exist. `_forbidden.json` patterns appear only inside `Not available` callouts.
8. **Indexes.** Every page appears in its folder `README.md`, and every link in a README resolves. Relative links between pages, including `#anchors`, resolve.
9. **Generated guides are up to date.** Running the generator in memory must produce exactly the committed `src/lib/help/generated/*.ts`. The message on failure is "run `npm run docs:guides`".
10. **Coverage.** Every workflow id in `_coverage.json` is covered by exactly one page.
    - This reports only (`console.warn`) until the integration package sets `DOCS_COVERAGE_STRICT=1` in CI.
    - Without that switch, the docs packages, which land in parallel, would fail each other's builds.

**Non-blocking check: staleness report.**
- `npm run docs:stale` reads each page's `last_verified` sha and runs `git log <sha>..HEAD -- <sources>`.
- It lists pages whose source files changed after they were last checked.
- `.github/workflows/docs-stale.yml` runs it on every push to main and writes the list to the job summary.
- A writer re-checks the page, then bumps `last_verified`.
- This is deliberately non-blocking. Making every code change break the docs would teach people to bump the sha without reading.

**Guide-specific checks.**
- Every generated guide is part of `ALL_GUIDES`, so all existing `help-guides.test.ts` checks apply: checks text exists, routes resolve, role gates, module gates and deep-linked tabs.
- §3.4 adds the persona, section, tab and version-bump checks.

### 1.6 From a doc task to an in-app guide

The `help-guide` block holds **only metadata**. The generator builds the guide from the task's own sections, so the documentation and the guide cannot drift apart:

| HelpGuide field | Comes from |
|---|---|
| `id`, `version`, `keywords`, `roles`, `personas`, `entitySection`, `entityCap`, `prtcasOnly`, `modules`, `surface`, `route`, `lead` | the block |
| `title` | the task H2 |
| `summary` | first sentence of `What it's for` |
| `when[]` | `Before you start` bullets (max 3; block may override with `when:`) |
| `steps[]` | `Steps` list. Bold markers removed; `` `→ /route` `` becomes `step.route`. Block may override with `steps:` when the panel needs a shorter version (same label rules apply). |
| `notes[]` | first 3 bullets of `What you see after`, plus the `Not available` callout text |
| `errors[]` | `If something goes wrong` rows → `{message, meaning, fix}` |
| `checks[]` | auto-derived: for each bold label and quoted message, the first `sources` file whose raw text matches. The generator records the **raw** matched substring (for example `Profile &amp; settings`), so the existing raw `toContain` check in `help-guides.test.ts` passes. The block may add `checks:` for text that is not bolded. |
| `doc` | `docs/platform/<path>.md#<task-slug>`, for traceability. The test checks the file and anchor exist. |

**Generator rules.**
- The generator is `scripts/docs/build-guides.mjs`, run as `npm run docs:guides [-- <folder>]`. It shares its parser with the test (`scripts/docs/parse-docs.mjs`).
- It writes `src/lib/help/generated/<folder-key>.ts`, which exports `GUIDES: HelpGuide[]` and `REVISION: number`.
- It also writes `<folder-key>.lock.json`, mapping `{id: {version, hash}}`. The hash covers title, summary, when, steps, notes, errors and lead.
- If the hash for an id changes and the version is not higher than the one in the lock file, the generator refuses to write.
- If the set of ids changes, the generator increments `REVISION`.
- `HELP_LIBRARY_VERSION` becomes `BASE (guides.ts) + Σ REVISION`. It only ever goes up, and no package has to edit a shared constant.

---

## 2. Table of contents

**How to read the tables.**
- Each row is one page.
- "Covers" lists workflow ids from the persona maps. These are seeded into `_coverage.json`.
- Source paths are relative to the repository root. The writer must add any further file a label actually comes from.
- **R** marks a `status: reference` page: the map gives labels but no workflow, so the writer traces the steps in source first.

### 2.1 `shared/`: every signed-in staff login (staff_admin and staff_employee)

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `shared/getting-around.md` | Header (Toggle sidebar, search, Control Wizard, bell, Account menu). The sidebar, by role (Tenant Admin, Provider Operations, worker, viewer). The footer menu ("Settings menu"). Ctrl/Cmd+K **Navigation**. Banners (trial, grace, deletion, demo, beta). What a gate screen means ("<Module> is not switched on", Coming Soon, "Couldn't check which modules…", "We couldn't load your account", silent redirect to your home page). Phone width and `?desktop=1`. **Find a page that isn't in my sidebar.** | `/dashboard` and every page | `src/components/AppLayout.tsx`, `src/components/AppSidebar.tsx`, `src/components/provider/ProviderSidebarBody.tsx`, `src/lib/provider-workspace.ts`, `src/components/CommandPalette.tsx`, `src/components/admin/GlobalControlWizard.tsx`, `src/components/ProtectedRoute.tsx`, `src/components/TrialGate.tsx`, `src/lib/mobile-redirect.ts`, `src/pages/Login.tsx` | NAV-01 |
| `shared/sign-in-and-mfa.md` | Sign in. Forgot password / reset. Enter or set up your code at `/mfa`. Turn MFA on, turn it off, add a backup authenticator. Change your password. Lost every device (support removes it). | `/login`, `/forgot-password`, `/reset-password`, `/mfa`, `/settings?tab=security` | `src/pages/Login.tsx`, `src/pages/ForgotPassword.tsx`, `src/pages/ResetPassword.tsx`, `src/pages/Mfa.tsx`, `src/components/security/MfaSettingsCard.tsx`, `src/lib/mfa.ts`, `src/pages/Settings.tsx` | turn-on-mfa, turn-off-mfa, mfa-at-signin, change-password, W06 |
| `shared/profile-notifications-appearance.md` | Profile Information. Help assistant AI toggle. Notification Preferences (In app / Email per event). Theme, Dark Mode, Language & Region. | `/settings?tab=profile`, `?tab=notifications`, `?tab=appearance` | `src/pages/Settings.tsx`, `src/components/NotificationPreferences.tsx` | notification-preferences |
| `shared/messages-and-notifications.md` | Send a secure message ("Messages" button). Start a group. Read and clear notifications. Team Chat channels and direct messages (not viewers). The Communications log. | `/discuss`, `/communications` (Messages and bell are on every page) | `src/components/MessagingLauncher.tsx`, `src/components/MessagingCenter.tsx`, `src/components/NotificationCenter.tsx`, `src/pages/TeamChat.tsx`, `src/pages/Communications.tsx` | MSG-01, MSG-02, MSG-03 |
| `shared/knowledge-base.md` | Read and confirm an article. Write, publish, unpublish or archive one (managers). Who has confirmed. | `/knowledge-base` | `src/pages/KnowledgeBase.tsx` | KB-01 |
| `shared/help-assistant.md` | Ask "How do I…?". Use **Take me there**. Was this helpful? "Talk to a person". Your questions (kept 180 days). What the assistant will not do (no guessing, no client names). Who answers you: ProtectorCare support for staff; for workers, the organisation's Helpdesk or its admins. | every back-office page | `src/components/help/HelpAssistant.tsx`, `src/lib/help/handover.ts`, `src/lib/help/capabilities.ts` | HELP-01 |
| `shared/accept-a-team-invitation.md` | Accept or decline a firm's invitation (email link or banner). "This invitation isn't available…" | `/accept-invite/:id` | `src/pages/AcceptInvite.tsx`, `src/components/entities/WorkerInvitationsBanner.tsx` | EO-09 |

### 2.2 `staff-admin/`: company_admin and manager

#### `staff-admin/setup/`

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `setup/sign-up-and-create-workspace.md` | Create your account. Confirm your email. The set-up wizard (Your Company, Your Name, segment, registered provider). What happens if the login already has a workspace. | `/signup` (then the wizard on any protected page) | `src/pages/Signup.tsx`, `src/components/OnboardingWizard.tsx`, `src/components/ProtectedRoute.tsx`, `supabase/functions/atomic-onboard/index.ts` | signup-create-workspace |
| `setup/trial-plans-and-billing.md` | Days left on the trial. Add payment details. Payment failed and the 10-day grace. "Activate your subscription" lock. Change plan or billing cycle. Cancel a scheduled downgrade. Compare plans on Apps & modules (managers browse, admins confirm). Update the card, see Stripe invoices, cancel. Sync billable workers. How the bill is worked out (per worker, minimum 5). | `/settings/subscription`, `/apps`, `/settings?tab=billing` | `src/components/TrialGate.tsx`, `src/lib/trial.ts`, `src/pages/SubscriptionSettings.tsx`, `src/hooks/use-plan-switch.ts`, `src/pages/AppsModules.tsx`, `src/components/billing/BillingInvoicesCard.tsx` | trial-and-activation, change-plan-subscription-page, change-plan-apps-modules, manage-billing-cancel, sync-billable-workers |
| `setup/modules-and-care-segments.md` | Switch a module on or off. Bundles. Dependencies. "Upgrade plan" vs "Upgrade Plan" (lock). Why a page says "is not switched on". Turn a care segment on or off. Residential aged care. Switch active care segment. | `/app-store`, `/settings/care-services` | `src/pages/AppStore.tsx`, `src/hooks/use-tenant-modules.ts`, `src/lib/module-tiers.ts`, `src/pages/CareServices.tsx`, `src/components/SegmentSwitcher.tsx` | enable-disable-module, care-segments |
| `setup/organisation-settings.md` | Company name, legal entity name, ABN. Prefixes, currency, date format, payment terms, tax rate. Module defaults. Field visibility (Finance only). Qualification expiry emails. Approval response time. Laya decisions. | `/settings?tab=company`, `/settings?tab=customize` | `src/pages/Settings.tsx`, `src/hooks/use-tenant-settings.ts`, `src/components/laya/LayaSettingsCard.tsx`, `src/pages/Finance.tsx` | company-details, customise-workspace, field-visibility, qualification-expiry-emails, approval-sla, laya-settings |
| `setup/users-and-roles.md` | **What adding an office colleague actually involves today** (GAP-001). Find the Admin page (Ctrl/Cmd+K → Admin). Give or remove a role. The last-admin rule. Auditor logins can't hold roles. See your organisation's audit log. The Permissions tab does not enforce anything (GAP-006). | `/admin?tab=users`, `/admin?tab=audit`, `/admin?tab=permissions`, `/settings?tab=team` | `src/pages/Admin.tsx`, `src/lib/user-roles.ts`, `src/pages/Settings.tsx`, `supabase/migrations/20261029130000_two_person_identity.sql` | invite-team-member, assign-remove-role, audit-log |
| `setup/security-policy-and-sso.md` | Require MFA for company admins or everyone. Set up SSO (Google Workspace / SAML) with honest limits (GAP-005). Enterprise posture report (R). IP allow-lists are not built (GAP-004). | `/settings?tab=security`, `/settings?tab=sso`, `/enterprise` | `src/components/security/MfaSettingsCard.tsx`, `src/components/admin/SSOConfigManager.tsx`, `src/components/auth/SsoSignIn.tsx`, `supabase/functions/sso-lookup/index.ts`, `src/pages/Enterprise.tsx` | require-mfa-org, configure-sso |
| `setup/integrations.md` | Check integration status. Connect or disconnect your own AI. Send email from your own domain (add, DNS, check, sender, remove, pause). API clients. Webhook endpoints and redelivery. Automated decision-making register. | `/settings/integrations`, `/settings/ai-connection`, `/settings/email-domain`, `/api-integrations` | `src/pages/IntegrationStatus.tsx`, `src/pages/AiConnection.tsx`, `src/pages/EmailDomain.tsx`, `supabase/functions/tenant-email-domain/index.ts`, `src/pages/ApiIntegrations.tsx` | integration-status, connect-ai, disconnect-ai, add-email-domain, remove-email-domain, api-client, webhook-endpoint |
| `setup/branding-and-install.md` | Add your logo and provider name (shown once verified). Install the app on a device. | `/admin/white-label`, `/install` | `src/pages/admin/WhiteLabel.tsx`, `src/pages/Install.tsx` | white-label, install-app |
| `setup/data-export-import-and-deletion.md` | Export or import a module (Control Wizard → Data). Restore or permanently delete a record. Bulk CSV migration (Enterprise). Delete the organisation (30-day grace) and restore it. | `/data-exchange`, `/data-recycle`, `/data-migration`, `/settings?tab=danger` | `src/pages/DataExchange.tsx`, `src/pages/DataRecycle.tsx`, `src/pages/DataMigration.tsx`, `src/components/admin/DeleteOrganisationWizard.tsx`, `src/components/admin/DeletionRecoveryBanner.tsx`, `src/components/admin/GlobalControlWizard.tsx` | export-import-data, restore-deleted-record, bulk-migration, delete-organisation |
| `setup/registration-and-subcontractors.md` | Declare NDIS or aged-care registration (or umbrella status). What "pending verification" means for claiming. Add a non-registered provider as a PRTCAS subcontractor. PRODA device activation (links `docs/proda-setup.md`). | `/admin?tab=registration`, `/admin?tab=proda` | `src/components/admin/TenantRegistrationPanel.tsx`, `src/components/registration/ClaimingGate.tsx`, `src/components/subcontractor/SubcontractorRulePanels.tsx`, `src/components/admin/ProdaSetupPanel.tsx`, `docs/business-rules.md` | declare-registration, add-subcontractor, SUB-01 |
| `setup/locations-and-group-reporting.md` | Add, close or reopen a site. Franchise and group reporting (R). | `/locations`, `/group-reporting` | `src/pages/Locations.tsx`, `src/pages/GroupReporting.tsx` | add-site |

#### `staff-admin/people/`

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `people/employees.md` | Add an employee (no login is created). Edit, export, remove. Invite a worker to the phone app (resend, copy link). Employee profile: SCHADS level and employment type. | `/hr`, `/hr/employees/:id` | `src/pages/HR.tsx`, `src/pages/EmployeeProfile.tsx`, `src/components/employees/WorkerMobileInviteButton.tsx` | add-employee, edit-remove-employee, employee-profile-schads, invite-worker-mobile |
| `people/qualifications-and-screening.md` | Add, renew or remove a qualification (with document). Which qualifications rostering requires. "Cannot roster …" and the override hint. Grace banner (old records only). Record a screening verification (NDISWSD / aged care). Worker Docs overview. Compliance register: chase, remind, escalate. Expiry reminders (90/30/7/day of). The Compliance Docs store is not tracking (GAP-017). | `/hr/employees/:id?tab=qualifications`, `/client-management?tab=doc_compliance`, `/ops/compliance`, `/compliance-docs` | `src/components/employees/QualificationDialog.tsx`, `src/hooks/use-employee-qualifications.ts`, `src/components/ScreeningRecordsPanel.tsx`, `src/components/WorkerComplianceHub.tsx`, `src/pages/provider/ComplianceRegister.tsx`, `src/pages/ComplianceDocs.tsx`, `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` | add-qualification, record-screening, chase-compliance |
| `people/onboarding-and-profile-changes.md` | Approve a worker's onboarding or ask for changes ("Approve anyway"). Approve or reject bank, super or emergency-contact changes (MFA step-up, 24-hour cooling-off, second approver). Cancel a queued change. | `/hr/onboarding-approvals`, `/admin/profile-change-approvals` | `src/pages/OnboardingApprovals.tsx`, `src/components/hr/OnboardingReviewDrawer.tsx`, `src/pages/ProfileChangeApprovals.tsx`, `supabase/migrations/20261002050200_tier2_mfa_bank_super.sql` | review-onboarding, approve-profile-change |
| `people/timesheets-leave-and-attendance.md` | Approve or reject weekly timesheets (SCHADS check; approval locks the week). Approve manual hour entries. Approve leave (`/hr` Leave Requests). Time Off page. Attendances (R). Ops Inbox auto-approve policy TS-01 (R). Expenses approval (R). `/timesheets` is project time, not care shifts (GAP-025). | `/admin/timesheet-approvals`, `/hr`, `/time-off`, `/attendances`, `/ops-inbox`, `/expenses`, `/timesheets` | `src/pages/TimesheetApprovals.tsx`, `src/components/ManualTimesheetReview.tsx`, `src/pages/HR.tsx`, `src/pages/TimeOff.tsx`, `src/pages/Attendances.tsx`, `src/pages/OpsInbox.tsx`, `src/pages/Expenses.tsx`, `src/pages/Timesheets.tsx` | approve-timesheets, approve-leave, TS-01, TS-02 |
| `people/payroll.md` | Load or add SCHADS rates. Award cutover (classify, confirm, cut over). Generate, approve and lock, mark paid, discard a draft. Manual payslip. Super, payslips and bank payments tabs (R). | `/payroll` (tabs payroll-runs, shift-pay, super, payslips, bank-payments, schads-rates, award-cutover) | `src/pages/Payroll.tsx`, `src/components/client-management/SchadsRatesManager.tsx`, `src/components/client-management/SchadsCutoverTab.tsx` | schads-rates, award-cutover, payroll-run |
| `people/portals-and-access-requests.md` | Portal Requests (approve, decline, grant worker portal access, share a document, mark as sent). Invite, suspend, reactivate or remove access for each portal. `/requests` standalone. | `/portals` (tabs requests, worker, client, family, sc, pm, sub), `/requests` | `src/pages/Portals.tsx`, `src/pages/Requests.tsx`, `src/lib/portal-access.ts` | portal-access |

#### `staff-admin/operations/`

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `operations/client-management-tour.md` | The page menu (Operations / Clinical / Admin & Billing). The segment selector. Deep links `?tab=`. The Coordinating timer (Start call / End call). What subcontractor members can't see. How managers open it (Ctrl/Cmd+K). | `/client-management` | `src/pages/ClientManagement.tsx` | (navigation; part of NAV-01) |
| `operations/clients.md` | Create a client. Edit it. Mark it inactive. Delete it (admins; soft delete). Invite a client to the portal. Assign preferred workers. Contacts, Consent, Checklists (R). Print profile. | `/client-management?tab=clients`, `?tab=contacts`, `?tab=consent`, `?tab=checklists` | `src/components/client-management/ClientsTab.tsx`, `src/components/client-management/AssignWorkerDialog.tsx` | CLIENT-01, CLIENT-02, CLIENT-03, CLIENT-04 |
| `operations/care-plans-and-intake.md` | Create or edit a care plan. Goals and supports. Funding categories. Billing-readiness badges ("Can't invoice: set plan management"). Upload a plan and approve the intake chain. Care plan intake. Service agreements (R). Plan reviews and evidence pack (R). Intake pipeline (R). | `/client-management?tab=care_plans`, `/ops/care-plan`, `/ops/agreements`, `/ops/reviews`, `/ops/pipeline` | `src/components/client-management/CarePlansTab.tsx`, `src/components/client-management/GoalsTracker.tsx`, `src/components/client-management/CarePlanSupportsEditor.tsx`, `src/components/client-management/FundsManagement.tsx`, `src/components/client-management/CarePlanUpload.tsx`, `src/pages/provider/CarePlanIntake.tsx`, `src/pages/provider/Agreements.tsx`, `src/pages/provider/PlanReviews.tsx`, `src/pages/provider/IntakePipeline.tsx`, `src/lib/intake-chain.ts` | CAREPLAN-01, CAREPLAN-02 |
| `operations/schedule.md` | The one calendar (Staff/Client rows, Daily/Weekly/Fortnightly/List, filters). Roster a shift. Add a vacant shift and broadcast it. Move or reassign (drag, Edit, Bulk edit). Approve. Cancel (both rule sets). Publish a week (award flags). Templates. Alerts and extra hours. Shift swaps. Capacity. Export and print. Where the Schedule appears (Client Management, Rostering → Week, Roster builder). | `/client-management?tab=schedule`, `/planning`, `/ops/roster`, `/ops/capacity` | `src/components/schedule/` (ScheduleView, ScheduleGrid, ScheduleList, ShiftFormDialog, ShiftDetailSheet, BroadcastDialog, BulkEditBar, AlertsSheet), `src/components/client-management/CancellationDialog.tsx`, `src/components/ShiftAlertsManager.tsx`, `src/components/client-management/RosteringTab.tsx`, `src/components/provider/ShiftSwapRequests.tsx`, `src/pages/Planning.tsx`, `src/pages/provider/RosterBuilder.tsx`, `src/pages/provider/Capacity.tsx`, `src/lib/schedule.ts`, `src/lib/schedule-actions.ts`, `src/lib/roster.ts`, `supabase/migrations/20260927110000_roster_flags_publish.sql` | SCHED-01 … SCHED-09 |
| `operations/completing-shifts.md` | The 7-step completion wizard from the manager side. Why "no check-in record found" blocks it (GAP-036). What billing does afterwards (BILL refusal reasons). | `/client-management?tab=schedule` | `src/components/compliance/ShiftCompletionWizard.tsx`, `src/lib/billing-week.ts` | COMP-01 |
| `operations/documents.md` | Client documents (upload, request, share into the participant's app, print, download). Organisation documents (folders, upload, E-Signatures). | `/client-management?tab=documents`, `/documents` | `src/components/client-management/DocumentsTab.tsx`, `src/pages/Documents.tsx` | DOC-01, DOC-02 |
| `operations/helpdesk-and-worker-support.md` | Log a request on someone's behalf. Reply, add an internal note, assign, prioritise, resolve. First-response target. Worker support when Helpdesk is off. Family Support Chat lands in Live Chat (GAP-084). | `/helpdesk`, `/support-requests`, `/live-chat` | `src/pages/Helpdesk.tsx`, `src/lib/helpdesk.ts`, `src/hooks/use-helpdesk.ts`, `src/pages/SupportRequests.tsx` | HD-01, HD-02, HD-03 |
| `operations/sil-homes.md` (R) | Houses, residencies, Roster of Care. | `/sil` | `src/pages/SilHouses.tsx` | — |
| `operations/maintenance.md` (R) | Equipment register, maintenance requests. Linked only from an IoT toast. | `/maintenance` | `src/pages/Maintenance.tsx` | — |

#### `staff-admin/finance/`

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `finance/invoicing-and-payments.md` | Add completed shifts to weekly invoices. Issue weekly invoices (auto-issued Monday 6am). Manage an invoice (approval, mark sent or paid, dispute, correct lines, re-issue, send, history). Record a payment or partial payment. Billing runs. Costing & invoicing (R). Shift profitability (R). Export to Xero / accounting sync (R). | `/finance` (tabs invoices, billing, shifts, payments, banking, super), `/ops/costing`, `/finance/profitability` | `src/pages/Finance.tsx`, `src/components/finance/ShiftInvoiceGenerator.tsx`, `src/components/finance/BillingOps.tsx`, `src/lib/billing-week.ts`, `src/lib/billing-runs.ts`, `src/pages/provider/Costing.tsx`, `src/pages/ShiftProfitability.tsx` | INV-01, INV-02, INV-03, INV-04, PAY-01 |
| `finance/ndis-pricing-and-claims.md` | Price Guide (add item, Sync from NDIA, upload). NDIS claims (new claim, submit to invoices, Bulk Claim CSV for myplace, import outcome). Registration gate messages. HCP price upload. Direct PRODA lodgement is not available (GAP-027). | `/client-management?tab=pricing`, `?tab=ndis_claims`, `?tab=ndis_bookings`, `?tab=hcp_upload` | `src/components/client-management/NDISPriceGuide.tsx`, `src/components/client-management/NDISClaimsManager.tsx`, `src/components/registration/ClaimingGate.tsx`, `src/components/finance/HcpPriceUploader.tsx` | add-prices, CLAIM-01, CLAIM-03 |
| `finance/aged-care-claims-and-budgets.md` | Support at Home claims (build, validate, export, mark submitted (staged), import outcome; nothing is lodged). Support at Home budgets (provision a quarter, carryover). Budget reports. SaH price guide. QFR, DEX (R). | `/client-management?tab=aged_care_claims`, `/settings/sah-budgets`, `/client-management?tab=budget_reports`, `?tab=qfr`, `?tab=dex` | `src/components/client-management/AgedCareClaimsTab.tsx`, `src/pages/SahBudgets.tsx`, `src/components/BudgetReports.tsx`, `src/components/client-management/SahPriceGuideTab.tsx`, `docs/agedcare-sah-claiming.md` | CLAIM-02, FUND-01 |
| `finance/ndis-funding-periods.md` | Generate periods (cadence). Needs attention. Roll over unspent. | `/funding-periods` | `src/pages/FundingPeriods.tsx` | FUND-02 |
| `finance/subcontractor-shifts-and-payments.md` | Authorise a subcontractor shift: the coordinator leg ("Authorise (SC)"); why the PRTCAS leg is someone else; "the amount changed". Sign or reject a delivery claim. Pay or release a remittance (MFA, Tier 2, dual approval). Approve coordination time for billing. Restrict or release a payee. | `/admin/subcontractor-claims`, `/admin/billing-ops`, `/admin/restricted-payments` | `src/pages/SubcontractorClaims.tsx`, `src/lib/subcontractor-claims.ts`, `src/pages/BillingOps.tsx`, `src/pages/admin/RestrictedPayments.tsx`, `docs/business-rules.md` | AUTH-01, AUTH-02, AUTH-03, COORD-BILL-01, PAY-02 |
| `finance/reporting.md` | Range picker. Report builder over Invoices, Deals, Sales Orders, Employees, Products, Expenses, Leads, Helpdesk Tickets. Save. Schedule an emailed report. No NDIS or compliance reports here (GAP-018). | `/reporting` | `src/pages/Reporting.tsx`, `src/components/ReportBuilder.tsx` | run-schedule-report |

#### `staff-admin/compliance/`

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `compliance/incidents.md` | Report an incident. Investigate, resolve, close. Send for approval. Triage reportable incidents with no programme. Build an NDIS Commission reportable-incident notice (notice windows). Complete the notice and record lodgement. | `/client-management?tab=incidents`, `/admin/reportable-incidents`, `/regulatory-notifications`, `/regulatory-notifications/:id` | `src/components/client-management/IncidentsTab.tsx`, `src/pages/admin/ReportableIncidents.tsx`, `src/pages/RegulatoryNotifications.tsx`, `src/lib/admin-design.ts` | INC-01, INC-02, INC-03, reportable-incident |
| `compliance/external-auditors-and-audit-reports.md` | Give an external auditor a read-only login. Hand over the credentials (shown once). Confirm the result and end access. Revoke. Read auditor findings. | `/admin?tab=auditors`, `/audit-reports` | `src/components/admin/AuditorAssignmentManager.tsx`, `supabase/functions/create-auditor/index.ts`, `src/pages/AuditReports.tsx` | external-auditor, view-audit-reports |
| `compliance/dashboards.md` | Dashboard KPIs and the welcome card. Manager Command Dashboard (R). Ops Inbox (R). Restrictive practices, eMAR, Note Review (R; Clinical menu). | `/dashboard`, `/manager-dashboard`, `/ops-inbox`, `/client-management?tab=restrictive_practices`, `?tab=emar`, `?tab=note_review` | `src/pages/Dashboard.tsx`, `src/pages/ManagerDashboard.tsx`, `src/pages/OpsInbox.tsx` | — |

### 2.3 `staff-employee/`: employee and viewer in the back office

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `staff-employee/what-you-can-open.md` | What employees and viewers can use, and which sidebar tiles send you back to the Dashboard (GAP-024). Time Off: new leave request. Attendances: check in and out (R). Settings tabs. Worker portal link in the Account menu. | `/dashboard`, `/time-off`, `/attendances`, `/settings` | `src/components/AppSidebar.tsx`, `src/pages/TimeOff.tsx`, `src/pages/Attendances.tsx`, `src/pages/Settings.tsx` | — |
| `staff-employee/coordination.md` (R) | The in-tenant coordinator caseload (care plan, goals, medication chart, notes, funding read-only). Job board approvals for coordinated participants. Clarifies that this is not the SC firm workspace. | `/coordination`, `/job-board-approvals` | `src/pages/Coordination.tsx`, `src/lib/coordination.ts`, `src/pages/JobBoardApprovals.tsx` | — |

### 2.4 `worker/`

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `worker/getting-started.md` | Your invite email. Accept the invitation. Verify your mobile. Confirm details. Payroll and compliance. Create a PIN. Fingerprint. Sign in (PIN or password). Lock screen. Change PIN. Sign out. Phone only, no iPad or computer (GAP-045). Forgotten PIN (GAP-044). | `/m/setup/:token`, `/m/setup/:token/onboard`, `/m/setup/:token/pin`, `/m/bio`, `/m/login`, `/m/pin`, `/m/profile` | `src/pages/mobile/SetupWelcome.tsx`, `src/pages/mobile/Onboarding.tsx`, `src/pages/mobile/SetupPin.tsx`, `src/pages/mobile/Biometric.tsx`, `src/pages/mobile/Login.tsx`, `src/components/mobile/LockScreen.tsx`, `src/lib/worker-auth.ts`, `src/lib/biometric-unlock.ts`, `src/components/mobile/MobileLayout.tsx`, `supabase/functions/worker-mobile-setup/index.ts`, `supabase/functions/worker-mobile-pin-verify/index.ts` | W01, W02, W03, W04, W36 |
| `worker/web-login.md` | Get a staff login and link it to your worker record. Sign in on the web. "Employee Record Found" / "Request Access" / "Account Inactive". | `/login`, `/worker` | `src/pages/WorkerPortal.tsx`, `src/contexts/AuthContext.tsx`, `src/pages/Login.tsx`, `supabase/migrations/20260924100000_batchA_employee_link_anacc_policy.sql` | W05, W06 |
| `worker/before-your-first-shift.md` | The readiness card and panel. Each item and where it is fixed. Send to my manager. Changes requested. Tax file number declaration. | `/m/today`, `/worker?tab=today`, `/m/profile?sec=tax`, `/worker?tab=profile` | `src/components/mobile/ReadinessCard.tsx`, `src/components/worker/WorkerReadinessPanel.tsx`, `src/lib/worker-readiness.ts`, `src/components/worker/TaxDeclarationForm.tsx`, `src/components/worker/WorkerTaxCard.tsx`, `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` | W07, W08 |
| `worker/your-details-bank-and-super.md` | Mobile, email, address, date of birth. Emergency contact. Change bank or super (manager approval, 24 hours). Extra super. Payment summaries. | `/m/profile?sec=details`, `?sec=emergency`, `?sec=bank`, `?sec=summaries`, `/worker?tab=profile`, `/worker?tab=payslips` | `src/pages/mobile/Profile.tsx`, `src/components/mobile/BankSuperForms.tsx`, `src/pages/WorkerPortal.tsx`, `src/hooks/use-worker-mobile.ts`, `src/hooks/use-worker-readiness.ts` | W09, W10, W11 |
| `worker/qualifications-and-documents.md` | Upload a qualification renewal. Add a missing qualification. Other documents (licence, insurance, rego, visa, contract). Web Documents tab (private store; does not count for compliance, GAP-049). Expiry reminders. My Skills (web). | `/m/profile?sec=quals`, `/m/profile?sec=docs`, `/worker?tab=documents`, `/worker?tab=skills`, `/m/today` | `src/pages/mobile/Profile.tsx`, `src/components/mobile/OtherDocumentUpload.tsx`, `supabase/functions/worker-mobile-qualification-upload/index.ts`, `supabase/functions/_shared/worker-document.ts`, `src/components/worker/WorkerDocumentsTab.tsx`, `src/lib/worker-profile.ts`, `src/pages/mobile/Today.tsx` | W12, W13, W34 |
| `worker/today-and-check-in.md` | Today's shifts. "You can't start shifts". Check in on the phone (geofence, ±2 h window). On shift (rostered supports). Check in and out on the web (Pre-Shift Compliance Check). Cancelled shifts and pay. | `/m/today`, `/m/shift/:id/checkin`, `/m/shift/:id/on`, `/worker?tab=today`, `/worker?tab=upcoming`, `/worker?tab=attendance` | `src/pages/mobile/Today.tsx`, `src/pages/mobile/CheckIn.tsx`, `src/pages/mobile/OnShift.tsx`, `src/lib/worker-mobile.ts`, `src/pages/WorkerPortal.tsx`, `src/components/compliance/PreShiftComplianceDialog.tsx`, `supabase/migrations/20260926140000_worker_mobile_app.sql`, `supabase/migrations/20260927100000_fix_first_hardening.sql` | W14, W15, W16 |
| `worker/completing-a-shift.md` | Phone 4-step wizard (supports, progress note with dictation and AI assist, wellbeing and incidents, medication, travel, declaration). What just happened. Web 7-step wizard and digital signature. Sleepover active time (web). Hours over the roster are capped until approved. | `/m/shift/:id/complete`, `/m/shift/:id/done`, `/worker?tab=today`, `/worker?tab=compliance` | `src/pages/mobile/CompleteShift.tsx`, `src/lib/worker-shift.ts`, `src/pages/mobile/ShiftDone.tsx`, `src/components/compliance/ShiftCompletionWizard.tsx`, `src/components/worker/SleepoverActiveLog.tsx`, `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` | W17, W18, W19 |
| `worker/offers-roster-and-swaps.md` | Accept or decline an offer (phone, web). Why an offer can't be accepted. Board. Roster this week and next. Cancellation pay. Ask a colleague to swap. Answer a swap. Cancel your request. | `/m/work?tab=offers`, `?tab=board`, `?tab=roster`, `/worker?tab=offers` | `src/pages/mobile/work/Offers.tsx`, `src/pages/mobile/work/Board.tsx`, `src/pages/mobile/work/Roster.tsx`, `src/components/mobile/ShiftSwapForm.tsx`, `src/components/mobile/ShiftSwapAnswer.tsx`, `src/lib/shift-swap.ts`, `src/components/worker/WorkerShiftOffersTab.tsx` | W20, W21, W22 |
| `worker/timesheets.md` | Phone manual entry (last 28 days, at most 16 h). Award verification line. Web weekly timesheet: submit or resubmit. | `/m/work?tab=timesheets`, `/worker?tab=timesheets` | `src/pages/mobile/work/Timesheets.tsx`, `src/components/worker/WorkerTimesheetsTab.tsx`, `supabase/migrations/20260927190000_worker_mobile_design_b.sql`, `supabase/migrations/20260723100000_module2_worker_timesheets.sql` | W23, W24 |
| `worker/availability-and-leave.md` | Unavailability on the phone (one-off) and the web (recurring, times, remove). Leave balances. Request leave (types differ between phone and web, GAP-047). FDV leave is confidential. | `/m/work?tab=unav`, `?tab=leave`, `/worker?tab=unavailability`, `/worker?tab=leave` | `src/pages/mobile/work/Unavailability.tsx`, `src/pages/mobile/work/Leave.tsx`, `src/components/worker/WorkerUnavailabilityTab.tsx`, `src/components/worker/WorkerLeaveTab.tsx`, `src/lib/leave-engine.ts`, `src/lib/worker-work.ts` | W25, W26 |
| `worker/pay-and-expenses.md` | Pay slips (lines, tax basis, PDF). Income summary and Print. Report a pay problem (web). Claim an expense: phone (no receipt, GAP-040) and web (receipt scan). | `/m/work?tab=pay`, `?tab=expenses`, `/worker?tab=payslips`, `/worker?tab=expenses` | `src/pages/mobile/work/PaySlips.tsx`, `src/pages/mobile/work/Expenses.tsx`, `src/components/worker/WorkerPayslipsTab.tsx`, `src/components/payroll/PayrollCorrections.tsx`, `src/components/worker/WorkerExpensesTab.tsx`, `src/lib/worker-work.ts` | W27, W28 |
| `worker/messages-chat-and-knowledge.md` | Message your care team or the office. Why it needs a staff login. Team chat. Acknowledge a knowledge article. Web Messages tab. | `/m/messages`, `/worker?tab=messages`, `/discuss`, `/knowledge-base` | `src/pages/mobile/Messages.tsx`, `src/pages/mobile/TeamChatPanel.tsx`, `src/hooks/use-worker-chat.ts`, `src/components/MessagingCenter.tsx`, `src/components/worker/WorkerTeamLinks.tsx` | W29, W30 |
| `worker/support-help-and-offline.md` | Raise a support request (web). Help & how-to on the phone. The web Help tab. Working without signal: what queues and what doesn't (GAP-043). Refer a worker or client. | `/worker?tab=tickets`, `/worker?tab=help`, `/worker?tab=referrals`, `/m/help` | `src/components/WorkerSupportTickets.tsx`, `src/pages/mobile/Help.tsx`, `src/components/worker/WorkerHelpTab.tsx`, `src/components/worker/help-content.ts`, `src/lib/worker-queue.ts`, `src/components/worker/RequiresOnline.tsx` | W31, W32, W33, W35 |
| `worker/subcontractor-space-workers.md` | What works and what is refused for workers of a PRTCAS subcontractor space ("the office" = the subcontractor's managers). | `/m/*` | `supabase/migrations/20261002021200_subcontractor_space_messages.sql`, `src/lib/worker-mobile.ts` | — |

### 2.5 `applicant/`: firms before approval

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `applicant/register-your-business.md` | Register as a plan manager, support coordinator or provider. Registered providers can't be subcontractors (and the wrong pricing page, GAP-060). Set your password from the invite. First sign-in lands on the onboarding pack. | `/join`, `/reset-password`, `/login`, `/entity` | `src/pages/JoinPortal.tsx`, `supabase/functions/register-business-entity/index.ts`, `src/lib/subcontractor-eligibility.ts`, `src/pages/ResetPassword.tsx`, `src/pages/Login.tsx` | EO-01, EO-02, EO-03 |
| `applicant/onboarding-pack.md` | Business and bank details. Compliance documents per firm type (table). E-sign the subcontractor agreement (refresh afterwards, GAP-073). Statutory declaration must be witnessed. Status badges. Changes requested. What approval gives each firm type. | `/entity`, `/sign/:token` | `src/components/entities/OnboardingForm.tsx`, `supabase/functions/start-agreement-esign/index.ts`, `src/pages/SignDocument.tsx`, `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql`, `supabase/migrations/20261029130000_two_person_identity.sql` | EO-04, EO-05, EO-06, EO-07, EO-08 |

### 2.6 `firms/`: shared by approved plan-management and support-coordination firms

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `firms/your-workspace.md` | The rail (or Section picker on phones). Badges. `?s=` links. Firms with their own workspace (sidebar sections, `/dashboard`). No Settings page for tenant-less logins: change your password with Forgot password (GAP-067). Talk to a person. | `/entity`, `/dashboard` | `src/pages/EntityPortal.tsx`, `src/lib/entity-sections.ts`, `src/components/AppSidebar.tsx` | EO-13 |
| `firms/organisation-and-team.md` | Update contact details (owner or admin). What is read-only. Invite a worker, revoke an invitation, deactivate or reactivate a member. | `/entity?s=organisation`, `/entity?s=team` | `src/components/entities/EntityOrganisationPanel.tsx`, `src/components/entities/TeamPanel.tsx`, `supabase/functions/invite-entity-worker/index.ts` | EO-10, EO-11 |
| `firms/family-access-requests.md` | Approve or decline a family member's read-only portal access. PM-only firms have no Home, so these requests are not reachable for them (GAP-066). | `/entity?s=overview`, `/provider-portal` | `src/components/entities/FamilyRequestsPanel.tsx` | EO-12 |

### 2.7 `plan-manager/`

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `plan-manager/onboard-clients.md` | Onboard a plan-managed client (read details from the plan, budgets). Withdraw a request. | `/entity?s=pmonboard` | `src/components/entities/pm/PmWorkspaceSections.tsx`, `src/components/entities/pm/PlanExtractionReview.tsx`, `src/hooks/use-pm-workspace.ts`, `src/lib/pm-workspace.ts` | PM-01, PM-02 |
| `plan-manager/invoice-intake.md` | Add an invoice (upload). Email intake address. Check and enter an invoice onto the claims board. Reject. Dismiss a duplicate. Read again. | `/entity?s=invoices` | `src/components/entities/PmInvoiceIntakePanel.tsx`, `src/lib/pm-intake-read.ts`, `src/lib/pm-intake-lines.ts`, `src/hooks/use-pm-gaps.ts` | PM-03, PM-04 |
| `plan-manager/claims-board-validation-and-risk.md` | The five lanes. Approve (affiliated disclosure), query, reject. Send back a PRTCAS-subcontractor invoice. Validation results. Risk review: hold and query, or clear. | `/entity?s=claims`, `/entity?s=validation`, `/entity?s=risk` | `src/components/entities/pm/PmClaimsBoard.tsx`, `src/lib/pm-claims-board.ts`, `src/pages/EntityPortal.tsx`, `src/components/entities/pm/PmRiskSection.tsx`, `src/lib/pm-risk.ts` | PM-05, PM-06, PM-13 |
| `plan-manager/ndia-claiming.md` | Draft a claim. Export a bulk batch and upload it in myplace. Retry a download. Import results. Rejections: void, alert coordinator, open myplace, fix and re-claim, close. Missing registration number (GAP-061). | `/entity?s=claims`, `/entity?s=submissions`, `/entity?s=rejections` | `src/components/entities/pm/PmNdiaSections.tsx`, `src/hooks/use-pm-ndia.ts`, `src/hooks/use-pm-design.ts`, `src/lib/claim-rejection-map.ts` | PM-07, PM-08, PM-09, PM-10 |
| `plan-manager/remittance-and-provider-payments.md` | Reconcile NDIA remittance. Investigate unmatched lines. Payment runs (charge to, create, mark paid with reference, cancel, remittance advice CSV). Receipts. | `/entity?s=remittance` | `src/components/entities/pm/PmNdiaSections.tsx`, `src/components/entities/PmPaymentRunPanel.tsx`, `src/components/entities/pm/PmRemittanceAdvice.tsx` | PM-11, PM-12 |
| `plan-manager/participant-statements.md` | Build, email, print or download a statement. Sent to. The 10-minute resend guard. | `/entity?s=statements` | `src/components/entities/pm/PmStatementsSection.tsx`, `src/lib/pm-statement.ts`, `src/hooks/use-pm-gaps.ts` | PM-14 |

### 2.8 `support-coordinator/`

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `support-coordinator/home.md` | Triage your day (tiles, new requests, needs attention). | `/entity?s=overview` | `src/components/entities/sc/ScApprovalsSections.tsx`, `src/components/entities/EntityWorkQueue.tsx` | SC-01 |
| `support-coordinator/requests-and-onboarding.md` | Accept or decline a request for service. Log a PACE RFS or My Aged Care referral. Onboard a client yourself. Import referrals. Export your caseload. Move a client on the onboarding board. | `/entity?s=rfs`, `/entity?s=participants`, `/entity?s=onboarding` | `src/components/entities/sc/ScWorkspaceSections.tsx`, `src/components/entities/sc/ScSections.tsx`, `src/hooks/use-sc-workspace.ts`, `src/lib/sc-workspace.ts` | SC-02, SC-03, SC-04, SC-05 |
| `support-coordinator/participants-and-budgets.md` | Profile hub. Documents. External reports upload. Plan statement. Plan and budgets with burn rate. Whole-caseload utilisation. What you can't see. | `/entity?s=participants`, `/entity?s=budgets` | `src/components/entities/sc/ScSections.tsx`, `src/components/entities/ParticipantReports.tsx`, `src/components/entities/ParticipantStatementDialog.tsx`, `src/components/entities/CaseloadUtilisationPanel.tsx` | SC-06, SC-17 |
| `support-coordinator/providers-recommendations-and-referrals.md` | Recommend at least 3 providers with reasoning of at least 40 characters (AI check). Record the participant's choice. Send a consented referral. | `/entity?s=providers` | `src/components/entities/ScRecommendationDialog.tsx`, `src/components/entities/ScRecommendationHistory.tsx`, `src/components/entities/sc/ScSections.tsx` | SC-07, SC-08, SC-09 |
| `support-coordinator/case-notes-goals-and-reports.md` | Case note with billable time (07_002). Goal progress. Compile an NDIA report. My billing. | `/entity?s=notes`, `/entity?s=goals`, `/entity?s=reports`, `/entity?s=billing` | `src/components/entities/sc/ScSections.tsx`, `src/components/entities/sc/ScWorkspaceSections.tsx`, `src/components/entities/CoordinationBillingPanel.tsx` | SC-10, SC-11, SC-12 |
| `support-coordinator/agreements-approvals-and-job-board.md` | Chase agreements, request consents. Release a delivered shift for payment. Approve or decline client and family service requests. Approve or decline job board listings. Raise a listing. | `/entity?s=agreements`, `/entity?s=approvals`, `/entity?s=job-board` | `src/components/entities/sc/ScWorkspaceSections.tsx`, `src/components/entities/sc/ScApprovalsSections.tsx`, `src/components/job-board/JobBoardApprovalsPanel.tsx`, `src/components/job-board/RaiseListingDialog.tsx`, `src/hooks/use-job-board.ts` | SC-13, SC-14, SC-15, SC-16 |

### 2.9 `provider/`: care-provider subcontractors

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `provider/your-portal.md` | Overview (PRTCAS space card, My Participants, care log, delivery claims, remittances). Workspace navigation. Space vs legacy own-workspace. Field workers' read-only view. | `/provider-portal` | `src/pages/ProviderPortal.tsx`, `src/components/subcontractor/SubcontractorRulePanels.tsx`, `src/pages/subcontractor/SubcontractorShell.tsx` | PR-01 |
| `provider/clients-bookings-and-job-board.md` | Onboard a client to PRTCAS. Book a service (one-off or recurring). Cancel a visit. Care notes (read only). Accept a job-board offer. | `/provider-portal/clients`, `/provider-portal/shifts`, `/provider-portal/care-notes`, `/provider-portal/jobs` | `src/pages/subcontractor/SubClients.tsx`, `src/pages/subcontractor/SubShifts.tsx`, `src/pages/subcontractor/SubCareNotes.tsx`, `src/pages/subcontractor/SubJobs.tsx`, `src/hooks/use-subcontractor-workspace.ts`, `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` | PR-02, PR-03, PR-07 |
| `provider/workers-and-portal-access.md` | Add a worker. Send screening to PRTCAS. Invite to mobile. Suspend or reactivate family access. | `/provider-portal/workers`, `/provider-portal/portals` | `src/pages/subcontractor/SubWorkers.tsx`, `src/pages/subcontractor/SubPortals.tsx` | PR-04, PR-09 |
| `provider/compliance-documents.md` | Upload a renewal. Status meanings. Reminders (90/30/7/1 days). Auto-suspension and re-approval (GAP-062). | `/provider-portal/compliance` | `src/pages/subcontractor/SubCompliance.tsx`, `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` | PR-06 |
| `provider/invoices-remittance-and-accounting.md` | Submit the monthly invoice to PRTCAS. Held visits. The retention shown on each row (GAP-070). Remittance. Connect Xero, QuickBooks or MYOB and map accounts. | `/provider-portal/invoices`, `/provider-portal/remittance`, `/provider-portal/accounting` | `src/pages/subcontractor/SubInvoices.tsx`, `src/pages/subcontractor/SubRemittance.tsx`, `src/pages/subcontractor/SubAccounting.tsx` | PR-05, PR-10 |
| `provider/messages.md` | New message to PRTCAS, a client or a worker. Reply. | `/provider-portal/messages` | `src/pages/subcontractor/SubMessages.tsx` | PR-08 |
| `provider/coordination-and-leaving-prtcas.md` | The 5-client coordination unlock. Assign or end a coordinator. Coordinator care plans. Leave PRTCAS after becoming registered (declare, verify, choose plan, 30-day notice, stay). API / MCP page (R, GAP-071). | `/provider-portal/coordination`, `/provider-portal`, `/admin?tab=registration` (legacy), `/provider-portal/api` | `src/pages/subcontractor/SubCoordination.tsx`, `src/components/subcontractor/SpaceCoordinatorPlans.tsx`, `src/components/subcontractor/SubcontractorRulePanels.tsx`, `src/pages/subcontractor/SubApi.tsx` | PR-11, PR-12 |

### 2.10 `prtcas-operator/`

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `prtcas-operator/access-views-and-staff.md` | Become the PRTCAS support operator (listed email + PRTCAS ABN). The "Signed in as" switch. Adding other PRTCAS staff (GAP-001: no working invite). Changing staff roles. platform_admin-only features (GAP-080). | `/signup`, `/prtcas-approvals`, `/apps`, `/admin?tab=users` | `supabase/migrations/20261029100000_platform_operator_claim.sql`, `supabase/functions/atomic-onboard/index.ts`, `src/components/OnboardingWizard.tsx`, `src/components/AppSidebar.tsx`, `src/pages/Admin.tsx` | op-get-access, op-switch-view, op-staff-roles |
| `prtcas-operator/support-inbox.md` | Answer a question. Internal note. Resolve, reopen, close. Requester personas and "(applicant)". Unanswered questions and guide feedback (how to turn them into guide fixes). | `/admin/support-inbox`, `/admin/support-inbox?view=insights` | `src/pages/admin/SupportInbox.tsx`, `src/components/help/HelpInsights.tsx`, `supabase/migrations/20261028190000_help_handover.sql`, `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql`, `supabase/migrations/20261028170000_help_guide_misses.sql` | op-support-reply, op-support-internal-note, op-support-status, op-help-insights |
| `prtcas-operator/sales-enquiries.md` | Follow up a demo or Contact-sales enquiry. | `/admin/sales-enquiries` | `src/pages/admin/SalesEnquiries.tsx`, `src/lib/public-sales.ts` | op-sales-enquiry |
| `prtcas-operator/tenant-billing-and-plans.md` | Read tenant lifecycle states. Stripe dry run and resync (platform_admin). Set a plan directly (own tenant only, GAP-077). Admin → Tenants (GAP-076). | `/admin/tenant-billing`, `/admin?tab=billing`, `/admin?tab=tenants` | `src/pages/admin/TenantBilling.tsx`, `src/lib/tenant-billing.ts`, `supabase/functions/billing/resync.ts`, `src/pages/Admin.tsx` | op-tenant-billing, op-set-plan |
| `prtcas-operator/audit-access-and-exports.md` | Tier 1 / Tier 2 and the dual-factor override. Verify a tenant's chain. Request, approve or decline, and run audit exports (log, evidence pack, screening audit, shift sample). Auditor logins in any tenant. | `/admin/access`, `/admin/audit-log`, `/admin/audit-reports`, `/admin?tab=auditors` | `src/pages/admin/AccessRoles.tsx`, `src/pages/admin/AuditLog.tsx`, `src/pages/admin/AuditEvidence.tsx`, `src/components/admin/AuditExportGate.tsx`, `src/components/admin/Tier2StepUp.tsx`, `src/components/admin/AuditorAssignmentManager.tsx`, `supabase/migrations/20260930040100_audit_export_approvals.sql` | op-dual-factor, op-audit-log, op-approve-export, op-evidence-pack, op-create-auditor, op-end-auditor |
| `prtcas-operator/registrations-subcontractors-and-approvals.md` | Verify or decline a registration. Register sources. PRTCAS Approvals. Review a subcontractor application. Providers & allocations. Give the PRTCAS sign-off on a subcontractor shift. | `/admin/ndis-providers`, `/admin?tab=registration`, `/prtcas-approvals`, `/admin/subcontractor-claims` | `src/pages/NdisProviderAdmin.tsx`, `src/components/entities/SubcontractorReviewDialog.tsx`, `src/components/admin/RegistrationWorkflowPanel.tsx`, `src/components/admin/TenantRegistrationPanel.tsx`, `src/pages/PrtcasApprovalInbox.tsx`, `src/pages/SubcontractorClaims.tsx`, `docs/business-rules.md` | op-verify-registration, op-register-sources, op-subcontractor-onboarding, op-providers-allocations, op-prtcas-approvals, op-prtcas-signoff |
| `prtcas-operator/platform-health-and-email-domains.md` | Monitoring. Integrations status. Tenant email domains (pause, resume, remove, release). | `/monitoring`, `/settings/integrations`, `/admin/email-domains` | `src/pages/Monitoring.tsx`, `src/lib/platform-monitoring.ts`, `src/pages/admin/TenantEmailDomains.tsx`, `src/hooks/use-email-domain.ts` | op-monitoring, op-email-domains |
| `prtcas-operator/regulatory-ai-and-roi.md` | Record and acknowledge a regulatory notice. Log supervised AI hours. Record an auto-act mistake. Staged changes. ROI & telemetry (R). | `/admin/regulatory-notices`, `/admin/ai-automations`, `/admin/roi` | `src/pages/admin/RegulatoryNotices.tsx`, `src/pages/admin/AiAutomations.tsx`, `src/lib/admin-design.ts`, `src/pages/admin/RoiTelemetry.tsx` | op-regulatory-notice, op-ai-register |
| `prtcas-operator/knowledge-hub.md` | Enrich, review, publish or unpublish a public Knowledge Hub article. | `/knowledge-admin` | `src/pages/KnowledgeHubAdmin.tsx` | op-knowledge-hub |

### 2.11 `participant-family/`: no help assistant, documentation only

| Page | Tasks | Routes | Main sources | Covers |
|---|---|---|---|---|
| `participant-family/getting-access.md` | Get a login from your provider. Sign in on a computer or a phone. "Nothing to show for this login". Family: use an access token. Request access (and what happens next, GAP-083). | `/login`, `/m/login`, `/family`, `/family-portal` | `supabase/functions/portal-invite/index.ts`, `src/pages/mobile/Login.tsx`, `src/components/mobile/PortalLayout.tsx`, `src/pages/FamilyPortal.tsx`, `src/components/client-management/FamilyVerificationForm.tsx`, `supabase/functions/family-verify/index.ts` | fp-get-login, fp-request-access |
| `participant-family/sharing-with-family.md` | First sign-in choice (Full access / Care updates only). Change or stop sharing. Nominate a family member or carer. What a family contact sees under each scope. | `/m/consent`, `/m/me` | `src/pages/mobile/portal/Consent.tsx`, `src/pages/mobile/portal/Settings.tsx`, `src/lib/mobile-portal.ts` | fp-consent, fp-sharing-settings |
| `participant-family/visits-and-requests.md` | Home, today's visit, upcoming visits. Request extra support. Ask for a change (details, more hours). Cancel a visit (notice and charge). Your requests. Updates inbox. Care notes. | `/m/p`, `/m/f`, `/m/p/notes`, `/m/f/notes`, `/m/inbox`, `/m/me` | `src/pages/mobile/portal/ClientHome.tsx`, `src/pages/mobile/portal/ClientNotes.tsx`, `src/pages/mobile/portal/Inbox.tsx`, `src/pages/mobile/portal/Settings.tsx`, `src/lib/portal-plan.ts`, `src/lib/mobile-portal.ts` | fp-request-service, fp-request-change, fp-cancel-visit |
| `participant-family/money-plan-agreement-and-documents.md` | Budget or Statements by funding type. Approve or query an invoice. Statements (view, CSV, email). Plan and goals. Sign the service agreement. Open shared documents and request a copy. | `/m/p/budget`, `/m/f/budget`, `/m/p/statement/:month`, `/m/p/plan`, `/m/p/agreement`, `/m/p/docs` (and `/m/f/…` equivalents) | `src/pages/mobile/portal/ClientBudget.tsx`, `src/pages/mobile/portal/Statement.tsx`, `src/pages/mobile/portal/Plan.tsx`, `src/pages/mobile/portal/Agreement.tsx`, `src/pages/mobile/portal/Documents.tsx` | fp-invoice-statement, fp-agreement-docs |
| `participant-family/messages-feedback-and-help.md` | Message your coordinator. Feedback, complaints or an incident (anonymous or confidential). Get help from your care team (needs the provider's Helpdesk, GAP-085). There is no chatbot (GAP-086). | `/m/p/messages`, `/m/p/speak`, `/m/p/help` (and `/m/f/…`) | `src/pages/mobile/portal/ClientMessages.tsx`, `src/pages/mobile/portal/SpeakUp.tsx`, `src/pages/mobile/portal/Help.tsx`, `src/lib/helpdesk.ts` | fp-messages, fp-speak-up, fp-get-help |
| `participant-family/desktop-portals.md` | Family Portal tabs (Overview, Shift History, Schedule, Care Information, Feedback, Referrals, Requests, Support Chat). Client Portal (choose a provider, stop working with one, claims and plan reviews, messages). | `/family`, `/client` | `src/pages/FamilyPortal.tsx`, `src/components/family-portal/PortalRequestPanel.tsx`, `src/components/family-portal/FamilyChatWidget.tsx`, `src/pages/ClientPortal.tsx`, `src/components/ProviderChoicePanel.tsx`, `supabase/functions/family-portal-feedback/index.ts` | fp-desktop-family-extras, fp-client-providers |

**Not documented: never mapped, not in any input map.** Do not write pages for these until they have been mapped:
- the coordinator phone app `/m/c`
- Sales & CRM modules
- Projects
- Fleet
- Supplies & Inventory
- Purchase Orders
- Field Service
- Appointments
- Appraisals
- Worker Training (`/elearning`)
- U-Sign envelopes for staff
- Workflows
- AI Agents
- AI Form Generation
- AI Assistant
- Live Chat (as a module)
- Email/SMS marketing
- Recruitment (only `create-job-position` exists)
- Staff Referrals (`/hr/referrals`)
- Laya review queue

They are recorded as GAP-100.

---

## 3. The guide plan

### 3.1 Where the library stands

- **Size.** 26 guides: 20 desktop and 6 mobile, with 117 checks. `HELP_LIBRARY_VERSION = 2`. Captured screens: 0.
- **Desktop guides each persona sees today (all modules on):**

| Persona | Guides |
|---|---|
| platform_admin / company_admin | 20 |
| manager | 16 |
| employee / viewer | 6 |
| worker, provider, plan_manager, support_coordinator | 0 |
| Phone `/m/help` | 6 |

- **Second, untracked help set.** `src/components/worker/help-content.ts` holds 11 articles plus FAQs for `/worker?tab=help`. It has no checks and some labels have drifted (GAP-051). It is input material for the worker guides, not a source of truth.

### 3.2 Schema changes (`src/lib/help/guide-types.ts`, new; WP1a)

~~~ts
export type HelpPortalPersona = "worker" | "provider" | "plan_manager" | "support_coordinator";

export interface HelpGuide {
  id: string; version: number; title: string; summary: string; keywords: string[];
  /** Staff audience (web roles). Empty when the guide is for portal personas only. */
  roles: HelpRole[];
  /** Portal audience. A guide may have both roles and personas (e.g. account guides also shown to
   *  workers on /worker); visible when EITHER matches. */
  personas?: HelpPortalPersona[];
  /** /entity guides: the section the task happens in (src/lib/entity-sections.ts). */
  entitySection?: EntitySectionId;
  /** Owner/admin-only actions: "pmAdmin" (owner/admin of an active PM firm), "owner" (owner/admin
   *  of any active firm, or of the provider's space). */
  entityCap?: "pmAdmin" | "owner";
  /** Only PRTCAS operators (usePrtcasOperator()) see it. */
  prtcasOnly?: boolean;
  modules: string[]; surface: HelpSurface; route: string; lead?: string;
  /** "Before you start" — rendered above the steps. */
  when?: string[];
  steps: HelpStep[]; notes?: string[];
  /** Messages people see when it goes wrong; searchable, rendered "You saw … It means … Do …". */
  errors?: Array<{ message: string; meaning: string; fix: string }>;
  /** task (default) or explainer (authored paragraphs shown verbatim, no steps; ≥1 paragraph). */
  kind?: "task" | "explainer";
  /** The documentation section this guide was generated from. */
  doc?: string;
  checks: Array<{ file: string; text: string }>;
}
~~~

- `guides.ts` keeps its 26 guides. WP2 replaces its local interface with `export type { HelpGuide } from "./guide-types"`.
- `src/lib/help/library.ts` (new) exports:
  - `ALL_GUIDES` = `HELP_GUIDES` plus every `generated/*.ts` `GUIDES`
  - `HELP_LIBRARY_VERSION` = guides.ts base + Σ generated `REVISION`
- `search.ts`, `HelpAssistant.tsx` and the feedback and miss calls switch to `ALL_GUIDES` and the computed library version.

### 3.3 Filtering and panel changes

**`guidesFor(opts)` in `search.ts` (WP1a).** It gains these options:
- `personas?: HelpPersona[]`: the panel's answer personas
- `entitySections?: EntitySectionId[]`
- `entityCaps?: {pmAdmin, owner}`
- `isPrtcasOperator?: boolean`

A guide is visible when all of these hold:
1. Same surface.
2. **Audience:**
   - Its `roles` share a role with the caller **and** the caller has a staff persona (or passed no personas, which keeps today's tests unchanged); **or**
   - Its `personas` share one with the caller.
3. **Modules:**
   - Today's rule (platform admin sees all; otherwise every module must be enabled; `null` hides).
   - This applies only to the role path. Portal routes have no module gate, and `/worker`'s `client-management` is core.
4. `entitySection`, if set, must be in `entitySections`.
5. `entityCap`, if set, must be true in `entityCaps`.
6. `prtcasOnly` guides need `isPrtcasOperator`. Non-operators never see them, platform admins included. A platform_admin is an operator by definition (`usePrtcasOperator`).

**`searchGuides` in `search.ts` (WP1a).**
- `errors[].message` is scored at weight 2, the same as keywords. A pasted error such as "Cannot roster …" then finds its guide.
- Steps stay unsearched.
- A new pin test covers error matching.

**Panel in `HelpAssistant.tsx` (WP1b).**

- **Which guides are shown.** Replace `staff ? guidesFor(...) : []` with:
  ```ts
  guidesFor({ personas: answerPersonas, roles, enabledModules, surface: "desktop",
              entitySections: entitySections(caps).map(s => s.id), entityCaps: caps,
              isPrtcasOperator })
  ```
- **Firm capabilities.**
  - Keep `member_role` from `get_my_entities`.
  - Work out `caps` the way `EntityPortal`/`AppSidebar` do, in a new pure helper `src/lib/help/help-caps.ts`.
  - For a provider, `owner` = owner or admin of the space: `get_my_space` returns a row only for space owners and admins (`_my_subcontractor_entity`).
- **Explainers and errors.**
  - Render `kind: "explainer"` as paragraphs.
  - Render `when[]` as "Before you start".
  - When the match came from an error, lead with that error's meaning and fix.
- **AI picker catalogue.** Send at most **40** entries, ranked by a looser keyword score with no 34% threshold and ties broken by title. Never send the whole visible list. `HELP_AI_MAX_CATALOGUE` (80, server) stays as the hard limit. A new test asserts that the browser never sends more than 40.
- **Starter chips.** Replace the hard-coded starters and examples with per-persona lists:

| Persona | Starter guides |
|---|---|
| staff_admin | `find-page-not-in-sidebar`, `create-shift`, `approve-timesheets`, `change-user-role`, `subscription-change-plan`, `turn-on-mfa` |
| staff_employee | `request-time-off`, `confirm-knowledge-article`, `turn-on-mfa`, `change-password` |
| worker | `worker-check-in-web`, `worker-submit-timesheet`, `worker-request-leave-web`, `worker-payslip-download` |
| plan_manager | `pm-enter-invoice`, `pm-approve-invoice`, `pm-export-bulk-claim`, `pm-pay-providers` |
| support_coordinator | `sc-accept-request`, `sc-case-note-billable`, `sc-release-shift`, `sc-recommend-providers` |
| provider | `provider-book-visit`, `provider-submit-invoice`, `provider-add-worker`, `provider-upload-renewal` |

- **Not changed by WP1b:** the AI picker stays staff-only (`capabilities.ts guidePickerPossible` requires `staff`). Non-staff get keyword search over verified guides, the same as `/m/help`. Extending the picker is owner decision D4 (§7).

**`capabilities.ts` (WP1b).**
- `helpOffer({guides>0, staff:false})` gives `canAnswer: true` and `guidePickerPossible: false`.
- The `cantAnswer = "nothing_written"` copy remains for personas that still have zero guides.

### 3.4 Test changes

**`src/test/help-guides.test.ts` (WP1a).** It iterates `ALL_GUIDES`.

- **Schema.**
  - `roles.length + (personas?.length ?? 0) > 0`.
  - `personas ⊆ HelpPortalPersona`.
  - Mobile ⇒ `roles == ["employee"]` and no personas.
  - `entitySection` ⇒ the personas include `plan_manager` or `support_coordinator`, and the route is `/entity?s=<entitySection>`.
  - `entityCap` is only on `/entity` or `/provider-portal` guides.
  - `prtcasOnly` ⇒ roles ⊆ `platform_admin`/`company_admin`.
  - `kind: "explainer"` ⇒ at least 1 paragraph in steps.
  - `errors[].message` non-empty, and each is backed by a check.
  - `doc`, if set, points at an existing file and heading.
- **Persona ↔ route.**
  - For every link of a portal-persona guide, `helpPersonasFor({pathname, …, entityTypes: ["plan_management","support_coordination"]})` must include each of its personas.
  - Role-audience guides must not link to `/worker`, `/entity` or `/provider-portal`.
  - Worker guides may link `/discuss` and `/knowledge-base` (worker sidebar) and `/settings`. Whitelist these explicitly.
- **PRTCAS.** A guide linking a route wrapped in `PrtcasOnly` (parsed from App.tsx) must have `prtcasOnly: true`. A route gated `roles={["platform_admin"]}` must have `roles == ["platform_admin"]`.
- **Tabs and sections.** The deep-link check moves from 2 hard-coded pages to a `TAB_SOURCES` registry:

| Route | Tab parameter is found where |
|---|---|
| `/settings` | `value="…"` in Settings.tsx |
| `/client-management` | `id: "…"` |
| `/admin` | `value="…"` in Admin.tsx |
| `/worker` | `<TabsTrigger value="…"` in WorkerPortal.tsx |
| `/finance` | Finance.tsx |
| `/portals` | `key: "…"` in Portals.tsx |
| `/payroll` | Payroll.tsx |
| `/reporting` | Reporting.tsx |
| `/m/work` | `["…", "…"]` in Work.tsx |
| `/m/profile?sec=` | Profile.tsx |
| `/entity?s=` | ids in `entity-sections.ts` |
| `/admin/support-inbox?view=` | SupportInbox.tsx |

  An unregistered page carrying `?tab=` fails, with the message "register it".
- **Filtering cases.**
  - A plain PM member sees `claims` and `statements` guides but not `invoices` (pmAdmin).
  - An SC member sees no PM guides.
  - A worker on `/worker` sees worker guides and the six account guides marked `personas: ["worker"]`.
  - A provider who is not a space owner sees no `entityCap: "owner"` guides.
  - A company_admin of an ordinary tenant sees no `prtcasOnly` guides.
  - A platform admin sees every desktop guide, but the catalogue sent is at most 40.
- **Search pins.** The 12 existing pins stay. Add one pin per persona and one error pin:
  - "why can't I roster this worker" → `fix-cannot-roster`
  - "enter an invoice" (PM) → `pm-enter-invoice`
  - "submit my timesheet" (worker) → `worker-submit-timesheet`

**New `src/test/help-guide-lock.test.ts` (WP1a).**
- Every generated guide's step/lead/notes/errors hash equals its lock entry, or its version is higher than the locked version.
- The id set equals the lock id set, or `REVISION` increased.
- `HELP_LIBRARY_VERSION` equals base + Σ REVISION.

**Panel and capability tests (WP1b).**
- **`help-library-honesty.test.tsx`.** `guidesOf` uses the real `guidesFor` with `personas: [p]`. Add: a persona with guides but no screens shows "Step-by-step guides for this app." and a matching question returns a guide card with `invoke` never called.
- **`help-capabilities.test.ts`.** Add the non-staff `canAnswer` case.
- **`help-assistant.test.tsx`.** Rewrite the `/worker` and `/provider-portal` cases at lines 334–401 ("Nothing has been written…"). They now expect guide cards; keep one persona with zero guides (applicant) for the old copy.
- **New `help-assistant-persona-guides.test.tsx`.** Covers the caps, `prtcasOnly` and the 40-entry catalogue cap.

**WP16 (capture) test fixes.** `help-screens.test.ts` and `help-assistant-answers.test.tsx` change `?section=` to `?s=`.

### 3.5 The existing 26 guides (WP2 edits `guides.ts`)

| # | id | Decision | Change |
|---|---|---|---|
| 1 | turn-on-mfa | keep + extend | v3: add `personas: ["worker"]`. `/settings` admits employee and the worker sidebar links Settings. |
| 2 | turn-off-mfa | keep + extend | v3: `personas: ["worker"]` |
| 3 | require-mfa-organisation | keep | — |
| 4 | update-my-details | keep + extend | v2: `personas: ["worker"]` |
| 5 | change-password | keep + extend | v2: `personas: ["worker"]` |
| 6 | notification-preferences | keep + extend | v2: `personas: ["worker"]` |
| 7 | dark-mode | keep + extend | v2: `personas: ["worker"]` |
| 8 | update-company-details | keep | — |
| 9 | invite-team-member | **fix** (GAP-001/002) | v2. Retitle "Give a colleague access (what works today)". Lead: "Invite on Settings → Team doesn't send an email yet — nothing reaches them." Steps: (a) for someone who already has a login in your organisation, Ctrl/Cmd+K → **Admin** → **Users & Roles** → **Add role...**; (b) for a support worker, Employees → **Invite to mobile**; (c) for a new office login there is no in-app way today, contact ProtectorCare support (owner to confirm wording, D1). Checks: `Email invites aren't enabled yet` (Settings.tsx), `Users & Role Management` (Admin.tsx), `Invite to mobile` (WorkerMobileInviteButton.tsx). **Remove** "They get an email to set up their login". |
| 10 | enable-module | **fix** (GAP-003) | v2. Step 1: "At the bottom of the sidebar, click your name (the **Settings menu**) and choose **App Store**." Check `aria-label="Settings menu"` (AppSidebar.tsx). Add errors "Cannot uninstall: {modules} depend on this module" and "{Module} is not switched on". Note for managers: "Only company admins can open the App Store." |
| 11 | add-prices | **fix** (GAP-023) | v2. Step 1 per role: "Company admins: sidebar → **Client Management**. Managers: press Ctrl+K (⌘K on a Mac) and choose **Client Management** under **Navigation**." Checks: `heading="Navigation"` (CommandPalette.tsx). Add the step route `/client-management` (Take me there works for both roles). |
| 12 | create-client | **fix** | v2: same step-1 fix as #11 |
| 13 | create-shift | **fix** | v3: same step-1 fix. Add errors ("Insufficient funding: …", "Cannot roster this worker on that date: …", the overlap message). |
| 14 | cancel-shift | **fix** | v2: step-1 fix |
| 15 | remove-client | **fix** | v2: step-1 fix |
| 16 | add-employee | **fix** (GAP-002) | v2. Note becomes: "Adding an employee doesn't give them a login. To give them the worker phone app, click **Invite to mobile** on their row." Add a note: "Before they can be rostered, add First Aid and Police Check (and NDIS Worker Screening on NDIS) — see 'Add a qualification'." |
| 17 | approve-leave | keep | — |
| 18 | approve-timesheets | keep + extend | v2: add a note on **Manual entries** and that approval locks the week |
| 19 | create-job-position | keep | — (Recruitment otherwise unmapped, GAP-100) |
| 20 | log-helpdesk-request | **fix** | v2: step-1 fix for managers (Helpdesk is not in their sidebar) |
| 21 | mobile-change-bank | keep | — (check wording against BankSuperForms) |
| 22 | mobile-upload-qualification | keep | — |
| 23 | mobile-request-leave | keep + extend | v2: note that the phone offers Annual, Personal and FDV only (GAP-047) |
| 24 | mobile-expense-claim | **fix** (GAP-040) | v2. Remove "A receipt is required before it can be approved." Lead: "The phone can't attach a receipt. If you have a staff login, claim on the web Worker Portal → Expenses to attach one." Notes: categories are Client activity, Consumables and Parking; travel km is claimed automatically at checkout. |
| 25 | mobile-fingerprint | keep | — |
| 26 | mobile-my-details | **fix** (GAP-039) | v2. Rewrite: **Change mobile or email**, **Add missing details** (date of birth if missing), **Change address**, **Save details** / **Save address**. Keep the People & Culture note for legal name and bank-verified details. |

WP2 also adds `src/test/help-guides-fixes.test.ts`. It asserts that the false claims are gone and cannot come back:
- no "They get an email"
- no "In the left sidebar, open App Store"
- no "receipt is required"
- no "can't be edited in the app"

### 3.6 New guides by persona

**Columns.** **P** is priority (1 = most asked, from the persona maps' question lists). Audience is `roles` or `personas`, with `prtcasOnly`/`entityCap` flags. Modules are the module ids that must be in `modules` (route gate). "Steps from" is the map workflow id plus the source to verify against. Every guide's route is a real route and was checked against `src/App.tsx` gates while preparing this table.

**Role shorthands:**
- `ADMINS` = platform_admin, company_admin
- `MGRS` = platform_admin, company_admin, manager
- `STAFF` = all five roles

#### staff_admin: setup and account (folder `staff-admin/setup`, WP4)

| P | id | Title | Route | Audience | Modules | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|---|---|
| 1 | change-user-role | Make someone a manager or company admin | `/admin?tab=users` | ADMINS | — | Give or remove a role for someone who already has a login in your organisation. | role, admin, manager, permission, promote, rights, remove admin, access | assign-remove-role · Admin.tsx, user-roles.ts |
| 1 | subscription-change-plan | Change your plan or billing cycle | `/settings/subscription` | ADMINS | — | Upgrade, downgrade or switch to annual billing, and see when you're charged. | plan, upgrade, downgrade, annual, monthly, billing, subscription, pricing | change-plan-subscription-page · SubscriptionSettings.tsx |
| 1 | trial-activate | Activate your subscription after the trial or a failed payment | `/settings/subscription` | ADMINS | — | Unlock the workspace when it says "Activate your subscription". Nothing has been deleted. | trial, locked, activate, expired, payment failed, grace, pay now | trial-and-activation · TrialGate.tsx, trial.ts |
| 1 | subscription-update-card-cancel | Update your card, see invoices or cancel | `/settings/subscription` | ADMINS | — | Open the Stripe billing portal to change your card or cancel, and see ProtectorCare invoices. | card, credit card, cancel, invoices, billing portal, stripe, receipt | manage-billing-cancel · SubscriptionSettings.tsx, BillingInvoicesCard.tsx |
| 2 | sync-billable-workers | Update the worker count you're billed for | `/settings/subscription` | ADMINS | — | Send your active worker count to Stripe (minimum 5). | workers, seats, bill, count, minimum, per worker | sync-billable-workers |
| 2 | compare-plans | Compare plans and what each includes | `/apps` | MGRS | — | See each plan's modules and limits; admins confirm changes. | plan, compare, modules, include, enterprise, growth, business | change-plan-apps-modules · AppsModules.tsx |
| 1 | care-segment-add | Add Aged Care or NDIS as a care segment | `/settings/care-services` | ADMINS | — | Switch a care segment on or off; data is kept when it's off. | aged care, ndis, segment, residential, care services, second segment | care-segments · CareServices.tsx |
| 2 | customise-prefixes-tax | Set invoice prefix, currency, payment terms and tax rate | `/settings?tab=customize` | ADMINS | — | Defaults applied to new invoices and orders. | invoice number, prefix, currency, gst, tax, payment terms, date format | customise-workspace · Settings.tsx |
| 3 | approval-response-time | Set how long approvals have before they escalate | `/settings?tab=customize` | ADMINS | — | Change the approval SLA (default 48 hours). | approval, escalate, sla, overdue, hours | approval-sla |
| 2 | qualification-expiry-emails | Email workers about expiring qualifications | `/settings?tab=customize` | ADMINS | — | Add email to the daily in-app expiry reminders. | expiry, reminder, qualification, email workers, renew | qualification-expiry-emails |
| 2 | configure-sso | Set up single sign-on (Google Workspace or SAML) | `/settings?tab=sso` | ADMINS | — | Add an SSO configuration for your email domain. Lead: Enforce SSO doesn't block passwords yet. | sso, saml, google workspace, okta, azure, single sign-on | configure-sso · SSOConfigManager.tsx (GAP-005) |
| 2 | connect-own-ai | Connect your own AI (Anthropic, OpenAI, MCP or Ollama) | `/settings/ai-connection` | ADMINS | — | Run every AI feature on your organisation's own key. | ai, claude, openai, api key, mcp, ollama, own key, not verified | connect-ai, disconnect-ai · AiConnection.tsx |
| 2 | email-domain-add | Send email from your own domain | `/settings/email-domain` | ADMINS | — | Add your domain, publish the DNS records and check status. | email domain, dns, ses, from address, sender, verify domain | add-email-domain · EmailDomain.tsx |
| 3 | email-domain-remove | Remove your email domain | `/settings/email-domain` | ADMINS | — | Go back to sending from the platform address. | remove domain, email domain | remove-email-domain |
| 3 | api-client-create | Create or revoke an API client | `/api-integrations` | ADMINS | admin (core) | OAuth client-credentials for another system; the secret is shown once. | api, client id, secret, integration, oauth, sandbox | api-client · ApiIntegrations.tsx |
| 3 | webhook-endpoint-add | Add, disable or redeliver a webhook | `/api-integrations` | ADMINS | admin | Signed event notifications to another system. | webhook, endpoint, events, signing secret, redeliver | webhook-endpoint |
| 2 | integration-status-check | Check which integrations are live | `/settings/integrations` | ADMINS | — | Live, Beta, Manual (beta), Planned or Disabled, with a live check. | integration, stripe, email, proda, live, beta, status | integration-status |
| 2 | white-label-logo | Add your logo and provider name | `/admin/white-label` | ADMINS | — | Branding for the header, portals and documents. | logo, brand, white label, provider name | white-label · WhiteLabel.tsx |
| 2 | export-import-data | Export or import a module's data | `/data-exchange` | ADMINS | — | CSV/Excel/JSON/XML export, or import with a preview. | export, import, backup, csv, excel, spreadsheet, download data | export-import-data · DataExchange.tsx |
| 2 | restore-deleted-record | Restore something you deleted | `/data-recycle` | ADMINS | — | Restore or permanently delete a soft-deleted record. | restore, undo delete, recycle bin, deleted, recover | restore-deleted-record · DataRecycle.tsx |
| 3 | bulk-import-csv | Bulk-import clients, workers, shifts or invoices | `/data-migration` | ADMINS | data-migration | Templates, duplicate checks and preview (Enterprise). | migration, bulk import, csv, move from another system | bulk-migration |
| 3 | delete-organisation | Delete your organisation (and undo it in 30 days) | `/settings?tab=danger` | ADMINS | — | Start deletion with a 30-day grace period; restore from the banner. | delete organisation, close account, leave, restore account | delete-organisation (GAP-013) |
| 1 | declare-registration | Declare your NDIS or aged-care registration | `/admin?tab=registration` | ADMINS | admin | Registered (with number) or under the PRTCAS umbrella; gates direct claiming. | registered provider, registration, umbrella, claim directly, ndis number | declare-registration · TenantRegistrationPanel.tsx; errors from ClaimingGate.tsx |
| 2 | add-subcontractor | Add a non-registered provider as a PRTCAS subcontractor | `/admin?tab=registration` | ADMINS | admin | Refer a provider for PRTCAS to onboard. | subcontractor, add provider, refer, non-registered | add-subcontractor, SUB-01 · SubcontractorRulePanels.tsx |
| 3 | own-audit-log | See what changed in your organisation | `/admin?tab=audit` | ADMINS | admin | The audit trail, 15 entries per page. | audit log, history, who changed, activity | audit-log |
| 3 | laya-decisions | Turn on Laya decisions | `/settings?tab=company` | ADMINS | — | Shadow or Suggest mode once the connection is healthy. | laya, urgency, safety flag, shadow, suggest | laya-settings · LayaSettingsCard.tsx |
| 3 | install-app | Install ProtectorCare on a device | `/install` | ADMINS | install (core) | Add the app to your home screen or share the link. | install, home screen, app, pwa, download | install-app |
| 3 | add-site | Add or close an operating site | `/locations` | MGRS | locations | Sites with client, staff and shift counts. | site, location, branch, multi-site, office | add-site · Locations.tsx |

#### staff_admin: people (folder `staff-admin/people`, WP5)

| P | id | Title | Route | Audience | Modules | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|---|---|
| 1 | add-qualification | Add or renew a worker's qualification | `/hr` | MGRS | hr | First Aid, Police Check, NDIS Worker Screening and more, with expiry and document. | qualification, first aid, police check, wwcc, screening, renew, certificate, expiry | add-qualification · QualificationDialog.tsx |
| 1 | fix-cannot-roster | Fix "Cannot roster …": add the missing checks | `/hr` | MGRS | hr | Which checks rostering needs and how to clear the block. | cannot roster, blocked, roster gate, required qualifications, override | add-qualification server rules · migration 20260505132341 (errors) |
| 1 | invite-worker-mobile | Invite a worker to the phone app | `/hr` | MGRS | hr | Email a set-up link (resend or copy it). | invite, mobile, phone app, worker app, setup link, resend | invite-worker-mobile · WorkerMobileInviteButton.tsx |
| 1 | approve-onboarding | Approve a worker's onboarding or ask for changes | `/hr/onboarding-approvals` | MGRS | onboarding-approvals | Review details, readiness and TFN, then Approve & activate. | onboarding, approve, activate, new worker, readiness, tfn | review-onboarding · OnboardingApprovals.tsx, OnboardingReviewDrawer.tsx |
| 1 | approve-bank-change | Approve a worker's bank, super or emergency-contact change | `/admin/profile-change-approvals` | ADMINS | — | MFA, 24-hour cooling-off, second approver when Tier 2 is on. | bank change, super change, approve, second approver, cooling off | approve-profile-change · ProfileChangeApprovals.tsx |
| 1 | record-screening | Record an NDIS Worker Screening result | `/client-management?tab=doc_compliance` | MGRS | — | Record what the register shows; barred states block rostering at once. | screening, ndiswsd, worker screening, cleared, police check, register | record-screening · ScreeningRecordsPanel.tsx |
| 2 | set-schads-level | Set a worker's SCHADS level and employment type | `/hr` | MGRS | hr | Level 1–8 and full-time/part-time/casual on the employee profile. | schads, level, award, casual, part time, classification | employee-profile-schads · EmployeeProfile.tsx |
| 2 | chase-compliance | Chase an expiring qualification or escalate a blocked worker | `/ops/compliance` | MGRS | compliance-docs | Remind the worker or notify admins from the Compliance register. | expiring, compliance register, chase, remind, escalate, blocked | chase-compliance · ComplianceRegister.tsx |
| 2 | edit-remove-employee | Edit, export or remove an employee | `/hr` | MGRS | hr | Remove is a soft delete you can restore. | edit employee, remove employee, export staff, delete worker | edit-remove-employee · HR.tsx |
| 2 | approve-manual-hours | Approve a worker's manual hours entry | `/admin/timesheet-approvals` | MGRS | — | Approve or decline corrections workers add on the phone. | manual entry, hours, correction, forgot to check out | TS-02 · ManualTimesheetReview.tsx |
| 2 | award-cutover | Classify workers and cut over to SCHADS award rates | `/payroll?tab=award-cutover` | MGRS | payroll | Required before the first payroll run. | award cutover, classification, schads, stream, pay point | award-cutover · SchadsCutoverTab.tsx |
| 2 | run-payroll | Generate, approve and pay a payroll run | `/payroll` | MGRS | payroll | Preview, create, Approve & Lock, Mark as Paid. | payroll, pay run, payslips, super, approve and lock | payroll-run · Payroll.tsx |
| 3 | load-schads-rates | Load or add SCHADS award pay rates | `/payroll?tab=schads-rates` | MGRS | payroll | Load FY2025-26 defaults or add a rate. | schads rates, award rates, pay rates, load default | schads-rates · SchadsRatesManager.tsx |
| 2 | portal-access-manage | Invite, suspend or remove portal and worker-app access | `/portals` | MGRS | — | Per portal: invite, suspend, reactivate, remove. | portal access, suspend, family portal, client portal, worker app access | portal-access · Portals.tsx |
| 2 | portal-request-review | Act on a portal request | `/portals?tab=requests` | MGRS | — | Approve, decline, grant worker portal access, share a document. | portal request, family request, access request, grant | portal-access · Requests.tsx |

#### staff_admin: operations (folder `staff-admin/operations`, WP6)

| P | id | Title | Route | Audience | Modules | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|---|---|
| 1 | publish-roster-week | Publish next week's roster | `/client-management?tab=schedule` | MGRS | — | Fix blocking award flags, then Publish week. | publish, roster, week, award flags, notify workers | SCHED-06 · ScheduleView.tsx, roster.ts |
| 1 | broadcast-vacant-shift | Offer a vacant shift to workers | `/client-management?tab=schedule` | MGRS | — | Broadcast an offer; the first to accept gets it. | vacant, open shift, offer, broadcast, fill shift | SCHED-02 · BroadcastDialog.tsx |
| 1 | move-shift | Move or reassign a shift | `/client-management?tab=schedule` | MGRS | — | Drag, Edit or Bulk edit, and why some shifts won't move. | move shift, reassign, drag, change worker, bulk edit | SCHED-03 · schedule.ts, schedule-actions.ts |
| 1 | approve-shift | Approve a shift | `/client-management?tab=schedule` | MGRS | — | What "no support item / no rate" means. | approve shift, support item, rate | SCHED-04 |
| 1 | create-care-plan | Create or edit a care plan | `/client-management?tab=care_plans` | MGRS | — | Programme, plan management, dates, budget, goals and supports. | care plan, ndis plan, goals, supports, plan management, budget | CAREPLAN-01 · CarePlansTab.tsx |
| 1 | care-plan-cant-invoice | Fix "Can't invoice" on a care plan | `/client-management?tab=care_plans` | MGRS | — | Set plan management and programme so shifts can be invoiced. | can't invoice, plan management, billing status | CAREPLAN-01 badges · intake-chain.ts |
| 1 | upload-care-plan | Upload a care plan and approve it | `/ops/care-plan` | MGRS | client-management | Extract, review, then Approve chain & run. | upload plan, extract, intake, approve chain, referral pack | CAREPLAN-02 · CarePlanIntake.tsx, CarePlanUpload.tsx |
| 1 | complete-shift-for-worker | Complete a shift from the Schedule | `/client-management?tab=schedule` | MGRS | — | The 7 steps, and why it needs the worker's check-in and check-out. | complete shift, sign off, progress note, no check-in record | COMP-01 · ShiftCompletionWizard.tsx |
| 2 | invite-client-portal | Invite a client to the client portal | `/client-management?tab=clients` | MGRS | — | Key icon on the client row; needs an email. | client portal, invite client, login for client | CLIENT-03 · ClientsTab.tsx |
| 2 | assign-workers-to-client | Assign preferred workers to a client | `/client-management?tab=clients` | MGRS | — | The person-plus icon on the row. | assign worker, preferred worker, care team | CLIENT-04 · AssignWorkerDialog.tsx (GAP-034) |
| 2 | resolve-shift-alerts | Resolve shift alerts and approve extra hours | `/client-management?tab=schedule` | MGRS | — | Alerts drawer; extra time pays at recorded hours. | alerts, overrun, extra hours, late check out | SCHED-08 · ShiftAlertsManager.tsx |
| 2 | roster-templates | Fill a week from roster templates | `/client-management?tab=schedule` | MGRS | — | Templates — generate the week of …. | template, repeat, recurring roster, generate week | SCHED-07 · RosteringTab.tsx |
| 2 | approve-shift-swap | Approve a shift swap | `/ops/roster` | MGRS | planning | Decide swaps once the colleague accepted. | swap, shift swap, exchange shift | SCHED-09 · ShiftSwapRequests.tsx |
| 2 | reply-helpdesk-request | Reply to, assign and resolve a helpdesk request | `/helpdesk` | MGRS | helpdesk | Reply, internal note, status, priority, assignee. | helpdesk, ticket, reply, assign, resolve, support request | HD-02 · Helpdesk.tsx |
| 2 | answer-worker-support | Answer worker support requests (no Helpdesk) | `/support-requests` | MGRS | — | Reply, or reply and mark resolved. | worker support, support request, reply worker | HD-03 · SupportRequests.tsx |
| 2 | client-documents-share | Upload, request or share a client document | `/client-management?tab=documents` | MGRS | — | Pick the client first; toggle In client app to share. | document, upload, share with client, request document | DOC-01 · DocumentsTab.tsx |
| 3 | org-documents-folders | Store files in Documents | `/documents` | MGRS | documents | Folders, then Upload File. | documents, folder, files, upload | DOC-02 · Documents.tsx |

Existing guides `create-client`, `create-shift`, `cancel-shift`, `remove-client` and `log-helpdesk-request` stay in `guides.ts` and are fixed by WP2. Their doc pages (WP6) link to them by id rather than generating duplicates.

#### staff_admin: finance (folder `staff-admin/finance`, WP7)

| P | id | Title | Route | Audience | Modules | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|---|---|
| 1 | invoice-completed-shifts | Get completed shifts onto invoices | `/finance?tab=shifts` | MGRS | finance | Add to weekly invoices, and why a shift wasn't billed. | invoice shifts, not invoiced, billing, weekly invoice, from shifts | INV-01 · ShiftInvoiceGenerator.tsx, billing-week.ts |
| 1 | issue-weekly-invoices | Issue weekly invoices | `/finance?tab=shifts` | MGRS | finance | Closed weeks issue now; drafts auto-issue Monday 6am. | issue invoices, weekly, draft invoice, send | INV-02 |
| 1 | ndis-bulk-claim | Lodge NDIS claims with a bulk claim CSV | `/client-management?tab=ndis_claims` | MGRS | — | Submit, export CSV for myplace, import outcome. Lead: no direct PRODA lodgement. | claim, ndis claim, bulk claim, myplace, proda, submit claims | CLAIM-01 · NDISClaimsManager.tsx, ClaimingGate.tsx |
| 1 | record-payment | Record a payment or partial payment | `/finance?tab=payments` | MGRS | finance | Record Payment against an invoice. | payment, paid, partial payment, receipt | PAY-01 · Finance.tsx |
| 1 | authorise-subcontractor-shift | Authorise a subcontractor's shift (coordinator sign-off) | `/admin/subcontractor-claims` | MGRS | — | Your sign-off covers the amount and item shown; PRTCAS signs separately. | subcontractor, authorise, sign off, shift authorisation, amount changed | AUTH-01 · SubcontractorClaims.tsx, subcontractor-claims.ts |
| 2 | manage-invoice | Send, dispute, correct or re-issue an invoice | `/finance?tab=invoices` | MGRS | finance | Row actions and status changes. | invoice, send invoice, dispute, re-issue, mark paid, revert | INV-03 |
| 2 | sah-claims | Build and export Support at Home claims (staged) | `/client-management?tab=aged_care_claims` | MGRS | — | Build, validate, export, mark submitted. Nothing is lodged. | support at home, sah, aged care claim, staged | CLAIM-02 · AgedCareClaimsTab.tsx |
| 2 | sah-quarter-budget | Provision a Support at Home quarter budget | `/settings/sah-budgets` | MGRS | — | Provision a quarter; carry over unspent funds. | sah budget, quarter, carryover, classification | FUND-01 · SahBudgets.tsx |
| 2 | ndis-funding-periods | Generate NDIS funding periods | `/funding-periods` | MGRS | funding-periods | Generate periods and roll over unspent. | funding period, tranche, quarterly, rollover | FUND-02 · FundingPeriods.tsx |
| 2 | pay-subcontractor-remittance | Pay or release a subcontractor remittance | `/admin/billing-ops` | MGRS | — | MFA-verified Tier 2 user; second approver when dual approval is on. | remittance, pay subcontractor, mark paid, mfa, second approver | AUTH-03 · BillingOps.tsx |
| 2 | sign-subcontractor-claim | Sign or reject a subcontractor delivery claim | `/admin/subcontractor-claims` | MGRS | — | Sign as coordinator; fee tier for own-workspace claims. | delivery claim, sign as coordinator, reject claim | AUTH-02 |
| 2 | approve-coordination-billing | Approve coordination time for billing | `/admin/billing-ops` | MGRS | — | Approve & bill draft 0106 entries. | coordination billing, 0106, coordinator time | COORD-BILL-01 |
| 2 | billing-run | Create and track a billing run | `/finance?tab=billing` | MGRS | finance | Queued → Sent → Completed. | billing run, batch, bulk claim run | INV-04 · BillingOps.tsx (finance component) |
| 3 | hcp-price-upload | Upload a Home Care Package price schedule | `/client-management?tab=hcp_upload` | MGRS | — | Extract, review pending rows, approve. | hcp, home care package, price schedule | CLAIM-03 · HcpPriceUploader.tsx |
| 3 | restrict-payee | Restrict or release a payee | `/admin/restricted-payments` | MGRS | — | Hold payment runs for an ABN. | restricted payee, hold payments, release | PAY-02 · RestrictedPayments.tsx |
| 2 | build-schedule-report | Build, save and schedule a report | `/reporting` | MGRS | reporting | Report builder, save, email on a schedule. | report, schedule report, email report, export | run-schedule-report · Reporting.tsx, ReportBuilder.tsx |

#### staff_admin: compliance (folder `staff-admin/compliance`, WP8)

| P | id | Title | Route | Audience | Modules | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|---|---|
| 1 | report-incident | Report and work an incident | `/client-management?tab=incidents` | MGRS | — | Report, investigate, resolve, close. | incident, report incident, investigate, resolve | INC-01 · IncidentsTab.tsx |
| 1 | reportable-incident-commission | Lodge a reportable incident with the NDIS Commission | `/admin/reportable-incidents` | MGRS | — | Build the report, start the notice clock, record lodgement. | reportable incident, commission, deadline, 24 hours, notice | INC-03 · ReportableIncidents.tsx, RegulatoryNotifications.tsx |
| 1 | external-auditor-login | Give an external auditor read-only access | `/admin?tab=auditors` | ADMINS | admin | Create the login, hand it over (shown once). | auditor, audit, external auditor, read only, ndis audit | external-auditor · AuditorAssignmentManager.tsx |
| 2 | end-auditor-access | Confirm an auditor's result or revoke access | `/admin?tab=auditors` | ADMINS | admin | Confirm PASS/FAIL and end access, or Revoke. | end audit, revoke auditor, confirm result | external-auditor |
| 2 | triage-incident-programme | Route a reportable incident to its regulator | `/client-management?tab=incidents` | MGRS | — | Confirm the programme so the deadline starts. | triage, programme, sirs, regulator | INC-02 |
| 2 | read-audit-findings | Read an auditor's findings | `/audit-reports` | MGRS | manager-dashboard | PASSED/FAILED, section findings, summary. | audit report, findings, auditor result | view-audit-reports · AuditReports.tsx |

#### shared and staff_employee (folders `shared`, `staff-employee`, WP3)

| P | id | Title | Route | Audience | Modules | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|---|---|
| 1 | find-page-not-in-sidebar | Find a page that isn't in your sidebar | `/dashboard` | MGRS | — | Use Ctrl/Cmd+K Navigation, notifications or Take me there. | can't find, missing, sidebar, where is, menu, admin page | NAV-01 · CommandPalette.tsx, provider-workspace.ts |
| 1 | find-admin-page | Open the Admin page | `/admin` | ADMINS | admin | Ctrl/Cmd+K → Admin (there is no sidebar link). | admin page, platform admin, users and roles | navigation map · CommandPalette.tsx |
| 2 | send-secure-message | Send a secure message | `/dashboard` | STAFF | — | Messages button, New Conversation. | message, chat, contact family, contact worker | MSG-01 · MessagingCenter.tsx |
| 2 | read-notifications | Read and clear notifications | `/dashboard` | STAFF | — | Bell → open, Read all, Clear. | notifications, bell, alerts | MSG-02 · NotificationCenter.tsx |
| 2 | team-chat-channel | Use Team Chat channels and direct messages | `/discuss` | platform_admin, company_admin, manager, employee | discuss | New channel, join, direct message. | team chat, channel, dm, group chat | MSG-03 · TeamChat.tsx |
| 1 | confirm-knowledge-article | Read and confirm a Knowledge Base article | `/knowledge-base` | STAFF | knowledge | Open the article and Confirm. | policy, procedure, confirm, read and understood, knowledge base | KB-01 · KnowledgeBase.tsx |
| 2 | write-knowledge-article | Write and publish a Knowledge Base article | `/knowledge-base` | MGRS | knowledge | New article, audience, confirmation, Publish. | write article, publish policy, procedure | KB-01 |
| 1 | request-time-off | Request leave from the back office | `/time-off` | STAFF | time-off | New Request on Time Off. | leave, time off, annual leave, sick | Time Off page · TimeOff.tsx |
| 3 | attendance-check-in | Check in and out on Attendances | `/attendances` | STAFF | attendances | Manual employee attendance. Writer must trace in source. | attendance, check in, clock on | Attendances.tsx (R) |

#### worker: web portal `/worker` (folder `worker`, WP9; `personas: ["worker"]`, `roles: []`)

| P | id | Title | Route | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|
| 1 | worker-check-in-web | Check in and out of a shift (web) | `/worker?tab=today` | Pre-Shift Compliance Check, Check Out; the ±2 h window. | check in, clock on, check out, clock off, start shift | W18 · WorkerPortal.tsx, PreShiftComplianceDialog.tsx |
| 1 | worker-complete-shift-web | Complete a shift and sign off (web) | `/worker?tab=today` | The 7 steps, 50-character notes, digital signature. | complete shift, progress note, sign off, signature | W18 · ShiftCompletionWizard.tsx |
| 1 | worker-submit-timesheet | Submit your weekly timesheet | `/worker?tab=timesheets` | Submit week; resubmit after a rejection. | timesheet, submit week, hours, rejected timesheet | W24 · WorkerTimesheetsTab.tsx |
| 1 | worker-request-leave-web | Request leave (web) | `/worker?tab=leave` | Five leave types incl. FDV (confidential). | leave, annual leave, sick, personal, fdv, holiday | W26 · WorkerLeaveTab.tsx (balances GAP-046) |
| 1 | worker-payslip-download | Download a payslip | `/worker?tab=payslips` | PDF icon; allow pop-ups. | payslip, pay slip, download, pdf, pay | W27 · WorkerPayslipsTab.tsx |
| 1 | worker-accept-offer-web | Accept or decline a shift offer (web) | `/worker?tab=offers` | First to accept gets it; clashes only warn. | offer, accept shift, open shift, decline | W20 · WorkerShiftOffersTab.tsx |
| 1 | worker-change-bank-web | Change your bank or super details (web) | `/worker?tab=profile` | Request Change; applies 24 h after approval; cancel while queued. | bank, super, account, bsb, change bank | W09 · WorkerPortal.tsx |
| 1 | worker-tax-declaration-web | Fill in your tax file number declaration (web) | `/worker?tab=profile` | Tax declaration card. | tfn, tax, declaration, tax free threshold | W08 · TaxDeclarationForm.tsx, WorkerTaxCard.tsx |
| 2 | worker-add-unavailability-web | Tell the office when you can't work | `/worker?tab=unavailability` | Recurring or one-off, with times; remove. | unavailable, availability, can't work, block days | W25 · WorkerUnavailabilityTab.tsx |
| 2 | worker-claim-expense-web | Claim an expense with a receipt | `/worker?tab=expenses` | Receipt scan pre-fills; tiers by amount. | expense, receipt, reimbursement, claim money back | W28 · WorkerExpensesTab.tsx |
| 2 | worker-report-pay-problem | Report a pay problem | `/worker?tab=payslips` | Flag icon, at least 10 characters, Send to manager. | pay wrong, missing shift pay, mismatch, underpaid | W27 · PayrollCorrections.tsx |
| 2 | worker-edit-contact-web | Update your phone, email, address or emergency contact (web) | `/worker?tab=profile` | Edit Contact Details, Save. | phone, email, address, emergency contact, details | W11 · WorkerPortal.tsx |
| 2 | worker-finish-onboarding-web | Finish onboarding and submit it for approval (web) | `/worker?tab=today` | The readiness panel items and Submit for approval. | onboarding, before first shift, submit for approval, readiness | W07 · WorkerReadinessPanel.tsx (GAP-049) |
| 2 | worker-raise-support-request | Raise a support request | `/worker?tab=tickets` | New request; not for incidents. | support, help, ticket, question, problem | W31 · WorkerSupportTickets.tsx |
| 2 | worker-link-account | Link your login to your worker record | `/worker` | Link This Account or Request Access. | no employee record, link account, request access | W05 · WorkerPortal.tsx (GAP-054: writer must verify the button works or document the sign-in auto-link only) |
| 3 | worker-extra-super-web | Put extra money into super (web) | `/worker?tab=payslips` | None / +5% / +10% / +20%. | extra super, salary sacrifice, voluntary super | W10 · WorkerPayslipsTab.tsx |
| 3 | worker-sleepover-active-time | Log active time on a sleepover | `/worker?tab=today` | I'm up / Back to sleep. | sleepover, active time, woke up | W19 · SleepoverActiveLog.tsx |
| 3 | worker-upload-document-web | Store a document in My documents | `/worker?tab=documents` | Private store; doesn't count as a qualification. | document, upload file, store document | W13 · WorkerDocumentsTab.tsx |
| 3 | worker-refer | Refer a new worker or client | `/worker?tab=referrals` | Submit Referral. | refer, referral, recommend a friend | W35 · WorkerPortal.tsx |
| 3 | worker-team-chat-knowledge | Open Team Chat or the Knowledge Base | `/worker?tab=help` | The Help tab cards (when switched on). | team chat, knowledge base, policies | W30 · WorkerTeamLinks.tsx |

#### worker: phone app `/m` (folder `worker`, WP9; `surface: mobile`, `roles: ["employee"]`, no modules)

These show on `/m/help`. That page uses `guidesFor({roles:["employee"], enabledModules: [], surface:"mobile"})`, so they must have no modules.

| P | id | Title | Route | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|
| 1 | mobile-check-in | Check in to a shift | `/m/today` | Allow location; check in within the radius and window. | check in, clock on, location, outside service area, geofence | W15 · CheckIn.tsx, worker-mobile.ts |
| 1 | mobile-complete-shift | Complete a shift and check out | `/m/today` | The 4 steps; needs a connection to submit. | complete, check out, progress note, dictate, incident, km | W17 · CompleteShift.tsx, worker-shift.ts |
| 1 | mobile-accept-offer | Accept a shift offer | `/m/work?tab=offers` | Accept or Decline; offline answers send later. | offer, accept, open shift | W20 · Offers.tsx |
| 1 | mobile-manual-timesheet | Add a missed or corrected timesheet entry | `/m/work?tab=timesheets` | New entry; last 28 days; up to 16 h. | timesheet, forgot to check out, wrong hours, manual entry | W23 · Timesheets.tsx (raw codes GAP-042) |
| 1 | mobile-pay-slips | See and save your pay slips | `/m/work?tab=pay` | Open a pay; Download pay slip (PDF). | pay slip, payslip, pay, net pay, tax | W27 · PaySlips.tsx |
| 1 | mobile-cant-start-shifts | Fix "You can't start shifts" | `/m/today` | What the block means and who clears it. | can't start shifts, blocked, screening, compliance | W14 · Today.tsx (errors) |
| 2 | mobile-swap-shift | Ask a colleague to swap a shift | `/m/work?tab=roster` | Swap → choose a colleague → Send request; manager decides. | swap, exchange, give away shift | W22 · ShiftSwapForm.tsx |
| 2 | mobile-answer-swap | Answer or cancel a swap request | `/m/work?tab=roster` | Accept or Decline; Cancel request. | swap request, accept swap, cancel swap | W22 · ShiftSwapAnswer.tsx |
| 2 | mobile-unavailability | Add unavailable days | `/m/work?tab=unav` | + Add, From, To. | unavailable, days off, can't work | W25 · Unavailability.tsx |
| 2 | mobile-tax-declaration | Fill in your tax file number declaration | `/m/profile?sec=tax` | Answer each question, sign, save. | tfn, tax declaration, tax free threshold | W08 · TaxDeclarationForm.tsx |
| 2 | mobile-finish-onboarding | Finish onboarding and send it to your manager | `/m/today` | Add each missing item, then Send to my manager for approval. | onboarding, before first shift, missing, send to manager | W07 · ReadinessCard.tsx |
| 2 | mobile-emergency-contact | Add or change your emergency contact | `/m/profile?sec=emergency` | One contact kept on file. | emergency contact, next of kin | W11 · Profile.tsx |
| 2 | mobile-upload-document | Upload a licence, insurance, visa or contract | `/m/profile?sec=docs` | Upload → What is it? → file. | licence, insurance, rego, visa, contract, upload | W13 · OtherDocumentUpload.tsx |
| 2 | mobile-change-pin | Change your app PIN | `/m/profile` | Security → App PIN → Change. | pin, change pin, passcode | W03 · Profile.tsx, SetupPin.tsx |
| 2 | mobile-message-office | Message your care team or the office | `/m/messages` | + Message the office; needs a staff login. | message, office, coordinator, contact manager | W29 · Messages.tsx |
| 3 | mobile-roster-next-week | See next week's roster and cancellation pay | `/m/work?tab=roster` | Next week →; paid (under 48 h). | roster, next week, cancelled shift, paid | W21 · Roster.tsx |
| 3 | mobile-extra-super | Put extra money into super | `/m/profile?sec=bank` | Extra super contribution buttons. | extra super, salary sacrifice | W10 · Profile.tsx |
| 3 | mobile-acknowledge-article | Acknowledge a policy article | `/m/messages` | Knowledge → I've read and understood this. | policy, acknowledge, knowledge | W30 · Messages.tsx |
| 3 | mobile-offline | What works without signal | `/m/today` | What queues; check-in and checkout need signal. | offline, no signal, sync, saved locally | W32 · worker-queue.ts (GAP-043) |
| 3 | mobile-sign-out | Sign out of the worker app | `/m/profile` | Profile → Security → Sign out. | sign out, log out | W36 · Profile.tsx |

Phone set-up (`/m/setup/*`) and sign-in have no in-app guide. `/m/help` is reachable only after sign-in. They are covered in `worker/getting-started.md`, and that page is what managers send to new workers.

WP9 also edits `src/components/worker/help-content.ts` to fix label drift (GAP-051), and adds `src/test/worker-help-content.test.ts` with label checks.

#### firms shared (folder `firms`, WP10; `personas: [plan_manager, support_coordinator]`)

| P | id | Title | Route | Flags | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|---|
| 1 | firm-invite-team-member | Invite a worker to your firm's portal | `/entity?s=team` | entitySection team, entityCap owner | Invite worker; existing accounts accept from their own login. | invite, team, staff, add worker, colleague | EO-11 · TeamPanel.tsx |
| 2 | firm-deactivate-member | Revoke an invitation or deactivate a member | `/entity?s=team` | team, owner | Revoke, Deactivate, Reactivate. | remove staff, deactivate, revoke invite | EO-11 |
| 2 | firm-update-contact-details | Update your business contact details | `/entity?s=organisation` | organisation | Trading name, contact email, address; legal name/ABN are read-only. | business details, email, address, abn, legal name | EO-10 · EntityOrganisationPanel.tsx |
| 2 | firm-change-password | Change your password (no Settings page) | `/entity?s=organisation` | organisation | Sign out, then Forgot password? on the sign-in page. | password, change password, reset password, mfa | GAP-067 · Login.tsx, ForgotPassword.tsx |
| 2 | family-access-request | Approve a family member's access request | `/entity?s=overview` | overview (SC firms; PM-only firms have no Home) | Approve or decline. | family access, family portal, approve family | EO-12 · FamilyRequestsPanel.tsx |

#### plan_manager (folder `plan-manager`, WP11; `personas: ["plan_manager"]`)

| P | id | Title | Route (`entitySection`) | entityCap | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|---|
| 1 | pm-enter-invoice | Check and enter a provider invoice | `/entity?s=invoices` | pmAdmin | Participant, provider, lines that add up before GST, Enter invoice. | invoice, enter, check, provider invoice, lines, gst, duplicate | PM-04 · PmInvoiceIntakePanel.tsx, use-pm-gaps.ts |
| 1 | pm-upload-invoice | Add a provider invoice by upload or email | `/entity?s=invoices` | pmAdmin | Add invoice, or give providers the intake address. | upload invoice, email invoice, intake address | PM-03 |
| 1 | pm-approve-invoice | Approve, query or reject an invoice | `/entity?s=claims` | pmAdmin | Claims board decisions; affiliated disclosure; send back PRTCAS subcontractor invoices. | approve invoice, query, reject, affiliated, disclosure, claims board | PM-05 · PmClaimsBoard.tsx, EntityPortal.tsx |
| 1 | pm-export-bulk-claim | Export a bulk claim batch for myplace | `/entity?s=submissions` | pmAdmin | Tick drafts, Export, upload in myplace, Retry. | export claim, myplace, bulk payment request, csv, batch | PM-08 · PmNdiaSections.tsx (GAP-061 in errors) |
| 1 | pm-pay-providers | Pay providers with a payment run | `/entity?s=remittance` | pmAdmin | Ready to pay → Create payment run → Mark paid with reference. | pay provider, payment run, remittance advice, bank transfer | PM-12 · PmPaymentRunPanel.tsx |
| 1 | pm-draft-ndia-claim | Draft an NDIA claim from an approved invoice | `/entity?s=claims` | pmAdmin | Draft claim; line checks against the price limit. | draft claim, claim ndia, support item, price limit | PM-07 |
| 1 | pm-import-ndia-results | Import NDIA payment results | `/entity?s=submissions` | pmAdmin | Import NDIA results; unmatched go to Remittance. | import results, paid, rejected, ndia results | PM-09 |
| 2 | pm-fix-rejection | Fix an NDIA rejection | `/entity?s=rejections` | pmAdmin | Void, Alert coordinator, Open myplace, Fix & re-claim, Close. | rejection, rejected claim, error code, re-claim | PM-10 |
| 2 | pm-onboard-client | Onboard a plan-managed client | `/entity?s=pmonboard` | pmAdmin | Read the plan, budgets, Send to provider. | onboard client, new participant, plan, budgets | PM-01 · PmWorkspaceSections.tsx |
| 2 | pm-send-statement | Send a participant statement | `/entity?s=statements` | — | Build statement, Email to participant. | statement, participant statement, email statement | PM-14 · PmStatementsSection.tsx |
| 2 | pm-investigate-remittance | Investigate an unmatched remittance line | `/entity?s=remittance` | pmAdmin | Investigate → What you found → Mark resolved. | unmatched, remittance, reconcile | PM-11 |
| 2 | pm-risk-review | Hold or clear a risk-flagged invoice | `/entity?s=risk` | pmAdmin | Hold & query provider, or Clear flag. | risk score, flagged, hold invoice, fraud | PM-13 · PmRiskSection.tsx |
| 3 | pm-validation-results | Read validation results | `/entity?s=validation` | pmAdmin | Pass / Fail reasons per line. | validation, price cap, over limit, unknown item | PM-06 |
| 3 | pm-withdraw-onboarding | Withdraw an onboarding request | `/entity?s=pmonboard` | pmAdmin | Withdraw while Awaiting provider. | withdraw, cancel onboarding | PM-02 |

#### support_coordinator (folder `support-coordinator`, WP12; `personas: ["support_coordinator"]`)

| P | id | Title | Route | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|
| 1 | sc-accept-request | Accept or decline a request for service | `/entity?s=rfs` | Accept — start onboarding, or Decline with a reason. | request for service, rfs, referral, accept, decline | SC-02 · ScWorkspaceSections.tsx |
| 1 | sc-case-note-billable | Write a case note and bill your time | `/entity?s=notes` | Billable time becomes a draft 07_002 entry. | case note, billable, time, bill coordination | SC-10 · ScSections.tsx |
| 1 | sc-release-shift | Release a delivered shift for payment | `/entity?s=approvals` | Mark satisfied — release for payment. | release shift, approve shift, payment, satisfied | SC-14 · ScApprovalsSections.tsx |
| 1 | sc-recommend-providers | Recommend providers to a participant | `/entity?s=providers` | At least 3 options and 40+ characters of reasoning. | recommend, providers, options, choice, reasoning | SC-07 · ScRecommendationDialog.tsx |
| 1 | sc-job-board-approve | Approve or decline a job board listing | `/entity?s=job-board` | Consent confirmation required to approve. | job board, listing, approve listing, consent | SC-16 · JobBoardApprovalsPanel.tsx |
| 1 | sc-service-request-decide | Approve or decline a client or family service request | `/entity?s=approvals` | Approve, or Decline with a reason they see. | extra hours, service request, family request | SC-15 |
| 2 | sc-log-rfs | Log a PACE RFS or My Aged Care referral | `/entity?s=rfs` | + Log a request → Add to inbox. | log request, pace, my aged care, referral | SC-02 · LogRequestDialog |
| 2 | sc-onboard-client | Onboard a client yourself | `/entity?s=participants` | + Onboard client → Onboard participant. | onboard client, new participant | SC-03 · ScOnboardClientDialog |
| 2 | sc-onboarding-board | Move a client along the onboarding board | `/entity?s=onboarding` | Drag or arrow keys. | onboarding board, stage, consent, agreement | SC-05 |
| 2 | sc-send-referral | Send a referral to a provider | `/entity?s=providers` | Consent to share required; 24-hour repeat guard. | referral, refer provider, send referral | SC-09 |
| 2 | sc-record-choice | Record the participant's provider choice | `/entity?s=providers` | Click the option they chose. | participant chose, record choice, phone | SC-08 · ScRecommendationHistory.tsx |
| 2 | sc-goal-progress | Update goal progress | `/entity?s=goals` | Status, Progress %, note. | goals, progress, at risk, achieved | SC-11 |
| 2 | sc-compile-report | Compile an NDIA progress report | `/entity?s=reports` | Report type, sections, Compile, Print. | report, 8-week, progress report, reassessment | SC-12 |
| 2 | sc-raise-listing | Raise a new job board listing | `/entity?s=job-board` | + New listing (no name or address in details). | new listing, job board, find provider | SC-16 · RaiseListingDialog.tsx |
| 2 | sc-chase-agreement | Chase an agreement or request a consent | `/entity?s=agreements` | Chase / Request notify the provider. | agreement, consent, chase, signature | SC-13 |
| 2 | sc-upload-report | Upload an OT, physio or GP report | `/entity?s=participants` | External reports → Upload report (under 15 MB). | report, ot, physio, gp, upload | SC-06 · ParticipantReports.tsx |
| 3 | sc-plan-statement | Download a participant's plan statement | `/entity?s=participants` | Plan statement → From/To → Download. | plan statement, spending, transactions | SC-06 · ParticipantStatementDialog.tsx |
| 3 | sc-budgets-burn | Check plan budgets and burn rate | `/entity?s=budgets` | Per category bars; whole-caseload bands. | budget, burn rate, over-utilised, plan elapsed | SC-17 |
| 3 | sc-my-billing | See your coordination billing | `/entity?s=billing` | Not yet invoiced / On an invoice. | my billing, coordination billing, invoiced | SC-17 · CoordinationBillingPanel.tsx |
| 3 | sc-import-export-caseload | Import referrals or export your caseload | `/entity?s=participants` | Import records (CSV) / Export caseload. | import, export, csv, caseload | SC-04 |

#### provider (folder `provider`, WP13; `personas: ["provider"]`, `entityCap: "owner"` unless stated)

| P | id | Title | Route | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|
| 1 | provider-book-visit | Book a service visit for your client | `/provider-portal/shifts` | Client, date, start, duration, cleared worker, repeats. | book, visit, shift, schedule, roster worker | PR-03 · SubShifts.tsx |
| 1 | provider-submit-invoice | Submit your monthly invoice to PRTCAS | `/provider-portal/invoices` | Submit to PRTCAS; unverified visits held back. | invoice, submit, prtcas, held, geofence | PR-05 · SubInvoices.tsx |
| 1 | provider-onboard-client | Onboard a new client to PRTCAS | `/provider-portal/clients` | Send to PRTCAS; appears after activation. | onboard client, new client, activation | PR-02 · SubClients.tsx |
| 1 | provider-add-worker | Add a worker and get their screening recorded | `/provider-portal/workers` | Add worker; Send screening to PRTCAS. | add worker, invite worker, screening | PR-04 · SubWorkers.tsx |
| 1 | provider-upload-renewal | Upload a compliance document renewal | `/provider-portal/compliance` | + Upload renewal; awaiting PRTCAS verification. | renewal, insurance, expiring, compliance document | PR-06 · SubCompliance.tsx |
| 2 | provider-accept-job | Accept a job board offer | `/provider-portal/jobs` | First to accept takes the client. | job board, offer, accept, new client | PR-07 · SubJobs.tsx |
| 2 | provider-cancel-visit | Cancel an upcoming visit | `/provider-portal/shifts` | Cancel visit with a reason. | cancel visit, cancel shift | PR-03 (GAP-069) |
| 2 | provider-message | Message PRTCAS, a client or a worker | `/provider-portal/messages` | New message → To. | message, contact prtcas, client message | PR-08 · SubMessages.tsx |
| 2 | provider-remittance | See what PRTCAS paid you | `/provider-portal/remittance` | Invoice value, retained, paid to you. | remittance, payment, paid, retained | PR-05 · SubRemittance.tsx (GAP-070) |
| 2 | provider-family-portal-access | Suspend or reactivate family portal access | `/provider-portal/portals` | Suspend / Reactivate; worker mobile invites. | family access, suspend, portal, invite to mobile | PR-09 · SubPortals.tsx |
| 2 | provider-family-request | Approve a family member's access request | `/provider-portal` | Family access requests → Approve. | family request, approve family | EO-12 · FamilyRequestsPanel.tsx |
| 3 | provider-connect-accounting | Connect Xero, QuickBooks or MYOB | `/provider-portal/accounting` | Connect, map two accounts, Sync now. | xero, quickbooks, myob, accounting | PR-10 · SubAccounting.tsx |
| 3 | provider-assign-coordinator | Assign an in-house coordinator | `/provider-portal/coordination` | Unlocks at 5 active onboarded clients. | coordinator, coordination, assign, 5 clients | PR-11 · SubCoordination.tsx |
| 3 | provider-leave-prtcas | Leave PRTCAS after becoming registered | `/provider-portal` | Declare, verified, choose plan, 30-day notice. | registered, leave prtcas, own tenancy, notice | PR-12 · SubcontractorRulePanels.tsx |
| 3 | provider-care-notes | Read your workers' visit notes | `/provider-portal/care-notes` | Read-only notes filed at checkout. | care notes, visit notes, wellbeing | PR-01 · SubCareNotes.tsx |

#### applicant (folder `applicant`, WP10; shown only if owner decision D3 is yes)

These need an `audience: "applicant"` value. The panel shows them when panel personas exist but answer personas are empty (a firm that is not active). That means the WP1b change in §3.3 must treat "applicant" as a persona for guides only, not for AI. If D3 is no, these tasks stay docs-only.

| P | id | Title | Route | Summary | Steps from |
|---|---|---|---|---|---|
| 1 | applicant-business-details | Fill in your business and bank details | `/entity` | Save details; the green tick appears once all required fields are valid. | EO-04 · OnboardingForm.tsx |
| 1 | applicant-upload-documents | Upload your compliance documents | `/entity` | Reference #, Issued, Expires, Upload, Save per row. | EO-05 |
| 1 | applicant-esign-agreement | Sign the subcontractor agreement electronically | `/entity` | E-sign, then refresh the onboarding tab. | EO-06 · start-agreement-esign, SignDocument.tsx |
| 2 | applicant-changes-requested | Respond to "Changes requested" | `/entity` | Fix and save; it resubmits automatically. | EO-07 |

Provider applicants get no help button at all today (GAP-064). That requires D3 plus WP17 (personas.ts and a server migration).

#### PRTCAS operator (folder `prtcas-operator`, WP14; `roles: ADMINS`, `prtcasOnly: true` unless stated)

| P | id | Title | Route | Audience notes | Summary | Keywords | Steps from |
|---|---|---|---|---|---|---|---|
| 1 | op-reply-support-question | Answer a question sent to ProtectorCare | `/admin/support-inbox` | prtcasOnly | Open, reply (they see it in their help assistant), Send reply. | support inbox, reply, question, ticket, ps- | op-support-reply · SupportInbox.tsx |
| 1 | op-resolve-support | Resolve, reopen or close a support question | `/admin/support-inbox` | prtcasOnly | Mark resolved / Reopen / Close (Closed is final). | resolve, close ticket, reopen | op-support-status |
| 1 | op-unanswered-questions | Review unanswered questions and guide feedback | `/admin/support-inbox?view=insights` | prtcasOnly | Turn misses and "not helpful" votes into guide fixes. | unanswered, guide feedback, not helpful, misses | op-help-insights · HelpInsights.tsx |
| 1 | op-review-subcontractor-application | Review a subcontractor's onboarding application | `/prtcas-approvals` | prtcasOnly | Review documents, then Approve / Request changes / Reject. | subcontractor application, onboarding pack, approve provider | op-subcontractor-onboarding · SubcontractorReviewDialog.tsx |
| 1 | op-prtcas-signoff | Give the PRTCAS sign-off on a subcontractor shift | `/admin/subcontractor-claims` | prtcasOnly (route is MGRS) | Authorise (PRTCAS); the amount/item must match. | prtcas sign off, authorise prtcas, subcontractor shift | op-prtcas-signoff · SubcontractorClaims.tsx |
| 2 | op-internal-note | Add an internal note to a support question | `/admin/support-inbox` | prtcasOnly | Tick Internal note, Add note. | internal note, private note | op-support-internal-note |
| 2 | op-sales-enquiry | Follow up a sales enquiry | `/admin/sales-enquiries` | prtcasOnly | Mark contacted → Qualified → Converted / Lost. | demo request, sales, enquiry, lead | op-sales-enquiry · SalesEnquiries.tsx |
| 2 | op-tenant-billing | Check tenants in trial, grace or locked | `/admin/tenant-billing` | prtcasOnly | Needs attention tab and billing states. | tenant billing, trial, grace, locked tenants | op-tenant-billing · TenantBilling.tsx |
| 2 | op-stripe-resync | Resync billing from Stripe | `/admin/tenant-billing` | prtcasOnly, roles [platform_admin] | Dry run first, then Resync. | stripe, resync, billing mismatch | op-tenant-billing · billing/resync.ts |
| 2 | op-approve-audit-export | Approve or decline an audit export request | `/admin/audit-reports` | prtcasOnly | A different operator with MFA; 24 h to export. | audit export, approve export, second approver | op-approve-export · AuditExportGate.tsx |
| 2 | op-export-audit-log | Verify a tenant's audit chain and export its log | `/admin/audit-log` | prtcasOnly | Verify chain, Request export, Export (CSV). | audit log, export, hash chain, verify | op-audit-log · AuditLog.tsx |
| 2 | op-evidence-pack | Export a compliance evidence pack | `/admin/audit-reports` | prtcasOnly | Evidence pack, screening audit, shift sample (CSV). | evidence pack, screening audit, shift sample | op-evidence-pack · AuditEvidence.tsx |
| 2 | op-verify-registration | Verify or decline a provider's registration | `/admin/ndis-providers` | roles [platform_admin] (prtcasOnly implied) | Verify NDIS / aged-care registration or Decline. | verify registration, registered provider | op-verify-registration · NdisProviderAdmin.tsx |
| 2 | op-switch-view | Switch between the PRTCAS and tenant-admin views | `/prtcas-approvals` | prtcasOnly | Signed in as → choose a view. | switch view, prtcas view, tenant admin view | op-switch-view · AppSidebar.tsx |
| 3 | op-dual-factor | Turn the dual-factor override on or off | `/admin/access` | prtcasOnly | Disabling needs an MFA-verified session. | dual factor, tier 2, second approver | op-dual-factor · AccessRoles.tsx |
| 3 | op-regulatory-notice | Record and acknowledge a regulatory notice | `/admin/regulatory-notices` | prtcasOnly | + Record notice → Acknowledge. | regulatory notice, ndia pricing, commission alert | op-regulatory-notice |
| 3 | op-log-ai-hours | Log supervised AI hours or record a mistake | `/admin/ai-automations` | prtcasOnly | Log hours / Record auto-act mistake. | ai, supervised hours, auto act, mistake | op-ai-register · AiAutomations.tsx |
| 3 | op-monitoring | Check platform health | `/monitoring` | prtcasOnly, modules [monitoring] | Needs attention, scheduled jobs, queues. | monitoring, failed jobs, queue, errors | op-monitoring · Monitoring.tsx |
| 3 | op-email-domain-pause | Pause, resume or release a tenant's sending domain | `/admin/email-domains` | roles [platform_admin] | Pause with reason; Review & resume. | email domain, pause, bounce, release domain | op-email-domains · TenantEmailDomains.tsx |
| 3 | op-knowledge-hub-publish | Publish a public Knowledge Hub article | `/knowledge-admin` | prtcasOnly | Enrich → review → Publish. | knowledge hub, seo, article, publish | op-knowledge-hub · KnowledgeHubAdmin.tsx |
| 3 | op-register-sources | Set up the provider registers for auto-verification | `/admin?tab=registration` | roles [platform_admin] | Register data URL (CSV), Refresh registers now. | register source, auto verification | op-register-sources · RegistrationWorkflowPanel.tsx |
| 3 | op-allocate-participant | Create a provider and allocate participants | `/admin/ndis-providers` | roles [platform_admin] | New Provider, Link login, Allocate. | allocate participant, new provider, link login | op-providers-allocations |

Tenant-admin guides that operators also use (`external-auditor-login` and `end-auditor-access`) carry a note on the cross-tenant ability of platform admins. They are not duplicated.

#### participant and family

No guides. Portal logins have no help assistant: the server refuses them with `persona_required`, by design (GAP-086).

Their phone Help screen (`/m/p/help`) is the care team's Helpdesk, not a guide library. Whether to add a guide list to that screen is owner decision D5 (§7). Their documentation is written regardless (§2.11), so providers can point people to it.

### 3.7 What users will ask most, and the answering guide

The order below comes from the persona maps' question lists, weighted towards first-week tasks and "why can't I" questions. Work packages author P1 guides first.

| # | Question (paraphrased) | Persona | Guide |
|---|---|---|---|
| 1 | Where is X? I can't find it in my sidebar. | manager | `find-page-not-in-sidebar` |
| 2 | How do I roster a shift? Why can't I pick this client? | admin/manager | `create-shift` (fixed) |
| 3 | Why can't I roster this worker ("Cannot roster …")? | admin/manager | `fix-cannot-roster` |
| 4 | How do I add or renew First Aid, Police Check or Screening? | admin/manager | `add-qualification` |
| 5 | How do I check in? Why is it saying outside service area? | worker | `mobile-check-in`, `worker-check-in-web` |
| 6 | How do I complete a shift and write my note? | worker | `mobile-complete-shift`, `worker-complete-shift-web` |
| 7 | How do I approve timesheets? | admin/manager | `approve-timesheets` |
| 8 | How do I add a staff member / office login? Why no invite email? | admin | `invite-team-member` (rewritten), `change-user-role` |
| 9 | How do I make someone a manager or admin? | admin | `change-user-role` |
| 10 | Why is the app locked ("Activate your subscription")? | admin | `trial-activate` |
| 11 | How do I upgrade or downgrade? When am I charged? | admin | `subscription-change-plan` |
| 12 | How do I switch on a module? Why "Upgrade plan"? | admin | `enable-module` (fixed) |
| 13 | How do I get completed shifts onto invoices? Why wasn't one billed? | admin/manager | `invoice-completed-shifts` |
| 14 | How do I submit NDIS claims? Can I use PRODA? | admin/manager | `ndis-bulk-claim` |
| 15 | How do I publish next week's roster? | admin/manager | `publish-roster-week` |
| 16 | How do I invite a worker to the phone app? | admin/manager | `invite-worker-mobile` |
| 17 | How do I approve a worker's onboarding? | admin/manager | `approve-onboarding` |
| 18 | How do I check and enter a provider invoice? | plan manager | `pm-enter-invoice` |
| 19 | How do I accept a referral / request for service? | support coordinator | `sc-accept-request` |
| 20 | How do I book a visit for my client? | provider | `provider-book-visit` |
| 21 | How do I submit my timesheet? | worker | `worker-submit-timesheet`, `mobile-manual-timesheet` |
| 22 | Where are my payslips? | worker | `mobile-pay-slips`, `worker-payslip-download` |
| 23 | How do I request leave? | worker / staff | `mobile-request-leave`, `worker-request-leave-web`, `request-time-off` |
| 24 | How do I authorise a subcontractor's shift? "The amount changed"? | admin/manager | `authorise-subcontractor-shift` |
| 25 | How do I report an incident or a reportable incident? | admin/manager | `report-incident`, `reportable-incident-commission` |
| 26 | How do I declare we're a registered NDIS provider? | admin | `declare-registration` |
| 27 | How do I approve an invoice from an affiliated provider? | plan manager | `pm-approve-invoice` |
| 28 | How do I release a delivered shift for payment? | support coordinator | `sc-release-shift` |
| 29 | How do I submit my invoice to PRTCAS? Why are visits held? | provider | `provider-submit-invoice` |
| 30 | How do I answer a support question? | PRTCAS operator | `op-reply-support-question` |

---

## 4. How the assistant uses the documentation

### 4.1 Recommendation: the documentation is the source, and guides are built from it

This is Option A from the help-system analysis, plus explainers and error search. The answer path inside `HelpAssistant.ask` stays in the same order. Only the inputs get richer.

| Step | Today | After this programme |
|---|---|---|
| 0. Asks for a person | hand-over | unchanged |
| 1. Nothing to answer from | non-staff always land here | only personas that truly have zero guides: applicants (unless D3), participant and family (no panel) |
| 2. Keyword search | 26 guides (20 desktop), staff only | about 237 verified guides, filtered by role, persona, firm section, firm capability, PRTCAS flag and module. Error messages are searchable. |
| 3. Written answer from screens | never runs (`screens: []`) | unchanged contract. It runs once WP16 is done and the owner has captured the screens (§7). Docs can later name screen ids per task (Option D) to improve `searchScreens`. |
| 4. AI guide picker | staff, `ai` module, ≤80 entries, ids only | staff, ids only. Catalogue is the **top 40** keyword-ranked visible guides, which keeps it inside the 80-entry server cap. Explainer guides are included, so concept questions can be answered by picking an authored explainer. |
| 5. Nothing found | "I don't have a guide for that." plus a miss record | unchanged. Misses feed `/admin/support-inbox?view=insights`, which feeds new guides. |

### 4.2 Why this mechanism

1. **The model writes nothing the reader sees.**
   - The picker returns ids. `parseHelpAiReply` keeps only ids that were in the catalogue sent.
   - The browser then renders the guide's authored steps.
   - Written answers return `{screen_id, steps[{label, action}]}`, and the browser composes every sentence.
   - Neither contract changes. Free text from the model would be the only way for an invented step to reach a user, and there is no such path.
2. **Every sentence the reader sees is verified in CI.**
   - Guide text is the documentation's own Steps, outcomes and error rows.
   - Each UI label and message in them must exist in the named source file (checks).
   - Each route must exist, and each role, module, persona and firm-section gate must admit the guide's audience.
   - A renamed button or removed message breaks the build instead of leaving a guide that lies.
   - The documentation and the guide cannot disagree, because the guide is generated from the documentation.
3. **Selection errors are recoverable.** The worst picker mistake is showing a different *true* guide. People mark it "not helpful", which is logged per guide version and reviewed by PRTCAS.
4. **Prompt injection gains nothing.**
   - Catalogue entries (title, summary, keywords, 120/240/20×40 character caps) are sent as data in the user message. The system prompt stays fixed in code.
   - Docs are repository-reviewed content, not user content.
   - Even a hostile catalogue entry can only make the model return an id that was already in the list.
5. **Privacy.**
   - Questions are redacted (`redactPii`) and capped at 300 characters.
   - The catalogue contains no tenant data: guides are generic and the docs forbid real data.
   - The picker remains subject to the tenant's `ai` module, billing and rate limits.
6. **It works without AI.** Keyword search over verified guides needs no network. The phone `/m/help` page and non-staff personas get real answers with the AI switched off.

### 4.3 Options not chosen

- **Option B: AI selects doc sections, shown verbatim.** Partly adopted as the **explainer** kind. Those are authored, CI-checked doc paragraphs packaged as guides, so they reuse the id-only contract. Shipping all Markdown to the browser, or rendering arbitrary Markdown in the panel, was rejected (bundle size, rendering risk).
- **Option C: AI writes the answer, citing the docs.** Rejected. Generated steps cannot be verified, it breaks the "model writes no reader text" rule (RA-5) and the honesty tests, and a citation does not make a generated step true.
- **Option D: docs name capture-screen ids.** Deferred to after the first capture run. It is additive and needs no contract change.

### 4.4 What changes in the server

- **No server change for guide-only support.** The help tables and RPCs already accept all six personas.
- The 80-entry cap stays. The browser stops exceeding it.
- **Only with owner decision D3:** a migration so provider applicants get a persona (for "Talk to a person").
- **Only with owner decision D4:** server work for a non-staff picker: `help_status`, and `help_guide` without a tenant, using a per-user rate limit like `help_answer`.

---

## 5. Gaps: things the documentation must not promise

**How to read this register.**
- This seeds `docs/platform/_gaps.md`. Pages cite the id.
- **Doc rule** is what pages must say.
- **Type:**
  - **fix**: engineering follow-up
  - **decide**: owner decision
  - **explain**: by design, but people need it explained
  - **verify**: the map was unsure, so check before writing anything

### 5.1 Organisation administration

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-001 | Settings → Team "Invite" sends nothing ("Email invites aren't enabled yet"). Self sign-up always creates a **new** organisation. There is no in-app way to add a new office login to an existing organisation. | Never promise staff invites. Explain what works: role changes for existing logins, and worker app invites. Say how to get a new office login per owner decision D1. | decide/fix |
| GAP-002 | Guide `invite-team-member` says "They get an email…". Guide `add-employee` points to it. | Fixed by WP2. | fix |
| GAP-003 | Guide `enable-module` says App Store is in the sidebar. It is in the footer menu. | Fixed by WP2. | fix |
| GAP-004 | IP allow-lists are not built, but the module description and the Apps & modules Enterprise card advertise them. | "Not available" callout only. | fix |
| GAP-005 | SSO **Enforce SSO** is not enforced. No code registers a SAML provider with the auth server, so SAML sign-in may fail. The SSO tab is shown on every plan. | Describe saving a configuration. Say plainly that Enforce does not block passwords and SAML may not start. | fix |
| GAP-006 | Admin → Permissions saves `role_permissions`, but nothing enforces them. | "Changing these has no effect today." | fix |
| GAP-007 | Enterprise → Field Permissions is a reference only. The Soft-Delete card claims admins can restore, but there is no control there. | Point to the Data Recycle Bin. | fix |
| GAP-008 | Field Visibility affects only Finance. | State "Finance only". | fix |
| GAP-009 | Enterprise posture "MFA — company admins (enforced at sign-in)" is misleading. | MFA is required only when the organisation policy says so. | fix |
| GAP-010 | Settings → Subscription & Billing "Recent Invoices" shows the organisation's own customer invoices, not ProtectorCare invoices. | ProtectorCare invoices are on Subscription → Invoices. | fix |
| GAP-011 | Control Wizard → Exit → Unsubscribe opens the email-unsubscribe page. | Cancel via Subscription → Manage billing & cancel. | fix |
| GAP-012 | Control Wizard "Create Organisation" and "Users & Permissions" just open `/settings`. | Do not document them as features. | fix |
| GAP-013 | The Delete organisation wizard mixes "permanently deleted" with "archived, retained 5 years". Deletion is written from the browser, and no server job was verified. | Describe the grace period and restore only. Do not promise permanent deletion timing. | verify/fix |
| GAP-014 | The 7-step GuidedOnboardingWizard is unreachable. | Do not document it. | fix |
| GAP-015 | Managers see dead-end links: footer App Store, the "Open Modules" and "Upgrade plan" buttons, Subscription & Billing buttons. Each silently redirects to `/dashboard`. | Manager Where rows: "Ask a company admin". | fix |
| GAP-016 | Missing sidebar links: company admins have none for Compliance register or Audit Reports; managers have none for Client Management, Rostering, Helpdesk, Billing Ops, Subcontractor Claims, Restricted payments, Reportable incidents, Ops Inbox, Worker support, Job board approvals, Form Submissions, Coordination. `/admin` is reachable only from the palette. `/requests` and `/maintenance` are unlinked. | Every Where row gives the real way in (Ctrl/Cmd+K, notification, Take me there). | fix/decide |
| GAP-017 | The "Compliance Docs" tile opens a policy-template store limited to verified registered providers. It is not tracking. | Tracking lives in Worker Docs and the Compliance register. | fix |
| GAP-018 | The Reporting module is described as NDIS and compliance reporting, but the page has commercial KPIs and a builder only. | List the data sources that actually exist. | fix |
| GAP-019 | The qualification grace was back-filled once. New employees have no grace. | The banner applies to older records only. | explain |
| GAP-020 | The Admin page is headed "Platform Admin" for tenant admins. The Modules tab is read-only. | Call it "the Admin page". Switching modules is in App Store. | fix |
| GAP-021 | The Demo Data card is hidden in production. | Clear demo data from the banner. | explain |
| GAP-022 | The currency list offers non-AUD currencies, while billing is AUD. | Do not suggest other currencies are supported for billing. | fix |

### 5.2 Day-to-day operations

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-023 | Guides say "In the left sidebar, open Client Management/Helpdesk", which is false for managers. | Fixed by WP2. | fix |
| GAP-024 | Viewers see tiles that bounce them back. Time Off and Attendances are only in the HR group. | `staff-employee/what-you-can-open.md` lists what works. | fix |
| GAP-025 | `/timesheets` is project time tracking, not care-shift timesheets. | State it on both pages. | explain |
| GAP-026 | Sidebar "Accounting" opens "Finance"; "Leave Management" opens "Time Off". | Name both in Where rows. | explain |
| GAP-027 | There is no direct PRODA lodgement. Support at Home claims are staged with a DRAFT CSV format, and **Mark submitted (staged)** sends nothing to Services Australia. | "Not available" callouts. Never say "lodge". | explain/fix |
| GAP-028 | Aged-care plan upload still says "Home Care Package" / "HCP Level". | Describe the labels as shown, and note that Support at Home replaced HCP. | fix |
| GAP-029 | BR-1 says managers can add a subcontractor, but the UI is admin-only. | Document admin-only. | decide |
| GAP-030 | An empty week can be published from the Daily view. | Do not claim the server refuses an empty week. | fix |
| GAP-031 | `screens.json` is empty, so there are no written answers for anyone. | Do not mention screenshot answers until captured. | fix (owner logins) |
| GAP-032 | The PRTCAS leg of a subcontractor sign-off can only be given by PRTCAS. | Explain the two-person rule. | explain |
| GAP-033 | Remittance payments and payee release need an MFA-verified Tier 2 session, while MFA is optional by default. | "Turn on MFA first" in Before you start. | explain |
| GAP-034 | The Assign Workers icon has no label. | Describe it as "the person-plus icon". | fix |
| GAP-035 | Rostering "Roster a shift" navigates away to the Schedule. | Describe as is. | fix |
| GAP-036 | A manager cannot complete a shift the worker never checked into. | State it. | decide |
| GAP-037 | The Communications page title is "Communications \| ERP". | — | fix |
| GAP-038 | `/worker` needs the employee role, so managers without it are redirected. | State it. | explain |

### 5.3 Worker

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-039 | Guide `mobile-my-details` is out of date: details are now editable. | Fixed by WP2. | fix |
| GAP-040 | Phone expense claims have no receipt upload and no date field, yet show "receipt required". | Never tell PIN-only workers to attach a receipt on the phone. | fix |
| GAP-041 | The help assistant on `/worker` answers nothing. | Fixed by WP1b and WP9. | fix |
| GAP-042 | Raw refusal codes appear on the phone: `manual_entry_window`, `overlapping_entry`, `invalid_times`, `overlapping_leave`, `invalid_dates`, `past_dates`, `invalid_type`, `invalid_category`, `invalid_amount`, `invalid_super_pct`, `invalid_bsb`, `invalid_account_number`, `no_changes`, `empty_message`, `message_too_long`, `not_a_participant`, `not_available_in_subcontractor_space`. Offer refusals show lowercase server sentences. | Error tables list the raw code with its meaning (the code is what people see). | fix |
| GAP-043 | The offline banner implies everything queues, but check-in and Submit & check out need a connection. | State exactly what queues. | fix |
| GAP-044 | There is no "Forgot PIN" or "Forgot password" on `/m/login`. | Ask your manager for a new invite link. Workers with a staff login reset on `/login`. | fix |
| GAP-045 | The phone app is phone-only (iPad and desktop are redirected to `/login`). | State it. | decide |
| GAP-046 | Web leave balances are probably 0, because the query lacks `hire_date` and `schads_employment_type`. | Do not quote web balances until verified or fixed. | verify/fix |
| GAP-047 | Leave types differ: phone has Annual/Personal/FDV; web has five types. | Table of both. | fix |
| GAP-048 | Phone unavailability is one-off and all-day, with no remove. | Point to the web Availability tab for the rest. | fix |
| GAP-049 | The web readiness "Documents tab" upload does not clear the screening item. | Say what clears it (staff record screening; current qualifications). | fix |
| GAP-050 | Web My Skills reads `carer_skills`; the phone uses `employee_qualifications`. There is no web qualification upload. | Phone for qualifications. | fix |
| GAP-051 | Worker `help-content.ts` labels have drifted. | Fixed by WP9. | fix |
| GAP-052 | The 24-hour bank/super cancel is available on the web only. | State it. | fix |
| GAP-053 | Weekly timesheet submit is web-only. Whether payroll needs it is unknown. | Do not promise either way. | verify |
| GAP-054 | Web "Link This Account" may fail under RLS. | Document the automatic link at sign-in; mention the button only if verified. | verify |
| GAP-055 | ModuleDisabled shows admin buttons to workers (same as GAP-015). | — | fix |
| GAP-056 | Settings shows "Subscription & Billing" to employees. | Do not document it for workers. | fix |
| GAP-057 | "Pending Compliance" means shifts awaiting completion, not documents. | Explain. | fix |
| GAP-058 | Sleepover log, support requests, referrals and pay flags are web-only. | State "web only". | explain |
| GAP-059 | Subcontractor-space workers see the raw `not_available_in_subcontractor_space`. | Explain in `worker/subcontractor-space-workers.md`. | fix |

### 5.4 External organisations

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-060 | Registered providers are sent to `/pricing` (the participant page), not `/software/pricing`, and the saved details are not shown. | Do not promise a prefilled plan chooser. | fix |
| GAP-061 | A plan manager approved without an NDIS registration ID cannot add one, but export requires it. | "Contact Protector & Care". | fix |
| GAP-062 | PM and SC firms have no compliance renewal after approval, yet they are auto-suspended on expiry. A provider renewal does not reinstate a suspended firm either. | Explain suspension and that PRTCAS must re-approve. | fix |
| GAP-063 | The copy says reminders at 90/30/7 days, but the job also reminds at 1 day. | Document 90/30/7/1. | fix |
| GAP-064 | These personas had no guides (fixed here). Provider applicants get no help button. | D3. | decide |
| GAP-065 | Rejected applicants keep the help panel (status `suspended`). | Do not claim they lose help. | fix |
| GAP-066 | PM-only firms have no Home, so family requests and the work queue are unreachable. | State it. | fix |
| GAP-067 | Tenant-less logins cannot open `/settings`: no in-app password change or MFA. | Forgot password route. | fix |
| GAP-068 | Space subcontractors have no Organisation nav. `/entity` shows SC sections to providers. | Link `/entity?s=organisation` for contact details. | fix |
| GAP-069 | Raw codes appear on provider booking. Cancel uses a browser prompt. | Error table with codes. | fix |
| GAP-070 | The 18%/82% fee is hard-coded in copy while rows show the stored `platform_fee_pct`. | "The retention shown on each row". Owner to confirm. | decide |
| GAP-071 | `/provider-portal/api` is useless for space owners, and its label does not match. | Reference only. | fix |
| GAP-072 | Approved PM/SC workspaces may hit the 30-day trial lock. | Verify with the owner before writing. | verify |
| GAP-073 | The e-sign page has no link back. | "Return to the onboarding tab and refresh". | fix |
| GAP-074 | `/m/c` and `/coordination` are for in-tenant coordinators, not SC firm members. | Clarify. | explain |
| GAP-075 | `docs/subcontractor-onboarding-spec.md` is labelled draft although it is built. | Never cite it as a user-facing source. | fix |

### 5.5 PRTCAS operator and portals

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-076 | Admin → Tenants probably shows only the operator's own tenant (RLS) and is read-only. | Use Tenant billing, NDIS Providers or the audit tenant picker instead. | verify/fix |
| GAP-077 | Admin → Plan "Set to …" changes only the signed-in tenant. | State it. | fix |
| GAP-078 | `/admin/ndis-providers` has no AppLayout. | "Use Back". | fix |
| GAP-079 | The Tenant email domains link shows to a PRTCAS company_admin, but the page is platform_admin-only. | State it. | fix |
| GAP-080 | Many platform features are platform_admin-only, while the support@ claim grants only company_admin. | Table of who can do what. | decide |
| GAP-081 | Support inbox has no assign, no search and a 200-request cap. Closed is final. A `?ticket=` link to a resolved request opens under the Open filter. | State each. | fix |
| GAP-082 | create-auditor and ndis-admin errors appear as "Edge Function returned a non-2xx status code". | List the generic message and its likely causes. | fix |
| GAP-083 | Family "Request Access" shows no confirmation when pending. Its errors appear generic. | "Your provider reviews it; nothing appears on screen yet". | fix |
| GAP-084 | Family Support Chat goes to Live Chat with no module check. | Tell providers to switch Live Chat on, or chats go unseen. | fix |
| GAP-085 | Portal "Get help" needs the provider's Helpdesk. | State it. | explain |
| GAP-086 | Portal logins have no help assistant. | By design. | explain |
| GAP-087 | The Access & roles matrix and the Launch Checklist are static text. | Say so. | fix |
| GAP-088 | Audit exports are CSV only. | — | explain |
| GAP-089 | Sales enquiries show raw `note_too_long` and `enquiry_not_found`. Auditor confirm/revoke show raw English errors. | Error tables. | fix |

### 5.6 Help system

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-090 | The capture script lets every POST `/rest/v1/rpc/*` through, including write RPCs. | Fixed by WP16 (read-RPC allow-list). | fix |
| GAP-091 | The capture manifest and tests use `?section=`, but the app reads `?s=`. | WP16. | fix |
| GAP-092 | The capture README leaves out the allowlist regeneration step. `HELP_CAPTURE_*` is not in `.env.example`. | WP16. | fix |
| GAP-093 | The guide version-bump rule is not enforced. | WP1a lock test. | fix |
| GAP-094 | A catalogue over 80 entries gives a 400 and a generic error. | WP1b top-40. | fix |
| GAP-095 | `invalid_help_request` is not a known code, so it shows as "Something went wrong…". | Add to `ai-errors.ts` (WP1b). | fix |
| GAP-096 | `src/components/worker/help-content.ts` is untested. | WP9. | fix |

### 5.7 Not mapped

GAP-100 lists areas not covered by any persona map. They are listed at the end of §2. No pages, and no guides other than the existing `create-job-position`, are written for them until they have been mapped.

---

## 6. Build plan

**Rules for every package.**
- **No two packages edit the same file.** Ownership is listed per package.
- **Dependencies are about order, not shared files.**
- **Every package ends with:** `npx vitest run` (full), `npx tsc --noEmit`, `npx eslint <owned files>`, and `npm run build`. Docs packages also run `npm run docs:guides -- <folder>` and commit the generated files.
- **Reading:** packages read the repository freely, including other packages' outputs once merged. They write only their own files.

```
Phase 1 (parallel):  WP0  WP1a  WP2  WP16
Phase 2 (parallel):  WP1b (needs WP1a)   WP3 … WP15 (need WP0 + WP1a; WP6 links to WP2's fixed guides)
Phase 3:             WP17 (only if D3 = yes)   WPZ (integration, after all docs packages)
```

### WP0: Documentation framework and CI

- **Inputs:** this design (§1, §5, the §2 coverage ids).
- **Outputs:**
  - `docs/platform/README.md`, `_template.md`, `_glossary.md`
  - `_gaps.md` (GAP-001…100 from §5)
  - `_forbidden.json` (seeded patterns: IP allow-list, "They get an email", Enforce SSO blocks, PRODA lodgement, phone receipt upload, "permanently deleted after", "lodged to Services Australia", "Email invites")
  - `_coverage.json` (every workflow id in §2's Covers column)
  - `scripts/docs/parse-docs.mjs`, `scripts/docs/build-guides.mjs`, `scripts/docs/stale-report.mjs`
  - `src/test/platform-docs.test.ts` (checks 1–10 of §1.5)
  - `src/test/helpers/app-routes.ts` (a copy of the route parser; WP1a switches help-guides.test.ts to it later)
  - `.github/workflows/docs-stale.yml`
  - `package.json` scripts `docs:guides`, `docs:stale`
  - one worked example page, `docs/platform/_example.md`, used by the parser tests and excluded from coverage
- **Files owned:** everything listed above. **WP0 is the only package that edits `package.json`.**
- **Checks:**
  - parser unit tests on `_example.md`: labels found or missing, placeholders, entity decoding, the step-arrow route, the error table, the forbidden callout rule
  - the generator is deterministic (running it twice gives no diff)
  - the lock refuses a hash change without a version bump
  - the test passes on an empty docs tree

### WP1a: Guide schema, library and filtering

- **Inputs:** §3.2–3.4.
- **Outputs:**
  - `src/lib/help/guide-types.ts`
  - `src/lib/help/library.ts` (`import.meta.glob` over `generated/*.ts`; `ALL_GUIDES`; computed `HELP_LIBRARY_VERSION`)
  - a `src/lib/help/generated/` directory with a `.gitkeep`
  - `search.ts`: `guidesFor` options, error-message scoring, `ALL_GUIDES` default
  - updated `src/test/help-guides.test.ts` (persona/route, `TAB_SOURCES`, PRTCAS, schema, filtering cases, pins; uses `src/test/helpers/app-routes.ts`)
  - new `src/test/help-guide-lock.test.ts`, `src/test/help-search-errors.test.ts`
- **Files owned:** `guide-types.ts`, `library.ts`, `generated/.gitkeep`, `search.ts`, the three test files.
- **Checks:**
  - every existing pin and filtering test still passes with the 26 guides
  - new cases pass with in-test fixture guides (no dependency on WP2–WP15)
  - `src/pages/mobile/Help.tsx` still lists exactly the mobile guides

### WP1b: Assistant panel changes

- **Inputs:** WP1a merged; §3.3.
- **Outputs:**
  - `HelpAssistant.tsx`:
    - visible list from the new `guidesFor` with persona, caps and PRTCAS flag
    - `member_role` kept
    - explainer, `when` and error rendering
    - per-persona starters and examples
    - top-40 catalogue
    - library version from `library.ts` in feedback and miss calls
  - `capabilities.ts`: non-staff `canAnswer`
  - `src/lib/help/help-caps.ts`: entity caps from memberships; provider space owner via `get_my_space`, the same RPC `SubcontractorRulePanels.tsx` uses
  - `src/lib/help/ai-errors.ts`: map `invalid_help_request`
  - tests: `help-assistant.test.tsx` (rewrite lines ~334–401), `help-library-honesty.test.tsx`, `help-capabilities.test.ts`, new `help-assistant-persona-guides.test.tsx`, `help-ai-errors.test.ts`
- **Files owned:** those listed.
- **Checks:**
  - no `invoke` call for non-staff
  - the catalogue is never longer than 40
  - a company_admin of an ordinary tenant sees no `prtcasOnly` guides
  - a plain PM member sees no pmAdmin guides
  - honesty tests are green

### WP2: Fix the 26 existing guides

- **Inputs:** §3.5.
- **Outputs:**
  - `guides.ts`:
    - 11 fixes (invite-team-member, enable-module, add-prices, create-client, create-shift, cancel-shift, remove-client, add-employee, log-helpdesk-request, mobile-expense-claim, mobile-my-details)
    - `personas: ["worker"]` on 6 account guides
    - approve-timesheets and mobile-request-leave extensions
    - version bumps and checks
    - the type re-exported from `guide-types.ts` once WP1a lands; before that, local optional fields
  - new `src/test/help-guides-fixes.test.ts`
- **Files owned:** `src/lib/help/guides.ts`, `src/test/help-guides-fixes.test.ts`.
- **Checks:**
  - `help-guides.test.ts` green (checks text exists; routes; gates)
  - the fixes test asserts the false claims are gone

### WP3: `shared/` and `staff-employee/` documentation and guides

- **Inputs:** §2.1, §2.3, §3.6 (shared/staff_employee table), the org-admin and operations maps.
- **Outputs:**
  - 7 pages in `docs/platform/shared/` and 2 in `staff-employee/`
  - folder READMEs
  - `src/lib/help/generated/shared.ts` and `.lock.json`, plus `staff-employee.ts` and `.lock.json`
- **Files owned:** `docs/platform/shared/**`, `docs/platform/staff-employee/**`, the four generated files.
- **Checks:** `platform-docs.test.ts` (labels, routes, gaps, generated in sync) and `help-guides.test.ts` green, with the new guides included.

### WP4: `staff-admin/setup/`

- **Inputs:** §2.2 setup table; §3.6 setup guides; org-admin map workflows.
- **Outputs:** 11 pages, README, `generated/staff-admin-setup.ts` and lock.
- **Files owned:** `docs/platform/staff-admin/setup/**`, its generated files.
- **Checks:** as WP3.

### WP5: `staff-admin/people/`

- **Inputs:** §2.2 people table; §3.6 people guides.
- **Outputs:** 6 pages, README, `generated/staff-admin-people.ts` and lock.
- **Files owned:** `docs/platform/staff-admin/people/**`, its generated files.
- **Checks:** as WP3. Payroll steps must be verified against `Payroll.tsx`, because the map gives labels for tabs WP5 has to trace.

### WP6: `staff-admin/operations/`

- **Inputs:** §2.2 operations table; §3.6 operations guides; operations map.
- **Outputs:** 9 pages (2 reference), README, `generated/staff-admin-operations.ts` and lock.
- **Files owned:** `docs/platform/staff-admin/operations/**`, its generated files.
- **Checks:** as WP3. Pages link to WP2's fixed guides by id. They do not regenerate them.

### WP7: `staff-admin/finance/`

- **Inputs:** §2.2 finance table; §3.6 finance guides; `docs/business-rules.md` BR-1; `docs/agedcare-sah-claiming.md`.
- **Outputs:** 6 pages, README, `generated/staff-admin-finance.ts` and lock.
- **Files owned:** `docs/platform/staff-admin/finance/**`, its generated files.
- **Checks:** as WP3. Every money rule cites a migration snippet.

### WP8: `staff-admin/compliance/`

- **Inputs:** §2.2 compliance table; §3.6 compliance guides.
- **Outputs:** 3 pages, README, `generated/staff-admin-compliance.ts` and lock.
- **Files owned:** `docs/platform/staff-admin/compliance/**`, its generated files.
- **Checks:** as WP3. Statutory windows (24 hours plus 5-day report, 5 business days, 60 business days) are quoted from source, and are flagged for owner review (D8).

### WP9: `worker/`

- **Inputs:** §2.4; §3.6 worker tables; worker map; `src/components/worker/help-content.ts` as raw material.
- **Outputs:**
  - 14 pages, README
  - `generated/worker.ts` and lock (desktop persona and mobile guides together)
  - fixed labels in `src/components/worker/help-content.ts`
  - new `src/test/worker-help-content.test.ts` (each article's quoted labels exist in WorkerPortal and tab components)
- **Files owned:** `docs/platform/worker/**`, `generated/worker.*`, `src/components/worker/help-content.ts`, `src/test/worker-help-content.test.ts`.
- **Checks:**
  - as WP3
  - mobile guides have no modules
  - `/worker?tab=` values exist (WP1a `TAB_SOURCES`)

### WP10: `applicant/` and `firms/`

- **Inputs:** §2.5–2.6; §3.6 firms and applicant tables; external-orgs map.
- **Outputs:**
  - 2 applicant pages and 3 firms pages, READMEs
  - `generated/firms.ts` and lock
  - `generated/applicant.ts` and lock, only if D3 = yes; otherwise the applicant pages have no `help-guide` blocks
- **Files owned:** `docs/platform/applicant/**`, `docs/platform/firms/**`, `generated/firms.*`, `generated/applicant.*`.
- **Checks:** as WP3. The `/entity?s=` sections and caps match `entity-sections.ts`.

### WP11: `plan-manager/`

- **Inputs:** §2.7; §3.6 PM table.
- **Outputs:** 6 pages, README, `generated/plan-manager.ts` and lock.
- **Files owned:** `docs/platform/plan-manager/**`, its generated files.
- **Checks:** as WP3. Every guide's `entityCap` matches the section's `when`.

### WP12: `support-coordinator/`

- **Inputs:** §2.8; §3.6 SC table.
- **Outputs:** 6 pages, README, `generated/support-coordinator.ts` and lock.
- **Files owned:** `docs/platform/support-coordinator/**`, its generated files.
- **Checks:** as WP3.

### WP13: `provider/`

- **Inputs:** §2.9; §3.6 provider table; BR-1.
- **Outputs:** 7 pages, README, `generated/provider.ts` and lock.
- **Files owned:** `docs/platform/provider/**`, its generated files.
- **Checks:** as WP3. Space versus legacy differences are stated per task.

### WP14: `prtcas-operator/`

- **Inputs:** §2.10; §3.6 operator table; PRTCAS map.
- **Outputs:** 9 pages, README, `generated/prtcas-operator.ts` and lock.
- **Files owned:** `docs/platform/prtcas-operator/**`, its generated files.
- **Checks:**
  - as WP3
  - every guide is `prtcasOnly` or `platform_admin`-only (WP1a test)
  - the "who can do what" table for platform_admin versus PRTCAS company_admin is in `access-views-and-staff.md`

### WP15: `participant-family/`

- **Inputs:** §2.11; PRTCAS and portals map (family/participant part).
- **Outputs:** 6 pages and README. No guides.
- **Files owned:** `docs/platform/participant-family/**`.
- **Checks:** `platform-docs.test.ts`. No `help-guide` blocks: the test forbids them in this folder unless D5 = yes.

### WP16: Fix the screen-capture tooling

The code fixes only. Running the capture needs the owner (§7).

- **Inputs:** help-system analysis §4.
- **Outputs:**
  - `scripts/help-capture/manifest.mjs`: `?s=`, and the comment fixed
  - `scripts/help-capture/capture.mjs`: replace "let every `/rest/v1/rpc/*` POST through" with an allow-list of read RPCs. The list is derived from a dry run, or written by hand from the pages in the manifest. Unknown RPCs are aborted and logged.
  - `scripts/help-capture/README.md`: the allowlist regeneration step (`npx vitest run src/test/help-screen-allowlist.test.ts -u`), commit-together rule, deploy `ai-assistant`
  - `.env.example`: the `HELP_CAPTURE_*` names, no values
  - `src/test/help-screens.test.ts`, `src/test/help-assistant-answers.test.tsx`: `?s=`
- **Files owned:** those listed.
- **Checks:**
  - `help-screens.test.ts` and `help-assistant-answers.test.tsx` green
  - a unit test (inside `help-screens.test.ts`) that the manifest's `/entity` routes use `s=` with valid section ids

### WP17: Provider-applicant help persona (only if D3 = yes)

- **Outputs:**
  - a new migration so `_help_applicant_personas` includes provider entities not yet active
  - `src/lib/help/personas.ts` maps provider applicants on `/entity` to a persona: an `applicant_provider` value, or reuse of `provider` with an applicant flag, per the owner's choice
  - a server regression SQL test
  - `personas.ts` tests
- **Files owned:** the migration file, `personas.ts`, `src/test/help-personas.test.ts` (new), `supabase/tests/help_applicant_regression.sql` (new).
- **Checks:** DB suite and Vitest.

### WPZ: Integration (last)

- **Outputs:**
  - `.github/workflows/ci.yml` sets `DOCS_COVERAGE_STRICT=1` for `npm test`
  - `docs/platform/_gaps-found.md` consolidates every `NEW-*` gap from the folder READMEs (it links them; the READMEs stay as written)
  - a final read-through report as a PR description, not a file
- **Files owned:** `.github/workflows/ci.yml`, `docs/platform/_gaps-found.md`.
- **Checks:**
  - full CI green with strict coverage
  - `npm run docs:stale` lists nothing
  - library counts reported per persona

---

## 7. What needs the owner, and what can proceed without

### 7.1 Needs the owner

| # | Item | Why | Blocks |
|---|---|---|---|
| O1 | **Demo organisation and six capture logins** (staff_admin, staff_employee, plan_manager, support_coordinator, provider, worker), each with MFA off, plus the demo firms (active PM and SC firms with owner/admin memberships, a provider space, and a worker with a web login and the `client-management` module). Approval of the base URL: production by default, a staging URL preferred. | Screen capture for written answers and Option D. Credentials go in `.env`, never in the repo. | Running the capture (not WP16's code) |
| D1 | **What admins should be told about adding office staff today** (GAP-001). Options: "Contact ProtectorCare support", "Use Admin → Users & Roles once they have a login" (but no way to get one), or build invites first. | The rewritten `invite-team-member` guide and the users page. | WP2 wording, WP4 page |
| D2 | **Confirm facts the maps could not settle:** the 18% retention is fixed (GAP-070); whether approved PM/SC workspaces get a trial lock (GAP-072); whether payroll requires an approved weekly timesheet (GAP-053); deletion timing and retention (GAP-013). | The docs must not guess. | Only those passages; pages ship with them left out |
| D3 | **Applicant guides:** show guides (not AI) to firms that are not active yet, and give provider applicants a help panel. | Applicants need onboarding help most. Today they get only "Talk to a person", and provider applicants get nothing. | `generated/applicant.ts`, WP17 |
| D4 | **AI picker for non-staff personas.** It needs server changes: `help_status` and `help_guide` without a tenant; a per-user rate limit; billing for tenant-less firms. | Keyword search covers them in the meantime. | Nothing in this plan |
| D5 | **Guide list on the participant/family phone Help screen** (`/m/p/help`), or documentation only. | Portal logins have no assistant by design. | WP15 stays documentation-only |
| D6 | **Publication.** Docs internal (repository) only, or published as a help centre (for example `/help`), and whether the panel shows a "Read more" link. | Affects tone, links and whether `doc` anchors become user-visible. | Nothing now; a later rendering package |
| D7 | **Fix or document?** Which gaps get fixed before the docs ship (suggested first: GAP-001, 005, 016, 040, 042, 043, 061, 062). | Every fix shortens the "Not available" text. | Nothing; the docs cite gaps until fixed |
| D8 | **A domain reviewer** for statutory content: NDIS Commission notice windows, SIRS, Support at Home budgets and carryover, SCHADS, tax declaration wording. | The docs quote the code, but someone accountable should confirm the code matches the law. | Sign-off of the WP7 and WP8 pages |
| D9 | **Approve `_forbidden.json` and the gap wording.** | These are promises made in ProtectorCare's name. | WP0 merge (soft) |

### 7.2 Can proceed now, without the owner

- **WP0, WP1a and WP1b:** framework, schema, filtering, panel and all tests.
- **WP2:** guide fixes. The only open wording is the D1 sentence in `invite-team-member`; ship with "contact ProtectorCare support" and adjust if D1 differs.
- **WP3–WP14:** every documentation page and guide, written from the source and the maps. Passages that depend on D2 are left out, and gaps are cited.
- **WP15:** participant and family documentation.
- **WP16:** capture tooling fixes (code, tests and README only).
- **WPZ:** once the others have landed.

**Expected end state.**
- About 97 verified pages.
- About 237 in-app guides: 26 existing (11 fixed) plus about 211 generated. Every persona that has a help panel gets real step-by-step answers.
- The model still only ever picks guide ids.
- The test suite fails whenever the product and the documentation drift apart.
