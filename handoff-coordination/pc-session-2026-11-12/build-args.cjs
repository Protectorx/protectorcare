const fs = require("fs");
const SP = process.argv[2];
const lines = fs.readFileSync(`${SP}/DESIGN.md`, "utf8").split(/\r?\n/);
const at = (n) => lines[n - 1];
const WT = "C:\\Users\\pc1\\desktop\\files\\pc-wt";
const STAFF = ["setup", "people", "operations", "finance", "compliance"];
const docPath = (p) => "docs/platform/" + (STAFF.includes(p.split("/")[0]) ? "staff-admin/" + p : p);
const rows = [];
for (let i = 288; i <= 495; i++) {
  const l = at(i);
  const m = /^\| `([a-z/-]+\.md)`/.exec(l);
  if (m) rows.push({ line: i, page: m[1], row: l });
}
const PK = [
  { wp: "WP3", folders: ["shared", "staff-employee"], toc: [[296, 307], [370, 376]], guides: [[828, 841]],
    extra: "shared/ pages are for every back-office login (staff_admin and staff_employee); staff-employee/ pages are for employees and viewers. Generated keys: shared, staff-employee. The staff_employee starter ids wired into the panel (src/lib/help/capabilities.ts HELP_STARTERS) include request-time-off and confirm-knowledge-article: keep those exact ids if section 3.6 lists them." },
  { wp: "WP4", folders: ["staff-admin/setup"], toc: [[310, 325]], guides: [[719, 751]],
    extra: "users-and-roles.md must say plainly what adding an office colleague involves today (GAP-001). Owner decision D1 is open; use its default wording: tell admins to contact ProtectorCare support. The hand-written guide invite-team-member (src/lib/help/guides.ts, fixed in phase 1) already covers that: link to it by id, never generate a guide with the same id. The staff_admin starter ids wired into the panel (HELP_STARTERS) include find-page-not-in-sidebar, change-user-role and subscription-change-plan: keep those exact ids where section 3.6 lists them. SSO and security pages state the limits honestly (GAP-004, GAP-005)." },
  { wp: "WP5", folders: ["staff-admin/people"], toc: [[326, 336]], guides: [[752, 771]],
    extra: "Payroll steps must be verified against src/pages/Payroll.tsx and the tab components it renders: the persona map gives labels for tabs you must trace yourself. Owner decision D2 is open on whether payroll requires an approved weekly timesheet (GAP-053): leave that claim out rather than guess." },
  { wp: "WP6", folders: ["staff-admin/operations"], toc: [[337, 350]], guides: [[772, 795]],
    extra: "Pages link to the hand-written guides fixed in phase 1 (create-client, create-shift, cancel-shift, remove-client, add-prices, add-employee, approve-timesheets, approve-leave, log-helpdesk-request and the rest in src/lib/help/guides.ts) by id under Related. Never generate a guide whose id already exists in src/lib/help/guides.ts." },
  { wp: "WP7", folders: ["staff-admin/finance"], toc: [[351, 361]], guides: [[796, 816]],
    extra: "Every money rule must cite a migration snippet under Rules behind it (Source: supabase/migrations/<file>.sql and a snippet present in it). Read docs/business-rules.md (BR-1: subcontractors operate only under PRTCAS) and docs/agedcare-sah-claiming.md. Owner decision D2 is open: leave out the 18% retention as a fixed fact (GAP-070) and deletion timing (GAP-013) rather than guess. Never describe PRODA lodgement or lodging to Services Australia as working (see _forbidden.json)." },
  { wp: "WP8", folders: ["staff-admin/compliance"], toc: [[362, 369]], guides: [[817, 827]],
    extra: "Statutory windows (NDIS Commission notice: 24 hours plus a 5-business-day report; SIRS; 60 business days) must be quoted from the code that enforces them, never from memory, and are flagged for owner decision D8 (domain reviewer): the integrator adds a 'Flagged for domain review (D8)' list to the folder README naming each statutory passage and its source line." },
  { wp: "WP9", folders: ["worker"], toc: [[377, 395]], guides: [[842, 897]],
    extra: "Two guide kinds: web-portal guides (personas: [worker], roles: [], surface desktop, routes /worker?tab=...) and phone-app guides (surface: mobile, roles: [employee], NO modules, no personas); /m/help lists mobile guides with guidesFor({roles:['employee'], enabledModules: [], surface:'mobile'}). Never reuse an id already in src/lib/help/guides.ts (it has 6 mobile guides and 6 account guides marked personas: ['worker']). Keep the worker starter ids wired into the panel (worker-check-in-web, worker-submit-timesheet, worker-request-leave-web, worker-payslip-download). EXTRA OUTPUTS for this package (integrator stage only): fix the drifted labels in src/components/worker/help-content.ts (GAP-051) and add src/test/worker-help-content.test.ts asserting each article's quoted labels exist in src/pages/WorkerPortal.tsx or the tab components it renders." },
  { wp: "WP10", folders: ["applicant", "firms"], toc: [[396, 410]], guides: [[898, 907], [972, 984]],
    extra: "Owner decision D3 (applicant guides) is open and defaults to NO: applicant/ pages are documentation only, with NO help-guide blocks (the docs test forbids them there unless D3 = yes). firms/ guides have personas [plan_manager, support_coordinator]; their /entity?s= section ids and entityCap must match src/lib/entity-sections.ts (a section whose `when` needs owner gets entityCap: owner; pmAdmin sections get entityCap: pmAdmin)." },
  { wp: "WP11", folders: ["plan-manager"], toc: [[411, 421]], guides: [[908, 926]],
    extra: "Every guide's entitySection and entityCap must match the section's `when` in src/lib/entity-sections.ts (pmAdmin sections need entityCap: pmAdmin; claims and statements are open to plain members). Keep the plan_manager starter ids wired into the panel (pm-enter-invoice, pm-approve-invoice, pm-export-bulk-claim, pm-pay-providers) where section 3.6 lists them. Never describe NDIA submission as automatic: the Submission queue is export, upload in myplace, re-download." },
  { wp: "WP12", folders: ["support-coordinator"], toc: [[422, 432]], guides: [[927, 951]],
    extra: "Every guide's entitySection must be a support-coordination section in src/lib/entity-sections.ts. Keep the support_coordinator starter ids (sc-accept-request, sc-case-note-billable, sc-release-shift, sc-recommend-providers) where section 3.6 lists them." },
  { wp: "WP13", folders: ["provider"], toc: [[433, 444]], guides: [[952, 971]],
    extra: "Provider guides: personas [provider], entityCap: owner unless section 3.6 says otherwise (owner = owner/admin of the PRTCAS space: get_my_space / _my_space_entity). State the differences between a PRTCAS space (no own tenant) and a legacy workspace (own tenant) per task. BR-1 (docs/business-rules.md): subcontractors operate only under PRTCAS. Keep the provider starter ids (provider-book-visit, provider-submit-invoice, provider-add-worker, provider-upload-renewal) where section 3.6 lists them." },
  { wp: "WP14", folders: ["prtcas-operator"], toc: [[445, 458]], guides: [[985, 1013]],
    extra: "Every guide is prtcasOnly: true with roles a subset of [platform_admin, company_admin], or roles == [platform_admin] for routes gated to platform_admin only (src/test/help-guides.test.ts checks routes wrapped in PrtcasOnly in src/App.tsx). Put the 'who can do what' table (platform_admin vs a company_admin of the PRTCAS tenant) in access-views-and-staff.md. A PRTCAS operator is usePrtcasOperator(): platform_admin, or company_admin of the tenant with is_platform." },
  { wp: "WP15", folders: ["participant-family"], toc: [[459, 495]], guides: [[1014, 1019]],
    extra: "Participant and family portal logins have no help assistant: these pages are documentation only, with NO help-guide blocks (owner decision D5 defaults to no; the docs test forbids them in this folder). No generated guide file for this package." },
];
const folderOf = (dp) => {
  const s = dp.replace("docs/platform/", "").split("/");
  return s[0] === "staff-admin" ? s.slice(0, 2).join("/") : s[0];
};
const out = PK.map((p) => {
  const n = p.wp.slice(2);
  const pages = rows.map((r) => ({ path: docPath(r.page), designLine: r.line, row: r.row })).filter((r) => p.folders.includes(folderOf(r.path)));
  return { ...p, worktree: `${WT}\\wp${n}`, branch: `docs/p2-wp${n}`, pages };
});
const total = out.reduce((s, p) => s + p.pages.length, 0);
fs.writeFileSync(`${SP}/docs-p2-args.json`, JSON.stringify(out));
console.log("packages", out.length, "pages", total, out.map((p) => `${p.wp}:${p.pages.length}`).join(" "));
console.log("sample:", out[6].pages[0].path, "|", out[6].pages[0].row.slice(0, 110));
