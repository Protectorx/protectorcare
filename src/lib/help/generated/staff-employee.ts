// GENERATED FILE — do not edit. Built from docs/platform/staff-employee/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- staff-employee
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "request-time-off",
    "version": 1,
    "title": "Request leave from the back office",
    "summary": "Ask for annual, sick, personal or unpaid leave on the Time Off page in the back office.",
    "keywords": [
      "leave",
      "time off",
      "annual leave",
      "sick",
      "sick leave",
      "personal leave",
      "unpaid leave",
      "leave request",
      "request leave"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager",
      "employee",
      "viewer"
    ],
    "modules": [
      "time-off"
    ],
    "surface": "desktop",
    "route": "/time-off",
    "when": [
      "Your organisation has the Leave Management module switched on.",
      "Your login is linked to your staff record. This happens when you sign in, if your organisation has a staff record for you in HR with the email address you sign in with."
    ],
    "steps": [
      {
        "text": "Open the Time Off page.",
        "route": "/time-off"
      },
      {
        "text": "Click New Request."
      },
      {
        "text": "In Employee, choose the person the leave is for. Unless you're a manager or admin, the only name in the list is your own."
      },
      {
        "text": "In Type, choose Annual, Sick, Personal or Unpaid. It starts on Annual."
      },
      {
        "text": "Choose the Start Date and the End Date."
      },
      {
        "text": "If you like, type a Reason."
      },
      {
        "text": "Click Submit."
      }
    ],
    "notes": [
      "A message confirms that the leave request was created, and the form closes.",
      "The request is at the top of the list with the status pending. A manager, company admin or platform admin approves or rejects it.",
      "The tick and cross beside a pending request are for those reviewers. With a linked staff record, clicking the tick on your own request is refused. If you click the cross, your request is marked rejected straight away and can't be reopened, so you would need to make a new request.",
      "The Time Off page has no family and domestic violence leave type. Employees can choose it on the Worker Portal's Leave tab, whose list of leave types differs from this page's. The sidebar link is named Leave Management but opens a page titled Time Off, and employees and viewers have no sidebar link to it. There is no way to withdraw a request. When your login isn't linked to a staff record, the empty Employee list says \"No employees yet — add one in HR first\", which reads as if your organisation has no staff. The real cause is the missing link to your staff record."
    ],
    "errors": [
      {
        "message": "Select an employee",
        "meaning": "No name was chosen in Employee.",
        "fix": "Choose the person the leave is for in Employee."
      },
      {
        "message": "No employees yet — add one in HR first",
        "meaning": "The Employee list is empty: your login isn't linked to a staff record.",
        "fix": "Ask a manager or company admin to add a staff record for you in HR with the email address you sign in with, then sign in again."
      },
      {
        "message": "Start date is required",
        "meaning": "Start Date is empty.",
        "fix": "Choose a start date."
      },
      {
        "message": "End date is required",
        "meaning": "End Date is empty.",
        "fix": "Choose an end date."
      },
      {
        "message": "End date must be on or after start date",
        "meaning": "The end date is before the start date.",
        "fix": "Choose an end date on or after the start date."
      },
      {
        "message": "You don't have permission to {action} this {item}. Ask an administrator for access.",
        "meaning": "You clicked the tick on your own request. A login linked to a staff record can't approve leave unless it is a manager, company admin or platform admin.",
        "fix": "Leave the request for a reviewer."
      }
    ],
    "doc": "docs/platform/staff-employee/what-you-can-open.md#request-leave-from-the-back-office",
    "checks": [
      {
        "file": "src/lib/modules.ts",
        "text": "Leave Management"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "New Request"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Employee"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Type"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "Annual"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "Sick"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Personal"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "Unpaid"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "Start Date"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "End Date"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "Reason"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Submit"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "pending"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "rejected"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Leave"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "No employees yet — add one in HR first"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "Select an employee"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "Start date is required"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "End date is required"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "End date must be on or after start date"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "You don't have permission to"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "this"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": ". Ask an administrator for access."
      }
    ]
  },
  {
    "id": "attendance-check-in",
    "version": 1,
    "title": "Check in and out on Attendances",
    "summary": "Record when you start and finish work on the Attendances page, a simple check-in and check-out log.",
    "keywords": [
      "attendance",
      "attendances",
      "check in",
      "check out",
      "clock on",
      "clock off",
      "sign in to work"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager",
      "employee",
      "viewer"
    ],
    "modules": [
      "attendances"
    ],
    "surface": "desktop",
    "route": "/attendances",
    "when": [
      "Your organisation has the Attendances module switched on.",
      "Your login is linked to your staff record. This happens when you sign in, if your organisation has a staff record for you in HR with the email address you sign in with.",
      "The time isn't a client shift that you also check in to on the Worker Portal or the worker phone app. Payroll counts both, so the same work recorded in both places is paid twice."
    ],
    "steps": [
      {
        "text": "Open the Attendances page.",
        "route": "/attendances"
      },
      {
        "text": "At the top right, open Select employee and choose the person checking in. Unless you're a manager or admin, the only name in the list is your own."
      },
      {
        "text": "Click Check In."
      },
      {
        "text": "When you finish, find your row in the list, which shows Active under Check Out."
      },
      {
        "text": "Click Check Out in that row."
      }
    ],
    "notes": [
      "\"Checked in\" — a row appears at the top of the list with your check-in time and Active in the Check Out column.",
      "\"Checked out\" — the row shows your check-out time and the hours between check-in and check-out, to two decimal places.",
      "If you have a staff record, the list and the counts above it (Today, Open Check-ins, Total Records and Total Hours) show only your own records. The list shows the latest 200.",
      "When your login isn't linked to a staff record, the empty Select employee list says \"No options yet\", which doesn't tell you why. The real cause is the missing link to your staff record."
    ],
    "errors": [
      {
        "message": "Duplicate attendance: a check-in already exists for this employee within 60 seconds",
        "meaning": "A check-in for this person was made less than a minute ago, for example by clicking Check In twice.",
        "fix": "Use the row that is already there."
      },
      {
        "message": "No options yet",
        "meaning": "The Select employee list is empty: your login isn't linked to a staff record.",
        "fix": "Ask a manager or company admin to add a staff record for you in HR with the email address you sign in with, then sign in again."
      },
      {
        "message": "{module} is not switched on",
        "meaning": "Your organisation hasn't switched the Attendances module on.",
        "fix": "Ask a company admin."
      }
    ],
    "doc": "docs/platform/staff-employee/what-you-can-open.md#check-in-and-out-on-attendances",
    "checks": [
      {
        "file": "src/lib/modules.ts",
        "text": "Attendances"
      },
      {
        "file": "src/pages/TimeOff.tsx",
        "text": "Select employee"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check In"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Active"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check Out"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Checked in"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Checked out"
      },
      {
        "file": "src/App.tsx",
        "text": "Today"
      },
      {
        "file": "src/pages/Attendances.tsx",
        "text": "Open Check-ins"
      },
      {
        "file": "src/pages/Attendances.tsx",
        "text": "Total Records"
      },
      {
        "file": "src/pages/Attendances.tsx",
        "text": "Total Hours"
      },
      {
        "file": "src/components/ui/select.tsx",
        "text": "No options yet"
      },
      {
        "file": "supabase/migrations/20260505144728_1db741bf-a7ac-49ab-8fc7-a53b4426f4d2.sql",
        "text": "Duplicate attendance: a check-in already exists for this employee within 60 seconds"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      }
    ]
  }
];
