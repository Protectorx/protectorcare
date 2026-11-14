// GENERATED FILE — do not edit. Built from docs/platform/staff-admin/people/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- staff-admin/people
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "edit-remove-employee",
    "version": 1,
    "title": "Edit, export or remove an employee",
    "summary": "Change an employee's details, download your employee list as a CSV file, or remove someone who no longer works for you.",
    "keywords": [
      "edit employee",
      "remove employee",
      "export staff",
      "delete worker",
      "change details",
      "csv",
      "restore employee"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "hr"
    ],
    "surface": "desktop",
    "route": "/hr",
    "when": [
      "If the worker uses the phone app and their row on Portals → Worker portal offers Remove, remove their app access there first. Once the record is removed, Portals can't change their app access."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Human Resources, open Employees.",
        "route": "/hr"
      },
      {
        "text": "Find the employee by typing in Search employees... or choosing a department in the Department filter."
      },
      {
        "text": "To change their details, click the pencil icon on their row."
      },
      {
        "text": "In Edit Employee, change Full Name, Email, Department, Position, Phone or Salary ($), then click Save."
      },
      {
        "text": "To remove them, click the bin icon on their row."
      },
      {
        "text": "In Remove employee?, click Remove."
      },
      {
        "text": "To download the list, click Export at the top of the page."
      }
    ],
    "notes": [
      "A confirmation that the employee was updated or removed appears. A removed employee disappears from the list and from Total Employees.",
      "Export downloads a CSV file with the date in its name, holding each employee's name, department, position, email and status. It holds everyone on the list, whatever you have typed in the search box.",
      "Removing an employee doesn't sign them out of the phone app: their phone sessions keep working until they expire, and an unused set-up link still works. Portals can remove app access only for a worker whose web login is linked to their record. For any other worker who uses the phone app, contact ProtectorCare support before you remove them.",
      "The list loads at most 50 employees, in name order. With more than 50, the search, the Department filter, the counts and Export cover only those first 50."
    ],
    "errors": [
      {
        "message": "Full name is required",
        "meaning": "The name box is empty or has only one character.",
        "fix": "Type the employee's full name."
      },
      {
        "message": "Enter a valid email address",
        "meaning": "The email isn't a complete address.",
        "fix": "Correct it, or clear the box."
      },
      {
        "message": "Enter a valid Australian phone number (e.g. 0412 345 678)",
        "meaning": "The phone number isn't an Australian number.",
        "fix": "Type an Australian mobile or landline number, or clear the box."
      },
      {
        "message": "Salary cannot be negative",
        "meaning": "The salary is below zero.",
        "fix": "Type zero or more, or clear the box."
      }
    ],
    "doc": "docs/platform/staff-admin/people/employees.md#edit-export-or-remove-an-employee",
    "checks": [
      {
        "file": "src/pages/Portals.tsx",
        "text": "Portals"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Worker portal"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Remove"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Employees"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Search employees..."
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Department"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Edit Employee"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Full Name"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Email"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Position"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Phone"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Salary ($)"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Save"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Remove employee?"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Export"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Total Employees"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Full name is required"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Enter a valid email address"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Enter a valid Australian phone number (e.g. 0412 345 678)"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Salary cannot be negative"
      }
    ]
  },
  {
    "id": "invite-worker-mobile",
    "version": 1,
    "title": "Invite a worker to the phone app",
    "summary": "Send a worker a link to set up the ProtectorCare phone app, or send a new link if theirs has expired or they have forgotten their PIN.",
    "keywords": [
      "invite",
      "mobile",
      "phone app",
      "worker app",
      "setup link",
      "set up link",
      "resend",
      "copy link",
      "forgot pin"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "hr"
    ],
    "surface": "desktop",
    "route": "/hr",
    "when": [
      "The employee has an email address on their record. The link goes to that address.",
      "Ask the worker to open the link on the phone they'll use for work."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Human Resources, open Employees.",
        "route": "/hr"
      },
      {
        "text": "Find the worker in the list, using Search employees... if you need to."
      },
      {
        "text": "Click Invite to mobile on their row. For company admins the button reads Mobile: Resend invite while an earlier link is waiting, or Mobile: Active once the worker is set up; clicking it sends a new link."
      },
      {
        "text": "If the message says email delivery isn't set up, click Copy link on the message and send the link to the worker yourself."
      }
    ],
    "notes": [
      "\"Invite emailed to {email}\" — the set-up link is on its way to that address. The message also has Copy link if you would rather send the link yourself.",
      "\"Invite created for {email}, but email delivery isn't set up yet. Copy the setup link and send it to them yourself.\" — the invite exists, but no email goes out. Click Copy link while the message is showing (it stays for 15 seconds).",
      "Company admins then see Mobile: Resend invite until the worker uses the link or it expires, and Mobile: Active while they are signed in to the phone app. Managers always see Invite to mobile, so ask a company admin whether a worker has set up the app.",
      "The phone app opens only on a phone: on an iPad or a computer it sends the worker to the staff sign-in page. The phone app has no way to reset a forgotten PIN, so a worker who has forgotten theirs needs a new link from you.",
      "If copying fails, the message tells you to select the link from the console, but the link isn't written there. If Copy link does nothing at all, your browser isn't letting ProtectorCare copy: allow clipboard access and send a new invite.",
      "Portals → Worker portal shows Invited while a link is waiting, but it can't tell you whether a worker has set up the app. Once a worker with no web login linked to their record uses the link and sets a PIN, their row shows No access again. Don't send another invite because of that: ask a company admin, who sees Mobile: Active on the worker's button while they are signed in to the phone app."
    ],
    "errors": [
      {
        "message": "Add an email to this employee first",
        "meaning": "The employee has no email address on their record.",
        "fix": "Click the pencil icon on their row, fill in Email, click Save, then send the invite."
      },
      {
        "message": "We couldn't send the invite. Please try again, or email hello@prtcas.com.au if this keeps happening.",
        "meaning": "The server refused the invite or couldn't be reached. This one message covers every refusal, for example a record that was removed or has no email on the server, or a login that isn't a manager or admin of this organisation.",
        "fix": "Refresh the page, check the employee still has an email address, and try again. If it keeps happening, email the address in the message."
      },
      {
        "message": "Couldn't copy — select the link from the console instead",
        "meaning": "Your browser didn't allow copying. The link isn't shown anywhere else on the page.",
        "fix": "Allow clipboard access for ProtectorCare in your browser, send a new invite, and click Copy link again."
      }
    ],
    "doc": "docs/platform/staff-admin/people/employees.md#invite-a-worker-to-the-phone-app",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Employees"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Search employees..."
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Invite to mobile"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Mobile: Resend invite"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Mobile: Active"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Copy link"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Invite emailed to"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Invite created for"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": ", but email delivery isn't set up yet. Copy the setup link and send it to them yourself."
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Portals"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Worker portal"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Invited"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "No access"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Add an email to this employee first"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Email"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Save"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "We couldn't send the invite. Please try again, or email hello@prtcas.com.au if this keeps happening."
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Couldn't copy — select the link from the console instead"
      }
    ]
  },
  {
    "id": "set-schads-level",
    "version": 1,
    "title": "Set a worker's SCHADS level and employment type",
    "summary": "Record a worker's SCHADS level and whether they are full-time, part-time or casual on their employee profile.",
    "keywords": [
      "schads",
      "level",
      "award",
      "casual",
      "part time",
      "full time",
      "employment type",
      "classification"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "hr"
    ],
    "surface": "desktop",
    "route": "/hr",
    "when": [
      "Know the worker's SCHADS Award level and whether they are employed full-time, part-time or casual.",
      "The award stream and pay point aren't on the profile. They are set, and the classification confirmed, on Payroll → Award Cutover."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Human Resources, open Employees.",
        "route": "/hr"
      },
      {
        "text": "Click the employee's name in the list."
      },
      {
        "text": "On the Overview tab, choose the level in SCHADS level, from Level 1 — Entry-level support worker to Level 8 — Senior manager."
      },
      {
        "text": "Choose Full-time, Part-time or Casual in Employment type."
      },
      {
        "text": "Click Save changes."
      }
    ],
    "notes": [
      "\"Employee saved\" — the level and employment type are stored on the employee record.",
      "If the worker's classification on Award Cutover isn't confirmed and has no level or employment type yet, saving fills them in. A level or employment type it already holds isn't changed, so correct those on Award Cutover.",
      "Payroll prices the worker from their confirmed classification. Until they have one, it uses the level and employment type saved here.",
      "Save changes on the profile doesn't check the name, email or phone number the way the Edit Employee box does, and if the save fails it shows the database's own error message. Change those details with the pencil icon on the Employees list instead."
    ],
    "errors": [
      {
        "message": "Employee not found.",
        "meaning": "The page was opened for an employee who doesn't exist or isn't in your organisation.",
        "fix": "Click Employees and open the employee from the list."
      }
    ],
    "doc": "docs/platform/staff-admin/people/employees.md#set-a-workers-schads-level-and-employment-type",
    "checks": [
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Payroll"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Award Cutover"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Employees"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Overview"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "SCHADS level"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Level 1 — Entry-level support worker"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Level 8 — Senior manager"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Full-time"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Part-time"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Casual"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Employment type"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Save changes"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Employee saved"
      },
      {
        "file": "src/pages/HR.tsx",
        "text": "Edit Employee"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Employee not found."
      }
    ]
  },
  {
    "id": "approve-onboarding",
    "version": 1,
    "title": "Approve a worker's onboarding or ask for changes",
    "summary": "Check a new worker's details, first-shift checklist and tax declaration, then approve and activate them or send the onboarding back with a note.",
    "keywords": [
      "onboarding",
      "approve",
      "activate",
      "new worker",
      "readiness",
      "tfn",
      "request changes",
      "approve anyway",
      "before the first shift"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "onboarding-approvals"
    ],
    "surface": "desktop",
    "route": "/hr/onboarding-approvals",
    "when": [
      "The worker has sent their onboarding from the phone app or the web Worker Portal. Managers and admins get an \"Onboarding ready for review\" notification that opens this page.",
      "Have the worker's bank document to hand if you want to check their account: the panel shows the full account number, but only a masked super member number and USI."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Human Resources, open Onboarding Approvals.",
        "route": "/hr/onboarding-approvals"
      },
      {
        "text": "On the Pending tab, click Review on the worker's row."
      },
      {
        "text": "Check Personal, Bank details, Superannuation and Emergency contact in the panel that opens."
      },
      {
        "text": "Check Before the first shift: a red cross marks a required item that is still missing."
      },
      {
        "text": "Check Tax file number declaration. If the worker gave you a signed paper form, click Record a paper declaration and key it in first."
      },
      {
        "text": "To send the onboarding back, type what needs fixing in Feedback (required if requesting changes) and click Request changes."
      },
      {
        "text": "To approve, click Approve & activate."
      },
      {
        "text": "If the panel then lists items that are still outstanding, click Approve anyway to approve regardless, or close the panel and wait for the worker to finish them."
      }
    ],
    "notes": [
      "\"Onboarding approved — worker activated\" — the panel closes and the worker moves to the Approved tab. If the worker has a web login, they also get a notification that they are approved to work.",
      "\"Changes requested — the worker sees your note\" — the worker moves to the Changes requested tab. Your note shows on their checklist in the phone app and in the web Worker Portal, and a worker with a web login also gets it as a notification.",
      "When the worker sends their onboarding again, it comes back to the Pending tab and you get another notification.",
      "A document the worker uploads on the Documents tab of the web Worker Portal doesn't tick Screening & compliance documents on the checklist. Record the worker's screening result and keep their qualifications current instead."
    ],
    "errors": [
      {
        "message": "Still outstanding: {items}.",
        "meaning": "You clicked Approve & activate while a required checklist item is still missing. Approving doesn't fill it in.",
        "fix": "Click Approve anyway to approve regardless, or close the panel and wait for the worker to finish it."
      },
      {
        "message": "Please provide at least 10 characters of feedback",
        "meaning": "You clicked Request changes with less than 10 characters in Feedback (required if requesting changes).",
        "fix": "Say what the worker needs to fix, in at least 10 characters."
      },
      {
        "message": "Couldn't load onboarding submissions.",
        "meaning": "The list of workers didn't load.",
        "fix": "Click Try again."
      },
      {
        "message": "Couldn't check",
        "meaning": "The Before first shift column didn't load for the list.",
        "fix": "Reload the page."
      },
      {
        "message": "Couldn't load the readiness checklist.",
        "meaning": "The Before the first shift checklist didn't load. Without it, the panel can't warn you about missing items before you approve.",
        "fix": "Click Try again in that section before you decide."
      },
      {
        "message": "Couldn't load the declaration.",
        "meaning": "The worker's TFN declaration didn't load.",
        "fix": "Close the panel and open it again."
      },
      {
        "message": "You don't have permission to do that.",
        "meaning": "The server refused the decision: your login isn't a manager or admin of the worker's organisation, or the worker's record has been removed.",
        "fix": "Reload the page. If it happens again, ask a company admin."
      }
    ],
    "doc": "docs/platform/staff-admin/people/onboarding-and-profile-changes.md#approve-a-workers-onboarding-or-ask-for-changes",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Onboarding Approvals"
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Pending"
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Review"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Personal"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Bank details"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Superannuation"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Emergency contact"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Before the first shift"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Tax file number declaration"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Record a paper declaration"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Feedback (required if requesting changes)"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Request changes"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Approve & activate"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Approve anyway"
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Approved"
      },
      {
        "file": "src/hooks/use-worker-readiness.ts",
        "text": "Onboarding approved — worker activated"
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Changes requested"
      },
      {
        "file": "src/hooks/use-worker-readiness.ts",
        "text": "Changes requested — the worker sees your note"
      },
      {
        "file": "supabase/migrations/20260930030000_worker_onboarding_readiness.sql",
        "text": "Screening & compliance documents"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Still outstanding:"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Please provide at least 10 characters of feedback"
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Couldn’t load onboarding submissions."
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Try again"
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Couldn’t check"
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Before first shift"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Couldn’t load the readiness checklist."
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Couldn’t load the declaration."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "You don’t have permission to do that."
      }
    ]
  },
  {
    "id": "approve-bank-change",
    "version": 1,
    "title": "Approve or reject a worker's bank, super or emergency-contact change",
    "summary": "Decide on the bank, super or emergency-contact details a worker has asked to change.",
    "keywords": [
      "bank change",
      "super change",
      "emergency contact",
      "profile change",
      "approve",
      "reject",
      "second approver",
      "cooling off",
      "mfa"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin/profile-change-approvals",
    "when": [
      "A worker has asked to change their details. Company admins and platform admins get a \"Profile change request\" notification when one arrives. Open this page from the sidebar to decide it.",
      "To approve a bank or super change, your session must be verified with MFA. If the page shows a note that approving needs your second factor, use its Settings → Security link and click Turn on two-factor authentication first.",
      "The line under the page heading says whether Tier 2 dual approval is on. If it is, a second company admin must approve each bank or super change after you."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Human Resources, open Profile Change Approvals.",
        "route": "/admin/profile-change-approvals"
      },
      {
        "text": "Find the request in the table: Change lists the new details the worker sent, and Risk says what approving needs."
      },
      {
        "text": "To approve, click Approve. While dual approval is on, a bank or super change shows Approve (1 of 2) for the first approver and Approve (2 of 2) for the second."
      },
      {
        "text": "To reject instead, click Reject."
      },
      {
        "text": "In the dialog, type a reason in Reason (shown to the worker)… if you want to give one, then click Reject."
      }
    ],
    "notes": [
      "\"Approved — the change applies after the 24 h cooling-off.\" — the change moves to In cooling-off, where Takes effect shows when it applies. A worker with a web login gets a notification saying roughly when.",
      "\"First approval recorded — a second Tier 2 approver with MFA must approve before the 24 h cooling-off starts.\" — the row stays in the table and shows who gave the first approval. Your button now reads Waiting for 2nd approver.",
      "\"Approved and applied.\" — an emergency-contact change is saved to the worker's record straight away.",
      "There's no in-app way to add a new office login to your organisation. If dual approval is on and you are the only company admin, give the company admin role to another existing login in your organisation on the Users & Roles tab of the Admin page, or contact ProtectorCare support for a new login.",
      "The \"Profile change request\" notification opens the Worker Portal, not this page. Open Profile Change Approvals from the sidebar instead."
    ],
    "errors": [
      {
        "message": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again.",
        "meaning": "Approving a bank or super change needs a session verified with MFA, and yours isn't.",
        "fix": "Turn on MFA (Turn on two-factor authentication on the Security tab), then click Approve again. If you already use MFA, sign out and sign in again with your code."
      },
      {
        "message": "Waiting for 2nd approver",
        "meaning": "You gave the first approval. A different approver must give the second.",
        "fix": "Ask another company admin to open the page and click Approve (2 of 2)."
      },
      {
        "message": "A second Tier 2 approver must approve this — not the person who requested or first approved it.",
        "meaning": "You tried to give the second approval to a change you approved first.",
        "fix": "Ask another company admin to approve it."
      },
      {
        "message": "you cannot review your own change request",
        "meaning": "You raised this request yourself.",
        "fix": "Ask another company admin to decide it."
      },
      {
        "message": "this request has already been reviewed ({status}).",
        "meaning": "Someone else decided the request after your page loaded.",
        "fix": "Reload the page."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "The change requests, the worker names or the approval policy didn't load. Until the approval policy loads, no requests are shown and you can't review.",
        "fix": "Click Try again, or reload the page."
      }
    ],
    "doc": "docs/platform/staff-admin/people/onboarding-and-profile-changes.md#approve-or-reject-a-workers-bank-super-or-emergency-contact-change",
    "checks": [
      {
        "file": "src/components/admin/Tier2StepUp.tsx",
        "text": "Settings → Security"
      },
      {
        "file": "src/components/security/MfaSettingsCard.tsx",
        "text": "Turn on two-factor authentication"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Profile Change Approvals"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Change"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Risk"
      },
      {
        "file": "src/components/hr/OnboardingReviewDrawer.tsx",
        "text": "Approve"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Approve (1 of 2)"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Approve (2 of 2)"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Reject"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Reason (shown to the worker)…"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "In cooling-off"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Takes effect"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Approved — the change applies after the 24 h cooling-off."
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Waiting for 2nd approver"
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "First approval recorded — a second Tier 2 approver with MFA must approve before the 24 h cooling-off starts."
      },
      {
        "file": "src/pages/ProfileChangeApprovals.tsx",
        "text": "Approved and applied."
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Users & Roles"
      },
      {
        "file": "supabase/migrations/20260724010000_module6b_profile_change_review_cooling_off.sql",
        "text": "Profile change request"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "A second Tier 2 approver must approve this — not the person who requested or first approved it."
      },
      {
        "file": "supabase/migrations/20261002050200_tier2_mfa_bank_super.sql",
        "text": "you cannot review your own change request"
      },
      {
        "file": "supabase/migrations/20261002050200_tier2_mfa_bank_super.sql",
        "text": "this request has already been reviewed ("
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/pages/OnboardingApprovals.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "award-cutover",
    "version": 1,
    "title": "Classify workers and cut over to SCHADS award rates",
    "summary": "Confirm each worker's SCHADS award classification, and move your organisation from provisional rates onto the award rates if it still uses them.",
    "keywords": [
      "award cutover",
      "classification",
      "schads",
      "stream",
      "pay point",
      "level",
      "confirm classification",
      "award rates",
      "load award rates"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "payroll"
    ],
    "surface": "desktop",
    "route": "/payroll?tab=award-cutover",
    "when": [
      "Know each worker's award stream, level, pay point, and whether they're full-time, part-time or casual. Levels are never filled in for you.",
      "Workers in a PRTCAS subcontractor space don't need a classification: their subcontractor pays them, never your payroll."
    ],
    "steps": [
      {
        "text": "Open Payroll from the sidebar (under Finance for company admins, under Human Resources for managers).",
        "route": "/payroll"
      },
      {
        "text": "Open the Award Cutover tab.",
        "route": "/payroll?tab=award-cutover"
      },
      {
        "text": "If the tab says No SCHADS award rates loaded, click Load award rates."
      },
      {
        "text": "If the tab says some active workers have no classification yet, click Add missing workers."
      },
      {
        "text": "In a worker's row, choose their stream in Set stream, for example SACS (community services), Home care — disability, Home care — aged or Crisis accommodation."
      },
      {
        "text": "Type their level (1 to 8) in the Level box and their pay point in the Pay point box."
      },
      {
        "text": "Choose FT / PT or Casual in Set type."
      },
      {
        "text": "Click Save in the row."
      },
      {
        "text": "Check the hourly rate in the Award rate column, then click Confirm."
      },
      {
        "text": "Repeat for each worker until the count next to Worker classifications shows every worker confirmed."
      },
      {
        "text": "If Cut over to award rates is shown, click it once every worker is confirmed."
      },
      {
        "text": "Click Confirm cutover."
      }
    ],
    "notes": [
      "\"Classification confirmed.\" — the row shows Confirmed and its boxes are greyed out. Payroll uses this classification from the next run you generate. To change it, click Reopen, which makes it provisional again.",
      "\"Cut over to award rates — {n} rates activated, {m} provisional rates retired. Payroll now prices on the award.\" — the tab now shows On SCHADS award rates, and pay runs can be generated. The provisional rates are kept for the record.",
      "\"SCHADS award rates loaded ({n} rates) and active — payroll can price on the award.\" — shown after Load award rates.",
      "The cutover counts every worker record still marked active that has no confirmed classification, including workers you have removed and workers in a PRTCAS subcontractor space. The tab's worker count leaves those workers out, so it can show every worker confirmed while the cutover is refused with \"active worker(s) have no confirmed classification\". If that happens, contact ProtectorCare support."
    ],
    "errors": [
      {
        "message": "Couldn't load the award classifications.",
        "meaning": "The tab couldn't read your workers' classifications or award rates. The reason follows the message.",
        "fix": "Reload the page. If it keeps happening, contact ProtectorCare support."
      },
      {
        "message": "No award rates could be loaded — contact support.",
        "meaning": "No award rate schedule was available to load for your organisation.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "Couldn't load award rates: {reason}",
        "meaning": "The server refused or failed to load the rates. An auditor login is refused.",
        "fix": "Sign in as a manager or admin and try again, or contact ProtectorCare support."
      },
      {
        "message": "Couldn't add the missing classifications: {reason}",
        "meaning": "The server couldn't create the missing rows.",
        "fix": "Try again, or contact ProtectorCare support."
      },
      {
        "message": "Set the {fields} first",
        "meaning": "The hover text on a greyed-out Confirm: the row is missing a stream, level, pay point or employment type.",
        "fix": "Fill in what's missing, click Save, then Confirm."
      },
      {
        "message": "Save first",
        "meaning": "The hover text on a greyed-out Confirm: you changed the row but haven't saved it.",
        "fix": "Click Save, then Confirm."
      },
      {
        "message": "no rate",
        "meaning": "There's no award rate for that stream, level, pay point and employment type, so the row can't be confirmed.",
        "fix": "Check the classification. If it's right, contact ProtectorCare support."
      },
      {
        "message": "{n} active worker(s) have no confirmed classification — confirm all before cutover",
        "meaning": "The server found active worker records without a confirmed classification.",
        "fix": "Confirm every worker on the tab and try again. If every listed worker is confirmed, see Not available below."
      },
      {
        "message": "a confirmed classification has no matching award rate — re-check before cutover",
        "meaning": "A confirmed worker's classification no longer matches an award rate.",
        "fix": "Click Reopen on that worker, correct the classification, Save and Confirm again."
      },
      {
        "message": "award rates for stream(s) [{streams}] are not verified against the current Fair Work pay guide — verify before cutover",
        "meaning": "The award rates for those streams haven't been checked against the current pay guide. There's no screen to do this.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "no dormant award rates to activate for this organisation — is it already cut over?",
        "meaning": "There are no switched-off award rates waiting to be switched on.",
        "fix": "Reload the page. If it shows On SCHADS award rates, no cutover is needed. Otherwise contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/people/payroll.md#classify-workers-and-cut-over-to-schads-award-rates",
    "checks": [
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Payroll"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Finance"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Award Cutover"
      },
      {
        "file": "src/lib/schads-cutover.ts",
        "text": "No SCHADS award rates loaded"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Load award rates"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Add missing workers"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Set stream"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "SACS (community services)"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Home care — disability"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Home care — aged"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Crisis accommodation"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Level"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Pay point"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "FT / PT"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Casual"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Set type"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Save"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Award rate"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Confirm"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Worker classifications"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Cut over to award rates"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Confirm cutover"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Confirmed"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Reopen"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Classification confirmed."
      },
      {
        "file": "src/lib/schads-cutover.ts",
        "text": "On SCHADS award rates"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Cut over to award rates —"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "rates activated,"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "provisional rates retired. Payroll now prices on the award."
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "SCHADS award rates loaded ("
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "rates) and active — payroll can price on the award."
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "active worker(s) have no confirmed classification"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Couldn't load the award classifications."
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "No award rates could be loaded — contact support."
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Couldn't load award rates:"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Couldn't add the missing classifications:"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Set the"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "first"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Save first"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "no rate"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "active worker(s) have no confirmed classification — confirm all before cutover"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "a confirmed classification has no matching award rate — re-check before cutover"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "award rates for stream(s) ["
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "] are not verified against the current Fair Work pay guide — verify before cutover"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "no dormant award rates to activate for this organisation — is it already cut over?"
      }
    ]
  },
  {
    "id": "run-payroll",
    "version": 1,
    "title": "Generate, approve and pay a payroll run",
    "summary": "Work out a pay period's wages, PAYG tax and super from SCHADS award rates, check them, lock them, then record that the workers were paid.",
    "keywords": [
      "payroll",
      "pay run",
      "payslips",
      "super",
      "approve and lock",
      "mark as paid",
      "generate payroll",
      "dry run",
      "wages"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "payroll"
    ],
    "surface": "desktop",
    "route": "/payroll",
    "when": [
      "Your organisation must be on SCHADS award rates: the Award Cutover tab shows On SCHADS award rates.",
      "Confirm each worker's classification on Award Cutover. A worker without one is priced on the level on their employee record, and if there is no level their hours aren't paid.",
      "Pick the dates of one fortnight. Tax is worked out as if every run covers a fortnight."
    ],
    "steps": [
      {
        "text": "Open Payroll from the sidebar (under Finance for company admins, under Human Resources for managers).",
        "route": "/payroll"
      },
      {
        "text": "Click Generate Payroll Run at the top of the page."
      },
      {
        "text": "Choose the first day of the period in Period Start and the last day in Period End."
      },
      {
        "text": "Click Preview (dry run — nothing saved) and check each worker's hours, leave, gross, tax, super and net."
      },
      {
        "text": "Click Create payroll run (draft — needs approval before pay)."
      },
      {
        "text": "On the Payroll Runs tab, read any warnings above the new run's entries and check the entries."
      },
      {
        "text": "Click Approve & Lock."
      },
      {
        "text": "Click Yes, approve & lock."
      },
      {
        "text": "Pay each worker's net pay from your bank."
      },
      {
        "text": "Click Mark as Paid."
      },
      {
        "text": "Click Yes, mark as paid."
      }
    ],
    "notes": [
      "\"Payroll {run} created with {n} employees\" — the run is saved as a draft and selected under Payroll Runs. Nobody has been paid.",
      "\"Payroll approved — {n} accounting bill(s) booked in Finance\" — the run is locked, and its wage, PAYG and super bills are booked in Finance. Only a manager or admin can change an entry now, with Correct, which records who, when, why and the values before and after.",
      "\"Payroll marked as paid\" — the run's status is paid, and ProtectorCare queues a payslip email to each worker who has an email address. The Payslip email column shows how each one went.",
      "You can't choose a weekly or monthly pay frequency. Every run withholds PAYG as if it covers a fortnight, so a run for a week or a month withholds the wrong amount of tax.",
      "A worker with no TFN declaration on file is taxed at resident rates with the tax-free threshold, although the worker's TFN form says the law requires the top rate without a TFN. A domain reviewer has yet to check this, so record each worker's declaration before you run payroll."
    ],
    "errors": [
      {
        "message": "{module} is not switched on",
        "meaning": "The Payroll module isn't switched on for your organisation. It is part of the Enterprise plan.",
        "fix": "Ask a company admin to switch Payroll on."
      },
      {
        "message": "Payroll can't run yet: {problem}. {next step}",
        "meaning": "Your organisation isn't on SCHADS award rates yet. The message says why: no award rates are loaded, they are loaded but not switched on, or it still prices pay on provisional rates.",
        "fix": "Open Award Cutover. Click Load award rates if none are loaded; otherwise confirm every worker and click Cut over to award rates. Then preview again."
      },
      {
        "message": "Nothing payable this period — no attendance, no paid leave, and no pending cancellation pay",
        "meaning": "No worker has a completed check-in and check-out, approved paid leave or cancellation pay owed in those dates.",
        "fix": "Check the dates in Period Start and Period End."
      },
      {
        "message": "Payroll {run} created (draft) — {n} worker(s) have hours with no SCHADS rate",
        "meaning": "Some hours couldn't be priced. They aren't paid, and the run can't be approved.",
        "fix": "Fix those workers' classifications, discard this draft, then generate the run again."
      },
      {
        "message": "Some hours could not be priced — fix them before approving",
        "meaning": "The hover text on a greyed-out Approve & Lock: the run has hours with no SCHADS rate.",
        "fix": "Fix the classifications, click Discard draft, then generate the run again."
      },
      {
        "message": "{n} worker(s) need their tax checked",
        "meaning": "Those workers have no tax file number declaration on file, declined to quote a TFN, or applied for one too long ago. Each name shows the reason.",
        "fix": "Ask them to complete the TFN declaration in the worker app, or record their paper form on Onboarding Approvals if they are listed there. Despite the message, the employee file has no place for it."
      },
      {
        "message": "Payroll approved, but the wage/tax/super bills were not found in Finance.",
        "meaning": "The run is approved and locked, but the bills weren't booked in Finance.",
        "fix": "Check Finance → Invoices before you pay the workers."
      },
      {
        "message": "Payroll was not approved: the run is no longer a draft, or you don't have permission to approve payroll.",
        "meaning": "Someone else approved or discarded the run, or your login can't approve payroll.",
        "fix": "Reload the page and check the run's status."
      },
      {
        "message": "Payroll was not marked paid: the run is not approved, or you don't have permission to pay payroll.",
        "meaning": "The run isn't approved, or your login can't change payroll.",
        "fix": "Reload the page and check the run's status."
      },
      {
        "message": "Payslip emails were not sent: {reason}",
        "meaning": "The run is marked paid, but the payslip emails couldn't be queued.",
        "fix": "Click Send or Resend in the Payslip email column for each worker."
      }
    ],
    "doc": "docs/platform/staff-admin/people/payroll.md#generate-approve-and-pay-a-payroll-run",
    "checks": [
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Award Cutover"
      },
      {
        "file": "src/lib/schads-cutover.ts",
        "text": "On SCHADS award rates"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Payroll"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Finance"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Generate Payroll Run"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Period Start"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Period End"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Preview (dry run — nothing saved)"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Create payroll run (draft — needs approval before pay)"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Payroll Runs"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Approve & Lock"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Yes, approve & lock"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Mark as Paid"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Yes, mark as paid"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "created with"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "employees"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Correct"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Payroll approved —"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "accounting bill(s) booked in Finance"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Payslip email"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Payroll marked as paid"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/lib/schads-engine.ts",
        "text": "Payroll can't run yet:"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Load award rates"
      },
      {
        "file": "src/components/client-management/SchadsCutoverTab.tsx",
        "text": "Cut over to award rates"
      },
      {
        "file": "src/lib/payroll-engine.ts",
        "text": "Nothing payable this period — no attendance, no paid leave, and no pending cancellation pay"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "created (draft) —"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "worker(s) have hours with no SCHADS rate"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Some hours could not be priced — fix them before approving"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Discard draft"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "worker(s) need their tax checked"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Onboarding Approvals"
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Payroll approved, but the wage/tax/super bills were not found in Finance."
      },
      {
        "file": "src/lib/payroll-engine.ts",
        "text": "Payroll was not approved: the run is no longer a draft, or you don't have permission to approve payroll."
      },
      {
        "file": "src/lib/payroll-engine.ts",
        "text": "Payroll was not marked paid: the run is not approved, or you don't have permission to pay payroll."
      },
      {
        "file": "src/pages/Payroll.tsx",
        "text": "Payslip emails were not sent:"
      },
      {
        "file": "src/components/payroll/PayrollCorrections.tsx",
        "text": "Send"
      },
      {
        "file": "src/components/payroll/PayslipEmailCell.tsx",
        "text": "Resend"
      }
    ]
  },
  {
    "id": "portal-request-review",
    "version": 1,
    "title": "Act on a portal request",
    "summary": "Deal with requests sent from the client, family and worker portals: approve or reject them, share a document, or grant worker portal access.",
    "keywords": [
      "portal request",
      "family request",
      "client request",
      "access request",
      "grant",
      "worker portal access",
      "document request",
      "share document",
      "statement re-send",
      "approve request",
      "decline request",
      "mark actioned",
      "job board"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/portals?tab=requests",
    "when": [
      "For a Worker portal access request, the worker's employee record must already exist, be active and have no login linked. Workers see Request Access only when no employee record matches their sign-in email, so you usually choose the record yourself.",
      "For a Document access request, the document must already be on the participant's record with a file attached.",
      "If the person asking for worker portal access doesn't have the employee role yet, a company admin needs to approve the request."
    ],
    "steps": [
      {
        "text": "Open Portals from the sidebar. It opens on the Portal Requests tab.",
        "route": "/portals?tab=requests"
      },
      {
        "text": "Stay on Pending to see the requests waiting for you, or choose Approved, Rejected, Actioned or All."
      },
      {
        "text": "Read the request's Type, Detail and Message."
      },
      {
        "text": "For a Detail update, Service request or Additional hours request, click Approve or Reject."
      },
      {
        "text": "Once you have made an approved change yourself, click Mark actioned on the request under Approved."
      },
      {
        "text": "To offer a service or extra-hours request to subcontractors instead, click Job board."
      },
      {
        "text": "Check Service, Frequency, Hours per visit, Start and Details for the coordinator, then click Send for approval."
      },
      {
        "text": "For a Document access request, click Share a document, choose the Document, add a Note to the requester (optional) if you want, and click Share."
      },
      {
        "text": "For a Statement re-send that wasn't emailed, send the statement another way, then click Mark sent, fill in How it was sent and click Mark sent."
      },
      {
        "text": "To turn down a document or statement request, click Decline, fill in Reason and click Decline."
      },
      {
        "text": "For a Worker portal access request, click Link & approve, choose the worker's record under Employee record, and click Link & approve."
      },
      {
        "text": "To turn down a worker portal access request, click Decline."
      }
    ],
    "notes": [
      "\"Request updated\" — after Approve, Reject or Mark actioned. The request moves to that status. Nothing is sent to the requester and nothing on the client's record changes.",
      "\"Shared — the requester has been told it’s in their app\" — the document is shared with the participant, the request moves to Actioned, and the requester is notified (\"Your document is ready\").",
      "\"Access granted — the worker is now linked to that employee record\" — the login is linked to the employee record, given the employee role if it had none, and the request moves to Approved.",
      "Portal Requests on its own page (/requests) has no sidebar link. Open Portals instead: its Portal Requests tab shows the same list.",
      "A manager can't finish a worker portal access request for someone who doesn't have the employee role yet: the employee record is linked but the role isn't added, the request stays under Pending, and the linked record no longer appears under Employee record, so the request can't then be approved from this page. Leave these requests to a company admin.",
      "Coordinators are notified about new requests for their participants with a link to Portal Requests or Portals, but only managers, company admins and platform admins can open those pages. When a coordinator is assigned, managers and company admins aren't notified at all. Check the Portal Requests tab regularly.",
      "The count on the Portal Requests tab, and on a manager's Portals sidebar link, includes client and family requests only, not worker portal access requests. A company admin's Portals link counts both, so the two numbers can differ. Check Pending for worker portal access requests."
    ],
    "errors": [
      {
        "message": "This request has already been dealt with.",
        "meaning": "Someone else closed the request while you had it open.",
        "fix": "Refresh the page; the request is under its new status."
      },
      {
        "message": "That request no longer exists.",
        "meaning": "The request was removed.",
        "fix": "Refresh the page."
      },
      {
        "message": "Only managers, admins and the participant’s coordinator can share documents.",
        "meaning": "Your login isn't a manager or company admin, or the participant's assigned coordinator.",
        "fix": "Ask a manager or company admin to do it."
      },
      {
        "message": "That document has no file to share yet.",
        "meaning": "The document on the record is a placeholder with no uploaded file, or its file isn't stored in this participant's own document folder.",
        "fix": "Upload the file to the participant's record, then share it."
      },
      {
        "message": "That document isn’t on this participant’s record.",
        "meaning": "The chosen document belongs to another record or has been removed.",
        "fix": "Close the box and choose again."
      },
      {
        "message": "No documents are filed for this participant. Upload it under Client Management → Documents first, then share it here.",
        "meaning": "Nothing with a file is on the participant's record.",
        "fix": "Upload the document to the participant's record, then come back and share it."
      },
      {
        "message": "Couldn’t load this participant’s documents.",
        "meaning": "The list of documents didn't load.",
        "fix": "Click Try again."
      },
      {
        "message": "This request is already on the job board.",
        "meaning": "The request was already sent to the job board and the listing is still open.",
        "fix": "Nothing to do; the support coordinator decides the listing."
      },
      {
        "message": "Hours per visit must be between 0 and 24.",
        "meaning": "The Hours per visit box holds a number outside that range, so Send for approval stays greyed out.",
        "fix": "Type a number of hours greater than 0 and no more than 24, or leave the box empty."
      },
      {
        "message": "No unlinked employee records available. Create the employee in HR first, then approve this request.",
        "meaning": "Every active employee record already has a login linked.",
        "fix": "Add the worker as an employee first, then approve the request."
      },
      {
        "message": "This request records no requesting user, so it can't be linked automatically.",
        "meaning": "The request doesn't say which login asked for access.",
        "fix": "Decline it and ask the worker to request access again from the Worker Portal."
      },
      {
        "message": "Linked to the employee record, but the employee role could not be granted: {reason} A company admin needs to add it before this request is approved.",
        "meaning": "Only company admins and platform admins can add a role. The employee record is now linked to the login, but the login has no employee role and the request stays under Pending.",
        "fix": "Ask a company admin to give that login the employee role. Because the record is now linked, it no longer appears in the Employee record list."
      },
      {
        "message": "{message} Nothing was changed — decline this request.",
        "meaning": "The person signed in with an auditor login, which can't hold any other role.",
        "fix": "Decline the request. The person needs a separate login for staff work."
      },
      {
        "message": "{reason} The link to the employee record was undone — decline this request.",
        "meaning": "The server refused to give the employee role to an auditor login, so the link was taken off again.",
        "fix": "Decline the request. The person needs a separate login for staff work."
      },
      {
        "message": "Couldn't check the requester's current roles: {error}",
        "meaning": "The check of the requester's roles failed, so nothing was changed.",
        "fix": "Try again."
      }
    ],
    "doc": "docs/platform/staff-admin/people/portals-and-access-requests.md#act-on-a-portal-request",
    "checks": [
      {
        "file": "src/pages/Requests.tsx",
        "text": "Worker portal access"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Request Access"
      },
      {
        "file": "src/lib/portal-requests.ts",
        "text": "Document access"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Portals"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Portal Requests"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Pending"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Approved"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Rejected"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Actioned"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "All"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Type"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Detail"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Message"
      },
      {
        "file": "src/lib/portal-requests.ts",
        "text": "Detail update"
      },
      {
        "file": "src/lib/portal-requests.ts",
        "text": "Service request"
      },
      {
        "file": "src/lib/portal-requests.ts",
        "text": "Additional hours"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Approve"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Reject"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Mark actioned"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Job board"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Service"
      },
      {
        "file": "src/components/job-board/SendToJobBoardDialog.tsx",
        "text": "Frequency"
      },
      {
        "file": "src/components/job-board/SendToJobBoardDialog.tsx",
        "text": "Hours per visit"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Start"
      },
      {
        "file": "src/components/job-board/SendToJobBoardDialog.tsx",
        "text": "Details for the coordinator"
      },
      {
        "file": "src/components/job-board/SendToJobBoardDialog.tsx",
        "text": "Send for approval"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Share a document"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Document"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Note to the requester (optional)"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Share"
      },
      {
        "file": "src/lib/portal-requests.ts",
        "text": "Statement re-send"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Mark sent"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "How it was sent"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Decline"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Reason"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Link &amp; approve"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Employee record"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Request updated"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Shared — the requester has been told it’s in their app"
      },
      {
        "file": "supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql",
        "text": "Your document is ready"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Access granted — the worker is now linked to that employee record"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "This request has already been dealt with."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "That request no longer exists."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Only managers, admins and the participant’s coordinator can share documents."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "That document has no file to share yet."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "That document isn’t on this participant’s record."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "No documents are filed for this participant. Upload it under Client Management → Documents first, then share it here."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Couldn’t load this participant’s documents."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Try again"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "This request is already on the job board."
      },
      {
        "file": "src/components/job-board/SendToJobBoardDialog.tsx",
        "text": "Hours per visit must be between 0 and 24."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "No unlinked employee records available. Create the employee in HR first, then approve this request."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "This request records no requesting user, so it can't be linked automatically."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Linked to the employee record, but the employee role could not be granted:"
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "A company admin needs to add it before this request is approved."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Nothing was changed — decline this request."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "The link to the employee record was undone — decline this request."
      },
      {
        "file": "src/pages/Requests.tsx",
        "text": "Couldn't check the requester's current roles:"
      }
    ]
  },
  {
    "id": "portal-access-manage",
    "version": 1,
    "title": "Invite, suspend or remove portal and worker-app access",
    "summary": "Invite people to the worker app or client portal, and suspend, reactivate or remove their access without changing their employee or client record.",
    "keywords": [
      "portal access",
      "suspend",
      "reactivate",
      "remove access",
      "family portal",
      "client portal",
      "worker app access",
      "invite client",
      "revoke access",
      "sign out phone",
      "invite to portal"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/portals",
    "when": [
      "On the Worker portal tab, Suspend and Remove appear only on a row that shows Active and whose phone app is set up.",
      "To invite a client, their record needs an email address.",
      "Family members are invited from the client record: \"Portal access for a client and their consented family is set up from the client record (Client Management → the client → Family Portal).\""
    ],
    "steps": [
      {
        "text": "Open Portals from the sidebar.",
        "route": "/portals"
      },
      {
        "text": "Open the tab for the portal: Worker portal, Client portal or Family portal."
      },
      {
        "text": "Find the person in the list and check their Status and Access."
      },
      {
        "text": "To invite a client whose row shows No access, click Invite."
      },
      {
        "text": "To invite a worker to the phone app, click Invite to mobile on their row. It can read Mobile: Resend invite when an invite is already waiting."
      },
      {
        "text": "To see everyone on the Worker portal or Client portal tab who can still be invited, click the + Invite to button at the top of the tab (it ends with the portal's name), then use the button on each person's row."
      },
      {
        "text": "To pause someone's access, click Suspend."
      },
      {
        "text": "To give suspended access back, click Reactivate."
      },
      {
        "text": "To take a worker's app access or a client's portal access away, click Remove."
      },
      {
        "text": "In the box that asks whether to remove their access, click Remove access."
      }
    ],
    "notes": [
      "\"{name}’s {portal} access is suspended — {how} until reactivated\" — {portal} is worker app or client portal. For a worker, {how} reads \"signed out on every phone\"; for a client, \"they can’t sign in\". The row shows Suspended. A client whose login is also a staff or family login can still sign in, but no longer sees their own client record.",
      "\"{name} can use the {portal} again\" — after Reactivate. A worker keeps their PIN while suspended, so they sign in on the phone again with it.",
      "\"{name}’s {portal} access removed — send a new invite to restore it\" — a worker's row then offers Invite to mobile; a client's row shows No access and Invite.",
      "Portals can't suspend or remove phone-app access for a worker who has no sign-in linked to their employee record, which includes workers who only use the phone app with a PIN. Their row shows No access and offers only the phone-app invite button. Contact ProtectorCare support to cut off their access.",
      "\"Portal invite sent to {name}\" also appears when the client's email already had a login. In that case the existing login is linked and no invitation email is sent, so let the client know to sign in with the login they already have.",
      "Suspend and Remove on the Worker portal tab stop the phone app only. A worker whose login is linked to their employee record can still sign in on the web and open the Worker Portal while their login holds the employee role, even though their row shows Suspended. To stop that too, ask a company admin to remove the employee role from their login."
    ],
    "errors": [
      {
        "message": "Only managers and admins can change portal access.",
        "meaning": "Your login isn't a manager, company admin or platform admin of this organisation.",
        "fix": "Ask a manager or company admin to do it."
      },
      {
        "message": "Read-only access — changes aren’t allowed.",
        "meaning": "You are signed in with read-only access.",
        "fix": "Ask a manager or company admin to do it."
      },
      {
        "message": "This client has no portal login to suspend.",
        "meaning": "The client's login was removed or never linked.",
        "fix": "Refresh the page. To give them access, click Invite."
      },
      {
        "message": "That record isn’t in your organisation (it may have been deleted).",
        "meaning": "The employee or client record was removed.",
        "fix": "Refresh the page."
      },
      {
        "message": "Portal access couldn’t be changed — please try again.",
        "meaning": "The change failed for another reason.",
        "fix": "Try again. If it keeps failing, contact ProtectorCare support."
      },
      {
        "message": "{name}’s {portal} access was already suspended",
        "meaning": "Someone else suspended it first. Nothing changed.",
        "fix": "Refresh the page."
      },
      {
        "message": "{name}’s {portal} access wasn’t suspended — nothing changed",
        "meaning": "The access had already been reactivated.",
        "fix": "Refresh the page."
      },
      {
        "message": "Unexpected answer from the server ({result}) — refresh to check {name}’s access",
        "meaning": "The server's reply wasn't one the page knows.",
        "fix": "Refresh the page and check the row's Status."
      },
      {
        "message": "Supabase Auth could not invite {email}: {reason}",
        "meaning": "The sign-in service refused the invitation and no existing login has that email.",
        "fix": "Check the email address on the client record, then try again."
      },
      {
        "message": "{email} belongs to an auditor login. Auditor logins stay read-only and can't be given portal access — use a different email address.",
        "meaning": "The client's email is used by an auditor login. The client record is left as it was.",
        "fix": "Put a different email address on the client record, then invite again."
      },
      {
        "message": "The portal invite could not be sent",
        "meaning": "The invite failed and no reason came back, or the server couldn't be reached.",
        "fix": "Check your connection and try again."
      },
      {
        "message": "Couldn't load portal users: {message}",
        "meaning": "The list for this tab didn't load.",
        "fix": "Refresh the page."
      }
    ],
    "doc": "docs/platform/staff-admin/people/portals-and-access-requests.md#invite-suspend-or-remove-portal-and-worker-app-access",
    "checks": [
      {
        "file": "src/pages/Portals.tsx",
        "text": "Worker portal"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Suspend"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Remove"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Active"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Portals"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Client portal"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Family portal"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Status"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Access"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "No access"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Invite"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Invite to mobile"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Mobile: Resend invite"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "+ Invite to"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Reactivate"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Remove access"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Suspended"
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "access is suspended —"
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "until reactivated"
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "signed out on every phone"
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "they can’t sign in"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "can use the"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "again"
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "access removed — send a new invite to restore it"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Portal invite sent to"
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "Only managers and admins can change portal access."
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "Read-only access — changes aren’t allowed."
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "This client has no portal login to suspend."
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "That record isn’t in your organisation (it may have been deleted)."
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "Portal access couldn’t be changed — please try again."
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "access was already suspended"
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "access wasn’t suspended — nothing changed"
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "Unexpected answer from the server ("
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": ") — refresh to check"
      },
      {
        "file": "src/lib/portal-access.ts",
        "text": "’s access"
      },
      {
        "file": "supabase/functions/portal-invite/index.ts",
        "text": "Supabase Auth could not invite"
      },
      {
        "file": "supabase/functions/portal-invite/index.ts",
        "text": "belongs to an auditor login. Auditor logins stay read-only and can't be given portal access — use a different email address."
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "The portal invite could not be sent"
      },
      {
        "file": "src/pages/Portals.tsx",
        "text": "Couldn't load portal users:"
      }
    ]
  },
  {
    "id": "add-qualification",
    "version": 1,
    "title": "Add or renew a worker's qualification",
    "summary": "Record a qualification such as First Aid, Police Check or NDIS Worker Screening on a worker's profile, with its expiry date and certificate.",
    "keywords": [
      "qualification",
      "first aid",
      "police check",
      "wwcc",
      "screening",
      "renew",
      "certificate",
      "expiry"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "hr"
    ],
    "surface": "desktop",
    "route": "/hr",
    "when": [
      "Have the expiry date to hand: every qualification needs one.",
      "To attach the certificate, have it as a PDF, JPG, PNG or HEIC file of 10 MB or less.",
      "For a Police Check, know which state issued it."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Human Resources, open Employees.",
        "route": "/hr"
      },
      {
        "text": "On the Employees tab, click the worker's name."
      },
      {
        "text": "Open the Qualifications tab."
      },
      {
        "text": "Click Add qualification, or the pencil icon on the row of the qualification you are renewing."
      },
      {
        "text": "Choose the Qualification type. If the one you need isn't in the list, switch on Show all types."
      },
      {
        "text": "Enter the Expiry date."
      },
      {
        "text": "If Issuing state is marked with an asterisk, choose the state that issued it."
      },
      {
        "text": "Fill in Qualification number, Issue date and Notes if you have them."
      },
      {
        "text": "To attach the certificate, choose the file under Document (PDF, JPG, PNG, HEIC — max 10MB). When you renew, choose the file again even if Existing document attached is shown."
      },
      {
        "text": "Click Save."
      }
    ],
    "notes": [
      "\"Qualification saved\" — the dialog closes and the qualification is listed with its expiry date and a status: Valid, Expires soon (30 days or less), Expires this week or Expired.",
      "If you chose a file, View on its row opens it. If you didn't, the row shows No document, even when the record you renewed had a certificate.",
      "The qualification now counts for the roster check, and it appears in the Compliance register with its expiry date.",
      "Workers can't add a qualification from the web Worker Portal. They upload it from the phone app, or you add it here.",
      "Renewing doesn't keep the old certificate. The dialog shows Existing document attached, but the renewed record has no document unless you choose the file again."
    ],
    "errors": [
      {
        "message": "File too large — max 10MB",
        "meaning": "The file is bigger than 10 MB, so it isn't attached.",
        "fix": "Choose a smaller file, for example a compressed scan."
      },
      {
        "message": "Use PDF, JPG, PNG or HEIC",
        "meaning": "The file is another type, so it isn't attached.",
        "fix": "Save or scan the certificate as a PDF, JPG, PNG or HEIC file."
      },
      {
        "message": "Qualification saved, but the document upload failed. Try editing to retry.",
        "meaning": "The qualification is saved, but without its certificate.",
        "fix": "Click the pencil icon on its row, choose the file again and click Save."
      },
      {
        "message": "Only managers or admins may modify employee qualifications",
        "meaning": "Your login isn't a manager, company admin or platform admin.",
        "fix": "Ask a manager or company admin to add it."
      },
      {
        "message": "Could not save qualification",
        "meaning": "The qualification wasn't saved and no reason came back.",
        "fix": "Try again. If it keeps happening, contact ProtectorCare support."
      },
      {
        "message": "Could not open document",
        "meaning": "The certificate couldn't be opened from View.",
        "fix": "Reload the page and click View again."
      }
    ],
    "doc": "docs/platform/staff-admin/people/qualifications-and-screening.md#add-or-renew-a-workers-qualification",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Employees"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Qualifications"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Add qualification"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Qualification type"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Show all types"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Expiry date"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Issuing state"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Qualification number"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Issue date"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Notes"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Document (PDF, JPG, PNG, HEIC — max 10MB)"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Existing document attached"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Save"
      },
      {
        "file": "src/lib/qualification-status.ts",
        "text": "Valid"
      },
      {
        "file": "src/lib/qualification-status.ts",
        "text": "Expires soon"
      },
      {
        "file": "src/lib/qualification-status.ts",
        "text": "Expires this week"
      },
      {
        "file": "src/lib/qualification-status.ts",
        "text": "Expired"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Qualification saved"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "View"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "No document"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Compliance register"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "File too large — max 10MB"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Use PDF, JPG, PNG or HEIC"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Qualification saved, but the document upload failed. Try editing to retry."
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "Only managers or admins may modify employee qualifications"
      },
      {
        "file": "src/hooks/use-employee-qualifications.ts",
        "text": "Could not save qualification"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Could not open document"
      }
    ]
  },
  {
    "id": "fix-cannot-roster",
    "version": 1,
    "title": "Fix \"Cannot roster …\": add the missing checks",
    "summary": "Find out which check stopped a worker being rostered, then add or renew it so you can save the shift.",
    "keywords": [
      "cannot roster",
      "blocked",
      "roster gate",
      "required qualifications",
      "override",
      "screening gate",
      "expired qualifications"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "hr"
    ],
    "surface": "desktop",
    "route": "/hr",
    "lead": "There is no override for these checks in the Schedule. Add or renew what is missing, fix the screening, or choose another worker.",
    "when": [
      "Note the message: it names the worker and each check that is missing or expired, or says it comes from the screening gate.",
      "Have the worker's current certificate, or their screening check details, to hand."
    ],
    "steps": [
      {
        "text": "Read the message to see which checks are missing or expired."
      },
      {
        "text": "For a qualification, open Employees under Human Resources.",
        "route": "/hr"
      },
      {
        "text": "Click the worker's name, then open the Qualifications tab."
      },
      {
        "text": "Click Add qualification and choose the Qualification type the message names."
      },
      {
        "text": "Enter the new Expiry date and click Save."
      },
      {
        "text": "For a screening gate message, open Worker Docs and record the worker's current screening result.",
        "route": "/client-management?tab=doc_compliance"
      },
      {
        "text": "Go back to the shift and save it again."
      }
    ],
    "notes": [
      "\"Shift created\" or \"Shift updated\" — once nothing is missing or expired, the shift saves with the worker on it.",
      "Only employees already on file when qualification tracking began had a 14-day grace period, shown as Add qualifications before a date on their profile. New employees have no grace period, so add their First Aid, Police Check and, in an NDIS organisation, NDIS Worker Screening before you roster them.",
      "The screening gate's reason always says the worker's \"NDIS screening clearance is barred, suspended, excluded or expired\", even in an aged-care organisation where the record is a police certificate."
    ],
    "errors": [
      {
        "message": "Cannot roster {name}: missing qualifications: {list}",
        "meaning": "The worker has no current record of the listed checks. The list uses system names: first_aid is First Aid, police_check is Police Check and ndis_worker_screening is NDIS Worker Screening.",
        "fix": "Add each listed qualification on the worker's Qualifications tab, then save the shift again."
      },
      {
        "message": "Cannot roster {name}: expired qualifications: {list}",
        "meaning": "The expiry date of each listed check has passed. Each item shows the date it expired.",
        "fix": "Add the renewed qualification with its new expiry date, then save the shift again."
      },
      {
        "message": "Cannot roster this worker: {reason} (screening gate — no role may override; renew the document or choose another worker)",
        "meaning": "The worker's screening record shows barred, suspended, excluded or expired, or a compliance document that blocks shifts is unchecked, invalid or expired. Nobody can override this.",
        "fix": "If the register now shows the worker as cleared, record a new verification on Worker Docs. If a document is the cause, tick it off or have it renewed on the worker's Documents tab. Otherwise choose another worker."
      },
      {
        "message": "Cannot roster this worker on that date: {reason}.",
        "meaning": "You moved an assigned shift to a date the worker's screening doesn't cover.",
        "fix": "Fix the screening as above, keep the original date, or choose another worker."
      }
    ],
    "doc": "docs/platform/staff-admin/people/qualifications-and-screening.md#fix-cannot-roster--add-the-missing-checks",
    "checks": [
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Employees"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Qualifications"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Add qualification"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Qualification type"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Expiry date"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Save"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Worker Docs"
      },
      {
        "file": "src/components/schedule/ShiftFormDialog.tsx",
        "text": "Shift created"
      },
      {
        "file": "src/components/schedule/ShiftFormDialog.tsx",
        "text": "Shift updated"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Add qualifications before"
      },
      {
        "file": "supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql",
        "text": "NDIS screening clearance is barred, suspended, excluded or expired"
      },
      {
        "file": "supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql",
        "text": "Cannot roster"
      },
      {
        "file": "supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql",
        "text": ": missing qualifications:"
      },
      {
        "file": "supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql",
        "text": ": expired qualifications:"
      },
      {
        "file": "supabase/migrations/20260906180000_phaseC1_screening_hard_gate.sql",
        "text": "Cannot roster this worker:"
      },
      {
        "file": "supabase/migrations/20260906180000_phaseC1_screening_hard_gate.sql",
        "text": "(screening gate — no role may override; renew the document or choose another worker)"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Documents"
      },
      {
        "file": "src/components/schedule/ShiftFormDialog.tsx",
        "text": "Cannot roster this worker on that date:"
      }
    ]
  },
  {
    "id": "record-screening",
    "version": 1,
    "title": "Record an NDIS Worker Screening result",
    "summary": "Record what the screening register shows for a worker, so the roster check uses their current screening state.",
    "keywords": [
      "screening",
      "ndiswsd",
      "worker screening",
      "cleared",
      "police check",
      "register",
      "suspended",
      "clearance"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "client-management"
    ],
    "surface": "desktop",
    "route": "/client-management?tab=doc_compliance",
    "when": [
      "Check the worker on the official register first: the NDIS Worker Screening Database, or for aged care their police certificate or NDIS Worker Screening clearance.",
      "For a cleared worker, have the check number (or certificate or clearance number) and its expiry date.",
      "Only active employees are listed. In an NDIS organisation, the worker also needs an NDIS Worker Screening qualification on their Qualifications tab: this record doesn't add one."
    ],
    "steps": [
      {
        "text": "Open Client Management and choose Worker Docs under Operations.",
        "route": "/client-management?tab=doc_compliance"
      },
      {
        "text": "In the list at the top right, choose National Disability for an NDIS worker or Aged Care for an aged-care worker."
      },
      {
        "text": "Scroll down to Worker screening and click Record NDISWSD verification (NDIS) or Record a screening verification (aged care)."
      },
      {
        "text": "Choose the Worker."
      },
      {
        "text": "In State shown by the register, choose the state the register shows."
      },
      {
        "text": "For Cleared, enter the Check number (or Certificate / clearance number) and the Expiry."
      },
      {
        "text": "Add the Application number and Notes if you have them."
      },
      {
        "text": "Click Record."
      }
    ],
    "notes": [
      "\"Verification recorded — the roster gate applies it immediately\" — the worker's badge under Worker screening shows the new state.",
      "A barred, suspended, excluded or expired state, or a clearance past its expiry date, stops the worker being rostered straight away.",
      "Each verification is kept in the worker's screening history and in the audit log.",
      "A document the worker uploads on the Documents tab of the web Worker Portal doesn't record their screening. Record the result here, and keep their qualifications current."
    ],
    "errors": [
      {
        "message": "Choose the worker",
        "meaning": "You clicked Record without choosing a worker.",
        "fix": "Choose the worker in Worker."
      },
      {
        "message": "A CLEARED verification needs the NDISWSD check number and expiry date",
        "meaning": "You chose Cleared in the NDIS view without a check number or expiry date.",
        "fix": "Enter both from the register."
      },
      {
        "message": "A CLEARED verification needs the certificate/clearance number and its expiry date",
        "meaning": "You chose Cleared in the aged-care view without a number or expiry date.",
        "fix": "Enter both from the certificate or clearance."
      },
      {
        "message": "only tenant staff may record a screening verification",
        "meaning": "Your login isn't a manager, company admin or platform admin.",
        "fix": "Ask a manager or company admin."
      },
      {
        "message": "worker not found in your organisation",
        "meaning": "The worker isn't in your organisation.",
        "fix": "Reload the page and choose the worker again."
      }
    ],
    "doc": "docs/platform/staff-admin/people/qualifications-and-screening.md#record-an-ndis-worker-screening-result",
    "checks": [
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Qualifications"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Worker Docs"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Operations"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "National Disability"
      },
      {
        "file": "src/hooks/use-employee-qualifications.ts",
        "text": "Aged Care"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "Worker screening"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "Record NDISWSD verification"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "Record a screening verification"
      },
      {
        "file": "src/hooks/use-employee-qualifications.ts",
        "text": "Worker"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "State shown by the register"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "Cleared"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "Check number"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "Certificate / clearance number"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Expiry"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "Application number"
      },
      {
        "file": "src/components/employees/QualificationDialog.tsx",
        "text": "Notes"
      },
      {
        "file": "src/pages/EmployeeProfile.tsx",
        "text": "Record"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "Verification recorded — the roster gate applies it immediately"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "Choose the worker"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "A CLEARED verification needs the NDISWSD check number and expiry date"
      },
      {
        "file": "src/components/ScreeningRecordsPanel.tsx",
        "text": "A CLEARED verification needs the certificate/clearance number and its expiry date"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "only tenant staff may record a screening verification"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "worker not found in your organisation"
      }
    ]
  },
  {
    "id": "chase-compliance",
    "version": 1,
    "title": "Chase an expiring qualification or escalate a blocked worker",
    "summary": "Send a worker a reminder to renew an expiring item, or tell your company admins about a worker who is blocked from the roster.",
    "keywords": [
      "expiring",
      "compliance register",
      "chase",
      "remind",
      "escalate",
      "blocked",
      "renewal"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "compliance-docs"
    ],
    "surface": "desktop",
    "route": "/ops/compliance",
    "when": [
      "The Compliance Docs module must be switched on: the register runs on it.",
      "A reminder reaches a worker only through a web login linked to their employee record. A worker who uses only the phone app gets nothing, so contact them directly."
    ],
    "steps": [
      {
        "text": "Open the Compliance register.",
        "route": "/ops/compliance"
      },
      {
        "text": "Find the worker's row. Rows that block rostering come first, then the soonest expiry."
      },
      {
        "text": "Click Chase renewal or Remind to send the worker a reminder."
      },
      {
        "text": "On a Blocked from roster row, click Escalate to notify your organisation's company admins."
      }
    ],
    "notes": [
      "\"Reminder sent to {worker} in the app\" — the worker gets a notification on their web login asking them to upload the renewal.",
      "\"{worker} has no app login yet — reminder recorded; contact them directly.\" — the worker has no web login linked to their employee record, so nothing reached them, even if they use the phone app. Contact them yourself.",
      "\"Escalated — {n} admin{s} notified\" — each company admin other than you gets a \"Compliance escalation: {worker}\" notification that links to the register. If there is no other company admin, you see \"Escalation recorded — no other admin to notify\".",
      "The register never marks a qualification Blocked from roster, even an expired First Aid, Police Check or NDIS Worker Screening that stops rostering. Its row shows Expired with Chase renewal, so Escalate isn't offered for it.",
      "A reminder reaches a worker only through a web login linked to their employee record. The phone app has no notifications, so a worker who uses only the phone app with a PIN gets nothing, and the message says they have \"no app login\" even though they use the app. Contact them directly. For a qualification, a company admin can also switch on expiry emails."
    ],
    "errors": [
      {
        "message": "Only managers can do this.",
        "meaning": "Your login isn't a manager, company admin or platform admin.",
        "fix": "Ask a manager or company admin."
      },
      {
        "message": "That record is no longer available.",
        "meaning": "The item was removed or replaced after the page loaded.",
        "fix": "Reload the page."
      },
      {
        "message": "Couldn't load this section: {message}",
        "meaning": "The register didn't load.",
        "fix": "Reload the page."
      },
      {
        "message": "No screening records, qualifications or compliance documents with an expiry yet.",
        "meaning": "Nothing with an expiry is on file for your active workers.",
        "fix": "Add qualifications on the employee profile, or record screening results on Worker Docs."
      }
    ],
    "doc": "docs/platform/staff-admin/people/qualifications-and-screening.md#chase-an-expiring-qualification-or-escalate-a-blocked-worker",
    "checks": [
      {
        "file": "src/lib/modules.ts",
        "text": "Compliance Docs"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Compliance register"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Chase renewal"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Remind"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Blocked from roster"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Escalate"
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "Reminder sent to"
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "in the app"
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "has no app login yet — reminder recorded; contact them directly."
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "Escalated —"
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "admin"
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "notified"
      },
      {
        "file": "supabase/migrations/20260928120000_provider_workspace.sql",
        "text": "Compliance escalation:"
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "Escalation recorded — no other admin to notify"
      },
      {
        "file": "src/lib/qualification-status.ts",
        "text": "Expired"
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "no app login"
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "Only managers can do this."
      },
      {
        "file": "src/hooks/use-provider-workspace.ts",
        "text": "That record is no longer available."
      },
      {
        "file": "src/components/provider/DesignTable.tsx",
        "text": "Couldn’t load this section:"
      },
      {
        "file": "src/pages/provider/ComplianceRegister.tsx",
        "text": "No screening records, qualifications or compliance documents with an expiry yet."
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Worker Docs"
      }
    ]
  },
  {
    "id": "approve-manual-hours",
    "version": 1,
    "title": "Approve or decline a worker's manual hours entry",
    "summary": "Approve or decline hours a worker adds by hand in the phone app, for example when they forgot to check in or out.",
    "keywords": [
      "manual entry",
      "manual hours",
      "hours",
      "correction",
      "timesheet correction",
      "forgot to check out",
      "forgot to check in",
      "decline entry"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin/timesheet-approvals",
    "when": [
      "The worker has added the entry in the phone app. An entry is for today or one of the previous 28 days, and covers at most 16 hours.",
      "If the times fall around a shift rostered to the worker that day, the entry is already linked to that shift and its client. Otherwise you choose the client when you approve."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Human Resources, open Timesheet Approvals.",
        "route": "/admin/timesheet-approvals"
      },
      {
        "text": "Scroll down to the Manual entries card. Each row shows the worker, the day, the times and the hours."
      },
      {
        "text": "If the row doesn't say it is linked to that day's shift, choose the client in Client worked for."
      },
      {
        "text": "To leave a note for the worker, type it in Note (optional)."
      },
      {
        "text": "Click Approve, or click Decline to turn the entry down."
      }
    ],
    "notes": [
      "\"Entry approved — added to the worker's hours.\" — a check-in record is created for those hours, with the client and your note, and the entry leaves the card. A worker with a web login also gets a \"Timesheet entry approved\" notification.",
      "\"Entry declined.\" — the entry leaves the card. A worker with a web login gets a \"Timesheet entry declined\" notification that includes your note.",
      "A new entry also sends managers and admins a \"Timesheet correction\" notification, but its link leads to a page that doesn't exist. Open Timesheet Approvals from the sidebar instead."
    ],
    "errors": [
      {
        "message": "No manual entries waiting.",
        "meaning": "No entry is waiting for a decision.",
        "fix": "Nothing to do."
      },
      {
        "message": "you cannot review your own entry",
        "meaning": "The entry is your own.",
        "fix": "Ask another manager or admin to review it."
      },
      {
        "message": "already reviewed",
        "meaning": "Someone else has already approved or declined the entry.",
        "fix": "Reload the page."
      },
      {
        "message": "not allowed",
        "meaning": "Your login isn't a manager or admin of the worker's organisation.",
        "fix": "Ask a company admin."
      },
      {
        "message": "client not found",
        "meaning": "The client you chose isn't in the worker's organisation any more.",
        "fix": "Choose another client."
      },
      {
        "message": "entry not found",
        "meaning": "The entry no longer exists.",
        "fix": "Reload the page."
      }
    ],
    "doc": "docs/platform/staff-admin/people/timesheets-leave-and-attendance.md#approve-or-decline-a-workers-manual-hours-entry",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/pages/TimesheetApprovals.tsx",
        "text": "Timesheet Approvals"
      },
      {
        "file": "src/components/ManualTimesheetReview.tsx",
        "text": "Manual entries"
      },
      {
        "file": "src/components/ManualTimesheetReview.tsx",
        "text": "Client worked for"
      },
      {
        "file": "src/components/ManualTimesheetReview.tsx",
        "text": "Note (optional)"
      },
      {
        "file": "src/pages/TimesheetApprovals.tsx",
        "text": "Approve"
      },
      {
        "file": "src/components/ManualTimesheetReview.tsx",
        "text": "Decline"
      },
      {
        "file": "src/components/ManualTimesheetReview.tsx",
        "text": "Entry approved — added to the worker’s hours."
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "Timesheet entry approved"
      },
      {
        "file": "src/components/ManualTimesheetReview.tsx",
        "text": "Entry declined."
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "Timesheet entry declined"
      },
      {
        "file": "supabase/migrations/20261028150000_resync_function_text_to_repo.sql",
        "text": "Timesheet correction"
      },
      {
        "file": "src/components/ManualTimesheetReview.tsx",
        "text": "No manual entries waiting."
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "you cannot review your own entry"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "already reviewed"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "not allowed"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "client not found"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "entry not found"
      }
    ]
  }
];
