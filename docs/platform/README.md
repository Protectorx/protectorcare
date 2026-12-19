# ProtectorCare platform documentation

How to use ProtectorCare, task by task, for every kind of person who signs in. Each task says what it is
for, who can do it, what must be true first, where to find it (per role where the way in differs), the
steps with the exact labels on screen, what you see afterwards, what each error means, and the rules
behind it.

The same pages are the source of the in-app help guides. A task that carries a `help-guide` block is
turned into a guide by `npm run docs:guides`, so a guide always says what its page says.

Every label, message, route and rule on a page is pinned to the code: `src/test/platform-docs.test.ts`
fails the build when the text a page relies on disappears from the source file it names.

This set is internal (it lives in the repository). Whether it is also published as a help centre is
owner decision D6.

## Folders

| Folder | Who it is for | Help persona | Generated guides |
|---|---|---|---|
| `shared/` | Every signed-in staff login: navigation, sign-in and MFA, messages, help | staff_admin, staff_employee | `shared` |
| `staff-admin/setup/` | Company admins and managers: sign-up, billing, modules, settings, users, security, integrations, data | staff_admin | `staff-admin-setup` |
| `staff-admin/people/` | Employees, qualifications, onboarding, timesheets, leave, payroll, portals | staff_admin | `staff-admin-people` |
| `staff-admin/operations/` | Clients, care plans, schedule, shift completion, documents, helpdesk | staff_admin | `staff-admin-operations` |
| `staff-admin/finance/` | Invoicing, payments, claims, funding, subcontractor money, reports | staff_admin | `staff-admin-finance` |
| `staff-admin/compliance/` | Incidents, external auditors, audit reports, dashboards | staff_admin | `staff-admin-compliance` |
| `staff-employee/` | Employees and viewers using back-office pages | staff_employee | `staff-employee` |
| `worker/` | Support workers: the phone app (`/m`) and the web Worker Portal (`/worker`) | worker | `worker` |
| `applicant/` | Firms that have applied but are not approved yet | none yet (owner decision D3) | `applicant` (only if D3 = yes) |
| `firms/` | Approved plan-management and support-coordination firms: workspace, organisation, team | plan_manager, support_coordinator | `firms` |
| `plan-manager/` | Plan-management firms | plan_manager | `plan-manager` |
| `support-coordinator/` | Support-coordination firms | support_coordinator | `support-coordinator` |
| `provider/` | Care-provider subcontractors (`/provider-portal`) | provider | `provider` |
| `prtcas-operator/` | PRTCAS staff running the platform | staff_admin, PRTCAS-only guides | `prtcas-operator` |
| `participant-family/` | Participants and families (`/client`, `/family`, `/m/p`, `/m/f`) | none: portal logins have no help assistant | none (owner decision D5) |

Each folder has a `README.md` that links every page in it and ends with a "New gaps found" section.

## Files at this level

- [_template.md](_template.md): start every page from this.
- [_example.md](_example.md): a worked example, checked like any page. Copy its shape.
- [_glossary.md](_glossary.md): PRTCAS, BR-1, SCHADS, SaH, PACE, PRODA, Tier 2 and other terms.
- [_gaps.md](_gaps.md): the gap register. Pages cite gaps by id, and never describe a gap as if it worked.
- [_forbidden.json](_forbidden.json): promises a page must never make outside a "Not available" callout.
- [_coverage.json](_coverage.json): every workflow id from the persona maps, and the page planned to cover it.

## Writing a page

1. Copy `_template.md` into your folder and name the file after the area, for example
   `staff-admin/people/payroll.md`.
2. Fill in the front matter:

   | Field | What it holds |
   |---|---|
   | `title` | The page title. The `#` heading must be the same text. |
   | `personas` | Who the page is for: `staff_admin`, `staff_employee`, `worker`, `plan_manager`, `support_coordinator`, `provider`, `applicant`, `prtcas_operator`, `participant`, `family`. |
   | `roles` | Web roles (`platform_admin`, `company_admin`, `manager`, `employee`, `viewer`) when the page is for staff; `[]` for portal pages. Every route on the page must admit every role listed. |
   | `modules` | Module ids (`src/lib/modules.ts`) the page's routes need. |
   | `routes` | Every route the page sends people to. Each must be a `<Route path>` in `src/App.tsx`. |
   | `sources` | The files the page's labels, messages and rules come from. Add every file a label is actually in. |
   | `covers` | Workflow ids from `_coverage.json` this page covers. Each id belongs to exactly one page. |
   | `gaps` | Every gap id the page cites. |
   | `status` | `current`, or `reference` for a screen whose steps nobody has traced yet (labels and purpose only, no Steps, no guide). |
   | `last_verified` | The short sha of the commit you checked the page against. |

3. Write one `##` heading per task, phrased as an instruction ("Approve a worker's onboarding"). Under it,
   these `###` sections in this order: What it's for, Who can do this, Before you start, Where, Steps,
   What you see after, If something goes wrong, Rules behind it, Not available (optional), Related, Help
   guide (optional). An explainer task (`kind: explainer`) needs only What it's for, Who can do this and
   Related, and has no Steps. Only bullets in Before you start become the guide's "Before you start"
   lines; when nothing is needed, write a plain sentence instead of a bullet.
4. Link the page from your folder's `README.md`.
5. Run `npx vitest run src/test/platform-docs.test.ts` and fix what it reports.

### Writing rules

- **Bold means an exact UI label and nothing else.** Every bold span in Before you start, Where, Steps,
  What you see after, If something goes wrong and Not available must be in one of the page's `sources`.
  For emphasis, use *italics*. The match tolerates `&amp;` for `&`, `&apos;`/curly/escaped apostrophes,
  JSX `{" "}` and `{"'"}` pieces, text split over lines, and a trailing `*` on required fields. It is
  case-sensitive, and a label must not run into another word ("Save" is not "Saved").
- **Quoted messages are verbatim.** Quoted text in What you see after and Not available, and the "You see"
  column of the error table, must be in one source file. Write dynamic parts as `{name}`: each fragment
  around a placeholder that is 3 or more characters long must be in the same file. A raw code the person
  sees (for example `manual_entry_window`) goes in the "You see" column as code.
- **Routes are code spans.** `` `/path` `` in the Where section and a step's trailing `` `→ /route` `` are
  checked against `src/App.tsx`; `:param` segments match.
- **Rules carry evidence.** Each Rules behind it bullet ends with
  ``— *Source:* `path` · `"snippet"` `` and the snippet must be in that file. More than one pair is
  allowed, separated by `;`.
- **Where differs by role.** Company admins and managers have different sidebars. Where a role has no
  sidebar entry, say how they actually get there (Ctrl/Cmd+K → **Navigation**, a notification link, or the
  guide's Take me there link). Never write "In the left sidebar, open X" for a role that has no such entry.
- **Plain Australian English, second person, present tense.** One action per step. No marketing words.
- **No tenant data and no invented examples.** Use only example values the UI itself shows.
- When a persona map says "likely" or "not verified", settle it in the source or a test first, or leave it
  out.

### Gaps and "Not available"

A gap is something missing, unwired or misleading (see `_gaps.md`). Say so in the task's `### Not available`
section, or, anywhere else on the page, in a blockquote that starts with `Not available:` (with a blank
line before and after it). Either way it cites the gap id, for example `(GAP-005)`, and the id is listed in
the front matter `gaps`. Gap citations are removed from the in-app guide text.

The patterns in `_forbidden.json` (for example "They get an email", "Enforce SSO … block", "lodged to
Services Australia") may appear only inside such a callout. If you find a gap that is not in the register,
add it to your folder README's "New gaps found" section as `NEW-<folder-key>-<n>` (for example
`NEW-staff-admin-setup-1`) and cite that id. `_gaps.md` and `_forbidden.json` change only with the owner
(decision D9).

## Turning a task into an in-app guide

Add a `### Help guide` section with a `help-guide` block (see `_template.md`). The block holds only metadata;
the guide's words come from the task itself:

| Guide field | Comes from |
|---|---|
| `id`, `version`, `keywords`, `roles`, `personas`, `entitySection`, `entityCap`, `prtcasOnly`, `modules`, `surface`, `route`, `lead`, `kind` | the block |
| `title` | the task's `##` heading (at most 120 characters) |
| `summary` | the first sentence of What it's for (11 to 160 characters) |
| `when` | the first 3 bullets of Before you start (or `when:` in the block) |
| `steps` | the Steps list, bold markers removed; a trailing `` `→ /route` `` becomes the step's Take me there link (or `steps:` in the block; the same label rules apply). An explainer's steps are the paragraphs of What it's for. |
| `notes` | the first 3 bullets of What you see after, then the Not available text |
| `errors` | the error table: `{ message, meaning, fix }` per row |
| `checks` | every bold label and quoted message above, pinned to the raw text of the first source file it is in, plus any `checks:` (`- file: …` / `text: …`) in the block |
| `doc` | `docs/platform/<page>#<task anchor>` |

Then run `npm run docs:guides -- <folder>` (for example `npm run docs:guides -- staff-admin/setup`, or the key
`staff-admin-setup`) and commit both files it writes in `src/lib/help/generated/`: `<key>.ts` and
`<key>.lock.json`. The test fails until they match the documentation. `npm run docs:guides -- --check`
writes nothing and says whether anything is out of date.

- **Versions.** When a guide's reader-facing text changes (title, summary, when, steps, notes, errors or
  lead), raise its `version` above the one in the lock file, or the generator refuses to write. Versions
  never go down.
- **REVISION.** Each generated file has a `REVISION` that the generator raises whenever that folder's set of
  guide ids changes. The library version is the base in `guides.ts` plus every `REVISION`, so it only goes
  up and no one edits a shared constant. A folder whose guides are all removed keeps its file, with an
  empty list.
- `applicant/` pages have no `help-guide` blocks until the owner decides D3, and `participant-family/` pages
  none unless the owner decides D5 = yes.

## Keeping pages true

`npm run docs:stale` lists the pages whose `sources` have changed since the commit in their
`last_verified`. The `Docs staleness` workflow runs it every Monday (or by hand from the Actions tab) and
writes the list to the job summary. It never fails the build. Re-check each listed page against its sources, fix what changed, then
set `last_verified` to the commit you checked.

## While the documentation is being written

- **Coverage is a report for now.** The test warns about workflow ids no page covers (or that two pages
  cover). It fails on them only once CI sets `DOCS_COVERAGE_STRICT=1`, after every folder has landed.
- **Links must resolve.** A link to a page in another folder fails the test until that page exists, so
  link only to pages that are already in the repository.
