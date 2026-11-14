// GENERATED FILE — do not edit. Built from docs/platform/staff-admin/compliance/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- staff-admin/compliance
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "external-auditor-login",
    "version": 1,
    "title": "Give an external auditor a read-only login",
    "summary": "Create a dedicated read-only login for an external auditor, then hand them the sign-in details, which are shown only once.",
    "keywords": [
      "auditor",
      "audit",
      "external auditor",
      "read only",
      "ndis audit",
      "auditor login",
      "auditor access",
      "auditor password",
      "credentials",
      "handover"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [
      "admin"
    ],
    "surface": "desktop",
    "route": "/admin?tab=auditors",
    "when": [
      "The organisation being audited needs the Auditor Portal module switched on, and Compliance Docs with it. Until both are on, a company admin sees Create auditor login greyed out.",
      "Use an email address that has never had a ProtectorCare login. Each auditor login is a new account.",
      "Be ready to pass the details to the auditor straight away: the password is shown once and can't be shown again."
    ],
    "steps": [
      {
        "text": "Open the Admin page and choose the Auditors tab.",
        "route": "/admin?tab=auditors"
      },
      {
        "text": "Click Create auditor login."
      },
      {
        "text": "In Provider to audit, check that your organisation is chosen. A platform admin picks the organisation from the list."
      },
      {
        "text": "Type the auditor's address in Auditor email."
      },
      {
        "text": "If you like, type their name in Auditor name (optional)."
      },
      {
        "text": "Click Create login."
      },
      {
        "text": "Click Copy handover text, then paste it into the message you send the auditor."
      },
      {
        "text": "Click Done."
      }
    ],
    "notes": [
      "\"Login created for the audit of {organisation}.\" The sign-in address, email and password are shown, with \"Hand these credentials to the auditor now — the password is shown once and can't be retrieved later.\"",
      "After you click Copy handover text, the button reads Copied for two seconds. The copied text names your organisation and gives the sign-in address, the email and the password. The new login is listed under Active.",
      "The auditor signs in on the normal sign-in page and goes straight to the Auditor Portal (/auditor). A platform admin sees every organisation's auditor logins here, with the organisation under Auditing.",
      "When the server refuses to create a login, the message is always \"Edge Function returned a non-2xx status code\", so you can't see which check failed. The usual causes are listed with that message under If something goes wrong.",
      "The tooltip on the greyed-out Create auditor login button says to switch the module on \"in Apps & modules\", but modules are switched on in the App Store."
    ],
    "errors": [
      {
        "message": "Switch on the Auditor Portal module (requires Compliance Docs) in Apps & modules first",
        "meaning": "You are hovering over Create auditor login, which is greyed out because the Auditor Portal module, or Compliance Docs, is off.",
        "fix": "A company admin installs Auditor Portal in the App Store (it installs Compliance Docs with it). The module is part of the Enterprise plan."
      },
      {
        "message": "Auditor Portal module is off (requires Compliance Docs) — auditor logins cannot be issued or used.",
        "meaning": "Shown on the Tier 1 — Auditor card at the top of the tab: the Auditor Portal module, or Compliance Docs, is off. Auditors you already gave a login can't open your records while it is off.",
        "fix": "A company admin installs Auditor Portal in the App Store."
      },
      {
        "message": "Edge Function returned a non-2xx status code",
        "meaning": "The server refused to create the login, but the message doesn't say why. The usual causes: the email address already has a ProtectorCare login; the organisation's Auditor Portal or Compliance Docs module is off; the address isn't a valid email; or your login isn't a company admin.",
        "fix": "Try again with an email address that has never been used for a ProtectorCare login. If it still fails, check both modules are on, then contact ProtectorCare support."
      },
      {
        "message": "Failed to send a request to the Edge Function",
        "meaning": "ProtectorCare couldn't reach the server.",
        "fix": "Check your internet connection and try again."
      },
      {
        "message": "Couldn't load auditor logins. Refresh to retry.",
        "meaning": "The list of auditor logins couldn't be read.",
        "fix": "Refresh the page."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "Shown under Provider to audit when the organisations you can audit couldn't be read.",
        "fix": "Close the window, refresh the page and try again."
      }
    ],
    "doc": "docs/platform/staff-admin/compliance/external-auditors-and-audit-reports.md#give-an-external-auditor-a-read-only-login",
    "checks": [
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Auditor Portal"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Compliance Docs"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Create auditor login"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Auditors"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Provider to audit"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Auditor email"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Auditor name (optional)"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Create login"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Copy handover text"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Done"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Login created for the audit of"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Hand these credentials to the auditor now — the password is shown once and can't be retrieved later."
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Copied"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Active"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Auditing"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Edge Function returned a non-2xx status code"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "App Store"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "in Apps & modules"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Switch on the Auditor Portal module (requires Compliance Docs) in Apps & modules first"
      },
      {
        "file": "src/components/auditor/AuditorTierCard.tsx",
        "text": "Auditor Portal module is off (requires Compliance Docs) — auditor logins cannot be issued or used."
      },
      {
        "file": "src/components/auditor/AuditorTierCard.tsx",
        "text": "Tier 1 — Auditor"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Failed to send a request to the Edge Function"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Couldn't load auditor logins. Refresh to retry."
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Couldn't load"
      }
    ]
  },
  {
    "id": "end-auditor-access",
    "version": 1,
    "title": "Confirm an auditor's result or revoke access",
    "summary": "End an external auditor's access, either by confirming the pass or fail result they submitted or by revoking it at any time.",
    "keywords": [
      "end audit",
      "revoke auditor",
      "confirm result",
      "auditor access",
      "remove auditor",
      "audit result",
      "pass",
      "fail",
      "auditor"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [
      "admin"
    ],
    "surface": "desktop",
    "route": "/admin?tab=auditors",
    "when": [
      "To confirm a result, the auditor must have submitted their overall pass or fail. Their login is then under Awaiting confirmation, and the list opens on that tab.",
      "You can revoke a login under Active or Awaiting confirmation at any time. Nothing asks you to confirm first, and it can't be undone.",
      "Switching the Auditor Portal module off doesn't end an audit. It only pauses access, which comes back when the module is switched on again, so confirm or revoke each login instead."
    ],
    "steps": [
      {
        "text": "Open the Admin page and choose the Auditors tab.",
        "route": "/admin?tab=auditors"
      },
      {
        "text": "Open Awaiting confirmation and find the auditor. Their result is in the Result column: ✓ PASS or ✗ FAIL."
      },
      {
        "text": "To accept the result and end their access, click Confirm {PASS or FAIL} & end access on their row."
      },
      {
        "text": "To end access without confirming a result, click Revoke on their row instead. It is on the Active tab too."
      }
    ],
    "notes": [
      "\"Result confirmed — auditor access ended\" — the login moves to Completed / revoked with the status Completed.",
      "\"Auditor access revoked\" — the login moves to Completed / revoked with the status Revoked.",
      "The auditor can't open your records any more. When they next sign in, they see Audit access ended.",
      "Errors from Confirm {PASS or FAIL} & end access and Revoke show the database's own wording, such as \"no submitted result to confirm\" or \"not authorised\". What each one means is listed under If something goes wrong.",
      "You aren't notified when an auditor submits their overall pass or fail. Open the Auditors tab to check: it opens on Awaiting confirmation when a result is waiting.",
      "The auditor's own screens say their result is \"awaiting Protector & Care confirmation\", and an auditor with no access is told to \"Contact a platform administrator to be assigned\". Your organisation's company admins confirm the result and issue any new login, so tell the auditor to contact you."
    ],
    "errors": [
      {
        "message": "no submitted result to confirm",
        "meaning": "The result is no longer waiting: it was already confirmed, or the login was revoked, perhaps by another admin after your list loaded.",
        "fix": "Refresh the page and look under Completed / revoked."
      },
      {
        "message": "not authorised",
        "meaning": "Your login isn't a company admin of the organisation being audited.",
        "fix": "Ask a company admin of that organisation to do it."
      },
      {
        "message": "assignment not found",
        "meaning": "The auditor login's record no longer exists.",
        "fix": "Refresh the page."
      },
      {
        "message": "Couldn't load auditor logins. Refresh to retry.",
        "meaning": "The list of auditor logins couldn't be read.",
        "fix": "Refresh the page."
      }
    ],
    "doc": "docs/platform/staff-admin/compliance/external-auditors-and-audit-reports.md#confirm-an-auditors-result-or-revoke-access",
    "checks": [
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Awaiting confirmation"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Active"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Auditors"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Result"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "✓ PASS"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "✗ FAIL"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Confirm"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "& end access"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Revoke"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Completed / revoked"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Completed"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Result confirmed — auditor access ended"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Revoked"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Auditor access revoked"
      },
      {
        "file": "src/pages/AuditorPortal.tsx",
        "text": "Audit access ended"
      },
      {
        "file": "supabase/migrations/20260801090000_auditor_tenant_self_service.sql",
        "text": "no submitted result to confirm"
      },
      {
        "file": "supabase/migrations/20260801090000_auditor_tenant_self_service.sql",
        "text": "not authorised"
      },
      {
        "file": "src/pages/AuditorPortal.tsx",
        "text": "awaiting Protector & Care confirmation"
      },
      {
        "file": "src/pages/AuditorPortal.tsx",
        "text": "Contact a platform administrator to be assigned"
      },
      {
        "file": "supabase/migrations/20260801090000_auditor_tenant_self_service.sql",
        "text": "assignment not found"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Couldn't load auditor logins. Refresh to retry."
      }
    ]
  },
  {
    "id": "read-audit-findings",
    "version": 1,
    "title": "Read an auditor's findings",
    "summary": "See what an external auditor found in each shift they audited: pass or fail, the findings for each section and their summary.",
    "keywords": [
      "audit report",
      "audit reports",
      "findings",
      "auditor result",
      "shift audit",
      "auditor findings",
      "non-compliant",
      "follow-up",
      "auditor summary"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "manager-dashboard"
    ],
    "surface": "desktop",
    "route": "/audit-reports",
    "when": [
      "The Manager Dashboard module must be switched on for your organisation.",
      "An auditor must have submitted at least one shift audit. When they do, every manager and admin in your organisation gets a Shift audit completed notification."
    ],
    "steps": [
      {
        "text": "Click the bell (Notifications) and choose Shift audit completed.",
        "route": "/audit-reports"
      },
      {
        "text": "Under Submitted audits, click an audit. Each one shows the client and shift date, Pass or Fail, and \"follow-up\" when follow-up is needed."
      },
      {
        "text": "Read the badge at the top of the report: PASSED or FAILED."
      },
      {
        "text": "Read Section findings. Each section is marked Compliant, Non-compliant or N/A, with the auditor's notes."
      },
      {
        "text": "Read Auditor summary, and check for Follow-up required and the date it is due by."
      }
    ],
    "notes": [
      "Nothing changes when you read a report: the page is read-only. Until you pick an audit, it says \"Select an audit to view the full report.\"",
      "\"No section detail.\" — the auditor recorded no section findings for that shift.",
      "The auditor's section notes and record notes for your organisation are in Auditor notes at the top of the page, where you reply to them.",
      "Audit Reports has no link in the sidebar, and it isn't in the Ctrl/Cmd+K list either. Open it from the Shift audit completed notification or this guide's Take me there link."
    ],
    "errors": [
      {
        "message": "No audits yet",
        "meaning": "No auditor has submitted a shift audit for your organisation.",
        "fix": "Nothing to do. Audits appear here as soon as the auditor submits them."
      },
      {
        "message": "{module} is not switched on",
        "meaning": "The page needs the Manager Dashboard module, and it is off.",
        "fix": "A company admin switches it on in the App Store."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The audit results, or the section findings of the audit you picked, couldn't be read.",
        "fix": "Click Try again, or refresh the page."
      }
    ],
    "doc": "docs/platform/staff-admin/compliance/external-auditors-and-audit-reports.md#read-an-auditors-findings",
    "checks": [
      {
        "file": "src/lib/modules.ts",
        "text": "Manager Dashboard"
      },
      {
        "file": "supabase/migrations/20260705190000_audit_report_notify.sql",
        "text": "Shift audit completed"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Notifications"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "Submitted audits"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Pass"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "Fail"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "PASSED"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "FAILED"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "Section findings"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "Compliant"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "Non-compliant"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "N/A"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "Auditor summary"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "Follow-up required"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "Select an audit to view the full report."
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "No section detail."
      },
      {
        "file": "src/components/audit/AuditNotesPanel.tsx",
        "text": "Auditor notes"
      },
      {
        "file": "src/pages/AuditReports.tsx",
        "text": "No audits yet"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "App Store"
      },
      {
        "file": "src/components/admin/AuditorAssignmentManager.tsx",
        "text": "Couldn't load"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "report-incident",
    "version": 1,
    "title": "Report and work an incident",
    "summary": "Record an incident about a participant, then investigate, resolve and close it.",
    "keywords": [
      "incident",
      "report incident",
      "investigate",
      "resolve",
      "close incident",
      "incident register"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/client-management?tab=incidents",
    "when": [
      "The participant must already be a client. Until one is added, the Client list shows No clients yet — add a client first.",
      "Know when key personnel first became aware of the incident. The notification clock runs from that moment, not from when you save the report.",
      "A type marked reportable (NDIS) or reportable (SIRS), or a high or critical severity, makes the incident reportable, and a regulator deadline starts."
    ],
    "steps": [
      {
        "text": "Open Client Management and choose Clinical → Incidents in the page's menu.",
        "route": "/client-management?tab=incidents"
      },
      {
        "text": "Click Report Incident."
      },
      {
        "text": "In Client, choose the participant."
      },
      {
        "text": "Leave Programme on Detect from the participant's plan, or choose NDIS or Aged care if you know which programme the incident belongs to."
      },
      {
        "text": "Choose the Type and the Severity."
      },
      {
        "text": "Check When did key personnel become aware? and correct it if you are recording the incident after the fact."
      },
      {
        "text": "Describe what happened in Description (at least 10 characters)."
      },
      {
        "text": "Fill in Immediate Action Taken and Reported To if you can."
      },
      {
        "text": "If follow-up is needed, turn on Follow-up Required and type the Follow-up Notes."
      },
      {
        "text": "Click Submit Incident Report."
      },
      {
        "text": "When you start looking into it, click Investigate on the incident."
      },
      {
        "text": "Click the incident to open its details, and choose the person investigating in Assign To Manager."
      },
      {
        "text": "Type what was done in Resolution Notes (at least 20 characters), then click outside the box to save it."
      },
      {
        "text": "Click Resolve."
      },
      {
        "text": "When nothing more is needed, click Close."
      }
    ],
    "notes": [
      "A green message confirms the incident is reported. The form closes and the incident is at the top of the list with the status Open.",
      "A reportable incident whose programme is known shows Routed to regulator. A notice with its due date is added to Regulatory Notifications, and the organisation's managers and admins get a notification. Nothing is sent to the regulator: lodge the notice in the regulator's own system, then record its reference on Regulatory Notifications.",
      "A reportable incident whose programme can't be worked out shows Needs triage — NOT reported, and no deadline runs until you confirm the programme. See Route a reportable incident to its regulator.",
      "There is no way to withdraw a regulator notice, although the error on Resolve says \"lodge it (or withdraw it)\". An incident whose notice was raised by mistake can't be resolved until its notice is marked submitted. On a notice raised from the Incidents tab, the priority badge on Regulatory Notifications and the time in the alert follow the severity you chose, while the due date follows the incident type. Go by the due date."
    ],
    "errors": [
      {
        "message": "No clients yet — add a client first",
        "meaning": "Your organisation has no clients yet.",
        "fix": "Add the participant as a client first."
      },
      {
        "message": "{field} is required",
        "meaning": "A required box is empty: Client or Description. The message names it.",
        "fix": "Fill in the box it names."
      },
      {
        "message": "{field} must be at least {n} characters",
        "meaning": "The description is shorter than 10 characters.",
        "fix": "Describe what happened in more detail."
      },
      {
        "message": "{field} cannot be in the future",
        "meaning": "The awareness time is later than now.",
        "fix": "Set the time key personnel actually became aware."
      },
      {
        "message": "Please fix the {n} highlighted fields",
        "meaning": "More than one box needs fixing.",
        "fix": "Fix each box that has a red message under it."
      },
      {
        "message": "To resolve: {what is missing}.",
        "meaning": "Resolve stays greyed out until someone is assigned and the resolution notes have 20 characters or more.",
        "fix": "Choose someone in Assign To Manager, type the notes, then click outside the box so they save."
      },
      {
        "message": "This incident is awaiting triage — confirm the programme and regulator before resolving it",
        "meaning": "The incident is held for triage.",
        "fix": "Click Needs triage, confirm the programme in Confirm programme…, then resolve."
      },
      {
        "message": "A regulator notification for this incident is still outstanding — lodge it (or withdraw it) before resolving",
        "meaning": "Its regulator notice is still pending or overdue.",
        "fix": "Lodge the notice with the regulator and record its reference on Regulatory Notifications, then resolve."
      }
    ],
    "doc": "docs/platform/staff-admin/compliance/incidents.md#report-and-work-an-incident",
    "checks": [
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Client"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "No clients yet — add a client first"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Clinical"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Incidents"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Report Incident"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Programme"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Detect from the participant's plan"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "NDIS"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Aged care"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Type"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Severity"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "When did key personnel become aware?"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Description"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Immediate Action Taken"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Reported To"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Follow-up Required"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Follow-up Notes"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Submit Incident Report"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Investigate"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Assign To Manager"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Resolution Notes"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Resolve"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Close"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Routed to regulator"
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "Regulatory Notifications"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Needs triage — NOT reported"
      },
      {
        "file": "supabase/migrations/20260811130000_phase1_incident_regulator_config.sql",
        "text": "lodge it (or withdraw it)"
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "is required"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "must be at least"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "characters"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "cannot be in the future"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "Please fix the"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "highlighted fields"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "To resolve:"
      },
      {
        "file": "supabase/migrations/20260811130000_phase1_incident_regulator_config.sql",
        "text": "This incident is awaiting triage — confirm the programme and regulator before resolving it"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Needs triage"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Confirm programme…"
      },
      {
        "file": "supabase/migrations/20260811130000_phase1_incident_regulator_config.sql",
        "text": "A regulator notification for this incident is still outstanding — lodge it (or withdraw it) before resolving"
      }
    ]
  },
  {
    "id": "triage-incident-programme",
    "version": 1,
    "title": "Route a reportable incident to its regulator",
    "summary": "Confirm which programme a held reportable incident belongs to, so ProtectorCare creates its regulator notice and starts the deadline.",
    "keywords": [
      "triage",
      "needs triage",
      "programme",
      "sirs",
      "regulator",
      "route incident"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/client-management?tab=incidents",
    "when": [
      "Held incidents show Needs triage — NOT reported, and a red banner above the list says how many are awaiting triage.",
      "No deadline is running for a held incident, so confirm its programme straight away."
    ],
    "steps": [
      {
        "text": "Open Client Management and choose Clinical → Incidents.",
        "route": "/client-management?tab=incidents"
      },
      {
        "text": "Click Show them in the red banner, or click Needs triage."
      },
      {
        "text": "On each incident, open Confirm programme… and choose NDIS — NDIS Commission or Aged care — ACQSC (SIRS)."
      },
      {
        "text": "Click Needs triage again to go back to every incident."
      }
    ],
    "notes": [
      "\"Programme confirmed — the incident has been routed and its deadline calculated.\" — the incident shows Routed to regulator, and its notice is added to Regulatory Notifications.",
      "The organisation's managers and admins get a notification about the new notice.",
      "Nothing is sent to the regulator. Lodge the notice in the regulator's own system, then record its reference on Regulatory Notifications.",
      "The \"Reportable incident needs triage — NOT yet routed\" notification links to Regulatory Notifications, but a held incident has no notice yet, so it isn't listed there. Confirm the programme on the Incidents tab instead."
    ],
    "errors": [
      {
        "message": "Could not classify the incident",
        "meaning": "The programme could not be saved.",
        "fix": "Try again. If it keeps failing, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/compliance/incidents.md#route-a-reportable-incident-to-its-regulator",
    "checks": [
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Needs triage — NOT reported"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Clinical"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Incidents"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Show them"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Needs triage"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Confirm programme…"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "NDIS — NDIS Commission"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Aged care — ACQSC (SIRS)"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Routed to regulator"
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "Regulatory Notifications"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Programme confirmed — the incident has been routed and its deadline calculated."
      },
      {
        "file": "supabase/migrations/20260811130000_phase1_incident_regulator_config.sql",
        "text": "Reportable incident needs triage — NOT yet routed"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Could not classify the incident"
      }
    ]
  },
  {
    "id": "reportable-incident-commission",
    "version": 1,
    "title": "Record a reportable incident for the NDIS Commission",
    "summary": "Build the NDIS Commission report for a reportable incident, start the notice clock, and record the Commission's reference once you have lodged it.",
    "keywords": [
      "reportable incident",
      "ndis commission",
      "commission",
      "deadline",
      "24 hours",
      "notice",
      "s20",
      "lodgement"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin/reportable-incidents",
    "when": [
      "Know when you became aware of the incident. The clock runs from that moment.",
      "The participant must be an active client.",
      "You lodge the notification with the NDIS Commission yourself. ProtectorCare records it, tracks the deadline and keeps the Commission's reference."
    ],
    "steps": [
      {
        "text": "Open Reportable incidents.",
        "route": "/admin/reportable-incidents"
      },
      {
        "text": "Under Incident type, click the type. The notice window appears underneath."
      },
      {
        "text": "Under Participant, click the participant. Type in Search participants… if they aren't shown."
      },
      {
        "text": "Set When you became aware."
      },
      {
        "text": "Type what happened in the large box (What happened, when, who was involved, immediate actions taken…)."
      },
      {
        "text": "Click Build Commission report and check the summary."
      },
      {
        "text": "Click Record & start the notice clock."
      },
      {
        "text": "Click Open the Commission portal and lodge the notification with the NDIS Commission."
      },
      {
        "text": "Back in ProtectorCare, click Complete notice & record lodgement.",
        "route": "/regulatory-notifications"
      },
      {
        "text": "On the notice's row, click s20 notification."
      },
      {
        "text": "Fill in the seven fields, or click Save draft to finish later."
      },
      {
        "text": "Type the Commission's reference in Reference number, then click Submit."
      }
    ],
    "notes": [
      "\"Recorded — notify the Commission by {due}. Audit-logged.\" — the incident appears under Recorded reportable incidents with the status Notice pending, and its notice is on Regulatory Notifications.",
      "\"Marked as submitted\" — the notice is recorded as lodged, and the incident's row shows Lodged with the reference.",
      "\"Regulatory report due soon\" and \"Regulatory report OVERDUE\" — managers and company admins are reminded 6 hours before a 24-hour notice is due (2 days before a 5-business-day notice), and again when it passes. To see which notices are past their deadline, check the Overdue count on Regulatory Notifications.",
      "For a 24-hour type the builder shows \"24 hours + 5-day report\", but only the 24-hour notice gets a deadline. Nothing tracks or reminds you about the 5-business-day report, so diary it yourself. Complete notice & record lodgement opens the whole list of notices, not this one: pick the newest row for the NDIS Commission with the due time from the message. The summary's Immediate actions line repeats the start of your description, and the builder records no immediate actions of its own.",
      "Once a notice passes its deadline, its row under Recorded reportable incidents shows Overdue only until the hourly check runs. After that the row shows Needs triage, tagged like a lodged notice instead of highlighted, although the notice is overdue and not lodged. Go by the Notice due column, or the Overdue count on Regulatory Notifications."
    ],
    "errors": [
      {
        "message": "Pick a type and participant first",
        "meaning": "No incident type or no participant is selected.",
        "fix": "Click a type and a participant."
      },
      {
        "message": "Describe what happened first",
        "meaning": "The description box is empty.",
        "fix": "Describe what happened."
      },
      {
        "message": "No active participants match.",
        "meaning": "No active client matches your search.",
        "fix": "Check the spelling. Only active clients are listed."
      },
      {
        "message": "Pick a participant from your organisation.",
        "meaning": "The participant isn't one of your organisation's clients.",
        "fix": "Choose the participant again."
      },
      {
        "message": "Pick an incident type.",
        "meaning": "The server didn't recognise the incident type.",
        "fix": "Click a type again, then build the report again."
      },
      {
        "message": "Describe what happened.",
        "meaning": "The server received an empty description.",
        "fix": "Describe what happened."
      },
      {
        "message": "The time you became aware can't be in the future.",
        "meaning": "The awareness time is later than now.",
        "fix": "Set the time you actually became aware."
      },
      {
        "message": "You don't have permission to do that.",
        "meaning": "Your login isn't a manager or admin of this organisation.",
        "fix": "Ask a company admin."
      },
      {
        "message": "Reference number is required",
        "meaning": "Reference number is empty.",
        "fix": "Type the Commission's reference."
      },
      {
        "message": "The s20 notification is incomplete",
        "meaning": "One or more of the seven fields is empty. The message lists them.",
        "fix": "Fill them in, or click Save draft and finish later."
      }
    ],
    "doc": "docs/platform/staff-admin/compliance/incidents.md#record-a-reportable-incident-for-the-ndis-commission",
    "checks": [
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Reportable incidents"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Incident type"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Participant"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Search participants…"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "When you became aware"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "What happened, when, who was involved, immediate actions taken…"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Build Commission report"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Record & start the notice clock"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Open the Commission portal"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Complete notice & record lodgement"
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "s20 notification"
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "Save draft"
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "Reference number"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Submit"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Recorded reportable incidents"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Notice pending"
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "Regulatory Notifications"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Recorded — notify the Commission by"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": ". Audit-logged."
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Lodged"
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "Marked as submitted"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Overdue"
      },
      {
        "file": "supabase/migrations/20260803130000_regulatory_deadline_escalation.sql",
        "text": "Regulatory report due soon"
      },
      {
        "file": "supabase/migrations/20260803130000_regulatory_deadline_escalation.sql",
        "text": "Regulatory report OVERDUE"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "NDIS Commission"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Immediate actions"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "24 hours + 5-day report"
      },
      {
        "file": "src/components/client-management/IncidentsTab.tsx",
        "text": "Needs triage"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Notice due"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Pick a type and participant first"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "Describe what happened first"
      },
      {
        "file": "src/pages/admin/ReportableIncidents.tsx",
        "text": "No active participants match."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Pick a participant from your organisation."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Pick an incident type."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Describe what happened."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "The time you became aware can't be in the future."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "You don't have permission to do that."
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "Reference number is required"
      },
      {
        "file": "src/pages/RegulatoryNotifications.tsx",
        "text": "The s20 notification is incomplete"
      }
    ]
  }
];
