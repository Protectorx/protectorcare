// The screens the help assistant can show and answer from (help assistant upgrade, PR A).
//
// Each entry is one screen (or one state of a screen, such as an open dialog) captured by capture.mjs
// for one PERSONA — the kind of person who works on it. Answers only ever use screens of the asker's
// persona, so a worker is never shown an admin page. Add screens here, re-run the capture, commit the
// images and src/lib/help/screens.json together. src/test/help-screens.test.ts keeps them in step.
//
// Fields:
//   id       unique, lowercase-kebab (it names the image file)
//   persona  a key of PERSONAS
//   route    the URL to open (staff and worker routes must exist in src/App.tsx; /entity uses ?section=)
//   title    what the screen is called in an answer ("Based on: <title>")
//   open     optional clicks, by accessible role and name, to reach a state (a tab, a dialog). Openers
//            only — never a button that saves, sends or deletes (capture.mjs also blocks every write).

/** Who signs in for each persona. `env` is the prefix of the two login variables (EMAIL / PASSWORD). */
export const PERSONAS = {
  staff_admin: { env: "HELP_CAPTURE_ADMIN", label: "Organisation admin or manager" },
  staff_employee: { env: "HELP_CAPTURE_EMPLOYEE", label: "Organisation employee" },
  plan_manager: { env: "HELP_CAPTURE_PM", label: "Plan manager" },
  support_coordinator: { env: "HELP_CAPTURE_SC", label: "Support coordinator" },
  provider: { env: "HELP_CAPTURE_PROVIDER", label: "Provider or subcontractor" },
  worker: { env: "HELP_CAPTURE_WORKER", label: "Worker" },
};

const admin = (id, route, title, open) => ({ id, persona: "staff_admin", route, title, ...(open ? { open } : {}) });
const cm = (tab) => `/client-management?tab=${tab}`;
const tab = (name) => [{ role: "tab", name }];
const button = (name) => [{ role: "button", name }];

export const SCREENS = [
  // ── Organisation admin / manager ────────────────────────────────────────────────────────────────
  admin("dashboard", "/dashboard", "Dashboard"),
  admin("clients", cm("clients"), "Clients"),
  admin("clients-new", cm("clients"), "New client form", button("New Client")),
  admin("schedule", cm("schedule"), "Schedule"),
  admin("schedule-add-shift", cm("schedule"), "Add shift form", button("Add Shift")),
  admin("attendance", cm("attendance"), "Attendance"),
  admin("incidents", cm("incidents"), "Incidents"),
  admin("care-notes", cm("notes"), "Notes"),
  admin("service-agreements", cm("agreements"), "Service agreements"),
  admin("price-guide", cm("pricing"), "Price guide"),
  admin("client-documents", cm("documents"), "Client documents"),
  admin("client-compliance", cm("compliance"), "Client compliance"),
  admin("client-contacts", cm("contacts"), "Client contacts"),
  admin("consent", cm("consent"), "Consent"),
  admin("employees", "/hr", "Employees"),
  admin("employees-add", "/hr", "Add employee form", button("Add Employee")),
  admin("leave-requests", "/hr", "Leave requests", tab("Leave Requests")),
  admin("timesheet-approvals", "/admin/timesheet-approvals", "Timesheet approvals"),
  admin("timesheets", "/timesheets", "Timesheets"),
  admin("payroll", "/payroll", "Payroll"),
  admin("finance", "/finance", "Finance"),
  admin("expenses", "/expenses", "Expenses"),
  admin("billing-ops", "/admin/billing-ops", "Billing operations"),
  admin("claim-submissions", "/admin/submissions", "Claim submissions"),
  admin("rostering", "/planning", "Rostering"),
  admin("roster-builder", "/ops/roster", "Roster builder"),
  admin("ops-inbox", "/ops-inbox", "Ops inbox"),
  admin("approvals", "/approvals", "Approvals"),
  admin("helpdesk", "/helpdesk", "Helpdesk"),
  admin("support-requests", "/support-requests", "Support requests"),
  admin("documents", "/documents", "Documents"),
  admin("reporting", "/reporting", "Reports"),
  admin("esign", "/esign", "E-signatures"),
  admin("crm", "/crm", "CRM"),
  admin("contacts", "/contacts", "Contacts"),
  admin("apps", "/apps", "Apps and modules"),
  admin("settings-profile", "/settings?tab=profile", "Settings — Profile"),
  admin("settings-security", "/settings?tab=security", "Settings — Security"),
  admin("settings-company", "/settings?tab=company", "Settings — Company"),
  admin("settings-team", "/settings?tab=team", "Settings — Team"),
  admin("settings-billing", "/settings?tab=billing", "Settings — Subscription & billing"),
  admin("settings-notifications", "/settings?tab=notifications", "Settings — Notifications"),

  // ── Organisation employee ───────────────────────────────────────────────────────────────────────
  { id: "employee-time-off", persona: "staff_employee", route: "/time-off", title: "Time off" },
  { id: "employee-attendance", persona: "staff_employee", route: "/attendances", title: "Attendance" },
  { id: "employee-settings", persona: "staff_employee", route: "/settings?tab=profile", title: "Your settings" },

  // ── Plan manager (/entity) ──────────────────────────────────────────────────────────────────────
  ...["pmonboard", "invoices", "claims", "validation", "submissions", "rejections", "remittance", "risk", "statements", "organisation", "team"]
    .map((s) => ({ id: `pm-${s}`, persona: "plan_manager", route: `/entity?section=${s}`, section: s })),

  // ── Support coordinator (/entity) ───────────────────────────────────────────────────────────────
  ...["overview", "rfs", "participants", "job-board", "budgets", "goals", "notes", "reports", "providers", "agreements", "onboarding", "approvals", "billing"]
    .map((s) => ({ id: `sc-${s}`, persona: "support_coordinator", route: `/entity?section=${s}`, section: s })),

  // ── Provider / subcontractor (/provider-portal) ─────────────────────────────────────────────────
  ...[["", "Provider portal"], ["clients", "Clients"], ["shifts", "Shifts"], ["invoices", "Invoices"], ["remittance", "Remittance"],
      ["care-notes", "Care notes"], ["compliance", "Compliance"], ["workers", "Workers"], ["jobs", "Jobs"], ["messages", "Messages"],
      ["accounting", "Accounting"]]
    .map(([p, title]) => ({ id: `provider-${p || "home"}`, persona: "provider", route: `/provider-portal${p ? `/${p}` : ""}`, title })),

  // ── Worker (desktop portal at /worker; /worker-portal redirects there). One screen per tab (?tab=). ──
  ...[["today", "Today"], ["upcoming", "Upcoming shifts"], ["offers", "Shift offers"], ["compliance", "Compliance"],
      ["attendance", "Attendance"], ["profile", "Profile"], ["timesheets", "Timesheet"], ["unavailability", "Availability"],
      ["leave", "Leave"], ["expenses", "Expenses"], ["payslips", "Payslips"], ["documents", "Documents"], ["skills", "My Skills"],
      ["referrals", "Referrals"], ["messages", "Messages"], ["tickets", "Support"], ["help", "Help"]]
    .map(([tab, title]) => ({ id: `worker-${tab}`, persona: "worker", route: `/worker?tab=${tab}`, title: `Worker portal: ${title}` })),
];
