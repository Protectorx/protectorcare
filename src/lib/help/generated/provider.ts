// GENERATED FILE — do not edit. Built from docs/platform/provider/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- provider
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "provider-onboard-client",
    "version": 1,
    "title": "Onboard a new client to PRTCAS",
    "summary": "Send PRTCAS the details of a new client you want to deliver services to, so PRTCAS can verify the funding and activate them.",
    "keywords": [
      "onboard client",
      "new client",
      "activation",
      "add client",
      "send to prtcas",
      "refer client"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/clients",
    "when": [
      "Have the client's care plan or service agreement to hand (PDF, DOCX or a photo). It is optional, but PRTCAS uses it to verify the funding.",
      "Know how the service is funded and what you will deliver: Funding and Service you’ll deliver are required."
    ],
    "steps": [
      {
        "text": "Open My clients.",
        "route": "/provider-portal/clients"
      },
      {
        "text": "Click + Onboard client."
      },
      {
        "text": "Optional: in Care plan or service agreement (PDF, DOCX or photo), choose the file. A PDF or DOCX is read and the details it finds are filled in below. Check every field."
      },
      {
        "text": "Type the Client’s name, and the Date of birth if you have it."
      },
      {
        "text": "Choose how the service is paid for in Funding: NDIS, Home Care Package, Support at Home, CHSP or Other."
      },
      {
        "text": "Add the plan or package detail in Funding detail."
      },
      {
        "text": "Describe the service in Service you’ll deliver, and how often in Schedule."
      },
      {
        "text": "Fill in Service address, Email (for their portal invite), Phone and Notes for PRTCAS as needed."
      },
      {
        "text": "Click Send to PRTCAS."
      }
    ],
    "notes": [
      "\"Sent to PRTCAS — they verify funding and activate; the client then appears in My clients\" — the request is listed in My clients with the status Awaiting PRTCAS activation, and PRTCAS's managers get a notification to verify and activate it.",
      "When PRTCAS activates the client, the request is replaced by the client's own row with the status Active and a Book service button. The service and schedule you sent become the client's approved service.",
      "If PRTCAS declines, the row shows Not activated followed by PRTCAS's reason."
    ],
    "errors": [
      {
        "message": "Enter the client’s name.",
        "meaning": "The name box is empty or has only one character.",
        "fix": "Type the client's name."
      },
      {
        "message": "Choose how the service is funded.",
        "meaning": "Nothing is chosen in Funding.",
        "fix": "Choose a funding type."
      },
      {
        "message": "Describe the service you’ll deliver.",
        "meaning": "Service you’ll deliver is empty or has only one character.",
        "fix": "Describe the service."
      },
      {
        "message": "The email address doesn’t look right.",
        "meaning": "The email isn't in the form name@domain.",
        "fix": "Fix the email, or leave it empty."
      },
      {
        "message": "{file} is attached, but only PDF and DOCX plans can be read automatically — enter the details below by hand.",
        "meaning": "You chose a photo or another kind of file. It is still attached to the request.",
        "fix": "Type the details yourself."
      },
      {
        "message": "Could not read any text from the plan. Try a text-based PDF/DOCX, or enter the details by hand.",
        "meaning": "The file has no readable text (for example a scan). It is still attached.",
        "fix": "Type the details yourself."
      },
      {
        "message": "Your subcontractor agreement isn’t active — contact PRTCAS.",
        "meaning": "Your subcontractor isn't active with PRTCAS, so it can't take on clients.",
        "fix": "Contact PRTCAS."
      },
      {
        "message": "The document couldn’t be attached — please try again.",
        "meaning": "The file wasn't stored in your firm's folder for this request.",
        "fix": "Send the request again."
      },
      {
        "message": "Only your organisation’s owners and managers can do this.",
        "meaning": "Your login isn't an owner or admin of the subcontractor firm (or you tried to withdraw a request that is no longer waiting).",
        "fix": "Ask an owner or admin of your firm to send it."
      },
      {
        "message": "Read-only access — changes aren’t allowed.",
        "meaning": "You are signed in with read-only (auditor) access.",
        "fix": "Sign in with your own login."
      },
      {
        "message": "Something went wrong — please try again.",
        "meaning": "The request or its file couldn't be saved.",
        "fix": "Try again. If it keeps happening, contact PRTCAS."
      }
    ],
    "doc": "docs/platform/provider/clients-bookings-and-job-board.md#onboard-a-new-client-to-prtcas",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Funding"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Service you’ll deliver"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "My clients"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "+ Onboard client"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Care plan or service agreement (PDF, DOCX or photo)"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Client’s name"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Date of birth"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "NDIS"
      },
      {
        "file": "src/lib/plan-extraction.ts",
        "text": "Home Care Package"
      },
      {
        "file": "src/lib/plan-extraction.ts",
        "text": "Support at Home"
      },
      {
        "file": "src/lib/plan-extraction.ts",
        "text": "CHSP"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Other"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Funding detail"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Schedule"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Service address"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Email (for their portal invite)"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Phone"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Notes for PRTCAS"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Send to PRTCAS"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Awaiting PRTCAS activation"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Sent to PRTCAS — they verify funding and activate; the client then appears in My clients"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Active"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Book service"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Not activated"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Enter the client’s name."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Choose how the service is funded."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Describe the service you’ll deliver."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "The email address doesn’t look right."
      },
      {
        "file": "src/components/plan-extraction/PlanExtractPanel.tsx",
        "text": "is attached, but only PDF and DOCX plans can be read automatically — enter the details below by hand."
      },
      {
        "file": "src/lib/plan-extraction.ts",
        "text": "Could not read any text from the plan. Try a text-based PDF/DOCX, or enter the details by hand."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Your subcontractor agreement isn’t active — contact PRTCAS."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "The document couldn’t be attached — please try again."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Only your organisation’s owners and managers can do this."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Read-only access — changes aren’t allowed."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Something went wrong — please try again."
      }
    ]
  },
  {
    "id": "provider-book-visit",
    "version": 1,
    "title": "Book a service visit for your client",
    "summary": "Book a visit for one of your active clients, with one of your own workers whose screening is current.",
    "keywords": [
      "book",
      "visit",
      "book a visit",
      "book service",
      "booking",
      "shift",
      "schedule",
      "roster worker",
      "repeats",
      "recurring visit",
      "greyed out",
      "screening",
      "cleared worker",
      "can't book"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/shifts",
    "when": [
      "The client shows Active in My clients and has an approved service from an activated onboarding request or an accepted job-board offer.",
      "At least one of your workers has current screening. If none has, the Worker list shows No cleared workers.",
      "The visit must start and finish on the same day, today or later."
    ],
    "steps": [
      {
        "text": "Open Shifts & schedule.",
        "route": "/provider-portal/shifts"
      },
      {
        "text": "Click + Book service."
      },
      {
        "text": "Under Choose a client, click Select on the client's card. Only cards marked Bookable have the button."
      },
      {
        "text": "Check Date. It starts at the next date in the client's repeating pattern, or today."
      },
      {
        "text": "Set Start and choose a Duration."
      },
      {
        "text": "Choose the Worker. Workers whose screening isn't current are greyed out."
      },
      {
        "text": "In Repeats, choose One-off, Weekly, Fortnightly or Monthly."
      },
      {
        "text": "Click Confirm booking."
      }
    ],
    "notes": [
      "\"Booked — visit scheduled\" — the visit is booked and appears on that worker's schedule in the worker app.",
      "The visit is listed with Attendance \"Booked — {worker}\" and Invoice line \"Will bill on completion\".",
      "If the client's row in My clients says \"No service location yet — visits can’t be geofence-verified or billed until PRTCAS sets it.\", the visit can still go ahead, but it can't become an invoice line until PRTCAS pins the client's location.",
      "Refused bookings have no plain-English explanation yet: the message shows the server's code (such as no_approved_scope) or the server's own sentence. Each one is listed with what it means.",
      "Repeats doesn't book the later visits. Choosing Weekly, Fortnightly or Monthly books this one visit and marks it as repeating, so book each later visit yourself. Date starts at the next date in the pattern each time.",
      "The confirmation also says the worker was \"notified in the worker app\", but no notification is sent. Tell the worker about the visit yourself."
    ],
    "errors": [
      {
        "message": "No approved service is on record for this client yet, so there is no scope to book within. Ask PRTCAS to confirm the agreement; anything outside it needs a client request approved by the support coordinator.",
        "meaning": "The client has no approved service (shown as Scope unknown), so there is nothing to book against.",
        "fix": "Ask PRTCAS to confirm the client's agreement."
      },
      {
        "message": "A visit can’t run past midnight — choose an earlier start or shorter duration.",
        "meaning": "The start time plus the duration goes past midnight. Confirm booking stays greyed out.",
        "fix": "Choose an earlier Start or a shorter Duration."
      },
      {
        "message": "No clients to book yet — PRTCAS activates clients engaged to you.",
        "meaning": "You have no clients yet.",
        "fix": "Onboard a client, or accept a job-board offer."
      },
      {
        "message": "Booking not saved — {reason}",
        "meaning": "The booking was refused. The reason is the server's code or sentence, listed in the rows below.",
        "fix": "See the matching row."
      },
      {
        "message": "client_not_yours",
        "meaning": "Shown after \"Booking not saved —\". The client isn't allocated to your space (any more).",
        "fix": "Refresh the page. If the client should be yours, contact PRTCAS."
      },
      {
        "message": "no_approved_scope",
        "meaning": "Shown after \"Booking not saved —\". In a PRTCAS space, the client has no approved service from an activated onboarding request or an accepted job-board offer.",
        "fix": "Ask PRTCAS to confirm the client's agreement."
      },
      {
        "message": "date_in_past",
        "meaning": "Shown after \"Booking not saved —\". The date is before today.",
        "fix": "Choose today or a later date."
      },
      {
        "message": "invalid_times",
        "meaning": "Shown after \"Booking not saved —\". The visit doesn't end after it starts.",
        "fix": "Change Start or Duration."
      },
      {
        "message": "service_required",
        "meaning": "Shown after \"Booking not saved —\". The client's approved service has no service name.",
        "fix": "Ask PRTCAS to confirm the client's agreement."
      },
      {
        "message": "worker_not_yours",
        "meaning": "Shown after \"Booking not saved —\". The worker isn't one of your active workers.",
        "fix": "Choose another worker, or check My workers."
      },
      {
        "message": "subcontractor_not_active",
        "meaning": "Shown after \"Booking not saved —\". Your subcontractor isn't active with PRTCAS.",
        "fix": "Contact PRTCAS."
      },
      {
        "message": "subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it",
        "meaning": "Shown after \"Booking not saved —\". PRTCAS hasn't approved your subcontractor to deliver care, or has suspended it.",
        "fix": "Contact PRTCAS."
      },
      {
        "message": "Cannot roster this worker: {reason} (screening gate — no role may override; renew the document or choose another worker)",
        "meaning": "Shown after \"Booking not saved —\". The worker is missing a current screening check or another required document on the visit date.",
        "fix": "Choose another worker, or have the document renewed first."
      },
      {
        "message": "This worker already has a shift at that time ({visit}). A worker can only be on one shift at a time — move or reassign one of them. Group activities may overlap only when both shifts bill a group-activity item.",
        "meaning": "Shown after \"Booking not saved —\". The worker is already booked at that time.",
        "fix": "Choose another worker or another time."
      },
      {
        "message": "Couldn't load this section. Please try again shortly.",
        "meaning": "Your clients or visits couldn't be loaded.",
        "fix": "Refresh the page."
      }
    ],
    "doc": "docs/platform/provider/clients-bookings-and-job-board.md#book-a-service-visit-for-your-client",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Active"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "My clients"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Worker"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "No cleared workers"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Shifts & schedule"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "+ Book service"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Choose a client"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Select"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Bookable"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Date"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Start"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Duration"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Repeats"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "One-off"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Weekly"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Fortnightly"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Monthly"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Confirm booking"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Booked — visit scheduled"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Attendance"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Invoice line"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Booked —"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Will bill on completion"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "No service location yet — visits can’t be geofence-verified or billed until PRTCAS sets it."
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "notified in the worker app"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "No approved service is on record for this client yet, so there is no scope to book within. Ask PRTCAS to confirm the agreement; anything outside it needs a client request approved by the support coordinator."
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Scope unknown"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "A visit can’t run past midnight — choose an earlier start or shorter duration."
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "No clients to book yet — PRTCAS activates clients engaged to you."
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Booking not saved —"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "client_not_yours"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "no_approved_scope"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "date_in_past"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "invalid_times"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "service_required"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "worker_not_yours"
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "My workers"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "subcontractor_not_active"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "Cannot roster this worker:"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "(screening gate — no role may override; renew the document or choose another worker)"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "This worker already has a shift at that time ("
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "). A worker can only be on one shift at a time — move or reassign one of them. Group activities may overlap only when both shifts bill a group-activity item."
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Couldn't load this section. Please try again shortly."
      }
    ]
  },
  {
    "id": "provider-cancel-visit",
    "version": 1,
    "title": "Cancel an upcoming visit",
    "summary": "Cancel a booked visit that hasn't started yet, giving a reason.",
    "keywords": [
      "cancel visit",
      "cancel shift",
      "cancel booking",
      "cancel"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/shifts",
    "when": [
      "Your business works in a PRTCAS space. A legacy workspace has no Cancel visit button.",
      "The visit is dated today or later, isn't completed or already cancelled, and the worker hasn't checked in.",
      "Have the reason ready: it needs at least 3 characters."
    ],
    "steps": [
      {
        "text": "Open Shifts & schedule.",
        "route": "/provider-portal/shifts"
      },
      {
        "text": "Find the visit and click Cancel visit on its row."
      },
      {
        "text": "In the box that asks why the visit is cancelled, type the reason and click OK."
      }
    ],
    "notes": [
      "\"Visit cancelled\" — the visit's Attendance shows Cancelled and its Invoice line shows a dash. Your reason is added to the visit's notes.",
      "There is no cancel form yet: Cancel visit opens your browser's own question box, and a refusal shows the server's code (such as reason_required). Each code is listed with what it means.",
      "You can't move a visit to another time or give it to another worker from this page. Cancel it and book a new one."
    ],
    "errors": [
      {
        "message": "A reason is needed to cancel",
        "meaning": "You left the box empty or closed it. Nothing was cancelled.",
        "fix": "Click Cancel visit again and type a reason."
      },
      {
        "message": "reason_required",
        "meaning": "The reason has fewer than 3 characters.",
        "fix": "Give a longer reason."
      },
      {
        "message": "visit_already_started",
        "meaning": "The worker has already checked in.",
        "fix": "Contact the worker; a started visit can't be cancelled here."
      },
      {
        "message": "shift_not_changeable",
        "meaning": "The visit is completed, already cancelled, or dated before today.",
        "fix": "Nothing to do: only upcoming visits can be cancelled."
      },
      {
        "message": "shift_not_yours",
        "meaning": "The visit isn't in your space.",
        "fix": "Refresh the page."
      },
      {
        "message": "subcontractor_not_active",
        "meaning": "Your subcontractor isn't active with PRTCAS.",
        "fix": "Contact PRTCAS."
      }
    ],
    "doc": "docs/platform/provider/clients-bookings-and-job-board.md#cancel-an-upcoming-visit",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Cancel visit"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Shifts & schedule"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Attendance"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Cancelled"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Invoice line"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Visit cancelled"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "A reason is needed to cancel"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "reason_required"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "visit_already_started"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "shift_not_changeable"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "shift_not_yours"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "subcontractor_not_active"
      }
    ]
  },
  {
    "id": "provider-care-notes",
    "version": 1,
    "title": "Read your workers' visit notes",
    "summary": "Read the notes your workers file at checkout for your own clients.",
    "keywords": [
      "care notes",
      "visit notes",
      "wellbeing",
      "notes",
      "checkout notes"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/care-notes",
    "when": [
      "A note appears only after a worker files it when they check out of a visit in the worker app."
    ],
    "steps": [
      {
        "text": "Open Care notes (in an own workspace, Care notes & wellbeing).",
        "route": "/provider-portal/care-notes"
      },
      {
        "text": "Find the client in the Client column. Visit shows the visit date and the worker, and Note shows what the worker wrote."
      }
    ],
    "notes": [
      "Each note shows Filed under Status. There is nothing to edit or approve.",
      "\"No visit notes yet. Workers file them in the app when they check out.\" — none of your workers has filed a note yet."
    ],
    "errors": [
      {
        "message": "Couldn't load this section. Please try again shortly.",
        "meaning": "The notes couldn't be loaded.",
        "fix": "Refresh the page."
      }
    ],
    "doc": "docs/platform/provider/clients-bookings-and-job-board.md#read-your-workers-visit-notes",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubCareNotes.tsx",
        "text": "Care notes"
      },
      {
        "file": "src/pages/subcontractor/SubCareNotes.tsx",
        "text": "Care notes & wellbeing"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Client"
      },
      {
        "file": "src/pages/subcontractor/SubShifts.tsx",
        "text": "Visit"
      },
      {
        "file": "src/pages/subcontractor/SubCareNotes.tsx",
        "text": "Note"
      },
      {
        "file": "src/pages/subcontractor/SubCareNotes.tsx",
        "text": "Filed"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "Status"
      },
      {
        "file": "src/pages/subcontractor/SubCareNotes.tsx",
        "text": "No visit notes yet. Workers file them in the app when they check out."
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Couldn't load this section. Please try again shortly."
      }
    ]
  },
  {
    "id": "provider-accept-job",
    "version": 1,
    "title": "Accept a job board offer",
    "summary": "Take on a client whose support coordinator has approved a request for a different subcontractor: the first subcontractor to accept takes the client on.",
    "keywords": [
      "job board",
      "offer",
      "accept",
      "accept offer",
      "decline offer",
      "new client"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/jobs",
    "when": [
      "An offer reaches you only after the client's support coordinator approves the listing and confirms the client agreed to a different subcontractor.",
      "Answer before the respond-by date shown on the offer.",
      "Your subcontractor must be active with PRTCAS."
    ],
    "steps": [
      {
        "text": "Open Job board.",
        "route": "/provider-portal/jobs"
      },
      {
        "text": "Read the open offer: the service, how often, the hours per visit, the suburb, the start date and the support coordinator who approved it."
      },
      {
        "text": "Click Accept offer to take the client on, or Decline to pass."
      }
    ],
    "notes": [
      "\"Accepted — client added to My clients; visits will convert to invoice lines\" — the offer shows the client's name and Accepted — client added. The client is in My clients with the listing's service as their approved service, so you can book visits straight away.",
      "\"Declined — the offer stays open to the other available subcontractors\" — the offer shows Declined.",
      "An open offer is tagged \"Offer · respond by {date}\". Offers you didn't take change to Taken by another subcontractor when someone else accepts, or Expired after the respond-by date.",
      "A PRTCAS space has no notification bell, so nothing in your workspace tells you a new offer has arrived. Check Job board regularly, because offers have a respond-by date."
    ],
    "errors": [
      {
        "message": "This offer is no longer open — another subcontractor may have accepted it.",
        "meaning": "Someone else accepted first, or the offer was already answered.",
        "fix": "Nothing to do. Refresh the page."
      },
      {
        "message": "This listing is no longer open.",
        "meaning": "The listing was filled or withdrawn.",
        "fix": "Nothing to do."
      },
      {
        "message": "The response window for this offer has passed.",
        "meaning": "The respond-by date has passed.",
        "fix": "Nothing to do: the offer can't be accepted now."
      },
      {
        "message": "Your subcontractor agreement isn’t active, so you can’t take on new clients.",
        "meaning": "Your subcontractor isn't active with PRTCAS.",
        "fix": "Contact PRTCAS."
      },
      {
        "message": "subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it",
        "meaning": "PRTCAS hasn't approved your subcontractor to deliver care, or has suspended it.",
        "fix": "Contact PRTCAS."
      },
      {
        "message": "You can’t act on this listing.",
        "meaning": "Your login isn't an owner or admin of the firm the offer was made to.",
        "fix": "Ask an owner or admin of your firm."
      },
      {
        "message": "Read-only access — changes are disabled.",
        "meaning": "You are signed in with read-only (auditor) access.",
        "fix": "Sign in with your own login."
      },
      {
        "message": "Couldn't load this section. Please try again shortly.",
        "meaning": "The offers couldn't be loaded.",
        "fix": "Refresh the page."
      }
    ],
    "doc": "docs/platform/provider/clients-bookings-and-job-board.md#accept-a-job-board-offer",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubJobs.tsx",
        "text": "Job board"
      },
      {
        "file": "src/pages/subcontractor/SubJobs.tsx",
        "text": "Accept offer"
      },
      {
        "file": "src/pages/subcontractor/SubJobs.tsx",
        "text": "Decline"
      },
      {
        "file": "src/pages/subcontractor/SubJobs.tsx",
        "text": "Accepted — client added"
      },
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "My clients"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "Accepted — client added to My clients; visits will convert to invoice lines"
      },
      {
        "file": "src/pages/subcontractor/SubJobs.tsx",
        "text": "Declined"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "Declined — the offer stays open to the other available subcontractors"
      },
      {
        "file": "src/pages/subcontractor/SubJobs.tsx",
        "text": "Taken by another subcontractor"
      },
      {
        "file": "src/pages/subcontractor/SubJobs.tsx",
        "text": "Expired"
      },
      {
        "file": "src/pages/subcontractor/SubJobs.tsx",
        "text": "Offer · respond by"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "This offer is no longer open — another subcontractor may have accepted it."
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "This listing is no longer open."
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "The response window for this offer has passed."
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "Your subcontractor agreement isn’t active, so you can’t take on new clients."
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "You can’t act on this listing."
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "Read-only access — changes are disabled."
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Couldn't load this section. Please try again shortly."
      }
    ]
  },
  {
    "id": "provider-upload-renewal",
    "version": 1,
    "title": "Upload a compliance document renewal",
    "summary": "Replace an expiring, expired or rejected compliance document with the new one, so PRTCAS has it on record.",
    "keywords": [
      "renewal",
      "renew",
      "insurance",
      "expiring",
      "compliance document",
      "expired",
      "expired document",
      "upload document",
      "public liability",
      "worker screening",
      "suspended",
      "suspension",
      "reinstate"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/compliance",
    "when": [
      "Have the new document ready as a PDF, PNG, JPG or WEBP file of 25 MB or less.",
      "Renew it before the current document's expiry date. When a required document's expiry date has passed, your business is suspended at the next daily check."
    ],
    "steps": [
      {
        "text": "Open the Compliance documents page.",
        "route": "/provider-portal/compliance"
      },
      {
        "text": "Click + Upload renewal."
      },
      {
        "text": "In Document, choose the document you are renewing. The first document that needs attention is already chosen."
      },
      {
        "text": "In Reference #, type the new document's number. The boxes start with the details of the document on record."
      },
      {
        "text": "In Issued, set the date the new document was issued."
      },
      {
        "text": "In Expires, set the new expiry date. This box appears only for documents that expire."
      },
      {
        "text": "Click Replace (Upload when no file is on record yet) and choose the new file."
      },
      {
        "text": "Click Save."
      }
    ],
    "notes": [
      "\"{document} saved\" — the window closes and the list shows the new details.",
      "The document's status changes to \"Awaiting PRTCAS verification\" and stays that way until PRTCAS marks it verified.",
      "The daily expiry check uses the new expiry date straight away, whether or not PRTCAS has verified the document yet.",
      "A renewal doesn't lift a suspension that has already happened. ProtectorCare doesn't recheck a suspended business, so PRTCAS has to reinstate it. Once every document is current, message PRTCAS from Messages to ask.",
      "PRTCAS has no screen yet to verify a renewal from a business it has already approved, and isn't notified of it, so a renewed document can stay \"Awaiting PRTCAS verification\". Tell PRTCAS in Messages that you've uploaded it."
    ],
    "errors": [
      {
        "message": "No subcontractor agreement found for your account.",
        "meaning": "Your login isn't an active member of a care-provider business, so there are no documents to show and + Upload renewal is greyed out.",
        "fix": "Ask your business's owner to check your access, or contact PRTCAS."
      },
      {
        "message": "Couldn't load this section. Please try again shortly.",
        "meaning": "The documents couldn't be loaded.",
        "fix": "Refresh the page. If it keeps happening, contact PRTCAS."
      }
    ],
    "doc": "docs/platform/provider/compliance-documents.md#upload-a-compliance-document-renewal",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubCompliance.tsx",
        "text": "Compliance documents"
      },
      {
        "file": "src/pages/subcontractor/SubCompliance.tsx",
        "text": "+ Upload renewal"
      },
      {
        "file": "src/pages/subcontractor/SubCompliance.tsx",
        "text": "Document"
      },
      {
        "file": "src/components/entities/OnboardingForm.tsx",
        "text": "Reference #"
      },
      {
        "file": "src/components/entities/OnboardingForm.tsx",
        "text": "Issued"
      },
      {
        "file": "src/components/entities/OnboardingForm.tsx",
        "text": "Expires"
      },
      {
        "file": "src/components/entities/OnboardingForm.tsx",
        "text": "Replace"
      },
      {
        "file": "src/pages/subcontractor/SubCompliance.tsx",
        "text": "Upload"
      },
      {
        "file": "src/components/entities/OnboardingForm.tsx",
        "text": "Save"
      },
      {
        "file": "src/components/entities/OnboardingForm.tsx",
        "text": "saved"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Awaiting PRTCAS verification"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Messages"
      },
      {
        "file": "src/pages/subcontractor/SubCompliance.tsx",
        "text": "No subcontractor agreement found for your account."
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Couldn't load this section. Please try again shortly."
      }
    ]
  },
  {
    "id": "provider-assign-coordinator",
    "version": 1,
    "title": "Assign an in-house coordinator",
    "summary": "Choose one of your workers to coordinate a client's supports, once 5 clients you onboarded are active under PRTCAS.",
    "keywords": [
      "coordinator",
      "coordination",
      "assign coordinator",
      "in-house coordination",
      "5 clients",
      "unlock",
      "caseload",
      "coordinate client"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/coordination",
    "when": [
      "5 clients you sent to PRTCAS with + Onboard client are active under PRTCAS. Until then, Coordination shows the count but no form.",
      "The worker you want as coordinator is listed as active in My workers.",
      "Your business works in a PRTCAS space. In a legacy workspace, Coordination only links to your organisation's own Coordination screen."
    ],
    "steps": [
      {
        "text": "Open Coordination from the menu across the top of your workspace.",
        "route": "/provider-portal/coordination"
      },
      {
        "text": "In Client, choose the client."
      },
      {
        "text": "In Coordinator, choose the worker."
      },
      {
        "text": "In From, pick the date the coordination starts. Leave it empty to start today."
      },
      {
        "text": "In To (optional), pick an end date if the coordination is for a set period."
      },
      {
        "text": "Click Assign."
      }
    ],
    "notes": [
      "\"Coordinator assigned\" — the assignment appears in the table below the form with its period, and the form clears.",
      "From the From date, the coordinator sees the client under My coordination caseload on their Provider Portal, with Care plan to open the client's plan.",
      "If you set a To (optional) date, the client leaves the coordinator's caseload after that date. The row stays in your table until you click End."
    ],
    "errors": [
      {
        "message": "in-house coordination unlocks once 5 clients you onboarded are active under PRTCAS (you have {n}).",
        "meaning": "Since the page loaded, the count has dropped below 5, so no new assignment can be added.",
        "fix": "Wait until you are back at 5. Coordination already in place keeps running."
      },
      {
        "message": "coordinator_already_assigned",
        "meaning": "That worker already coordinates that client.",
        "fix": "Nothing to do, or choose a different worker."
      },
      {
        "message": "end_before_start",
        "meaning": "The To (optional) date is before the From date (or before today, if From is empty).",
        "fix": "Pick a later end date, or leave it empty."
      },
      {
        "message": "client_not_yours",
        "meaning": "The client is no longer allocated to your business.",
        "fix": "Reload the page. If you expected the client to be yours, contact PRTCAS."
      },
      {
        "message": "worker_not_yours",
        "meaning": "The worker is no longer active in your business.",
        "fix": "Check the worker in My workers, then reload the page."
      },
      {
        "message": "subcontractor_not_active",
        "meaning": "Your business isn't active with PRTCAS at the moment, for example because it is suspended.",
        "fix": "Contact PRTCAS."
      },
      {
        "message": "not_authorised",
        "meaning": "Your login isn't an active owner or admin of the business.",
        "fix": "Ask your business's owner."
      }
    ],
    "doc": "docs/platform/provider/coordination-and-leaving-prtcas.md#assign-an-in-house-coordinator",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubClients.tsx",
        "text": "+ Onboard client"
      },
      {
        "file": "src/pages/subcontractor/SubCoordination.tsx",
        "text": "Coordination"
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "My workers"
      },
      {
        "file": "src/pages/subcontractor/SubCoordination.tsx",
        "text": "Client"
      },
      {
        "file": "src/pages/subcontractor/SubCoordination.tsx",
        "text": "Coordinator"
      },
      {
        "file": "src/pages/subcontractor/SubCoordination.tsx",
        "text": "From"
      },
      {
        "file": "src/pages/subcontractor/SubCoordination.tsx",
        "text": "To (optional)"
      },
      {
        "file": "src/pages/subcontractor/SubCoordination.tsx",
        "text": "Assign"
      },
      {
        "file": "src/pages/subcontractor/SubCoordination.tsx",
        "text": "Coordinator assigned"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "My coordination caseload"
      },
      {
        "file": "src/pages/ProviderPortal.tsx",
        "text": "Provider Portal"
      },
      {
        "file": "src/components/subcontractor/SpaceCoordinatorPlans.tsx",
        "text": "Care plan"
      },
      {
        "file": "src/pages/subcontractor/SubCoordination.tsx",
        "text": "End"
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "in-house coordination unlocks once 5 clients you onboarded are active under PRTCAS (you have"
      },
      {
        "file": "supabase/migrations/20261002021300_subcontractor_space_coordination.sql",
        "text": "coordinator_already_assigned"
      },
      {
        "file": "supabase/migrations/20261002021300_subcontractor_space_coordination.sql",
        "text": "end_before_start"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "client_not_yours"
      },
      {
        "file": "supabase/migrations/20261002021000_subcontractor_space_shifts.sql",
        "text": "worker_not_yours"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "subcontractor_not_active"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "not_authorised"
      }
    ]
  },
  {
    "id": "provider-leave-prtcas",
    "version": 1,
    "title": "Leave PRTCAS after becoming registered",
    "summary": "Move your business from under PRTCAS to an organisation of its own once it is NDIS- or aged-care-registered, after a 30-day notice.",
    "keywords": [
      "registered",
      "leave prtcas",
      "own tenancy",
      "notice",
      "30-day notice",
      "registration number",
      "ndis registration",
      "aged care registration",
      "choose plan"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal",
    "when": [
      "Your business is now registered with the NDIS Quality and Safeguards Commission or is an approved aged care provider, and you have the registration number.",
      "Your business is active with PRTCAS. While it is suspended, the card shows no form.",
      "In a legacy workspace, the same card is on the Registration tab of Admin. Open it from Ctrl/Cmd+K → Navigation → Admin."
    ],
    "steps": [
      {
        "text": "Open the Provider Portal.",
        "route": "/provider-portal"
      },
      {
        "text": "Scroll to Registration — leave PRTCAS."
      },
      {
        "text": "In Program, choose NDIS or Aged care."
      },
      {
        "text": "Type the number in Your registration number."
      },
      {
        "text": "Click We're now registered."
      },
      {
        "text": "When the card says your registration is verified, choose a plan in Plan for your own tenancy: Starter, Growth, Business or Enterprise."
      },
      {
        "text": "Click Choose plan and start 30-day notice."
      }
    ],
    "notes": [
      "\"Registration declared.\" — the card reads \"Registration declared — waiting for PRTCAS to verify it.\" If the provider register lists your number as registered, it is verified straight away. Otherwise PRTCAS staff check it.",
      "\"Registration verified — choose a plan to start your 30-day notice.\" — your registration is verified, and Plan for your own tenancy appears.",
      "\"Plan chosen — your 30-day notice has started.\" — the card reads \"30-day notice running\" and gives the date: \"you move to your own tenancy on {date}\".",
      "In a PRTCAS space you don't see the notifications about your request, including PRTCAS's reason if it can't verify your registration, because the space has no notification bell. Message PRTCAS to ask how your request is going."
    ],
    "errors": [
      {
        "message": "transition_already_open",
        "meaning": "Someone else in your business has already started leaving PRTCAS.",
        "fix": "Reload the page to see how far it has got."
      },
      {
        "message": "not_an_operating_subcontractor",
        "meaning": "Your business isn't active with PRTCAS (for example, it is suspended), or it has already left.",
        "fix": "Contact PRTCAS."
      },
      {
        "message": "registration_not_verified",
        "meaning": "The request is no longer at the verified step, for example because it was cancelled.",
        "fix": "Reload the page."
      },
      {
        "message": "not_authorised",
        "meaning": "Your login isn't an active owner or admin of the business.",
        "fix": "Ask your business's owner."
      },
      {
        "message": "subcontractor_cannot_register: this workspace belongs to a PRTCAS subcontractor, which operates under PRTCAS and cannot claim on its own.",
        "meaning": "In a legacy workspace, you used Declare registration on the Provider registration card. A subcontractor can't declare a registration there.",
        "fix": "Use Registration — leave PRTCAS on the same tab instead."
      }
    ],
    "doc": "docs/platform/provider/coordination-and-leaving-prtcas.md#leave-prtcas-after-becoming-registered",
    "checks": [
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Registration"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Admin"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/pages/ProviderPortal.tsx",
        "text": "Provider Portal"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Registration — leave PRTCAS"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Program"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "NDIS"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Aged care"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Your registration number"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "We're now registered"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Plan for your own tenancy"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Starter"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Growth"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Business"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Enterprise"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Choose plan and start 30-day notice"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Registration declared."
      },
      {
        "file": "src/lib/subcontractor-eligibility.ts",
        "text": "Registration declared — waiting for PRTCAS to verify it."
      },
      {
        "file": "src/lib/subcontractor-eligibility.ts",
        "text": "Registration verified — choose a plan to start your 30-day notice."
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Plan chosen — your 30-day notice has started."
      },
      {
        "file": "src/lib/subcontractor-eligibility.ts",
        "text": "30-day notice running"
      },
      {
        "file": "src/lib/subcontractor-eligibility.ts",
        "text": "you move to your own tenancy on"
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "transition_already_open"
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "not_an_operating_subcontractor"
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "registration_not_verified"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "not_authorised"
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "subcontractor_cannot_register: this workspace belongs to a PRTCAS subcontractor, which operates under PRTCAS and cannot claim on its own."
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Declare registration"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Provider registration"
      }
    ]
  },
  {
    "id": "provider-api-connections",
    "version": 1,
    "title": "Understand the API / MCP connections page",
    "summary": "See whether your organisation has its own Claude, ChatGPT, MCP or Ollama connection, and reach your accounting software settings.",
    "kind": "explainer",
    "keywords": [
      "api",
      "mcp",
      "api / mcp",
      "mcp connection",
      "ai connection",
      "connect claude",
      "connect chatgpt",
      "ollama",
      "own ai",
      "api key"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/api",
    "steps": [
      {
        "text": "See whether your organisation has its own Claude, ChatGPT, MCP or Ollama connection, and reach your accounting software settings. Only a legacy workspace can use the page."
      },
      {
        "text": "The Connect your API/MCP card reads Connected or Not connected. In a legacy workspace a company admin has a Connect button on it (Manage or disconnect once connected) to add, change or remove the connection. Anyone else sees \"Your organisation’s owner manages this connection.\" on the card instead of the button."
      },
      {
        "text": "The accounting card shows how many accounting connections you have, and Open Accounting integrations opens your accounting page."
      }
    ],
    "notes": [
      "In a PRTCAS space this page isn't in the menu, always shows Not connected, and has no Connect button, because a space login has no organisation of its own to hold a connection. Its accounting card also says \"Managed under Finance → Accounting integrations.\", which a space doesn't have: use Accounting in the menu across the top instead."
    ],
    "doc": "docs/platform/provider/coordination-and-leaving-prtcas.md#understand-the-api--mcp-connections-page",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubApi.tsx",
        "text": "Connect your API/MCP"
      },
      {
        "file": "src/pages/subcontractor/SubApi.tsx",
        "text": "Connected"
      },
      {
        "file": "src/pages/subcontractor/SubApi.tsx",
        "text": "Not connected"
      },
      {
        "file": "src/pages/subcontractor/SubApi.tsx",
        "text": "Connect"
      },
      {
        "file": "src/pages/subcontractor/SubApi.tsx",
        "text": "Manage or disconnect"
      },
      {
        "file": "src/pages/subcontractor/SubApi.tsx",
        "text": "Open Accounting integrations"
      },
      {
        "file": "src/pages/subcontractor/SubApi.tsx",
        "text": "Accounting"
      },
      {
        "file": "src/pages/subcontractor/SubApi.tsx",
        "text": "Managed under Finance → Accounting integrations."
      }
    ]
  },
  {
    "id": "provider-submit-invoice",
    "version": 1,
    "title": "Submit your monthly invoice to PRTCAS",
    "summary": "Send the month's auto-built invoice to PRTCAS so it can review and pay the visits on it.",
    "keywords": [
      "invoice",
      "submit",
      "prtcas",
      "held",
      "geofence",
      "submit an invoice",
      "submit invoice",
      "invoice to prtcas",
      "monthly invoice",
      "held back",
      "draft invoice"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/invoices",
    "when": [
      "The invoice's Status must be Draft — auto-built. That means at least one visit on it has a geofence-verified check-in.",
      "You don't add visits yourself. When a visit for one of your clients is completed, it is added to the draft for the month it took place in."
    ],
    "steps": [
      {
        "text": "Open Invoices to PRTCAS.",
        "route": "/provider-portal/invoices"
      },
      {
        "text": "Find the row whose Status is Draft — auto-built."
      },
      {
        "text": "Check the Lines column. The number is the visits that will be billed. A note under it counts any visits without a verified check-in, which won't be billed."
      },
      {
        "text": "Click Submit to PRTCAS on that row."
      }
    ],
    "notes": [
      "\"Submitted — PRTCAS reviews, claims the payer, and remits {amount} to your bank\" — the row's status changes to Submitted to PRTCAS, and PRTCAS's managers get a notification to review it.",
      "If some visits had no verified check-in, the message also says how many were held back. They move to a new draft for the same month, shown as Held — no verified check-in, and aren't billed as they stand.",
      "When PRTCAS has reviewed every visit, the status changes to Approved — remittance pending, then to \"Paid {date}\" once every billable visit on the invoice is paid. If PRTCAS rejects every visit, it shows Rejected by PRTCAS."
    ],
    "errors": [
      {
        "message": "Nothing to submit — none of these visits has a geofence-verified check-in yet.",
        "meaning": "None of the visits on this draft has a verified check-in, so there is nothing PRTCAS can bill.",
        "fix": "See Find out why a visit is held back."
      },
      {
        "message": "This invoice was already submitted to PRTCAS.",
        "meaning": "Someone in your business submitted it already, for example in another tab.",
        "fix": "Reload the page. The row shows where the invoice is up to."
      },
      {
        "message": "Only your organisation's owners and managers can do this.",
        "meaning": "Your login doesn't manage this business, or the invoice belongs to another business.",
        "fix": "Ask your business's owner to submit it."
      },
      {
        "message": "Something went wrong — please try again.",
        "meaning": "The submission failed for another reason.",
        "fix": "Try again. If it keeps failing, message PRTCAS from Messages."
      },
      {
        "message": "No invoices yet. When a visit for one of your clients is completed, it’s added to this month’s draft automatically.",
        "meaning": "None of your clients' visits has been completed yet, so there is no draft.",
        "fix": "Wait until a visit is completed. Check its progress on Shifts & schedule."
      },
      {
        "message": "Couldn't load this section. Please try again shortly.",
        "meaning": "The invoice list didn't load.",
        "fix": "Reload the page after a moment."
      }
    ],
    "doc": "docs/platform/provider/invoices-remittance-and-accounting.md#submit-your-monthly-invoice-to-prtcas",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubInvoices.tsx",
        "text": "Status"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Draft — auto-built"
      },
      {
        "file": "src/pages/subcontractor/SubInvoices.tsx",
        "text": "Invoices to PRTCAS"
      },
      {
        "file": "src/pages/subcontractor/SubInvoices.tsx",
        "text": "Lines"
      },
      {
        "file": "src/pages/subcontractor/SubInvoices.tsx",
        "text": "Submit to PRTCAS"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Submitted to PRTCAS"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Submitted — PRTCAS reviews, claims the payer, and remits"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "to your bank"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Held — no verified check-in"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Approved — remittance pending"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Rejected by PRTCAS"
      },
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "Paid"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Nothing to submit — none of these visits has a geofence-verified check-in yet."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "This invoice was already submitted to PRTCAS."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Only your organisation’s owners and managers can do this."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Something went wrong — please try again."
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Messages"
      },
      {
        "file": "src/pages/subcontractor/SubInvoices.tsx",
        "text": "No invoices yet. When a visit for one of your clients is completed, it’s added to this month’s draft automatically."
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Shifts & schedule"
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Couldn't load this section. Please try again shortly."
      }
    ]
  },
  {
    "id": "provider-remittance",
    "version": 1,
    "title": "See what PRTCAS paid you",
    "summary": "See each payment PRTCAS has made against your invoices, and how much of it was paid into your bank.",
    "keywords": [
      "remittance",
      "payment",
      "paid",
      "retained",
      "retention",
      "get paid",
      "fee",
      "paid to you",
      "part paid",
      "what prtcas paid",
      "payment from prtcas"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/remittance",
    "when": [
      "PRTCAS must have paid at least one visit on an invoice you submitted. Until then the page is empty."
    ],
    "steps": [
      {
        "text": "Open Remittance.",
        "route": "/provider-portal/remittance"
      },
      {
        "text": "Find the invoice by its number in the Reference column."
      },
      {
        "text": "Read Paid to you: what PRTCAS paid into your bank for that invoice."
      },
      {
        "text": "Compare Invoice value with the retained column to see what PRTCAS kept."
      }
    ],
    "notes": [
      "Once every billable visit on the invoice is paid, Date shows the payment date and the invoice's status on Invoices to PRTCAS changes to \"Paid {date}\".",
      "While only some visits are paid, Date shows Part paid, the reference adds \"{paid} of {billable} visits paid\", and Invoice value and the retained column show a dash. Paid to you shows what has been paid so far.",
      "The line under the page title names your business and, when PRTCAS has your bank account on record, the last four digits of the account number (with the BSB, if recorded).",
      "The page text and the retained column's heading give a percentage for PRTCAS's retention. Go by the amounts shown on each row."
    ],
    "errors": [
      {
        "message": "No remittances yet. When PRTCAS is paid for visits you've delivered, your share appears here.",
        "meaning": "No visit on any of your invoices has been paid yet.",
        "fix": "Check where each invoice is up to on Invoices to PRTCAS."
      },
      {
        "message": "Couldn't load this section. Please try again shortly.",
        "meaning": "The list didn't load.",
        "fix": "Reload the page after a moment."
      }
    ],
    "doc": "docs/platform/provider/invoices-remittance-and-accounting.md#see-what-prtcas-paid-you",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "Remittance"
      },
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "Reference"
      },
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "Paid to you"
      },
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "Invoice value"
      },
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "Date"
      },
      {
        "file": "src/pages/subcontractor/SubInvoices.tsx",
        "text": "Invoices to PRTCAS"
      },
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "Paid"
      },
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "Part paid"
      },
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "visits paid"
      },
      {
        "file": "src/pages/subcontractor/SubRemittance.tsx",
        "text": "No remittances yet. When PRTCAS is paid for visits you’ve delivered, your share appears here."
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Couldn't load this section. Please try again shortly."
      }
    ]
  },
  {
    "id": "provider-connect-accounting",
    "version": 1,
    "title": "Connect Xero, QuickBooks or MYOB",
    "summary": "Link your Xero, QuickBooks Online or MYOB Business file so your invoices to PRTCAS and PRTCAS's payments post to your books.",
    "keywords": [
      "xero",
      "quickbooks",
      "myob",
      "accounting",
      "accounting software",
      "connect xero",
      "sync now",
      "bank account",
      "retention account",
      "map accounts"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/accounting",
    "when": [
      "Have your sign-in for Xero, QuickBooks Online or MYOB Business ready. You finish connecting on their site.",
      "Find two accounts in your chart of accounts: the bank account PRTCAS pays into, and an expense account for the retention.",
      "For Xero, use the account code or AccountID (the bank account needs a code, or use its AccountID). For QuickBooks, use the account number or the exact account name. For MYOB, use the account ID, for example 1-1110."
    ],
    "steps": [
      {
        "text": "Open Accounting integrations (the link is Accounting in a PRTCAS space).",
        "route": "/provider-portal/accounting"
      },
      {
        "text": "On the card for your software (Xero, QuickBooks Online or MYOB Business), click Connect."
      },
      {
        "text": "Sign in to your accounting software and allow the connection. You come back to this page afterwards."
      },
      {
        "text": "In Bank account PRTCAS pays into, enter the bank account as your software names it (see the hint under the boxes)."
      },
      {
        "text": "In the next box, the expense account for the retention, enter that account the same way."
      },
      {
        "text": "Click Save accounts."
      },
      {
        "text": "Click Sync now."
      }
    ],
    "notes": [
      "\"{provider} connected\" — the card shows Connected and your organisation's name. The two account boxes and the list of items to sync appear under it.",
      "\"Accounts saved — remittances post on the next sync\" — payments waiting for accounts post the next time you sync.",
      "\"Synced — {summary}\" — the summary counts the invoices and remittances posted. If anything didn't post or is waiting on you, it says \"Synced with problems — {summary}; {problems}. See the list below.\" instead.",
      "The second account box and the card text give a percentage for PRTCAS's retention, and so does the description of the retention entry posted to Xero, QuickBooks or MYOB. The amount posted is the retention on each PRTCAS payment.",
      "The hint under the account boxes says \"Nothing is posted until both are set.\", but invoices to PRTCAS post without them, and a payment with nothing retained needs only the bank account.",
      "If you cancel on your accounting software's screen, or its sign-in fails, you are sent to the Finance page instead of back here. In a legacy workspace that page may say the connection failed. A PRTCAS space has no Finance page and sees no message. Open the accounting page again: the card still shows Not connected, so click Connect to try again."
    ],
    "errors": [
      {
        "message": "{provider} connection failed — please try again",
        "meaning": "The provider's sign-in came back to this page with an error.",
        "fix": "Click Connect again and finish signing in."
      },
      {
        "message": "That provider isn't available yet — PRTCAS is still registering the app with them.",
        "meaning": "PRTCAS hasn't finished setting ProtectorCare up with that provider.",
        "fix": "Try again later, or use another provider."
      },
      {
        "message": "Couldn't reach the accounting provider — please try again.",
        "meaning": "The connect or sync request failed, for example because your login can't manage this connection.",
        "fix": "Try again. If it keeps failing, message PRTCAS from Messages."
      },
      {
        "message": "Last error: {error}",
        "meaning": "Shown on the card: the last connection or sync attempt failed, and the text says why. If the token refresh failed, the card shows Not connected once you reload the page.",
        "fix": "Click Connect to connect again, then Sync now."
      },
      {
        "message": "Couldn't load your account choices. Please try again shortly.",
        "meaning": "The saved account boxes didn't load.",
        "fix": "Reload the page after a moment."
      },
      {
        "message": "Something went wrong — please try again.",
        "meaning": "Save accounts didn't save the two accounts.",
        "fix": "Check each box holds an account as your software names it, then click Save accounts again."
      }
    ],
    "doc": "docs/platform/provider/invoices-remittance-and-accounting.md#connect-xero-quickbooks-or-myob",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Xero"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "QuickBooks Online"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "MYOB Business"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Accounting integrations"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Accounting"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Connect"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Bank account PRTCAS pays into"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Save accounts"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Sync now"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Connected"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "connected"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Accounts saved — remittances post on the next sync"
      },
      {
        "file": "src/pages/subcontractor/format.ts",
        "text": "Synced —"
      },
      {
        "file": "src/pages/subcontractor/format.ts",
        "text": "Synced with problems —"
      },
      {
        "file": "src/pages/subcontractor/format.ts",
        "text": ". See the list below."
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Nothing is posted until both are set."
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Not connected"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "connection failed — please try again"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "That provider isn’t available yet — PRTCAS is still registering the app with them."
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Couldn’t reach the accounting provider — please try again."
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Messages"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Last error:"
      },
      {
        "file": "src/pages/subcontractor/SubAccounting.tsx",
        "text": "Couldn’t load your account choices. Please try again shortly."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Something went wrong — please try again."
      }
    ]
  },
  {
    "id": "provider-message",
    "version": 1,
    "title": "Message PRTCAS, a client or a worker",
    "summary": "Start a conversation with PRTCAS operations, one of your clients or one of your workers.",
    "keywords": [
      "message",
      "messages",
      "contact prtcas",
      "client message",
      "message worker",
      "message client",
      "new message",
      "send message"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/messages",
    "when": [
      "To message a client, the client needs a portal login. PRTCAS sends the client's portal invite when it activates the client. My portals shows each client's portal status.",
      "To message a worker, the worker must be active in My workers and have a login linked to their worker record.",
      "A message can be up to 4,000 characters of text."
    ],
    "steps": [
      {
        "text": "Open Messages.",
        "route": "/provider-portal/messages"
      },
      {
        "text": "Click New message."
      },
      {
        "text": "In To, choose who the message is for: PRTCAS operations, a client (marked (client) after their name) or a worker (marked (worker) after their name)."
      },
      {
        "text": "Type your message in the Write a message box."
      },
      {
        "text": "Click Send."
      }
    ],
    "notes": [
      "\"Reply sent\" — your message to PRTCAS operations is sent. You see these words even for your first message to PRTCAS.",
      "\"Message sent\" — your message to the worker is sent. The worker reads it and replies in the worker app.",
      "\"Message sent — your client reads it in their portal\" — your message is sent, and your client gets a notification, \"New message from {business}\", that opens Messages in their phone portal."
    ],
    "errors": [
      {
        "message": "That client doesn't have a portal login yet, so they can't receive messages.",
        "meaning": "The client has no portal login, so nothing was sent.",
        "fix": "Check the client in My portals. PRTCAS sends the portal invite, so contact PRTCAS if it hasn't gone out."
      },
      {
        "message": "That client's portal access is suspended, so they can't receive messages.",
        "meaning": "The client's portal access has been suspended, so nothing was sent.",
        "fix": "Contact PRTCAS."
      },
      {
        "message": "That worker hasn't signed in to the worker app yet, so they can't receive messages.",
        "meaning": "The worker's record has no login linked to it, or the worker is no longer active in your business. Nothing was sent.",
        "fix": "Check the worker in My workers."
      },
      {
        "message": "Only your organisation's owners and managers can do this.",
        "meaning": "Your login no longer manages your business (as an active owner or admin, or in a legacy workspace as a company admin or manager), or the client is no longer an active client allocated to your business. Nothing was sent.",
        "fix": "Reload the page. If it keeps happening, contact PRTCAS."
      },
      {
        "message": "Couldn't load your clients' portal logins — only PRTCAS and workers are listed.",
        "meaning": "The list of your clients didn't load, so To shows only PRTCAS and your workers.",
        "fix": "Click Cancel and try again shortly."
      },
      {
        "message": "None of your clients has a portal login yet, so they can't be messaged here.",
        "meaning": "No client allocated to your business has a portal login yet.",
        "fix": "Message PRTCAS or a worker instead, or check your clients in My portals."
      },
      {
        "message": "Something went wrong — please try again.",
        "meaning": "The message couldn't be sent for another reason.",
        "fix": "Try again. If it keeps happening, contact PRTCAS."
      }
    ],
    "doc": "docs/platform/provider/messages.md#message-prtcas-a-client-or-a-worker",
    "checks": [
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "My portals"
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "My workers"
      },
      {
        "file": "src/pages/subcontractor/SubMessages.tsx",
        "text": "Messages"
      },
      {
        "file": "src/pages/subcontractor/SubMessages.tsx",
        "text": "New message"
      },
      {
        "file": "src/pages/subcontractor/SubMessages.tsx",
        "text": "To"
      },
      {
        "file": "src/pages/subcontractor/SubMessages.tsx",
        "text": "PRTCAS operations"
      },
      {
        "file": "src/pages/subcontractor/SubMessages.tsx",
        "text": "Write a message"
      },
      {
        "file": "src/pages/subcontractor/SubMessages.tsx",
        "text": "Send"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Reply sent"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Message sent"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Message sent — your client reads it in their portal"
      },
      {
        "file": "supabase/migrations/20261002021200_subcontractor_space_messages.sql",
        "text": "New message from"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "That client doesn’t have a portal login yet, so they can’t receive messages."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "That client’s portal access is suspended, so they can’t receive messages."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "That worker hasn’t signed in to the worker app yet, so they can’t receive messages."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Only your organisation’s owners and managers can do this."
      },
      {
        "file": "src/pages/subcontractor/SubMessages.tsx",
        "text": "Couldn’t load your clients’ portal logins — only PRTCAS and workers are listed."
      },
      {
        "file": "src/pages/subcontractor/SubMessages.tsx",
        "text": "Cancel"
      },
      {
        "file": "src/pages/subcontractor/SubMessages.tsx",
        "text": "None of your clients has a portal login yet, so they can’t be messaged here."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Something went wrong — please try again."
      }
    ]
  },
  {
    "id": "provider-add-worker",
    "version": 1,
    "title": "Add a worker and get their screening recorded",
    "summary": "Invite one of your own support workers to ProtectorCare, then hand their NDIS Worker Screening check to PRTCAS so they can be rostered.",
    "keywords": [
      "add worker",
      "invite worker",
      "new worker",
      "my workers",
      "screening",
      "worker screening",
      "ndiswsd",
      "send screening"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/workers",
    "when": [
      "PRTCAS has approved your business, and it isn't suspended.",
      "You have the worker's email address. If it already belongs to a ProtectorCare login, the worker must accept your invitation before they join.",
      "In a PRTCAS space, you also need the worker's NDIS Worker Screening check number and its expiry date."
    ],
    "steps": [
      {
        "text": "Open My workers.",
        "route": "/provider-portal/workers"
      },
      {
        "text": "Click + Add worker."
      },
      {
        "text": "Type the worker's name in Full name."
      },
      {
        "text": "Type their email address in Email."
      },
      {
        "text": "Click Send invite."
      },
      {
        "text": "Reload the page if the worker isn't in the list yet."
      },
      {
        "text": "In a PRTCAS space, click Send screening to PRTCAS on the worker's row."
      },
      {
        "text": "Type the check number in NDISWSD check number."
      },
      {
        "text": "Choose the date in Expiry date."
      },
      {
        "text": "Click Send to PRTCAS."
      }
    ],
    "notes": [
      "\"Invite sent — they complete onboarding and screening before their first shift\" — a new email address gets a login straight away, with an email inviting the worker to set a password. An address that already has a login is left unchanged: an invitation with an accept link is queued to be emailed, and the worker joins your list once they accept.",
      "\"Sent to PRTCAS to verify and record\" — PRTCAS's managers get a \"Worker screening to verify\" notification with the check number and expiry date. Your list doesn't change until PRTCAS records the check.",
      "Once PRTCAS records a cleared check that hasn't expired, the Screening column shows the check number and the month it expires, the worker's Status shows Current, and the button goes. Until then the status is Not recorded — cannot roster, Pending — cannot roster or Expired — cannot roster, and you can't assign the worker to a visit.",
      "In a PRTCAS space, the parts of the worker app that don't apply to workers you pay yourself (leave, expenses, manual timesheets, pay slips, team chat and the knowledge base) are refused, and your workers see the raw code not_available_in_subcontractor_space instead of an explanation. Tell your workers to come to you about pay and leave.",
      "For a worker who already has a login, \"Invite sent\" means only that the invitation email was queued, even when email delivery isn't set up, so the email may never arrive. In a PRTCAS space the worker has no other way to accept the invitation. If the worker gets nothing, contact PRTCAS.",
      "When an invite is refused, the screen shows a general message instead of the reason."
    ],
    "errors": [
      {
        "message": "Edge Function returned a non-2xx status code",
        "meaning": "The invite was refused, and the screen doesn't say why. The usual causes: you aren't an owner or admin of the business, the business isn't approved or has been suspended, the email address isn't valid, or no login could be created or found for it.",
        "fix": "Check the email address and try again. If it keeps happening, contact PRTCAS."
      },
      {
        "message": "Invitation recorded, but the email could not be sent. They can accept it from the banner when they next sign in.",
        "meaning": "The address already has a login, so an invitation was recorded, but its email couldn't be queued. The banner appears only inside the back-office app, so someone whose login doesn't open it won't see it.",
        "fix": "Add the worker again with the same email later. The same invitation is reused and the email is tried again."
      },
      {
        "message": "No workers yet. Invite your staff to onboard.",
        "meaning": "No active worker is linked to your business yet. Someone who already had a login appears only after accepting your invitation.",
        "fix": "Click + Add worker, or ask the worker to accept the invitation you sent."
      },
      {
        "message": "not_authorised",
        "meaning": "PRTCAS didn't receive the screening check: the worker isn't one of yours, or you aren't an owner or admin of the space.",
        "fix": "Reload My workers and try again from the worker's row. If it keeps happening, contact PRTCAS."
      },
      {
        "message": "Couldn't load this section. Please try again shortly.",
        "meaning": "The list of workers didn't load.",
        "fix": "Reload the page after a few minutes."
      }
    ],
    "doc": "docs/platform/provider/workers-and-portal-access.md#add-a-worker-and-get-their-screening-recorded",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "My workers"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "+ Add worker"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Full name"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Email"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Send invite"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Send screening to PRTCAS"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "NDISWSD check number"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Expiry date"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Send to PRTCAS"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Invite sent — they complete onboarding and screening before their first shift"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Sent to PRTCAS to verify and record"
      },
      {
        "file": "supabase/migrations/20261002020900_subcontractor_space_workers.sql",
        "text": "Worker screening to verify"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Screening"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Status"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Current"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Not recorded — cannot roster"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Pending — cannot roster"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Expired — cannot roster"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Invite sent"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Edge Function returned a non-2xx status code"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Invitation recorded, but the email could not be sent. They can accept it from the banner when they next sign in."
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "No workers yet. Invite your staff to onboard."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "not_authorised"
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Couldn't load this section. Please try again shortly."
      }
    ]
  },
  {
    "id": "provider-worker-mobile-invite",
    "version": 1,
    "title": "Resend a worker's phone app invite",
    "summary": "Send a worker a fresh link to set up the ProtectorCare worker app on their phone, when their earlier phone app invite hasn't been used yet.",
    "keywords": [
      "invite to mobile",
      "phone app",
      "mobile invite",
      "resend invite",
      "phone app invite",
      "worker app invite",
      "mobile app",
      "setup link",
      "copy link"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/portals",
    "when": [
      "The worker is listed on My portals as a Worker with the status Invited: they have no ProtectorCare login, and a phone app invite that is unused and less than 7 days old. Only those rows have the button.",
      "The worker's record has an email address.",
      "A worker listed as Active already has a login and doesn't need an invite: they sign in to the worker app with their email and password. Everyone you add on My workers has a login once they have joined."
    ],
    "steps": [
      {
        "text": "Open My portals.",
        "route": "/provider-portal/portals"
      },
      {
        "text": "Find the worker's row: Worker in the Portal column and Invited in the Status column."
      },
      {
        "text": "Click Invite to mobile on that row. In a legacy workspace it may read Mobile: Resend invite."
      },
      {
        "text": "If the message says email delivery isn't set up, click Copy link on it and send the link to the worker yourself."
      }
    ],
    "notes": [
      "\"Invite emailed to {email}\" — a new setup link was made and queued to be emailed to the worker. It opens the worker app's setup on their phone and works for 7 days. The message also has Copy link if you want to pass the link on yourself.",
      "\"Invite created for {email}, but email delivery isn't set up yet. Copy the setup link and send it to them yourself.\" — the link exists, but no email will go out. Click Copy link while the message is showing (15 seconds), then send the link to the worker.",
      "\"Setup link copied\" — the link is on your clipboard.",
      "When a phone app invite is refused, the screen shows the same general message whatever the reason."
    ],
    "errors": [
      {
        "message": "Add an email to this employee first",
        "meaning": "The worker's record has no email address, so nothing was sent.",
        "fix": "In a PRTCAS space, ask PRTCAS to add the worker's email address. In a legacy workspace, add it to the worker's employee record."
      },
      {
        "message": "We couldn't send the invite. Please try again, or email hello@prtcas.com.au if this keeps happening.",
        "meaning": "The invite was refused or failed, and the screen doesn't say why. For example, you aren't an owner or admin of the space, or the worker isn't one of yours.",
        "fix": "Try again. If it keeps happening, email the address in the message."
      },
      {
        "message": "Couldn't copy — select the link from the console instead",
        "meaning": "Your browser didn't let ProtectorCare copy the link.",
        "fix": "Click the button on the worker's row again to make a new link, then try Copy link again."
      }
    ],
    "doc": "docs/platform/provider/workers-and-portal-access.md#resend-a-workers-phone-app-invite",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "My portals"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Worker"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Invited"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Active"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "My workers"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Portal"
      },
      {
        "file": "src/pages/subcontractor/SubWorkers.tsx",
        "text": "Status"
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
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Setup link copied"
      },
      {
        "file": "src/components/employees/WorkerMobileInviteButton.tsx",
        "text": "Add an email to this employee first"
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
    "id": "provider-family-portal-access",
    "version": 1,
    "title": "Suspend or reactivate family portal access",
    "summary": "Stop a family member's access to the family portal for one of your clients, or switch it back on.",
    "keywords": [
      "family access",
      "family portal",
      "suspend",
      "reactivate",
      "suspend family",
      "portal access",
      "my portals"
    ],
    "roles": [],
    "personas": [
      "provider"
    ],
    "entityCap": "owner",
    "modules": [],
    "surface": "desktop",
    "route": "/provider-portal/portals",
    "when": [
      "Only Active family rows have Suspend, and only Suspended rows have Reactivate. Invited rows (approved, but they haven't signed in yet) have neither.",
      "A family member whose request is still waiting for approval is listed as Suspended too. Reactivate doesn't approve a request. In a PRTCAS space, approve it under Family access requests on the Provider Portal instead; in a legacy workspace, ask PRTCAS to approve it.",
      "You can't invite or suspend a client here. Client portal logins belong to PRTCAS, which sends the invite when it activates a client."
    ],
    "steps": [
      {
        "text": "Open My portals.",
        "route": "/provider-portal/portals"
      },
      {
        "text": "Find the family member's row: Family in the Portal column. The Access column names the client who consented."
      },
      {
        "text": "Click Suspend to stop their access, or Reactivate to switch it back on."
      }
    ],
    "notes": [
      "\"Suspended — family portal access stopped\" — the family member can no longer open the family portal, on the web or on the phone. Their row shows Suspended.",
      "\"Reactivated\" — access is switched back on. An approved contact shows Active, or Invited if they have never signed in. A request still waiting for approval shows Awaiting approval, and has no access until it is approved.",
      "Nothing is sent to the family member or the client either way, and there is no confirmation step.",
      "A family member's request that is still waiting for approval is shown as Suspended, although nobody suspended it."
    ],
    "errors": [
      {
        "message": "Only your organisation’s owners and managers can do this.",
        "meaning": "The change was refused: you aren't an owner or admin, or the client is no longer active with your business (for example, their allocation ended or they were paused).",
        "fix": "Reload the page. If the row has gone, that client is no longer yours to manage."
      },
      {
        "message": "Something went wrong — please try again.",
        "meaning": "The change failed for another reason.",
        "fix": "Try again. If it keeps happening, contact PRTCAS."
      },
      {
        "message": "Couldn't load this section. Please try again shortly.",
        "meaning": "The list didn't load.",
        "fix": "Reload the page after a few minutes."
      },
      {
        "message": "No portal users yet. Client and family invites go out when a client is activated.",
        "meaning": "You have no active clients yet, and none of your workers has a login or an open phone app invite.",
        "fix": "Nothing to do until PRTCAS activates a client for you."
      }
    ],
    "doc": "docs/platform/provider/workers-and-portal-access.md#suspend-or-reactivate-family-portal-access",
    "checks": [
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Active"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Suspend"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Suspended"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Reactivate"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Invited"
      },
      {
        "file": "src/components/entities/FamilyRequestsPanel.tsx",
        "text": "Family access requests"
      },
      {
        "file": "src/pages/ProviderPortal.tsx",
        "text": "Provider Portal"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "My portals"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Family"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Portal"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Access"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Suspended — family portal access stopped"
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "Awaiting approval"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Reactivated"
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Only your organisation’s owners and managers can do this."
      },
      {
        "file": "src/hooks/use-subcontractor-workspace.ts",
        "text": "Something went wrong — please try again."
      },
      {
        "file": "src/pages/subcontractor/SubcontractorShell.tsx",
        "text": "Couldn't load this section. Please try again shortly."
      },
      {
        "file": "src/pages/subcontractor/SubPortals.tsx",
        "text": "No portal users yet. Client and family invites go out when a client is activated."
      }
    ]
  }
];
