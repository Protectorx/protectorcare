// GENERATED FILE — do not edit. Built from docs/platform/prtcas-operator/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- prtcas-operator
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "op-switch-view",
    "version": 1,
    "title": "Switch between the PRTCAS and tenant-admin views",
    "summary": "Choose whether the sidebar shows the PRTCAS platform links or only the tenant-admin links of your own organisation.",
    "keywords": [
      "switch view",
      "prtcas view",
      "tenant admin view",
      "signed in as",
      "platform admin view",
      "workspace view",
      "prtcas links"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/prtcas-approvals",
    "when": [
      "You are a PRTCAS operator. Managers of the PRTCAS organisation, and company admins of any other organisation, don't get Signed in as.",
      "The sidebar is expanded. While it is collapsed to icons, Signed in as is hidden."
    ],
    "steps": [
      {
        "text": "If the sidebar shows only icons, click Toggle sidebar at the left of the header, or press Ctrl+B (Cmd+B on a Mac)."
      },
      {
        "text": "To work on the platform, click PRTCAS platform admin under Signed in as at the top of the sidebar.",
        "route": "/prtcas-approvals"
      },
      {
        "text": "To work as your own organisation's admin, click Tenant admin (followed by your organisation's name) under Signed in as.",
        "route": "/apps"
      }
    ],
    "notes": [
      "In the PRTCAS view, the sidebar header reads PRTCAS Platform Admin, the line under your name at the bottom reads \"PRTCAS · platform operations\", and the PRTCAS-only links appear, such as PRTCAS Approvals, Support inbox, Sales enquiries and Tenant billing.",
      "In the tenant-admin view, the header reads Tenant Admin, the line under your name reads \"{organisation} · tenant admin\", and the PRTCAS-only links and Monitoring are hidden.",
      "The view changes only the sidebar. PRTCAS-only pages still open in either view from a notification, a bookmark or the help assistant."
    ],
    "doc": "docs/platform/prtcas-operator/access-views-and-staff.md#switch-between-the-prtcas-and-tenant-admin-views",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Signed in as"
      },
      {
        "file": "src/components/AppLayout.tsx",
        "text": "Toggle sidebar"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS platform admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Tenant admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS Platform Admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS Approvals"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Support inbox"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Sales enquiries"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Tenant billing"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS · platform operations"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Tenant Admin"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Monitoring"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "· tenant admin"
      }
    ]
  },
  {
    "id": "op-dual-factor",
    "version": 1,
    "title": "Turn the dual-factor override on or off",
    "summary": "Choose whether sensitive actions across the platform need a second Tier 2 approver.",
    "keywords": [
      "dual factor",
      "dual-factor",
      "tier 2",
      "second approver",
      "two person",
      "override",
      "access and roles"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/access",
    "when": [
      "To turn the override off, sign in with your MFA code first. If your session isn't verified, the link Disabling needs MFA — turn it on in Settings → Security shows under the button.",
      "The setting applies to every organisation on the platform at once, not just one."
    ],
    "steps": [
      {
        "text": "Open Access & roles in the sidebar.",
        "route": "/admin/access"
      },
      {
        "text": "On the Tier 2 — Manager card, check the tag: Dual-factor ON or Dual-factor OFF."
      },
      {
        "text": "Click Disable dual-factor (not advised) to turn it off, or Enable dual-factor to turn it on."
      }
    ],
    "notes": [
      "\"Dual-factor enabled\" or \"Dual-factor disabled — logged to audit\" — the tag on the card changes. The change is written to your own organisation's audit log.",
      "While the override is on, a request to export audit records waits until a different PRTCAS operator approves it. Releasing a restricted payee, paying a subcontractor remittance and approving a bank or super change also need a second Tier 2 person in that organisation.",
      "While it is off, an audit export request is approved the moment you make it, and one person can do each of the other actions alone. All of them still need a session verified with MFA.",
      "The role table on Access & roles is fixed text written into the page, not read from the access rules, so treat it as a summary only. For example, it says a Tier 1 auditor sees all clients, but an auditor login sees only the one organisation it was issued for."
    ],
    "errors": [
      {
        "message": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again.",
        "meaning": "You tried to turn the override off without a session verified with MFA.",
        "fix": "Turn MFA on in Settings → Security if you haven't, or sign out and sign in again with your code, then try again."
      },
      {
        "message": "Only PRTCAS operators can do that.",
        "meaning": "Your login is no longer a PRTCAS operator, so the server refused the change.",
        "fix": "Ask a platform_admin to check your role."
      },
      {
        "message": "This is a loading error, not an empty list.",
        "meaning": "The page couldn't read the current setting. The box above it says why.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/audit-access-and-exports.md#turn-the-dual-factor-override-on-or-off",
    "checks": [
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Disabling needs MFA — turn it on in Settings → Security"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Access & roles"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Tier 2 — Manager"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Dual-factor ON"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Dual-factor OFF"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Disable dual-factor (not advised)"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Enable dual-factor"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Dual-factor enabled"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Dual-factor disabled — logged to audit"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Only PRTCAS operators can do that."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "This is a loading error, not an empty list."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "op-export-audit-log",
    "version": 1,
    "title": "Verify a tenant's audit chain and export its log",
    "summary": "Check that an organisation's audit trail is unbroken, then export it as a CSV file.",
    "keywords": [
      "audit log",
      "export",
      "hash chain",
      "verify",
      "verify chain",
      "chain break",
      "audit trail"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/audit-log",
    "when": [
      "Your session is verified with MFA. If it isn't, the page shows Verify with MFA near the top, and Request export is greyed out.",
      "While dual-factor is on, another PRTCAS operator has to approve your request before you can export.",
      "An approval covers one organisation and one period, for 24 hours. Decide the period before you request it."
    ],
    "steps": [
      {
        "text": "Open Audit log in the sidebar.",
        "route": "/admin/audit-log"
      },
      {
        "text": "In the organisation picker at the top right, choose the organisation. It starts on your own; the PRTCAS organisation is marked (PRTCAS)."
      },
      {
        "text": "Click Verify chain."
      },
      {
        "text": "Under Export the log, set the first and last day of the period in the two date boxes."
      },
      {
        "text": "Click Request export."
      },
      {
        "text": "Type a Reason of at least 3 characters."
      },
      {
        "text": "Click Request approval. With dual-factor off, the button reads Approve & continue."
      },
      {
        "text": "Wait while the tag reads Awaiting second approver. Another PRTCAS operator approves it on Audit Reports."
      },
      {
        "text": "When the button changes to Export (CSV), click it within 24 hours."
      }
    ],
    "notes": [
      "\"Export requested — a second PRTCAS operator has been notified to approve it.\" — the other PRTCAS operators get an \"Audit export awaiting second approval\" notification. With dual-factor off you see \"Export approved (dual-factor is off) — you can export now.\" instead.",
      "Once approved, the line under the button reads \"Approved by {name} · until {time}\".",
      "\"Exported — recorded in the tenant's audit log.\" — the file audit-log_<organisation>_<from>_<to>.csv downloads. It starts with \"CONFIDENTIAL — PRTCAS AUDIT EXPORT\", who exported it, the approval reference, the approver and the reason, then every entry with its hash and the previous hash so the chain can be checked again offline.",
      "Audit exports are CSV files only; there is no PDF."
    ],
    "errors": [
      {
        "message": "Chain break detected at entry {n} — investigate before any export.",
        "meaning": "An entry's hash doesn't match the entry, or doesn't link to the one before it. An entry may have been changed or removed.",
        "fix": "Don't export. Raise it with the other PRTCAS operators and investigate that entry first."
      },
      {
        "message": "Choose a valid period.",
        "meaning": "A date box is empty, or the last day is before the first.",
        "fix": "Fix the dates. Request export appears once the period is valid."
      },
      {
        "message": "No audit entries in that period.",
        "meaning": "Nothing was logged for that organisation in the period.",
        "fix": "Choose another period. A new period needs a new request."
      },
      {
        "message": "More than 50,000 entries in that period — choose a shorter period.",
        "meaning": "One export holds at most 50,000 entries.",
        "fix": "Request a shorter period, and export the rest in further requests."
      },
      {
        "message": "This export needs an approved request — ask a second PRTCAS operator to approve it.",
        "meaning": "There is no approval for this organisation and period, or it is more than 24 hours old.",
        "fix": "Click Request export again."
      },
      {
        "message": "Give a reason (at least 3 characters).",
        "meaning": "The reason is too short.",
        "fix": "Type a longer reason."
      },
      {
        "message": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again.",
        "meaning": "Your session isn't verified with MFA.",
        "fix": "Click Verify with MFA, or turn MFA on in Settings → Security first."
      },
      {
        "message": "Export approvals couldn't load — export unavailable.",
        "meaning": "The list of export requests couldn't be loaded, so the page can't tell whether you have an approval.",
        "fix": "Reload the page."
      }
    ],
    "doc": "docs/platform/prtcas-operator/audit-access-and-exports.md#verify-a-tenants-audit-chain-and-export-its-log",
    "checks": [
      {
        "file": "src/components/admin/Tier2StepUp.tsx",
        "text": "Verify with MFA"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Request export"
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "Audit log"
      },
      {
        "file": "src/components/admin/TenantPicker.tsx",
        "text": "(PRTCAS)"
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "Verify chain"
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "Export the log"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Reason"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Request approval"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Approve & continue"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Awaiting second approver"
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "Export (CSV)"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Export requested — a second PRTCAS operator has been notified to approve it."
      },
      {
        "file": "supabase/migrations/20260930040100_audit_export_approvals.sql",
        "text": "Audit export awaiting second approval"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Export approved (dual-factor is off) — you can export now."
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Approved by"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "· until"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Exported — recorded in the tenant's audit log."
      },
      {
        "file": "src/lib/audit-evidence.ts",
        "text": "CONFIDENTIAL — PRTCAS AUDIT EXPORT"
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "Chain break detected at entry"
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "— investigate before any export."
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "Choose a valid period."
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "No audit entries in that period."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "More than 50,000 entries in that period — choose a shorter period."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This export needs an approved request — ask a second PRTCAS operator to approve it."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Give a reason (at least 3 characters)."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again."
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Settings → Security"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Export approvals couldn't load — export unavailable."
      }
    ]
  },
  {
    "id": "op-approve-audit-export",
    "version": 1,
    "title": "Approve or decline an audit export request",
    "summary": "Decide on another operator's request to export audit records while the dual-factor override is on.",
    "keywords": [
      "audit export",
      "approve export",
      "decline export",
      "second approver",
      "export approval",
      "export request"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/audit-reports",
    "when": [
      "Your session is verified with MFA. If it isn't, Approve and Decline are greyed out and Verify MFA to decide shows under them.",
      "The request was made in the last 7 days. An older request lapses and can't be decided."
    ],
    "steps": [
      {
        "text": "Open Audit Reports in the sidebar.",
        "route": "/admin/audit-reports"
      },
      {
        "text": "Scroll down to Audit export approvals."
      },
      {
        "text": "Find the row marked Awaiting approval and read its Export, Tenant, Requested and Reason columns."
      },
      {
        "text": "Click Approve, or click Decline."
      },
      {
        "text": "If you are declining, type why in the box. The requester sees it."
      },
      {
        "text": "Click Decline in the box to confirm."
      }
    ],
    "notes": [
      "\"Approved — the requester has 24 hours to export.\" — the requester gets an \"Audit export approved\" notification, and the row reads \"Approved by {name}\".",
      "\"Declined — the requester has been told why.\" — the requester gets an \"Audit export declined\" notification with your reason, and the row reads \"Declined by {name}\".",
      "Your decision is written to the audit log of the organisation the export is for."
    ],
    "errors": [
      {
        "message": "A second Tier 2 approver must approve this — not the person who requested or first approved it.",
        "meaning": "You made this request yourself.",
        "fix": "Ask another PRTCAS operator to decide it."
      },
      {
        "message": "This request has already been decided.",
        "meaning": "Another operator approved or declined it first.",
        "fix": "Nothing to do. The list refreshes within 30 seconds."
      },
      {
        "message": "This request lapsed after 7 days without a decision — raise a new one.",
        "meaning": "Nobody decided it within 7 days, so it is now Expired.",
        "fix": "The requester raises a new request."
      },
      {
        "message": "Give a reason (at least 3 characters).",
        "meaning": "The reason for declining is too short.",
        "fix": "Type a longer reason."
      },
      {
        "message": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again.",
        "meaning": "Your session isn't verified with MFA.",
        "fix": "Click Verify with MFA at the top of the page, then decide again."
      },
      {
        "message": "This is a loading error, not an empty list.",
        "meaning": "The list of requests couldn't be loaded.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/audit-access-and-exports.md#approve-or-decline-an-audit-export-request",
    "checks": [
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Approve"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Decline"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Verify MFA to decide"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Audit Reports"
      },
      {
        "file": "src/pages/admin/AuditEvidence.tsx",
        "text": "Audit export approvals"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Awaiting approval"
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "Export"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Tenant"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Requested"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Reason"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Approved — the requester has 24 hours to export."
      },
      {
        "file": "supabase/migrations/20260930040100_audit_export_approvals.sql",
        "text": "Audit export approved"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Approved by"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Declined — the requester has been told why."
      },
      {
        "file": "supabase/migrations/20260930040100_audit_export_approvals.sql",
        "text": "Audit export declined"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Declined by"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "A second Tier 2 approver must approve this — not the person who requested or first approved it."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This request has already been decided."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This request lapsed after 7 days without a decision — raise a new one."
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Expired"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Give a reason (at least 3 characters)."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again."
      },
      {
        "file": "src/components/admin/Tier2StepUp.tsx",
        "text": "Verify with MFA"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "This is a loading error, not an empty list."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "op-evidence-pack",
    "version": 1,
    "title": "Export a compliance evidence pack",
    "summary": "Export an organisation's compliance evidence pack, screening and qualification audit, or a sample of 50 shift records as CSV files.",
    "keywords": [
      "evidence pack",
      "screening audit",
      "shift sample",
      "audit reports",
      "compliance evidence",
      "qualification audit"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/audit-reports",
    "when": [
      "Your session is verified with MFA. If it isn't, the page shows Verify with MFA near the top.",
      "While dual-factor is on, another PRTCAS operator has to approve each export before you can run it.",
      "The dates start on the last full calendar quarter. An approval covers the period you set when you request it."
    ],
    "steps": [
      {
        "text": "Open Audit Reports in the sidebar.",
        "route": "/admin/audit-reports"
      },
      {
        "text": "In the organisation picker at the top, choose the organisation."
      },
      {
        "text": "Set the first and last day of the period in the two date boxes next to it."
      },
      {
        "text": "Read the cards: Compliance evidence pack, Screening & qualification audit and Shift-record sample (n=50)."
      },
      {
        "text": "On the card you need, click Request export."
      },
      {
        "text": "Type a Reason of at least 3 characters and click Request approval (or Approve & continue with dual-factor off)."
      },
      {
        "text": "Once it is approved, click the card's button within 24 hours: Export (CSV) for the evidence pack, Export for the screening audit, or Compile & export for the shift sample."
      }
    ],
    "notes": [
      "\"Exported — recorded in the tenant's audit log.\" — the CSV downloads: compliance-evidence_<organisation>_<from>_<to>.csv, screening-audit_<organisation>_<date>.csv or shift-sample_<organisation>_<from>_<to>.csv.",
      "Each file starts with \"CONFIDENTIAL — PRTCAS AUDIT EXPORT\", then who exported it, the organisation, when, the approval reference, the approver and the reason.",
      "The screening audit lists the qualifications of every active worker as they stand today, whatever dates you set. The shift sample picks up to 50 completed shifts in the period at random, so each run gives a different sample.",
      "\"CSV only — no PDF export is built.\" Every audit export is a CSV file."
    ],
    "errors": [
      {
        "message": "No completed shifts in that period.",
        "meaning": "The organisation has no completed shifts between those dates.",
        "fix": "Choose another period. A new period needs a new request."
      },
      {
        "message": "No active workers in this tenant.",
        "meaning": "The organisation has no active workers, so there is nothing to audit.",
        "fix": "Check you chose the right organisation."
      },
      {
        "message": "Check the period dates.",
        "meaning": "The last day is before the first, so the request was refused.",
        "fix": "Fix the dates, then click Request export again."
      },
      {
        "message": "This export needs an approved request — ask a second PRTCAS operator to approve it.",
        "meaning": "There is no approval for this organisation, export and period, or it is more than 24 hours old.",
        "fix": "Set the dates you requested, or click Request export again."
      },
      {
        "message": "Export approvals couldn't load — export unavailable.",
        "meaning": "The list of export requests couldn't be loaded.",
        "fix": "Reload the page."
      },
      {
        "message": "This is a loading error, not an empty list.",
        "meaning": "The figures for the cards couldn't be worked out. The box above it says why.",
        "fix": "Check the dates, then click Try again."
      },
      {
        "message": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again.",
        "meaning": "Your session isn't verified with MFA.",
        "fix": "Click Verify with MFA, or turn MFA on in Settings → Security first."
      }
    ],
    "doc": "docs/platform/prtcas-operator/audit-access-and-exports.md#export-a-compliance-evidence-pack",
    "checks": [
      {
        "file": "src/components/admin/Tier2StepUp.tsx",
        "text": "Verify with MFA"
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Audit Reports"
      },
      {
        "file": "src/pages/admin/AuditEvidence.tsx",
        "text": "Compliance evidence pack"
      },
      {
        "file": "src/pages/admin/AuditEvidence.tsx",
        "text": "Screening & qualification audit"
      },
      {
        "file": "src/pages/admin/AuditEvidence.tsx",
        "text": "Shift-record sample (n=50)"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Request export"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Reason"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Request approval"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Approve & continue"
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "Export (CSV)"
      },
      {
        "file": "src/pages/admin/AuditLog.tsx",
        "text": "Export"
      },
      {
        "file": "src/pages/admin/AuditEvidence.tsx",
        "text": "Compile & export"
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Exported — recorded in the tenant's audit log."
      },
      {
        "file": "src/lib/audit-evidence.ts",
        "text": "CONFIDENTIAL — PRTCAS AUDIT EXPORT"
      },
      {
        "file": "src/pages/admin/AuditEvidence.tsx",
        "text": "CSV only — no PDF export is built."
      },
      {
        "file": "src/pages/admin/AuditEvidence.tsx",
        "text": "No completed shifts in that period."
      },
      {
        "file": "src/pages/admin/AuditEvidence.tsx",
        "text": "No active workers in this tenant."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Check the period dates."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This export needs an approved request — ask a second PRTCAS operator to approve it."
      },
      {
        "file": "src/components/admin/AuditExportGate.tsx",
        "text": "Export approvals couldn't load — export unavailable."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "This is a loading error, not an empty list."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again."
      },
      {
        "file": "src/pages/admin/AccessRoles.tsx",
        "text": "Settings → Security"
      }
    ]
  },
  {
    "id": "op-knowledge-hub-publish",
    "version": 1,
    "title": "Publish a public Knowledge Hub article",
    "summary": "Paste your NDIS article text, let AI turn it into a search-ready Knowledge Hub page, check its SEO score, then publish it on the public website.",
    "keywords": [
      "knowledge hub",
      "seo",
      "article",
      "publish",
      "enrich",
      "enrich article",
      "public article",
      "draft",
      "sitemap",
      "ndis article"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/knowledge-admin",
    "when": [
      "Under Signed in as at the top of the sidebar, choose PRTCAS platform admin. The Knowledge Hub (SEO) link is hidden in the tenant-admin view. Expand the sidebar if you can't see Signed in as.",
      "Have the article text ready to paste. It needs at least 40 characters, and only the first 24,000 characters are used."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Communications, click Knowledge Hub (SEO).",
        "route": "/knowledge-admin"
      },
      {
        "text": "Click Enrich article."
      },
      {
        "text": "Leave Mode on Enrich base article."
      },
      {
        "text": "Choose the article's Category."
      },
      {
        "text": "Type the article's Title."
      },
      {
        "text": "Paste the article text into Base content."
      },
      {
        "text": "Leave Geography on National for an article that covers all of Australia."
      },
      {
        "text": "Leave Publish immediately (skip review) unticked, so the article is saved as a draft."
      },
      {
        "text": "Click Enrich and wait. The box closes when the draft is saved."
      },
      {
        "text": "On the new Draft row, check the web address under the title, the SEO score and the hints under the score."
      },
      {
        "text": "Click Publish on the row."
      },
      {
        "text": "Click Open on the row to read the article on the public website."
      }
    ],
    "notes": [
      "“Enriched \"{slug}\" as a draft — review, then publish” — the article is saved as a Draft, with the web address the AI chose shown under its title. It isn't on the public website yet.",
      "\"Updated\" — after Publish, the row's Status changes to Published. The article now shows in the public Knowledge Hub list, on its own public page and in the sitemap.",
      "The Published count and the Avg SEO score update. The box keeps what you typed until you reload the page, so replace the entries before you enrich the next article.",
      "You can't read a draft's text before you publish it. The page shows only the draft's web address, SEO score and hints, and Open shows \"Article not found\" until the article is published. If you need to read the text first, keep your own copy of what you pasted. When enrichment fails, the page shows the same message whatever the reason, so you can't tell a busy AI service from a refused login or a web address that is already taken."
    ],
    "errors": [
      {
        "message": "Title required",
        "meaning": "The title has fewer than 3 characters. Nothing was sent.",
        "fix": "Type the full title, then click Enrich again."
      },
      {
        "message": "Provide the base article content (min 40 chars)",
        "meaning": "Base content has fewer than 40 characters, not counting spaces at the start and end. Nothing was sent.",
        "fix": "Paste the whole article, then click Enrich again."
      },
      {
        "message": "Edge Function returned a non-2xx status code",
        "meaning": "The enrichment service refused or failed, and the page doesn't say why. In the code, the causes are: your workspace isn't the PRTCAS workspace; your login has no admin role, or holds both the platform admin and company admin roles; the AI service is busy, out of credits or failed; the AI's answer couldn't be used; or the save failed, for example because another organisation's article already uses that web address. Nothing was saved, and the box stays open with what you typed.",
        "fix": "Wait a minute and click Enrich again. If it keeps happening, report it to the people who run the platform."
      },
      {
        "message": "Failed to send a request to the Edge Function",
        "meaning": "The page couldn't reach the enrichment service. Nothing was saved.",
        "fix": "Check your connection, then click Enrich again."
      },
      {
        "message": "Article not found",
        "meaning": "You clicked Open on a draft. The public page shows published articles only.",
        "fix": "Check the draft on its row in the table, and click Open again after you publish it."
      },
      {
        "message": "Couldn't update the article.",
        "meaning": "Publish didn't save. When the database gives a reason, that reason shows instead of this message.",
        "fix": "Reload the page and click Publish again."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The list of articles, or the article views and referrals, didn't load. This is a loading error, not an empty list.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/knowledge-hub.md#publish-a-public-knowledge-hub-article",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Signed in as"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS platform admin"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Knowledge Hub (SEO)"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Communications"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Enrich article"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Mode"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Enrich base article"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Category"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Title"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Base content"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Geography"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "National"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Publish immediately (skip review)"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Enrich"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Draft"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "SEO score"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Publish"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Open"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Enriched \""
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "\" as a draft — review, then publish"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Status"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Published"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Updated"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Avg SEO score"
      },
      {
        "file": "src/pages/public/KnowledgeArticle.tsx",
        "text": "Article not found"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Title required"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Provide the base article content (min 40 chars)"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Edge Function returned a non-2xx status code"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Failed to send a request to the Edge Function"
      },
      {
        "file": "src/pages/KnowledgeHubAdmin.tsx",
        "text": "Couldn't update the article."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/pages/public/KnowledgeArticle.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "op-monitoring",
    "version": 1,
    "title": "Check platform health",
    "summary": "See at a glance whether scheduled jobs, email, webhooks, Stripe events and audit chains are working across every tenant.",
    "keywords": [
      "monitoring",
      "platform health",
      "failed jobs",
      "scheduled jobs",
      "cron",
      "queue",
      "dead-letter queue",
      "errors",
      "client errors",
      "stripe events",
      "audit chain"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [
      "monitoring"
    ],
    "surface": "desktop",
    "route": "/monitoring",
    "when": [
      "The Monitoring module is switched on for your organisation. If it isn't, the page offers Open Modules and Upgrade plan instead.",
      "To see Monitoring in the sidebar, choose PRTCAS platform admin under Signed in as. In the tenant-admin view the link is hidden, but the page still opens."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Platform, click Monitoring.",
        "route": "/monitoring"
      },
      {
        "text": "Read the tag beside the page title: the number of issues that need attention, or No problems measured."
      },
      {
        "text": "If a Needs attention box shows, read its lines. Each one names what is failing, for example a scheduled job or the email dead-letter queue."
      },
      {
        "text": "Check the cards, such as Email (24 h), Webhooks (24 h), Stripe events and Audit chains, for the counts behind each line."
      },
      {
        "text": "In the Scheduled jobs table, look for a job whose status is failed. Its last message is shown under the status."
      },
      {
        "text": "In Latest client error reports, read the newest errors reported from people's browsers, with the tenant and where each happened."
      },
      {
        "text": "If a chain-break line appears under the cards, click its Audit log link to verify that tenant's chain.",
        "route": "/admin/audit-log"
      },
      {
        "text": "To check the credentials for email, SMS, Stripe and accounting, click Integrations status at the bottom of the page.",
        "route": "/settings/integrations"
      }
    ],
    "notes": [
      "\"No problems measured\" — none of the measured numbers is wrong. The tag is worked out from the numbers on the page; it is never a fixed message.",
      "The cards, the tag and the jobs table refresh every minute; the error reports load when you open the page. The page only reads: nothing you do here changes jobs, queues or tenants.",
      "\"Email queue depth could not be measured\" — the email queue couldn't be read. It is listed as a problem, and the Email (24 h) card shows a dash for the queued count instead of zero."
    ],
    "errors": [
      {
        "message": "Couldn't load {list}",
        "meaning": "The platform numbers (platform monitoring) or the error reports (error reports) couldn't be read. The line under it gives the reason. This is a loading error: it doesn't mean nothing is wrong.",
        "fix": "Click Try again."
      },
      {
        "message": "Only PRTCAS operators can do that.",
        "meaning": "Shown under the loading error when the server doesn't count your login as a PRTCAS operator.",
        "fix": "Ask a platform admin to check your roles."
      },
      {
        "message": "{module} is not switched on",
        "meaning": "The Monitoring module is off for your organisation, so the page doesn't open.",
        "fix": "Click Open Modules to switch it on, or Upgrade plan if your plan doesn't include it."
      },
      {
        "message": "Couldn't check which modules are switched on",
        "meaning": "Your organisation's modules couldn't be read, so the app can't tell whether Monitoring is on.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/platform-health-and-email-domains.md#check-platform-health",
    "checks": [
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Open Modules"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Upgrade plan"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "Monitoring"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS platform admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Signed in as"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Platform"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "No problems measured"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "Needs attention"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "Email (24 h)"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "Webhooks (24 h)"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "Stripe events"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "Audit chains"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "Scheduled jobs"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "Latest client error reports"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Audit log"
      },
      {
        "file": "src/pages/Monitoring.tsx",
        "text": "Integrations status"
      },
      {
        "file": "src/lib/platform-monitoring.ts",
        "text": "Email queue depth could not be measured"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Only PRTCAS operators can do that."
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Couldn't check which modules are switched on"
      }
    ]
  },
  {
    "id": "op-email-domain-pause",
    "version": 1,
    "title": "Pause, resume or release a tenant's sending domain",
    "summary": "Pause a tenant's sending domain while you review its email, resume it afterwards, or release a domain so its new owner can add it.",
    "keywords": [
      "email domain",
      "sending domain",
      "pause",
      "resume",
      "bounce",
      "complaint",
      "held email",
      "auto-paused",
      "release domain",
      "new owner",
      "tenant email domains"
    ],
    "roles": [
      "platform_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/email-domains",
    "when": [
      "Your login holds the platform_admin role. If it doesn't, ask a platform admin whose own login is in the PRTCAS organisation to give it to you. If there is none, the platform's engineering team has to add the role in the database.",
      "Before you resume a domain, find out why it was paused (the reason shows when you open Review & resume) and check with the tenant what has changed.",
      "Before you release a domain, confirm who owns it now, and check that no organisation still has it, or a parent or subdomain of it, set up."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Platform, click Tenant email domains.",
        "route": "/admin/email-domains"
      },
      {
        "text": "Find the tenant's row. A paused domain shows paused, or auto-paused if the platform paused it. Bounce and Complaint show its 7-day rates, and Held counts the emails waiting."
      },
      {
        "text": "To pause a domain, click Pause on its row."
      },
      {
        "text": "Type why in Reason, then click Pause in the box."
      },
      {
        "text": "To resume a paused domain, click Review & resume on its row."
      },
      {
        "text": "Type what you checked in What was reviewed."
      },
      {
        "text": "If the box lists held emails, choose Send them now (re-queued) or Discard them (recorded as not sent)."
      },
      {
        "text": "Click Resume."
      },
      {
        "text": "To release a domain for a new owner, click Release a domain for a new owner at the top of the page."
      },
      {
        "text": "Type the domain in Domain, and how you confirmed the owner in How the new owner was confirmed."
      },
      {
        "text": "Click Release."
      }
    ],
    "notes": [
      "\"{domain} paused\" — the row is marked paused and moves to the top of the list. The tenant's campaign and CRM email is held, and invoices and other one-to-one email go from the platform address until you resume.",
      "\"{domain} resumed\" — followed by \", {n} released\" or \", {n} discarded\" when email was held. A verified domain sends from its own address again. Released emails are queued to send; discarded ones are recorded as not sent.",
      "\"{domain} released\" — the old records of that domain are marked released, and the new owner's company admin can now add it in their own settings. Nothing is deleted.",
      "The Tenant email domains link also shows in the sidebar for company admins of the PRTCAS organisation, but the page is for platform admins only and sends them to the dashboard. If you need it, ask a platform admin whose own login is in the PRTCAS organisation to give your login the platform_admin role; if there is none, the platform's engineering team has to add it in the database."
    ],
    "errors": [
      {
        "message": "That domain is already paused or no longer active.",
        "meaning": "It was paused, automatically or by another admin, or removed while your page was open.",
        "fix": "Reload the page to see its current state."
      },
      {
        "message": "That domain is not paused.",
        "meaning": "Someone resumed it while your page was open.",
        "fix": "Reload the page."
      },
      {
        "message": "that domain (or a parent / subdomain) is still set up by an organisation — remove it first",
        "meaning": "An organisation still has this domain, or a parent or subdomain of it, connected. Only removed domains can be released.",
        "fix": "Remove that organisation's domain first, then release it."
      },
      {
        "message": "There is no removed, previously verified record of that domain to release.",
        "meaning": "No organisation ever verified this domain, or it has already been released.",
        "fix": "Check the spelling. If nobody verified it before, the new owner can add it without a release."
      },
      {
        "message": "Enter a domain like example.com.au — no http://, @ or spaces.",
        "meaning": "The Domain box holds a web address or an email address instead of a domain.",
        "fix": "Type only the domain."
      },
      {
        "message": "Could not load tenant email domains",
        "meaning": "The list couldn't be read. The reason shows next to Try again.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/platform-health-and-email-domains.md#pause-resume-or-release-a-tenants-sending-domain",
    "checks": [
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Review &amp; resume"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Platform"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Tenant email domains"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "auto-paused"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Bounce"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Complaint"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Held"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Pause"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Reason"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "What was reviewed"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Send them now (re-queued)"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Discard them (recorded as not sent)"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Resume"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Release a domain for a new owner"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Domain"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "How the new owner was confirmed"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Release"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "paused"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "resumed"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "released"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "discarded"
      },
      {
        "file": "src/hooks/use-email-domain.ts",
        "text": "That domain is already paused or no longer active."
      },
      {
        "file": "src/hooks/use-email-domain.ts",
        "text": "That domain is not paused."
      },
      {
        "file": "supabase/migrations/20261001030000_tenant_email_domains.sql",
        "text": "that domain (or a parent / subdomain) is still set up by an organisation — remove it first"
      },
      {
        "file": "src/hooks/use-email-domain.ts",
        "text": "There is no removed, previously verified record of that domain to release."
      },
      {
        "file": "supabase/functions/_shared/email-domain.ts",
        "text": "Enter a domain like example.com.au — no http://, @ or spaces."
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Could not load tenant email domains"
      },
      {
        "file": "src/pages/admin/TenantEmailDomains.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "op-verify-registration",
    "version": 1,
    "title": "Verify or decline a provider's registration",
    "summary": "Confirm a provider's declared NDIS or aged-care registration so it can claim directly, or reject it so it stays under the PRTCAS umbrella.",
    "keywords": [
      "verify registration",
      "registered provider",
      "decline registration",
      "reject registration",
      "awaiting verification",
      "ndis registration",
      "aged care registration",
      "claim directly"
    ],
    "roles": [
      "platform_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin?tab=registration",
    "when": [
      "The provider has declared itself registered on its own Admin page, and the declaration hasn't been verified yet.",
      "Have the regulator's register open, so you can check the registration number yourself."
    ],
    "steps": [
      {
        "text": "Press Ctrl+K (Cmd+K on a Mac). Without typing anything, scroll the Navigation list and choose Admin."
      },
      {
        "text": "Open the Registration tab.",
        "route": "/admin?tab=registration"
      },
      {
        "text": "In the Registrations awaiting verification card, find the provider. Each row shows the program and the registration number, and a line saying whether the official register matched it."
      },
      {
        "text": "Compare the number with the regulator's register."
      },
      {
        "text": "To verify it, click Verify on that row."
      },
      {
        "text": "To reject it instead, click Reject on that row. There is no confirmation box: it takes effect straight away."
      }
    ],
    "notes": [
      "\"Registration verified — provider can now claim directly\" — the row leaves the card. The declaration now counts as registered and verified, so the provider claims that program directly.",
      "\"Rejected — provider stays under the umbrella\" — the row leaves the card. The declaration is set to not registered, its number is cleared, and PRTCAS becomes the provider's umbrella. The provider has to declare again to be considered.",
      "When no declaration is waiting, the card doesn't show at all.",
      "PRTCAS company admins don't see the Registrations awaiting verification card and can't verify registrations: that is for platform admins only, so ask a platform admin to make the decision. If you need the role yourself, only a platform admin whose own login is in the PRTCAS organisation can give it to you on Admin → Users & Roles. NDIS Providers → Registered providers shows its verify and Decline buttons only for an organisation already in that list, and a declaration waiting for verification normally isn't there, because it sits under the PRTCAS umbrella until it is verified. Use the card on the Admin page instead. The card also hides itself when its list fails to load, so a loading error looks the same as nothing waiting: if you expected a declaration, reload the page. The Admin page has no sidebar link, so open it with Ctrl/Cmd+K."
    ],
    "errors": [
      {
        "message": "no registered declaration to verify",
        "meaning": "The provider changed its declaration after the page loaded, so there is no longer a registered declaration to verify.",
        "fix": "Reload the page and check the card again."
      },
      {
        "message": "not authorised",
        "meaning": "Your login isn't a platform admin, so the server refused the decision.",
        "fix": "Ask a platform admin to make the decision."
      }
    ],
    "doc": "docs/platform/prtcas-operator/registrations-subcontractors-and-approvals.md#verify-or-decline-a-providers-registration",
    "checks": [
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Admin"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Registration"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Registrations awaiting verification"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Verify"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Reject"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Registration verified — provider can now claim directly"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Rejected — provider stays under the umbrella"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Users & Roles"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Registered providers"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Decline"
      },
      {
        "file": "supabase/migrations/20260802100000_provider_register_lookup.sql",
        "text": "no registered declaration to verify"
      },
      {
        "file": "supabase/migrations/20260802100000_provider_register_lookup.sql",
        "text": "not authorised"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "<Check className=\"h-3.5 w-3.5 mr-1\" /> Verify"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "<X className=\"h-3.5 w-3.5 mr-1\" /> Reject"
      }
    ]
  },
  {
    "id": "op-register-sources",
    "version": 1,
    "title": "Set up the provider registers for auto-verification",
    "summary": "Point each official provider register at a CSV link and load it, so declarations are checked automatically instead of by hand.",
    "keywords": [
      "register source",
      "auto verification",
      "provider register",
      "ndis commission register",
      "aged care register",
      "refresh registers",
      "register not loaded"
    ],
    "roles": [
      "platform_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin?tab=registration",
    "when": [
      "Have the web address of a CSV download of the register: the NDIS Commission's for NDIS, or the aged-care register for aged care. It must start with http:// or https://."
    ],
    "steps": [
      {
        "text": "Press Ctrl+K (Cmd+K on a Mac). Without typing anything, scroll the Navigation list and choose Admin."
      },
      {
        "text": "Open the Registration tab.",
        "route": "/admin?tab=registration"
      },
      {
        "text": "Scroll to the Registration workflow card. If it shows Auto-verification cannot run, at least one register holds no rows."
      },
      {
        "text": "Under the program, type the register's address in Register data URL (CSV)."
      },
      {
        "text": "Tick Active, then click Save."
      },
      {
        "text": "Click Refresh registers now to load every active register."
      },
      {
        "text": "If you want to, click Remind undeclared providers to remind organisations that haven't declared a registration."
      }
    ],
    "notes": [
      "\"Source saved and activated\" — or \"Source saved (inactive)\" when Active wasn't ticked.",
      "\"Ingested {rows} rows from {count} source(s)\" — the program's Register not loaded badge is replaced by the number of register entries, and every declaration is checked against the registers again.",
      "\"No active sources to refresh — configure a URL and activate it first.\" — no source is active, so nothing was loaded.",
      "The Admin page has no sidebar link, so open it with Ctrl/Cmd+K. PRTCAS company admins see the Registration tab without the Registration workflow card, so only a platform admin can set up the registers."
    ],
    "errors": [
      {
        "message": "{n} source(s) failed: {errors}",
        "meaning": "A register couldn't be downloaded or read. The previous register data is kept, and platform admins get a Provider register refresh failed notification.",
        "fix": "Check the address opens a CSV file, then click Refresh registers now again."
      },
      {
        "message": "url must be http(s)",
        "meaning": "The address doesn't start with http:// or https://. Nothing was saved.",
        "fix": "Correct the address, then click Save."
      },
      {
        "message": "Register loaded, but re-validation failed: {error}",
        "meaning": "The register loaded, but checking the declarations against it failed.",
        "fix": "Click Refresh registers now again. If it keeps failing, report it to the platform's technical team."
      },
      {
        "message": "Couldn't load registration workflow status.",
        "meaning": "The card's data didn't load.",
        "fix": "Reload the page."
      }
    ],
    "doc": "docs/platform/prtcas-operator/registrations-subcontractors-and-approvals.md#set-up-the-provider-registers-for-auto-verification",
    "checks": [
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Admin"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Registration"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Registration workflow"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Auto-verification cannot run"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Register data URL (CSV)"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Active"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Save"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Refresh registers now"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Remind undeclared providers"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Source saved and activated"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Source saved (inactive)"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Register not loaded"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Ingested"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "rows from"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "source(s)"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "No active sources to refresh — configure a URL and activate it first."
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "source(s) failed:"
      },
      {
        "file": "supabase/functions/refresh-provider-register/index.ts",
        "text": "Provider register refresh failed"
      },
      {
        "file": "supabase/functions/refresh-provider-register/index.ts",
        "text": "url must be http(s)"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Register loaded, but re-validation failed:"
      },
      {
        "file": "src/components/admin/RegistrationWorkflowPanel.tsx",
        "text": "Couldn't load registration workflow status."
      }
    ]
  },
  {
    "id": "op-review-subcontractor-application",
    "version": 1,
    "title": "Review a subcontractor's onboarding application",
    "summary": "Check a firm's onboarding details and compliance documents, then approve it, ask for changes or reject it.",
    "keywords": [
      "subcontractor application",
      "onboarding pack",
      "approve provider",
      "approve subcontractor",
      "request changes",
      "reject application",
      "compliance documents",
      "firm application"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/prtcas-approvals",
    "when": [
      "Under Signed in as at the top of the sidebar, choose PRTCAS platform admin. The PRTCAS Approvals link is hidden in the tenant-admin view. Expand the sidebar if you can't see Signed in as.",
      "An application reaches you once the firm has filled in its business and bank details and uploaded every required document that hasn't expired."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Care Operations, click PRTCAS Approvals.",
        "route": "/prtcas-approvals"
      },
      {
        "text": "Find the Subcontractor onboarding row for the firm and click Review."
      },
      {
        "text": "In the review window that opens, check the firm's details. The Type line says whether it is a care provider, or a plan-management or support-coordination firm."
      },
      {
        "text": "Under Documents, open each document with the open icon next to it and read it."
      },
      {
        "text": "Mark each document with the tick icon when it is acceptable, or the cross icon when it isn't."
      },
      {
        "text": "If you will ask for changes or reject, type a note for the firm in the Notes to the subcontractor (required to request changes or reject)… box."
      },
      {
        "text": "Click Approve, Request changes or Reject."
      }
    ],
    "notes": [
      "\"Approved — the subcontractor is now active.\" — the firm's members get an in-app notification titled \"Application approved\". A care-provider subcontractor gets its PRTCAS space in the provider portal and its provider record; a plan-management or support-coordination firm gets its own business workspace.",
      "\"Changes requested.\" — the firm's members get your note as a notification. The row stays in PRTCAS Approvals with the status Resubmitted even though the firm hasn't changed anything yet; it changes to Awaiting you once the firm saves a complete pack again.",
      "\"Application declined.\" — the firm's members get your note, and the firm is suspended.",
      "When a required document expires, an approved firm is suspended automatically. Renewing the document doesn't reinstate it, and a suspended firm doesn't come back to PRTCAS Approvals, so there is no in-app way to approve it again. Report it to the platform's technical team."
    ],
    "errors": [
      {
        "message": "a note is required when requesting changes or rejecting",
        "meaning": "You clicked Request changes or Reject with a note shorter than 5 characters. Nothing changed.",
        "fix": "Type a note that tells the firm what to fix, then click the button again."
      },
      {
        "message": "subcontractor_registered_provider: the {program} provider register lists this business (matched on {field}), so it cannot be a PRTCAS subcontractor. A registered provider chooses a plan and signs up for its own tenancy.",
        "meaning": "The official register lists the business as a registered provider, so it can't be approved as a subcontractor. Nothing was approved.",
        "fix": "Reject the application with a note telling the business to choose a plan and sign up for its own workspace."
      },
      {
        "message": "Could not open document",
        "meaning": "The document's link couldn't be created.",
        "fix": "Try again. If it keeps failing, click Request changes and ask the firm to upload the document again."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The compliance documents didn't load, so the decision buttons are greyed out. This is a loading error, not an empty list.",
        "fix": "Click Try again."
      },
      {
        "message": "not authorised",
        "meaning": "Your login isn't a manager, company admin or platform admin of the PRTCAS workspace.",
        "fix": "Ask a platform admin to check your role."
      }
    ],
    "doc": "docs/platform/prtcas-operator/registrations-subcontractors-and-approvals.md#review-a-subcontractors-onboarding-application",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Signed in as"
      },
      {
        "file": "src/pages/PrtcasApprovalInbox.tsx",
        "text": "PRTCAS platform admin"
      },
      {
        "file": "src/pages/PrtcasApprovalInbox.tsx",
        "text": "PRTCAS Approvals"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Care Operations"
      },
      {
        "file": "src/pages/PrtcasApprovalInbox.tsx",
        "text": "Subcontractor onboarding"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Review"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Type"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Documents"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Notes to the subcontractor (required to request changes or reject)…"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Approve"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Request changes"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Reject"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Approved — the subcontractor is now active."
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "Application approved"
      },
      {
        "file": "src/pages/PrtcasApprovalInbox.tsx",
        "text": "Resubmitted"
      },
      {
        "file": "src/pages/PrtcasApprovalInbox.tsx",
        "text": "Awaiting you"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Changes requested."
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Application declined."
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "a note is required when requesting changes or rejecting"
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "subcontractor_registered_provider: the"
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "provider register lists this business (matched on"
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "), so it cannot be a PRTCAS subcontractor. A registered provider chooses a plan and signs up for its own tenancy."
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Could not open document"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Couldn't load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "supabase/migrations/20260802100000_provider_register_lookup.sql",
        "text": "not authorised"
      }
    ]
  },
  {
    "id": "op-allocate-participant",
    "version": 1,
    "title": "Create a provider and allocate participants",
    "summary": "Set up a subcontractor, marketplace or external provider record, link its logins, and give it PRTCAS participants.",
    "keywords": [
      "allocate participant",
      "new provider",
      "link login",
      "providers and allocations",
      "marketplace provider",
      "external provider",
      "end allocation",
      "contractor oversight"
    ],
    "roles": [
      "platform_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/ndis-providers",
    "when": [
      "For a care-provider subcontractor, don't create the provider here: approve its onboarding application, which creates its provider record. An allocation to it is then refused whenever it isn't approved or has left PRTCAS.",
      "A login you link must already exist: the box takes the email address of an existing account."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Platform, click NDIS Providers.",
        "route": "/admin/ndis-providers"
      },
      {
        "text": "Click the Unregistered providers tab and scroll down to Providers & allocations."
      },
      {
        "text": "To add a provider, click New Provider, then type the Entity name and, if you have it, the ABN (optional)."
      },
      {
        "text": "Choose the Kind (Subcontractor (umbrella), Marketplace or External) and the Supplier type (Organisation or Sole trader), then click Create."
      },
      {
        "text": "On the provider's card, under Logins, type an existing account's email address in the user@email.com (existing account) box and click Link."
      },
      {
        "text": "Under Allocated participants, pick a participant in Choose a participant… and click Allocate."
      },
      {
        "text": "To end an allocation, click the cross on the participant's name."
      }
    ],
    "notes": [
      "\"Provider created\" — the provider gets its own card, with the status active.",
      "\"User linked\" — the email address appears under Logins. \"Participant allocated\" — the participant's name appears under Allocated participants.",
      "\"Allocation ended\" — the participant's name leaves the card.",
      "When the server refuses an action here, including an allocation to a subcontractor that isn't approved, the page shows only \"Edge Function returned a non-2xx status code\", not the reason. NDIS Providers opens without the sidebar; use your browser's Back button to leave it. A provider you create here with Subcontractor (umbrella) has no onboarding application behind it, so nothing stops a participant being allocated to it before PRTCAS has approved the business. For a care-provider subcontractor, use the provider record its approved application creates instead."
    ],
    "errors": [
      {
        "message": "no_user_with_that_email",
        "meaning": "No account has that email address, so nothing was linked.",
        "fix": "Check the address. The person needs an account before you can link it."
      },
      {
        "message": "Edge Function returned a non-2xx status code",
        "meaning": "The server refused or failed the action and didn't say why. An allocation to a care-provider subcontractor that PRTCAS hasn't approved, or that has left PRTCAS, is refused this way.",
        "fix": "Check the subcontractor's application is approved, then try again. If it still fails, report it to the platform's technical team."
      },
      {
        "message": "Couldn't load providers. Please refresh and try again.",
        "meaning": "The provider list didn't load.",
        "fix": "Reload the page."
      }
    ],
    "doc": "docs/platform/prtcas-operator/registrations-subcontractors-and-approvals.md#create-a-provider-and-allocate-participants",
    "checks": [
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Platform"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "NDIS Providers"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Unregistered providers"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Providers & allocations"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "New Provider"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Entity name"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "ABN (optional)"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Kind"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Subcontractor (umbrella)"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Marketplace"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "External"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Supplier type"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Organisation"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Sole trader"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Create"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Logins"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "user@email.com (existing account)"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Link"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Allocated participants"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Choose a participant…"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Allocate"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Provider created"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "User linked"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Participant allocated"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Allocation ended"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Edge Function returned a non-2xx status code"
      },
      {
        "file": "supabase/migrations/20260718240000_ndis_provider_kind_and_admin_rpcs.sql",
        "text": "no_user_with_that_email"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Couldn't load providers. Please refresh and try again."
      }
    ]
  },
  {
    "id": "op-prtcas-signoff",
    "version": 1,
    "title": "Give the PRTCAS sign-off on a subcontractor shift",
    "summary": "Record PRTCAS's half of the two sign-offs a subcontractor-delivered shift needs before it is billed.",
    "keywords": [
      "prtcas sign off",
      "authorise prtcas",
      "subcontractor shift",
      "shift authorisation",
      "two sign-offs",
      "authorise shift",
      "sign off shift"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/subcontractor-claims",
    "when": [
      "The shift was delivered by a subcontractor's worker and isn't staged as a subcontractor claim. Staged visits are signed in the claims list at the top of the same page.",
      "Check the row's amount and support item before you sign: your sign-off covers exactly those."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Finance, click Subcontractor Claims.",
        "route": "/admin/subcontractor-claims"
      },
      {
        "text": "Scroll to Shift authorisations and find the shift. Each row shows the participant and worker, the date, the rostered times, the status, the amount and how it is worked out, and the NDIS support item."
      },
      {
        "text": "Check the amount and the support item. A row that shows \"· SC ✓\" already has the coordinator's sign-off."
      },
      {
        "text": "Click Authorise (PRTCAS), or click Reject to refuse the shift."
      }
    ],
    "notes": [
      "\"PRTCAS sign-off recorded — a coordinator must sign next.\" — the row now shows the PRTCAS tick and waits for a coordinator.",
      "\"Shift authorised — {amount} added to the week's draft invoice.\" — both sign-offs are in and the completed shift is billed on the week's draft invoice. \"Shift authorised and billed {at amount} ({invoice number}).\" means it was billed on the invoice named in brackets.",
      "\"Shift authorised. It hasn't been billed yet.\" — both sign-offs are in, but the shift isn't completed, so nothing was billed now.",
      "A manager of the PRTCAS workspace can see this card and give the coordinator sign-off, but the PRTCAS sign-off needs a platform admin or a company admin of the PRTCAS workspace."
    ],
    "errors": [
      {
        "message": "The amount changed since the list was loaded, so nothing was recorded.",
        "meaning": "The shift now bills a different amount from the one you were shown. The list has been refreshed.",
        "fix": "Check the new amount, then sign or reject again."
      },
      {
        "message": "The support item changed since the list was loaded, so nothing was recorded.",
        "meaning": "The shift now bills on a different support item. The list has been refreshed.",
        "fix": "Check the new support item, then sign or reject again."
      },
      {
        "message": "Nothing was recorded: the amount you were shown wasn't sent with your decision.",
        "meaning": "Your page is out of date.",
        "fix": "Reload the page, check the amount, then sign again."
      },
      {
        "message": "The amount didn't load — reload the page before signing.",
        "meaning": "Shown on the row instead of an amount. The buttons stay greyed out, because you can't sign without seeing the amount.",
        "fix": "Reload the page."
      },
      {
        "message": "This shift was already authorised.",
        "meaning": "Both sign-offs were already recorded.",
        "fix": "Nothing to do."
      },
      {
        "message": "the same person cannot provide both authorization legs",
        "meaning": "You already gave the coordinator sign-off on this shift.",
        "fix": "Ask another PRTCAS operator to give the PRTCAS sign-off."
      },
      {
        "message": "Auditor logins can't sign off deliveries.",
        "meaning": "Your login holds the auditor role.",
        "fix": "Use a login without the auditor role."
      },
      {
        "message": "You don't have permission to do that.",
        "meaning": "The server doesn't count your login as a PRTCAS operator, or the shift isn't in your workspace.",
        "fix": "Ask a platform admin to check your role."
      },
      {
        "message": "The server didn't confirm the result — reload to check this shift.",
        "meaning": "The answer from the server was incomplete.",
        "fix": "Reload the page and look at the shift."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The list of shifts didn't load. This is a loading error, not an empty list.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/registrations-subcontractors-and-approvals.md#give-the-prtcas-sign-off-on-a-subcontractor-shift",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Finance"
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Subcontractor Claims"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Shift authorisations"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Authorise (PRTCAS)"
      },
      {
        "file": "src/components/entities/SubcontractorReviewDialog.tsx",
        "text": "Reject"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "PRTCAS sign-off recorded — a coordinator must sign next."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Shift authorised —"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "added to the week's draft invoice."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Shift authorised and billed"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Shift authorised. It hasn't been billed yet."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "The amount changed since the list was loaded, so nothing was recorded."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "The support item changed since the list was loaded, so nothing was recorded."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Nothing was recorded: the amount you were shown wasn't sent with your decision."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "The amount didn't load — reload the page before signing."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "This shift was already authorised."
      },
      {
        "file": "supabase/migrations/20261028150000_resync_function_text_to_repo.sql",
        "text": "the same person cannot provide both authorization legs"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Auditor logins can't sign off deliveries."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "You don't have permission to do that."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "The server didn't confirm the result — reload to check this shift."
      },
      {
        "file": "src/pages/NdisProviderAdmin.tsx",
        "text": "Couldn't load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "op-regulatory-notice",
    "version": 1,
    "title": "Record and acknowledge a regulatory notice",
    "summary": "Keep a record of a regulator's notice that affects the whole platform, then acknowledge it once PRTCAS has acted on it.",
    "keywords": [
      "regulatory notice",
      "regulatory notices",
      "ndia pricing",
      "commission alert",
      "fair work",
      "acknowledge notice",
      "regulator",
      "record notice"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/regulatory-notices",
    "when": [
      "Under Signed in as at the top of the sidebar, choose PRTCAS platform admin. The Regulatory Notices link is hidden in the tenant-admin view. Expand the sidebar if you can't see Signed in as.",
      "Have the regulator's name and a short title ready. Both are required. The effective date and the description are optional."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Platform, click Regulatory Notices.",
        "route": "/admin/regulatory-notices"
      },
      {
        "text": "Click + Record notice."
      },
      {
        "text": "In Regulator, type who issued the notice."
      },
      {
        "text": "If the notice takes effect on a set date, pick it in Effective."
      },
      {
        "text": "In Title, type a short title."
      },
      {
        "text": "In What was done / what to do, describe the change and what PRTCAS needs to do about it."
      },
      {
        "text": "Click Record."
      },
      {
        "text": "When work on the notice starts, click Mark in progress on its card."
      },
      {
        "text": "Once the notice has been actioned, click Acknowledge on its card."
      }
    ],
    "notes": [
      "\"Notice recorded.\" — the notice appears at the top of the list with the Open tag. Its card shows the regulator and the effective date above the title, and your description under it. Nobody is notified.",
      "\"Marked in progress\" — the tag changes to In progress and the Mark in progress button goes.",
      "\"Acknowledged — recorded in the audit log\" — the tag changes to Acknowledged, the card's buttons go and the notice moves below the ones still open. An audit log entry records who acknowledged it.",
      "Once more than 100 notices have been recorded, the list fetches acknowledged notices first, so the Open and In progress notices are the ones left off the page. The sidebar number still counts them. If the number beside Regulatory Notices is higher than the open notices you can see, raise it with the ProtectorCare engineering team."
    ],
    "errors": [
      {
        "message": "Already acknowledged.",
        "meaning": "Another operator acknowledged the notice while your page was open. An acknowledged notice can't be changed.",
        "fix": "Reload the page to see its current status."
      },
      {
        "message": "Only PRTCAS operators can do that.",
        "meaning": "The server doesn't count your login as a PRTCAS operator.",
        "fix": "Ask a PRTCAS platform admin to check your role."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The notices didn't load. This is a loading error, not an empty list.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/regulatory-ai-and-roi.md#record-and-acknowledge-a-regulatory-notice",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Signed in as"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS platform admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Regulatory Notices"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Platform"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "+ Record notice"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Regulator"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Effective"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Title"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "What was done / what to do"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Record"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Mark in progress"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Acknowledge"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Open"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Notice recorded."
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "In progress"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Marked in progress"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Acknowledged"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Acknowledged — recorded in the audit log"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Already acknowledged."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Only PRTCAS operators can do that."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": ">Record</Button>"
      }
    ]
  },
  {
    "id": "op-log-ai-hours",
    "version": 1,
    "title": "Log supervised AI hours or record a mistake",
    "summary": "Add hours in which a person reviewed every output of an automation, or record a mistake an automation made while acting on its own.",
    "keywords": [
      "ai",
      "supervised hours",
      "auto act",
      "auto-act",
      "mistake",
      "ai register",
      "training register",
      "ai automations",
      "log hours"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/ai-automations",
    "lead": "Logging hours here doesn't switch any automation to acting on its own. The register is a record only.",
    "when": [
      "Under Signed in as at the top of the sidebar, choose PRTCAS platform admin. The AI & automations link is hidden in the tenant-admin view.",
      "Count only hours of operation in which a person reviewed every output of the automation. You can log at most 1,000 hours at a time.",
      "A mistake can be recorded only against a Tier 1 automation: one of the bars under Confidence by automation · threshold for auto-act: 100%."
    ],
    "steps": [
      {
        "text": "In the sidebar, under AI & Automation, click AI & automations.",
        "route": "/admin/ai-automations"
      },
      {
        "text": "To log hours, click Log supervised hours."
      },
      {
        "text": "In Automation, click Choose… and pick the automation. Excluded paths aren't listed."
      },
      {
        "text": "In Hours, type the number of supervised hours, from 0.1 to 1,000."
      },
      {
        "text": "If you want to, type a note in Note (optional)."
      },
      {
        "text": "Click Log hours."
      },
      {
        "text": "To record a mistake instead, click Record auto-act mistake."
      },
      {
        "text": "In Automation, pick the Tier 1 automation that made the mistake."
      },
      {
        "text": "In What went wrong, describe the mistake."
      },
      {
        "text": "Click Record mistake."
      }
    ],
    "notes": [
      "\"Supervised hours logged.\" — the hours are added to the automation's total, rounded to one decimal place. A Tier 1 automation's bar shows the new total.",
      "\"Mistake recorded — back to act-with-approval for a further 10,000 supervised hours. Audit-logged.\" — the automation now needs its current supervised hours plus 10,000 (never fewer than it needed before), and its bar reads \"Auto-act mistake recorded — {hours} more supervised hours before it may auto-act again.\"",
      "Hours logged on a Tier 2 module are kept, but Tier 2 modules have no bar, so nothing on this page changes. The supervised-hours total on ROI & telemetry includes Tier 2 hours, and its auto-act incidents figure counts every recorded mistake.",
      "The register is a record only. Nothing in the app reads it, so logging hours doesn't let any automation act on its own, and recording a mistake doesn't stop one. Care plans read from uploads, for example, are approved automatically by their own separate check, whatever the register says. If an automation acting on its own got something wrong, record it here and also raise it with the ProtectorCare engineering team, who can change the automation itself."
    ],
    "errors": [
      {
        "message": "Log between 0.1 and 1,000 hours at a time.",
        "meaning": "The hours were 0 or less, or more than 1,000.",
        "fix": "Type a number from 0.1 to 1,000. Log a longer period as several entries."
      },
      {
        "message": "Only Tier 1 automations can auto-act.",
        "meaning": "The automation set for the mistake isn't Tier 1. This happens when a Tier 2 module chosen in Log supervised hours is still set after you clicked Cancel.",
        "fix": "Pick the automation again from the Automation list, then click Record mistake."
      },
      {
        "message": "Only PRTCAS operators can do that.",
        "meaning": "The server doesn't count your login as a PRTCAS operator.",
        "fix": "Ask a PRTCAS platform admin to check your role."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The training register didn't load. This is a loading error, not an empty register.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/regulatory-ai-and-roi.md#log-supervised-ai-hours-or-record-a-mistake",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Signed in as"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS platform admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "AI & automations"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Confidence by automation · threshold for auto-act: 100%"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "AI & Automation"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Log supervised hours"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Automation"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Choose…"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Hours"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Note (optional)"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Log hours"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Record auto-act mistake"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "What went wrong"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Record mistake"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Supervised hours logged."
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "Mistake recorded — back to act-with-approval for a further 10,000 supervised hours. Audit-logged."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Auto-act mistake recorded —"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "more supervised hours before it may auto-act again."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Log between 0.1 and 1,000 hours at a time."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Only Tier 1 automations can auto-act."
      },
      {
        "file": "src/pages/admin/RegulatoryNotices.tsx",
        "text": "Cancel"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Only PRTCAS operators can do that."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "src/pages/admin/AiAutomations.tsx",
        "text": "<Label>Automation</Label>"
      }
    ]
  },
  {
    "id": "op-sales-enquiry",
    "version": 1,
    "title": "Follow up a sales enquiry",
    "summary": "Work a demo request or Contact-sales enquiry from the public website through to converted or lost, with notes.",
    "keywords": [
      "demo request",
      "sales",
      "enquiry",
      "enquiries",
      "sales enquiries",
      "lead",
      "contact sales",
      "book a demo"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/sales-enquiries",
    "when": [
      "Under Signed in as at the top of the sidebar, choose PRTCAS platform admin. The Sales enquiries link is hidden in the tenant-admin view. Expand the sidebar if you can't see Signed in as."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Operations, click Sales enquiries.",
        "route": "/admin/sales-enquiries"
      },
      {
        "text": "Leave the Open filter selected to see the enquiries still being worked, or click Converted / lost or All."
      },
      {
        "text": "On the enquiry's row, click Open to see Email:, Phone:, the visitor's message and any earlier notes."
      },
      {
        "text": "Contact the person: click the email address to start an email, or the phone number to call."
      },
      {
        "text": "To record what happened, type it in the Note (optional) — e.g. called, demo booked for Tuesday box."
      },
      {
        "text": "Click the button for the next stage: Mark contacted on a New enquiry, Qualified on a Contacted one, or Converted on a Qualified one. Click Lost instead if the enquiry isn't going ahead."
      },
      {
        "text": "To bring back a converted or lost enquiry, click Converted / lost, click Open on its row, then click Reopen. It goes back to Contacted."
      }
    ],
    "notes": [
      "\"Marked {status} — recorded in the audit log.\" — the enquiry's Status changes. A note you typed is saved under the enquiry, newest first, with your name and the time.",
      "The New, Open and Closed counts, and the number beside Sales enquiries in the sidebar, update. The sidebar number counts the website enquiries still at New.",
      "An enquiry you mark Converted or Lost leaves the Open list. Find it under Converted / lost or All.",
      "Two refusals show a raw code instead of a sentence: note_too_long when a note is over 2,000 characters, and enquiry_not_found when the enquiry no longer exists. Shorten the note, or reload the page."
    ],
    "errors": [
      {
        "message": "Nothing to change.",
        "meaning": "The enquiry already has that status and you typed no note. This happens when another operator moved it while your page was open.",
        "fix": "Reload the page to see its current status."
      },
      {
        "message": "Only PRTCAS operators can do that.",
        "meaning": "The server no longer counts your login as a PRTCAS operator.",
        "fix": "Ask a PRTCAS platform admin to check your role."
      },
      {
        "message": "You don't have permission to do that.",
        "meaning": "Your login also holds the read-only auditor role, so it can't change enquiries.",
        "fix": "Use a login without the auditor role."
      },
      {
        "message": "note_too_long",
        "meaning": "The note is longer than 2,000 characters. Nothing was saved.",
        "fix": "Shorten the note, then click the button again."
      },
      {
        "message": "enquiry_not_found",
        "meaning": "The enquiry is no longer one of the website enquiries, for example because its lead was deleted.",
        "fix": "Reload the page."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The list didn't load. This is a loading error, not an empty list.",
        "fix": "Click Try again."
      },
      {
        "message": "no_platform_tenant",
        "meaning": "Shown under the loading error when no organisation is flagged as the PRTCAS workspace, so there is nowhere for enquiries to be kept.",
        "fix": "Report it to the people who run the platform. Website enquiries are refused until it is fixed."
      }
    ],
    "doc": "docs/platform/prtcas-operator/sales-enquiries.md#follow-up-a-sales-enquiry",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Signed in as"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS platform admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Sales enquiries"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Operations"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Open"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Converted / lost"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "All"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Email:"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Phone:"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Note (optional) — e.g. called, demo booked for Tuesday"
      },
      {
        "file": "src/lib/public-sales.ts",
        "text": "Mark contacted"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "New"
      },
      {
        "file": "src/lib/public-sales.ts",
        "text": "Qualified"
      },
      {
        "file": "src/lib/public-sales.ts",
        "text": "Contacted"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Converted"
      },
      {
        "file": "src/lib/public-sales.ts",
        "text": "Lost"
      },
      {
        "file": "src/lib/public-sales.ts",
        "text": "Reopen"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Status"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Marked"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "— recorded in the audit log."
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Closed"
      },
      {
        "file": "src/pages/admin/SalesEnquiries.tsx",
        "text": "Nothing to change."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Only PRTCAS operators can do that."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "You don't have permission to do that."
      },
      {
        "file": "supabase/migrations/20261002010000_sales_enquiries.sql",
        "text": "note_too_long"
      },
      {
        "file": "supabase/migrations/20261002010000_sales_enquiries.sql",
        "text": "enquiry_not_found"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "supabase/migrations/20261002010000_sales_enquiries.sql",
        "text": "no_platform_tenant"
      }
    ]
  },
  {
    "id": "op-reply-support-question",
    "version": 1,
    "title": "Answer a question sent to ProtectorCare",
    "summary": "Reply to a question someone sent to ProtectorCare with \"Talk to a person\" in the help assistant.",
    "keywords": [
      "support inbox",
      "reply",
      "question",
      "ticket",
      "ps-",
      "talk to a person",
      "answer support",
      "assign",
      "assign to colleague",
      "handled by",
      "waiting on us"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/support-inbox",
    "when": [
      "You are in the PRTCAS platform admin view of Signed in as, so the Support inbox link shows in the sidebar.",
      "The question is not Closed. A closed question has no reply box."
    ],
    "steps": [
      {
        "text": "Open Support inbox in the sidebar.",
        "route": "/admin/support-inbox"
      },
      {
        "text": "On the Questions sent to us tab, keep the Open filter. It lists questions that are new or in progress."
      },
      {
        "text": "Find the question. A question that needs an answer has \"waiting on us\" after its reference."
      },
      {
        "text": "Click Open on the question's row."
      },
      {
        "text": "Read What they sent (from the help assistant, redacted) and the messages under it."
      },
      {
        "text": "Type your answer in the box under the messages. Leave Internal note (not sent to them) unticked."
      },
      {
        "text": "Click Send reply."
      }
    ],
    "notes": [
      "\"Reply sent — they'll see it in their help assistant\" — for organisation admins and staff, plan managers and support coordinators the message ends \"and get a notification\". For providers and workers it doesn't, because their pages may not show the notification bell.",
      "A New question moves to In progress, and if nobody was handling it, your name appears next to Handled by. It no longer shows \"waiting on us\" until they reply.",
      "Where their pages have the notification bell, they see \"ProtectorCare replied to your question\", which opens their help assistant on the conversation. Under Your questions it reads \"A person replied\".",
      "There is no way to assign a question to a colleague. Handled by shows whoever first replied, added a note or changed the status. There is no search, and each filter lists at most the 200 most recently active questions."
    ],
    "errors": [
      {
        "message": "This question is closed.",
        "meaning": "Someone closed the question while you had it open. A closed question takes no more replies.",
        "fix": "Write to them from the email address shown on the question if they still need an answer."
      },
      {
        "message": "Not found — it may have been changed by someone else.",
        "meaning": "The question no longer exists. It is removed when the person's login is deleted.",
        "fix": "Reload the page."
      },
      {
        "message": "Only PRTCAS operators can do that.",
        "meaning": "Your login is no longer a PRTCAS operator, so the server refused the reply.",
        "fix": "Ask a platform_admin to check your role."
      },
      {
        "message": "This is a loading error, not an empty list.",
        "meaning": "The list of questions couldn't be loaded. The box above it says why.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/support-inbox.md#answer-a-question-sent-to-protectorcare",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS platform admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Signed in as"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Support inbox"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Closed"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Questions sent to us"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Open"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "What they sent (from the help assistant, redacted)"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Internal note (not sent to them)"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Send reply"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Reply sent — they'll see it in their help assistant"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "and get a notification"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "New"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "In progress"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Handled by"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "waiting on us"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Your questions"
      },
      {
        "file": "supabase/migrations/20261028190000_help_handover.sql",
        "text": "ProtectorCare replied to your question"
      },
      {
        "file": "src/components/help/HelpAssistant.tsx",
        "text": "A person replied"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "This question is closed."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Not found — it may have been changed by someone else."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Only PRTCAS operators can do that."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "This is a loading error, not an empty list."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "op-internal-note",
    "version": 1,
    "title": "Add an internal note to a support question",
    "summary": "Leave a note on a support question for other PRTCAS operators.",
    "keywords": [
      "internal note",
      "private note",
      "note",
      "support inbox"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/support-inbox",
    "when": [
      "The question is not Closed. A closed question has no note box."
    ],
    "steps": [
      {
        "text": "Open Support inbox in the sidebar.",
        "route": "/admin/support-inbox"
      },
      {
        "text": "Click Open on the question's row."
      },
      {
        "text": "Tick Internal note (not sent to them)."
      },
      {
        "text": "Type the note in the box, whose hint now reads Internal note — only PRTCAS sees it."
      },
      {
        "text": "Click Add note."
      }
    ],
    "notes": [
      "\"Internal note added — only PRTCAS sees it.\" — the note appears in the messages with an Internal tag.",
      "The status doesn't change and the person isn't told. A question that was \"waiting on us\" still is.",
      "The tick box clears after each note, so the next thing you send is a reply unless you tick it again."
    ],
    "errors": [
      {
        "message": "This question is closed.",
        "meaning": "Someone closed the question while you had it open. Nothing more can be added to it.",
        "fix": "Nothing to do: a closed question takes no more notes."
      },
      {
        "message": "Only PRTCAS operators can do that.",
        "meaning": "Your login is no longer a PRTCAS operator.",
        "fix": "Ask a platform_admin to check your role."
      }
    ],
    "doc": "docs/platform/prtcas-operator/support-inbox.md#add-an-internal-note-to-a-support-question",
    "checks": [
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Closed"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Support inbox"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Open"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Internal note (not sent to them)"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Internal note — only PRTCAS sees it"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Add note"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Internal"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Internal note added — only PRTCAS sees it."
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "waiting on us"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "This question is closed."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Only PRTCAS operators can do that."
      }
    ]
  },
  {
    "id": "op-resolve-support",
    "version": 1,
    "title": "Resolve, reopen or close a support question",
    "summary": "Move a support question on when it is answered, when it turns out not to be sorted, or when it is finished.",
    "keywords": [
      "resolve",
      "close ticket",
      "reopen",
      "mark resolved",
      "support status",
      "closed",
      "new",
      "in progress",
      "status meaning"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/support-inbox",
    "when": [
      "The question is not Closed. A closed question has no buttons."
    ],
    "steps": [
      {
        "text": "Open Support inbox in the sidebar.",
        "route": "/admin/support-inbox"
      },
      {
        "text": "Choose the filter that holds the question: Open for new or in progress, Resolved / closed, or All."
      },
      {
        "text": "Click Open on the question's row."
      },
      {
        "text": "For a New or In progress question, click Mark resolved."
      },
      {
        "text": "For a Resolved question, click Reopen to put it back in progress, or Close under the reply box to finish it for good."
      }
    ],
    "notes": [
      "\"Marked {status} — recorded in the audit log.\" — {status} is resolved, in progress or closed. A note \"Status changed from {old} to {new}.\" is added to the messages, tagged Internal.",
      "When it is resolved or closed, the person is notified \"Your question {ref} is {status}\". A resolved one also invites them to reply if it isn't sorted.",
      "The list reloads, so a question you resolve leaves the Open filter: find it under Resolved / closed.",
      "A Closed question can't be reopened or answered by anyone, and the person can't reply to it. Leave it Resolved while they might still need help: their reply reopens it. Both the row's own button and the button under the reply box on a resolved question read Close: the one on the row only folds the row away, the one under the reply box closes the question for good. A notification link to a question that has since been resolved or closed opens on the Open filter, where that question isn't listed: choose Resolved / closed to find it."
    ],
    "errors": [
      {
        "message": "Nothing to change.",
        "meaning": "The question already has that status. Someone else probably changed it at the same time.",
        "fix": "Reload the page to see its current status."
      },
      {
        "message": "This question is closed.",
        "meaning": "Someone closed the question. A closed question can't change status.",
        "fix": "Nothing to do: it is finished."
      },
      {
        "message": "Not found — it may have been changed by someone else.",
        "meaning": "The question no longer exists.",
        "fix": "Reload the page."
      }
    ],
    "doc": "docs/platform/prtcas-operator/support-inbox.md#resolve-reopen-or-close-a-support-question",
    "checks": [
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Closed"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Support inbox"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Open"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Resolved / closed"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "All"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "New"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "In progress"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Mark resolved"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Resolved"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Reopen"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Close"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Internal"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Marked"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "— recorded in the audit log."
      },
      {
        "file": "supabase/migrations/20261028190000_help_handover.sql",
        "text": "Status changed from"
      },
      {
        "file": "src/components/help/HelpAssistant.tsx",
        "text": "Your question"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Nothing to change."
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "This question is closed."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Not found — it may have been changed by someone else."
      }
    ]
  },
  {
    "id": "op-unanswered-questions",
    "version": 1,
    "title": "Review unanswered questions and guide feedback",
    "summary": "See which questions the help assistant couldn't answer, and how people rated its guides, to decide which guides to write or fix next.",
    "keywords": [
      "unanswered",
      "guide feedback",
      "not helpful",
      "misses",
      "unanswered questions",
      "help assistant",
      "guide votes"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/support-inbox?view=insights",
    "steps": [
      {
        "text": "Open Support inbox in the sidebar.",
        "route": "/admin/support-inbox"
      },
      {
        "text": "Open the Unanswered questions & guide feedback tab.",
        "route": "/admin/support-inbox?view=insights"
      },
      {
        "text": "Under Unanswered questions, pick the period: the last 7, 30 or 90 days. It starts at 30."
      },
      {
        "text": "Read each row's Question, Why, Times, Last asked and What it showed."
      },
      {
        "text": "Under Guide feedback (all time), compare Helpful and Not helpful for each guide, and read Recent “not helpful” questions."
      },
      {
        "text": "Pass a question that keeps coming back as No answer found, or a guide with many Not helpful votes, to whoever maintains the documentation, to write or fix the guide."
      }
    ],
    "notes": [
      "No answer found also counts off-topic questions, and questions asked where AI answers aren't on offer. Answer didn't help means they said the answer didn't answer their question. AI couldn't be reached marks an outage, not a missing guide.",
      "The same question asked several times is one row, in lower case, with the number of times in Times.",
      "Votes are kept for each version of a guide. \"the guide is now version {n}\" under a guide means it has changed since those votes, so judge the new version by the new votes."
    ],
    "errors": [
      {
        "message": "This is a loading error, not an empty list.",
        "meaning": "One of the two lists couldn't be loaded. The box says which, and why. The other list still shows.",
        "fix": "Click Try again."
      },
      {
        "message": "The summary came back in a form this page doesn't recognise.",
        "meaning": "The server's answer wasn't a list this page can read.",
        "fix": "Click Try again. If it keeps happening, report it to the engineering team."
      }
    ],
    "doc": "docs/platform/prtcas-operator/support-inbox.md#review-unanswered-questions-and-guide-feedback",
    "checks": [
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Support inbox"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Unanswered questions & guide feedback"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Unanswered questions"
      },
      {
        "file": "src/pages/admin/SupportInbox.tsx",
        "text": "Question"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "Why"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "Times"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "Last asked"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "What it showed"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "Guide feedback (all time)"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "Helpful"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "Not helpful"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "Recent “not helpful” questions"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "No answer found"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "Answer didn't help"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "AI couldn't be reached"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "the guide is now version"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "This is a loading error, not an empty list."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "src/components/help/HelpInsights.tsx",
        "text": "The summary came back in a form this page doesn't recognise."
      }
    ]
  },
  {
    "id": "op-tenant-billing",
    "version": 1,
    "title": "Check tenants in trial, grace or locked",
    "summary": "See which tenants are in a free trial, in the 10-day payment grace, locked for non-payment, or finished their trial without paying.",
    "keywords": [
      "tenant billing",
      "trial",
      "trials",
      "grace",
      "payment grace",
      "locked",
      "locked tenants",
      "trial ended",
      "billing state",
      "past due",
      "unpaid"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/tenant-billing",
    "when": [
      "The Tenant billing link shows only in the PRTCAS view. If the sidebar shows Tenant admin as your view, choose PRTCAS platform admin under Signed in as first."
    ],
    "steps": [
      {
        "text": "At the top of the sidebar, under Signed in as, choose PRTCAS platform admin."
      },
      {
        "text": "In the Platform group, click Tenant billing.",
        "route": "/admin/tenant-billing"
      },
      {
        "text": "Read the four counts at the top: In trial, Paying, Locked and Trial ended."
      },
      {
        "text": "Look through the Needs attention tab, which opens first. It lists tenants in payment grace, locked tenants, ended trials and trials that end within 7 days."
      },
      {
        "text": "To see other tenants, click Trials, Paying or All."
      },
      {
        "text": "In each row, read Billing state for the state and its dates, and Stripe for the subscription status."
      }
    ],
    "notes": [
      "Trial ends ≤ 7 days or In trial — the free trial is running. The line under it reads \"{days} left · ends {date}\".",
      "Payment grace — a payment failed, but the tenant keeps its paid plan for now. The line under it reads \"{days} of grace left · locks {date}\".",
      "Locked — payment failed — the grace ran out, or Stripe cancelled the subscription after a failed payment. The line under it reads \"Stripe {status} · workspace locked until paid\"."
    ],
    "errors": [
      {
        "message": "Couldn't load {list}",
        "meaning": "The tenant list couldn't be read. The line under it gives the reason, followed by a line saying this is a loading error, not an empty list. It does not mean there are no tenants.",
        "fix": "Click Try again."
      },
      {
        "message": "Only PRTCAS operators can do that.",
        "meaning": "The server doesn't count your login as a PRTCAS operator, so it refused the list.",
        "fix": "Sign in with your PRTCAS login, or ask a platform admin to check your role."
      },
      {
        "message": "The server could not be reached. Check your connection and try again.",
        "meaning": "Your browser couldn't reach ProtectorCare.",
        "fix": "Check your connection, then click Try again."
      }
    ],
    "doc": "docs/platform/prtcas-operator/tenant-billing-and-plans.md#check-tenants-in-trial-grace-or-locked",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Tenant billing"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Tenant admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "PRTCAS platform admin"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Signed in as"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Platform"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "In trial"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Paying"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Locked"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Trial ended"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Needs attention"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Trials"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "All"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Billing state"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Stripe"
      },
      {
        "file": "src/lib/tenant-billing.ts",
        "text": "Trial ends ≤ 7 days"
      },
      {
        "file": "src/lib/tenant-billing.ts",
        "text": "left · ends"
      },
      {
        "file": "src/lib/tenant-billing.ts",
        "text": "Payment grace"
      },
      {
        "file": "src/lib/tenant-billing.ts",
        "text": "of grace left · locks"
      },
      {
        "file": "src/lib/tenant-billing.ts",
        "text": "Locked — payment failed"
      },
      {
        "file": "src/lib/tenant-billing.ts",
        "text": "Stripe"
      },
      {
        "file": "src/lib/tenant-billing.ts",
        "text": "· workspace locked until paid"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Only PRTCAS operators can do that."
      },
      {
        "file": "src/lib/query-errors.ts",
        "text": "The server could not be reached. Check your connection and try again."
      }
    ]
  },
  {
    "id": "op-stripe-resync",
    "version": 1,
    "title": "Resync billing from Stripe",
    "summary": "Re-read every live Stripe subscription and bring each tenant's billing state and plan back in line with Stripe.",
    "keywords": [
      "stripe",
      "resync",
      "stripe resync",
      "dry run",
      "billing mismatch",
      "missed webhook",
      "webhook",
      "subscription status",
      "sync billing"
    ],
    "roles": [
      "platform_admin"
    ],
    "prtcasOnly": true,
    "modules": [],
    "surface": "desktop",
    "route": "/admin/tenant-billing",
    "when": [
      "Your login has the platform admin role.",
      "Run Check Stripe (dry run) first. It lists the subscription status differences and changes nothing."
    ],
    "steps": [
      {
        "text": "In the Platform group of the sidebar, click Tenant billing.",
        "route": "/admin/tenant-billing"
      },
      {
        "text": "Click Check Stripe (dry run)."
      },
      {
        "text": "Read the Dry run — nothing changed panel. It lists each tenant whose subscription status differs from Stripe's, and any subscription that couldn't be read."
      },
      {
        "text": "Click Resync from Stripe."
      },
      {
        "text": "Click OK when your browser asks \"Re-read every live Stripe subscription and resync plans and billing state now?\"."
      },
      {
        "text": "Read the Resync result panel, then click Dismiss to close it."
      }
    ],
    "notes": [
      "\"Resynced {count} subscription{s} from Stripe — audit-logged.\" — every subscription was re-read and written back. The table refreshes with the new states.",
      "\"Resynced {done} of {total} subscriptions — {failed} failed (see the list).\" — some subscriptions couldn't be read or saved. The result panel names each one.",
      "The panel's summary reads \"{checked} live Stripe subscription{s} checked · {changed} differ from our records · {failed} could not be read.\" Each tenant that differs is listed as \"ours {status} → Stripe {status}\".",
      "The dry run compares only the subscription status. A plan, price or worker-count difference isn't listed and doesn't count towards \"differ from our records\", but a real resync still rewrites it, the tenant's plan included. A dry run that lists no differences doesn't mean a resync will change nothing."
    ],
    "errors": [
      {
        "message": "error — {message}",
        "meaning": "Shown next to a tenant in the result panel: Stripe couldn't return that tenant's subscription, or saving it failed. That tenant may not have been updated.",
        "fix": "Check the subscription in Stripe, then run the resync again."
      },
      {
        "message": "Stripe resync failed",
        "meaning": "The billing function failed without giving a reason, for example because Stripe isn't set up on the server.",
        "fix": "Try again later. If it keeps failing, ask the engineering team to check the billing function."
      },
      {
        "message": "platform_admin_only",
        "meaning": "The server doesn't count your login as a platform admin.",
        "fix": "Ask a platform admin to run the resync."
      },
      {
        "message": "Authentication required",
        "meaning": "Your session is missing.",
        "fix": "Sign out, sign in again, then retry."
      },
      {
        "message": "Unauthorized",
        "meaning": "Your session has expired or couldn't be checked.",
        "fix": "Sign out, sign in again, then retry."
      }
    ],
    "doc": "docs/platform/prtcas-operator/tenant-billing-and-plans.md#resync-billing-from-stripe",
    "checks": [
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Check Stripe (dry run)"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Platform"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Tenant billing"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Dry run — nothing changed"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Resync from Stripe"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Resync result"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Dismiss"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Resynced"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "subscription"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "from Stripe — audit-logged."
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "subscriptions —"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "failed (see the list)."
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "live Stripe subscription"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "checked ·"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "differ from our records ·"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "could not be read."
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "ours"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "→ Stripe"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "differ from our records"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "error —"
      },
      {
        "file": "src/pages/admin/TenantBilling.tsx",
        "text": "Stripe resync failed"
      },
      {
        "file": "supabase/functions/billing/resync.ts",
        "text": "platform_admin_only"
      },
      {
        "file": "supabase/functions/billing/resync.ts",
        "text": "Authentication required"
      },
      {
        "file": "supabase/functions/billing/resync.ts",
        "text": "Unauthorized"
      }
    ]
  }
];
