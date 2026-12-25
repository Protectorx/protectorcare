// GENERATED FILE — do not edit. Built from docs/platform/worker/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- worker
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "mobile-unavailability",
    "version": 1,
    "title": "Add unavailable days",
    "summary": "Tell the office which days you can't work, from the worker app on your phone.",
    "keywords": [
      "unavailable",
      "unavailability",
      "days off",
      "can't work",
      "cannot work",
      "block days",
      "not available",
      "availability"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/work?tab=unav",
    "when": [
      "The first day can be today or later. A block covers whole days, from the first day to the last.",
      "You don't need signal. A block saved with no signal waits on your phone and is sent when you are back online."
    ],
    "steps": [
      {
        "text": "Tap Work in the bar at the bottom of the screen.",
        "route": "/m/work"
      },
      {
        "text": "Tap the Unavailability tab.",
        "route": "/m/work?tab=unav"
      },
      {
        "text": "Tap + Add."
      },
      {
        "text": "In From, choose the first day you can't work."
      },
      {
        "text": "In To, choose the last day. For a single day, leave it on the same day as From."
      },
      {
        "text": "If you like, type a reason in Reason (optional)."
      },
      {
        "text": "Tap Save."
      }
    ],
    "notes": [
      "\"Unavailability added\" — the block is saved and shows in the list with the tag Saved. The days show as a date range, or as one day followed by \"all day\".",
      "\"Saved — will sync when online\" — you have no signal, so the block waits on your phone with the tag Waiting to sync. When you are back online it is sent, and you see \"Back online — {count} saved {items} sent\".",
      "The list also shows blocks added on the web, including recurring ones, with their times. Blocks that ended before yesterday drop off the list.",
      "The phone can't remove a block, add a recurring day or block part of a day. Use the web Availability tab, or ask your manager. When the server refuses a block, the app shows its code (past_dates, invalid_dates) instead of a sentence."
    ],
    "errors": [
      {
        "message": "Check the dates — To can’t be before From.",
        "meaning": "To is earlier than From, or a date is empty.",
        "fix": "Choose the dates again, then tap Save."
      },
      {
        "message": "past_dates",
        "meaning": "The first day is before yesterday. This can happen when a block waited offline for a few days, or the phone's date is wrong.",
        "fix": "Add the block again from today."
      },
      {
        "message": "invalid_dates",
        "meaning": "The last day is more than 366 days after the first day, or To is before From.",
        "fix": "Split a long block into shorter ones."
      },
      {
        "message": "Couldn’t load {your unavailability}",
        "meaning": "The list couldn't be loaded, usually because you have no signal.",
        "fix": "Tap Try again when you have signal."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your worker app sign-in has ended.",
        "fix": "Sign in again, then add the block again."
      }
    ],
    "doc": "docs/platform/worker/availability-and-leave.md#add-unavailable-days",
    "checks": [
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Work"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Unavailability"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "+ Add"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "From"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "To"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Reason (optional)"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Save"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Saved"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Unavailability added"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "all day"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Waiting to sync"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Saved — will sync when online"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Back online —"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "saved"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "sent"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Availability"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Check the dates — To can’t be before From."
      },
      {
        "file": "supabase/migrations/20260927190000_worker_mobile_design_b.sql",
        "text": "past_dates"
      },
      {
        "file": "supabase/migrations/20260723140000_module3b_leave_rpcs.sql",
        "text": "invalid_dates"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "label=\"Work\""
      },
      {
        "file": "src/pages/mobile/Work.tsx",
        "text": "[\"unav\", \"Unavailability\"]"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "openLabel=\"+ Add\""
      }
    ]
  },
  {
    "id": "worker-add-unavailability-web",
    "version": 1,
    "title": "Tell the office when you can't work",
    "summary": "Block a day of the week, or a range of dates, when you can't work, from the web Worker Portal.",
    "keywords": [
      "unavailable",
      "unavailability",
      "availability",
      "can't work",
      "cannot work",
      "block days",
      "recurring",
      "days off",
      "not available"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=unavailability",
    "when": [
      "You need a connection. The Availability tab doesn't open while you are offline.",
      "A block takes effect straight away. Nobody approves it."
    ],
    "steps": [
      {
        "text": "In the Worker Portal, open the Availability tab.",
        "route": "/worker?tab=unavailability"
      },
      {
        "text": "In Type, choose Recurring for the same day every week, or One-off for particular dates."
      },
      {
        "text": "For Recurring, choose the weekday in Day. For One-off, choose the first date in From, and the last date in To (optional) if the block is longer than a day."
      },
      {
        "text": "To block only part of the day, untick All day and enter the start and end times."
      },
      {
        "text": "If you like, type a reason in Reason (optional)."
      },
      {
        "text": "Click Add."
      },
      {
        "text": "To remove a block later, click the bin icon (Remove) beside it."
      }
    ],
    "notes": [
      "A message confirms the unavailability is added. The block shows in the list as the weekday or dates, then the times or All day. A recurring block is marked recurring.",
      "Removing a block takes effect at once, with no question first, and a message confirms it is removed.",
      "\"No unavailability set — you're available for rostering.\" — you have no blocks.",
      "If the help panel's Take me there link doesn't switch tabs, click the Availability tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "{field} is required",
        "meaning": "A box the block needs is empty: the first date of a one-off block, or a time when All day is unticked.",
        "fix": "Fill in the box named in the message, then click Add."
      },
      {
        "message": "Please fix the {count} highlighted fields",
        "meaning": "More than one box needs fixing, for example the first date and both times.",
        "fix": "Fix each box marked in red, then click Add."
      },
      {
        "message": "To time must be after from time",
        "meaning": "The end time is the same as or earlier than the start time. A block can't run past midnight.",
        "fix": "Enter a later end time, or add two blocks."
      },
      {
        "message": "{field} must be on or after {other}",
        "meaning": "The last date is before the first date.",
        "fix": "Choose a later last date."
      },
      {
        "message": "You're offline. This will be available again once you're back online",
        "meaning": "You have no connection, so the tab can't open.",
        "fix": "Reconnect, then open the tab again."
      },
      {
        "message": "You're offline — reconnect and try again.",
        "meaning": "The connection dropped as you clicked Add or Remove.",
        "fix": "Reconnect and try again."
      }
    ],
    "doc": "docs/platform/worker/availability-and-leave.md#tell-the-office-when-you-cant-work",
    "checks": [
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Availability"
      },
      {
        "file": "src/pages/mobile/work/Leave.tsx",
        "text": "Type"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Recurring"
      },
      {
        "file": "src/components/worker/WorkerUnavailabilityTab.tsx",
        "text": "One-off"
      },
      {
        "file": "src/components/worker/WorkerUnavailabilityTab.tsx",
        "text": "Day"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "From"
      },
      {
        "file": "src/components/worker/WorkerUnavailabilityTab.tsx",
        "text": "To (optional)"
      },
      {
        "file": "src/components/worker/WorkerUnavailabilityTab.tsx",
        "text": "All day"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Reason (optional)"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Add"
      },
      {
        "file": "src/components/worker/WorkerUnavailabilityTab.tsx",
        "text": "Remove"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "recurring"
      },
      {
        "file": "src/components/worker/WorkerUnavailabilityTab.tsx",
        "text": "No unavailability set — you're available for rostering."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "is required"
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
        "file": "src/components/worker/WorkerUnavailabilityTab.tsx",
        "text": "To time must be after from time"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "must be on or after"
      },
      {
        "file": "src/components/worker/RequiresOnline.tsx",
        "text": "You're offline. This will be available again once you're back online"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "You're offline — reconnect and try again."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<CalendarOff className=\"h-3.5 w-3.5\" /> Availability"
      },
      {
        "file": "src/components/worker/WorkerUnavailabilityTab.tsx",
        "text": "aria-label=\"Remove\""
      }
    ]
  },
  {
    "id": "worker-request-leave-web",
    "version": 1,
    "title": "Request leave (web)",
    "summary": "Ask your manager for leave from the web Worker Portal, choosing from five leave types, including family and domestic violence leave.",
    "keywords": [
      "leave",
      "request leave",
      "annual leave",
      "sick leave",
      "sick",
      "personal leave",
      "carer's leave",
      "unpaid leave",
      "fdv",
      "family and domestic violence leave",
      "holiday",
      "time off",
      "day off"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=leave",
    "when": [
      "You need a connection. The Leave tab doesn't open while you are offline.",
      "Check My leave first: the web doesn't stop you asking for days you have already requested."
    ],
    "steps": [
      {
        "text": "In the Worker Portal, open the Leave tab.",
        "route": "/worker?tab=leave"
      },
      {
        "text": "Under Request leave, choose the leave type in Type."
      },
      {
        "text": "Choose the first day in From."
      },
      {
        "text": "For more than one day, choose the last day in To."
      },
      {
        "text": "If you like, type a reason in Reason (optional). For family and domestic violence leave, a reason isn't needed."
      },
      {
        "text": "Click Request."
      }
    ],
    "notes": [
      "A message confirms the leave is requested, with \"Pending approval.\" under it.",
      "The request shows under My leave with the type, the dates and the Pending badge. When it is decided, the badge changes to Approved or Rejected.",
      "\"FDV leave is a confidential NES entitlement — a reason is optional and not required.\" — shown under the form when Family & Domestic Violence leave is chosen.",
      "A request sent from the web doesn't notify your managers, and it isn't checked against leave you have already asked for. Tell your manager you have sent it, or send it from the phone app, which does both. You aren't sent any notification when a request is decided: check the badge under My leave. You can't withdraw or change a request once it is sent. The form doesn't stop you choosing a day in the past, so check From and To before you click Request. Don't rely on the Leave balances card on this tab: it is worked out without your start date and employment type. The phone app's balances use both. If the help panel's Take me there link doesn't switch tabs, click the Leave tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "{field} is required",
        "meaning": "From is empty.",
        "fix": "Choose the first day, then click Request."
      },
      {
        "message": "{field} must be on or after {other}",
        "meaning": "To is before From.",
        "fix": "Choose a later last day."
      },
      {
        "message": "You're offline. This will be available again once you're back online",
        "meaning": "You have no connection, so the tab can't open.",
        "fix": "Reconnect, then open the tab again."
      },
      {
        "message": "You're offline — reconnect and try again.",
        "meaning": "The connection dropped as you clicked Request.",
        "fix": "Reconnect, then click Request again."
      },
      {
        "message": "Your session has expired — sign in again.",
        "meaning": "Your web sign-in has ended.",
        "fix": "Sign in again, then send the request."
      }
    ],
    "doc": "docs/platform/worker/availability-and-leave.md#request-leave-web",
    "checks": [
      {
        "file": "src/pages/mobile/work/Leave.tsx",
        "text": "Leave"
      },
      {
        "file": "src/components/worker/WorkerLeaveTab.tsx",
        "text": "My leave"
      },
      {
        "file": "src/components/worker/WorkerLeaveTab.tsx",
        "text": "Request leave"
      },
      {
        "file": "src/pages/mobile/work/Leave.tsx",
        "text": "Type"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "From"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "To"
      },
      {
        "file": "src/pages/mobile/work/Unavailability.tsx",
        "text": "Reason (optional)"
      },
      {
        "file": "src/pages/mobile/work/Leave.tsx",
        "text": "Request"
      },
      {
        "file": "src/components/worker/WorkerLeaveTab.tsx",
        "text": "Pending approval."
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Pending"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Approved"
      },
      {
        "file": "src/components/worker/WorkerLeaveTab.tsx",
        "text": "Rejected"
      },
      {
        "file": "src/lib/leave-engine.ts",
        "text": "Family & Domestic Violence leave"
      },
      {
        "file": "src/components/worker/WorkerLeaveTab.tsx",
        "text": "FDV leave is a confidential NES entitlement — a reason is optional and not required."
      },
      {
        "file": "src/components/worker/WorkerLeaveTab.tsx",
        "text": "Leave balances"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "is required"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "must be on or after"
      },
      {
        "file": "src/components/worker/RequiresOnline.tsx",
        "text": "You're offline. This will be available again once you're back online"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "You're offline — reconnect and try again."
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "Your session has expired — sign in again."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Plane className=\"h-3.5 w-3.5\" /> Leave"
      },
      {
        "file": "src/components/worker/WorkerLeaveTab.tsx",
        "text": "<Send className=\"h-4 w-4 mr-1\" />} Request"
      }
    ]
  },
  {
    "id": "mobile-finish-onboarding",
    "version": 1,
    "title": "Finish onboarding and send it to your manager",
    "summary": "Add each item the Before your first shift card lists, then send your onboarding to your manager for approval from the phone app.",
    "keywords": [
      "onboarding",
      "before first shift",
      "missing",
      "send to manager",
      "checklist",
      "approval",
      "ready to work",
      "changes requested",
      "asked for changes",
      "resubmit",
      "manager feedback"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/today",
    "when": [
      "If you set up the app from an invite, your onboarding was sent to your manager when you created your PIN. The card then says it is with your manager and has no send button: just add what is still listed.",
      "You can send before every item is done, but your manager sees what is still outstanding when they review it.",
      "New bank details go to your manager first. The bank item shows \"Sent — waiting for your manager\" until they review them, then Add again until the change takes effect about 24 hours after approval. Don't send them again in that time."
    ],
    "steps": [
      {
        "text": "Tap Today in the bottom bar.",
        "route": "/m/today"
      },
      {
        "text": "In the Before your first shift card, tap Add next to an item, or Upload next to Screening & compliance documents."
      },
      {
        "text": "Fill in and save the item on the Profile screen that opens."
      },
      {
        "text": "Go back to Today and repeat for each item still listed.",
        "route": "/m/today"
      },
      {
        "text": "Tap Send to my manager for approval. If your manager asked for changes, the button says Send the changes to my manager."
      }
    ],
    "notes": [
      "\"Sent to your manager for approval\" — the card now says \"With your manager for approval.\" and the send button goes away. Your organisation's managers and admins get a notification, \"Onboarding ready for review\".",
      "\"Already with your manager\" — it had already been sent or approved, so nothing changed.",
      "Once your manager approves you and nothing required is left, the card disappears from Today. If they approve you while an item is still open, the card says \"Approved — a few things still need attention.\" and keeps listing it.",
      "If you set up the app from an invite, your onboarding goes to your manager as soon as you create your PIN, before you can add your tax declaration or emergency contact. You can't send it again while it is with your manager, so tell your manager once you've added the rest."
    ],
    "errors": [
      {
        "message": "Couldn’t check your onboarding status.",
        "meaning": "The card couldn't load your checklist.",
        "fix": "Check you have signal, then tap Try again."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your app session expired or was ended, so the app signed you out.",
        "fix": "Sign in to the app again, then open Today."
      }
    ],
    "doc": "docs/platform/worker/before-your-first-shift.md#finish-onboarding-and-send-it-to-your-manager",
    "checks": [
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Add"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Today"
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Before your first shift"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Upload"
      },
      {
        "file": "supabase/migrations/20260930030000_worker_onboarding_readiness.sql",
        "text": "Screening & compliance documents"
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Send to my manager for approval"
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Send the changes to my manager"
      },
      {
        "file": "src/hooks/use-worker-readiness.ts",
        "text": "Sent to your manager for approval"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "With your manager for approval."
      },
      {
        "file": "supabase/migrations/20260930030000_worker_onboarding_readiness.sql",
        "text": "Onboarding ready for review"
      },
      {
        "file": "src/components/worker/WorkerReadinessPanel.tsx",
        "text": "Already with your manager"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Approved — a few things still need attention."
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Couldn’t check your onboarding status."
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "{i.key === \"screening\" ? \"Upload\" : \"Add\"}"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "<ReadinessCard />"
      }
    ]
  },
  {
    "id": "worker-finish-onboarding-web",
    "version": 1,
    "title": "Finish onboarding and submit it for approval (web)",
    "summary": "Complete each item in the Before your first shift panel, then submit your onboarding to your manager for approval from the web Worker Portal.",
    "keywords": [
      "onboarding",
      "before first shift",
      "submit for approval",
      "readiness",
      "checklist",
      "approval",
      "changes requested",
      "asked for changes",
      "resubmit",
      "manager feedback"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=today",
    "when": [
      "Your login must be linked to your worker record. If it isn't, the Worker Portal asks you to link it before it shows anything else.",
      "You can submit before every item is ticked, but your manager sees what is still outstanding when they review it."
    ],
    "steps": [
      {
        "text": "Open the Worker Portal.",
        "route": "/worker?tab=today"
      },
      {
        "text": "In the Before your first shift panel, click the link under an item that has no tick, for example Profile tab or Profile tab → Tax declaration."
      },
      {
        "text": "Complete the item on the tab that opens."
      },
      {
        "text": "Repeat for each item that still has no tick."
      },
      {
        "text": "Click Submit for approval. If your manager asked for changes, the button says Resubmit for approval."
      }
    ],
    "notes": [
      "\"Submitted — your manager has been notified\" — the panel now says \"With your manager for approval.\" and the button goes away. Your organisation's managers and admins get a notification, \"Onboarding ready for review\".",
      "\"Already with your manager\" — it had already been sent or approved, so nothing changed.",
      "Once your manager approves you and nothing required is left, the panel disappears. If they approve you while an item is still open, it says \"Approved — a few things still need attention.\"",
      "The link under Screening & compliance documents says Documents tab, but a file stored on that tab doesn't tick off the item, and the web Worker Portal can't upload a qualification. Upload qualification renewals in the phone app (Profile → Qualifications), and ask your manager to record your screening clearance. The Profile tab's Incomplete Profile box lists Superannuation as missing, although the super fund is optional."
    ],
    "errors": [
      {
        "message": "Couldn’t check your onboarding status.",
        "meaning": "The panel couldn't load your checklist.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/worker/before-your-first-shift.md#finish-onboarding-and-submit-it-for-approval-web",
    "checks": [
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Before your first shift"
      },
      {
        "file": "src/components/worker/WorkerReadinessPanel.tsx",
        "text": "Profile tab"
      },
      {
        "file": "src/components/worker/WorkerReadinessPanel.tsx",
        "text": "Profile tab → Tax declaration"
      },
      {
        "file": "src/components/worker/WorkerReadinessPanel.tsx",
        "text": "Submit for approval"
      },
      {
        "file": "src/components/worker/WorkerReadinessPanel.tsx",
        "text": "Resubmit for approval"
      },
      {
        "file": "src/components/worker/WorkerReadinessPanel.tsx",
        "text": "Submitted — your manager has been notified"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "With your manager for approval."
      },
      {
        "file": "supabase/migrations/20260930030000_worker_onboarding_readiness.sql",
        "text": "Onboarding ready for review"
      },
      {
        "file": "src/components/worker/WorkerReadinessPanel.tsx",
        "text": "Already with your manager"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Approved — a few things still need attention."
      },
      {
        "file": "supabase/migrations/20260930030000_worker_onboarding_readiness.sql",
        "text": "Screening & compliance documents"
      },
      {
        "file": "src/components/worker/WorkerReadinessPanel.tsx",
        "text": "Documents tab"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Qualifications"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Incomplete Profile"
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Couldn’t check your onboarding status."
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Try again"
      },
      {
        "file": "src/components/worker/WorkerReadinessPanel.tsx",
        "text": "Before your first shift</p>"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<WorkerReadinessPanel onOpenTab={setTab} />"
      }
    ]
  },
  {
    "id": "mobile-tax-declaration",
    "version": 1,
    "title": "Fill in your tax file number declaration",
    "summary": "Answer the tax file number declaration questions and sign it in the phone app, so payroll knows how much tax to take from your pay.",
    "keywords": [
      "tfn",
      "tax file number",
      "tax declaration",
      "tax free threshold",
      "residency",
      "study loan",
      "help debt"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/profile?sec=tax",
    "when": [
      "Have your tax file number ready, unless you are choosing one of the other answers (applied for one, under 18, receiving a pension, or not quoting it).",
      "Claim the tax-free threshold from one employer only. The form suggests the one that usually pays you most."
    ],
    "steps": [
      {
        "text": "Tap Profile in the bottom bar.",
        "route": "/m/profile"
      },
      {
        "text": "Tap Tax declaration.",
        "route": "/m/profile?sec=tax"
      },
      {
        "text": "If a declaration is already on file, tap Make a new declaration."
      },
      {
        "text": "Under Tax file number, choose one answer. If you choose I have a tax file number, type the number in the box below it."
      },
      {
        "text": "Under Residency for tax purposes, choose Australian resident for tax, Foreign resident or Working holiday maker."
      },
      {
        "text": "If you chose Australian resident for tax, answer Claim the tax-free threshold from this employer? with Yes, claim it here or No — I claim it elsewhere."
      },
      {
        "text": "Answer Do you have a HELP, VSL, SFSS, SSL or TSL study loan? with Yes or No."
      },
      {
        "text": "Check your name in Sign with your full name."
      },
      {
        "text": "Tick I declare the information I’ve given is true and correct."
      },
      {
        "text": "Tap Save tax declaration."
      }
    ],
    "notes": [
      "\"Tax declaration saved — payroll uses it from your next pay\" — the section now lists your answers, and your tax file number shows only its last 3 digits.",
      "The Tax file number declaration item is no longer listed on the Before your first shift card.",
      "If you choose I’ve applied for one, the form says tax is taken at the top rate of 47% after 28 days, whatever your residency. Payroll uses 45% for foreign residents and working holiday makers."
    ],
    "errors": [
      {
        "message": "Say whether you have a tax file number.",
        "meaning": "No answer is chosen under Tax file number.",
        "fix": "Choose one answer."
      },
      {
        "message": "That tax file number isn’t valid — check the 9 digits.",
        "meaning": "The number you typed fails the tax file number check.",
        "fix": "Check the number and type it again."
      },
      {
        "message": "Choose your residency for tax.",
        "meaning": "No answer is chosen under Residency for tax purposes.",
        "fix": "Choose one answer."
      },
      {
        "message": "Answer the tax-free threshold question.",
        "meaning": "You haven't answered the tax-free threshold question (or haven't chosen a residency yet).",
        "fix": "Choose your residency, then answer Claim the tax-free threshold from this employer? if it appears."
      },
      {
        "message": "Answer the study and training loan question.",
        "meaning": "The study loan question has no answer.",
        "fix": "Choose Yes or No."
      },
      {
        "message": "Type your full name to sign.",
        "meaning": "The name box has fewer than 2 characters.",
        "fix": "Type your full name in Sign with your full name."
      },
      {
        "message": "Confirm the declaration is true and correct.",
        "meaning": "The declaration box isn't ticked.",
        "fix": "Tick I declare the information I’ve given is true and correct."
      },
      {
        "message": "Check your connection and try again.",
        "meaning": "Shown under a heading saying your tax declaration couldn't be loaded: the section couldn't fetch your current declaration.",
        "fix": "Check you have signal, then tap Try again."
      }
    ],
    "doc": "docs/platform/worker/before-your-first-shift.md#fill-in-your-tax-file-number-declaration",
    "checks": [
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Tax declaration"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Make a new declaration"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Tax file number"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "I have a tax file number"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Residency for tax purposes"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Australian resident for tax"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Foreign resident"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Working holiday maker"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Claim the tax-free threshold from this employer?"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Yes, claim it here"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "No — I claim it elsewhere"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Do you have a HELP, VSL, SFSS, SSL or TSL study loan?"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Yes"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "No"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Sign with your full name"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "I declare the information I’ve given is true and correct."
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Save tax declaration"
      },
      {
        "file": "src/hooks/use-worker-readiness.ts",
        "text": "Tax declaration saved — payroll uses it from your next pay"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Tax file number declaration"
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Before your first shift"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "I’ve applied for one"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Say whether you have a tax file number."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "That tax file number isn’t valid — check the 9 digits."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Choose your residency for tax."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Answer the tax-free threshold question."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Answer the study and training loan question."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Type your full name to sign."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Confirm the declaration is true and correct."
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Check your connection and try again."
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "worker-tax-declaration-web",
    "version": 1,
    "title": "Fill in your tax file number declaration (web)",
    "summary": "Answer the tax file number declaration questions and sign it in the web Worker Portal, so payroll knows how much tax to take from your pay.",
    "keywords": [
      "tfn",
      "tax file number",
      "tax declaration",
      "tax free threshold",
      "residency",
      "study loan"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=profile",
    "when": [
      "Have your tax file number ready, unless you are choosing one of the other answers (applied for one, under 18, receiving a pension, or not quoting it).",
      "Claim the tax-free threshold from one employer only. The form suggests the one that usually pays you most."
    ],
    "steps": [
      {
        "text": "Open the Profile tab in the Worker Portal.",
        "route": "/worker?tab=profile"
      },
      {
        "text": "Scroll down to the Tax declaration card."
      },
      {
        "text": "If a declaration is already on file, click Make a new declaration."
      },
      {
        "text": "Under Tax file number, choose one answer. If you choose I have a tax file number, type the number in the box below it."
      },
      {
        "text": "Under Residency for tax purposes, choose Australian resident for tax, Foreign resident or Working holiday maker."
      },
      {
        "text": "If you chose Australian resident for tax, answer Claim the tax-free threshold from this employer? with Yes, claim it here or No — I claim it elsewhere."
      },
      {
        "text": "Answer Do you have a HELP, VSL, SFSS, SSL or TSL study loan? with Yes or No."
      },
      {
        "text": "Check your name in Sign with your full name."
      },
      {
        "text": "Tick I declare the information I’ve given is true and correct."
      },
      {
        "text": "Click Save tax declaration."
      }
    ],
    "notes": [
      "\"Tax declaration saved — payroll uses it from your next pay\" — the card shows a summary of your answers, with your tax file number as its last 3 digits, and \"Signed by {name} on {date}\".",
      "The Tax file number declaration item in the Before your first shift panel is ticked.",
      "If you choose I’ve applied for one, the form says tax is taken at the top rate of 47% after 28 days, whatever your residency. Payroll uses 45% for foreign residents and working holiday makers. If the help panel's Take me there link doesn't switch tabs, click the Profile tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "Say whether you have a tax file number.",
        "meaning": "No answer is chosen under Tax file number.",
        "fix": "Choose one answer."
      },
      {
        "message": "That tax file number isn’t valid — check the 9 digits.",
        "meaning": "The number you typed fails the tax file number check.",
        "fix": "Check the number and type it again."
      },
      {
        "message": "Choose your residency for tax.",
        "meaning": "No answer is chosen under Residency for tax purposes.",
        "fix": "Choose one answer."
      },
      {
        "message": "Answer the tax-free threshold question.",
        "meaning": "You haven't answered the tax-free threshold question (or haven't chosen a residency yet).",
        "fix": "Choose your residency, then answer Claim the tax-free threshold from this employer? if it appears."
      },
      {
        "message": "Answer the study and training loan question.",
        "meaning": "The study loan question has no answer.",
        "fix": "Choose Yes or No."
      },
      {
        "message": "Type your full name to sign.",
        "meaning": "The name box has fewer than 2 characters.",
        "fix": "Type your full name in Sign with your full name."
      },
      {
        "message": "Confirm the declaration is true and correct.",
        "meaning": "The declaration box isn't ticked.",
        "fix": "Tick I declare the information I’ve given is true and correct."
      },
      {
        "message": "Couldn’t load your tax declaration.",
        "meaning": "The card couldn't load your current declaration.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/worker/before-your-first-shift.md#fill-in-your-tax-file-number-declaration-web",
    "checks": [
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Tax declaration"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Make a new declaration"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Tax file number"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "I have a tax file number"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Residency for tax purposes"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Australian resident for tax"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Foreign resident"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Working holiday maker"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Claim the tax-free threshold from this employer?"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Yes, claim it here"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "No — I claim it elsewhere"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Do you have a HELP, VSL, SFSS, SSL or TSL study loan?"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Yes"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "No"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Sign with your full name"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "I declare the information I’ve given is true and correct."
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Save tax declaration"
      },
      {
        "file": "src/hooks/use-worker-readiness.ts",
        "text": "Tax declaration saved — payroll uses it from your next pay"
      },
      {
        "file": "src/components/worker/WorkerTaxCard.tsx",
        "text": "Signed by"
      },
      {
        "file": "src/components/worker/TaxDeclarationForm.tsx",
        "text": "Tax file number declaration"
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Before your first shift"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "I’ve applied for one"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Say whether you have a tax file number."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "That tax file number isn’t valid — check the 9 digits."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Choose your residency for tax."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Answer the tax-free threshold question."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Answer the study and training loan question."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Type your full name to sign."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Confirm the declaration is true and correct."
      },
      {
        "file": "src/components/worker/WorkerTaxCard.tsx",
        "text": "Couldn’t load your tax declaration."
      },
      {
        "file": "src/components/mobile/ReadinessCard.tsx",
        "text": "Try again"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<TabsTrigger value=\"profile\""
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<WorkerTaxCard defaultName="
      },
      {
        "file": "src/components/worker/WorkerTaxCard.tsx",
        "text": "Tax declaration</CardTitle>"
      }
    ]
  },
  {
    "id": "mobile-complete-shift",
    "version": 1,
    "title": "Complete a shift and check out",
    "summary": "Record the supports you delivered, your progress note, wellbeing, any incident, medication and travel, then check out of the shift.",
    "keywords": [
      "complete",
      "complete shift",
      "check out",
      "checkout",
      "progress note",
      "dictate",
      "incident",
      "report incident",
      "reportable",
      "km",
      "kilometres",
      "mileage",
      "travel",
      "clock off",
      "ai assist",
      "declaration",
      "supports",
      "medication"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/today",
    "when": [
      "You must be checked in to the shift. Submitting the wizard is what checks you out.",
      "You need signal to submit. Your answers are kept on this phone until you submit, so you can finish when you're back in signal.",
      "Any supports you ticked on the On shift screen are already ticked in step 1."
    ],
    "steps": [
      {
        "text": "On Today, tap Continue shift on the shift you're checked in to.",
        "route": "/m/today"
      },
      {
        "text": "Tap Complete shift."
      },
      {
        "text": "On Supports delivered, tick each support you delivered, then tap Next."
      },
      {
        "text": "On Progress note, type what happened in plain, objective words. You can tap Dictate note and speak instead, or tap AI assist for a draft, then read and correct it."
      },
      {
        "text": "Tap Next. The app fills in step 3 from your note, and if the note mentions no incident it skips straight to step 4."
      },
      {
        "text": "On Wellbeing & incidents, choose an answer for Mood, Meals and Mobility."
      },
      {
        "text": "Choose No incident to report, or choose Report an incident, describe what happened and pick a Severity (Minor, Moderate or Reportable). Then tap Next."
      },
      {
        "text": "On Medication, travel & submit, choose Prompted & taken, Refused — coordinator notified or Not scheduled."
      },
      {
        "text": "Type the kilometres you travelled for this shift in Distance (km) — travel for this shift, and tap Client was transported if you drove the client."
      },
      {
        "text": "If the screen says some rostered supports were not completed, type why in the box under that message."
      },
      {
        "text": "Tick I declare this record is true and accurate."
      },
      {
        "text": "Tap Submit & check out."
      },
      {
        "text": "Read What just happened, then tap Back to Today."
      }
    ],
    "notes": [
      "\"Shift complete.\" — you are checked out and the shift is marked completed. On Today the shift now shows Submitted.",
      "\"Progress note saved to {first}’s client record\" — your note, with the wellbeing answers, supports delivered, medication and transport, is on the client's record.",
      "\"Incident report sent to your coordinator\" — shown when you reported an incident. The incident is created for the office to triage.",
      "Submit & check out needs signal. Unlike leave, expenses and timesheet entries, a shift completion is not queued to send later: with no signal the submit fails. Your answers stay on the phone, so tap Submit & check out again when you're back in signal. If you never checked in to the shift, the app can't complete it, and a manager can't complete a shift you never checked in to either. Tell your manager straight away. What just happened says \"Sent for billing — {service}, {hours}\" even when billing failed. A distance that isn't a plain number, for example one with km typed after it, is dropped without a message, so no travel claim is made. Type digits only."
    ],
    "errors": [
      {
        "message": "Write a little more in your progress note (step 2).",
        "meaning": "The progress note is shorter than 20 characters.",
        "fix": "Tap Back to step 2 and add more detail."
      },
      {
        "message": "Describe what happened in a little more detail.",
        "meaning": "You chose Report an incident, but the description is shorter than 20 characters.",
        "fix": "Go back to step 3 and describe what happened, when and who was involved."
      },
      {
        "message": "Check the kilometres.",
        "meaning": "The distance is below 0 or above 1,000 km.",
        "fix": "Correct the number in Distance (km) — travel for this shift."
      },
      {
        "message": "You haven't checked in to this shift yet.",
        "meaning": "There is no open check-in for this shift. You may never have checked in, or you were already checked out (for example on the web).",
        "fix": "If you never checked in, tell your manager. If you checked out on the web, complete the shift there."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your sign-in on this phone has expired.",
        "fix": "Sign in again. Your answers are still on the phone, so open the shift and tap Submit & check out again."
      },
      {
        "message": "Shift not found for this worker",
        "meaning": "The shift is no longer rostered to you, or it was removed.",
        "fix": "Ask your manager."
      },
      {
        "message": "Translation isn’t available right now.",
        "meaning": "Your dictation was in another language and couldn't be translated.",
        "fix": "Type the note in English, or try Dictate note again later."
      },
      {
        "message": "Couldn't load {this shift}",
        "meaning": "The phone couldn't fetch the shift, usually because of the connection.",
        "fix": "Tap Try again when you have signal."
      }
    ],
    "doc": "docs/platform/worker/completing-a-shift.md#complete-a-shift-and-check-out",
    "checks": [
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "Today"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Continue shift"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Complete shift"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Supports delivered"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Next"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Progress note"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Dictate note"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "AI assist"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Wellbeing & incidents"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Mood"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Meals"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Mobility"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "No incident to report"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Report an incident"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Severity"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Minor"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Moderate"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Reportable"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Medication, travel & submit"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Prompted & taken"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Refused — coordinator notified"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Not scheduled"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Distance (km) — travel for this shift"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Client was transported"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "I declare this record is true and accurate."
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Submit & check out"
      },
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "What just happened"
      },
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "Back to Today"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Submitted"
      },
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "Shift complete."
      },
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "Progress note saved to"
      },
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "’s client record"
      },
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "Incident report sent to your coordinator"
      },
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "Sent for billing —"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Write a little more in your progress note (step 2)."
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Back"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Describe what happened in a little more detail."
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Check the kilometres."
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "You haven't checked in to this shift yet."
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "supabase/migrations/20260927170000_worker_mobile_design_a1.sql",
        "text": "Shift not found for this worker"
      },
      {
        "file": "src/hooks/use-worker-mobile.ts",
        "text": "Translation isn’t available right now."
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "worker-complete-shift-web",
    "version": 1,
    "title": "Complete a shift and sign off (web)",
    "summary": "Fill in the 7-step completion record for a shift in the web Worker Portal and sign it, after you have checked in and out.",
    "keywords": [
      "complete shift",
      "progress note",
      "sign off",
      "signature",
      "complete now",
      "compliance",
      "shift notes",
      "handover",
      "incident",
      "report incident"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=today",
    "when": [
      "Check in and check out of the shift first. The record needs both, and anything you type is lost if you close the wizard to check out.",
      "If the status next to the client's name on the Today tab says approved, the web portal can't complete the shift for you. Check in and complete it in the worker app instead, or ask your manager.",
      "Open the wizard while you have signal: it looks up your check-in and check-out only when you are online."
    ],
    "steps": [
      {
        "text": "When you finish work, click Check Out at the top of the Worker Portal.",
        "route": "/worker?tab=today"
      },
      {
        "text": "Click Complete on the shift on the Today tab. If it isn't there, open the Compliance tab and click Complete Now.",
        "route": "/worker?tab=compliance"
      },
      {
        "text": "On Arrival, choose the Client Condition at Arrival. If there were risks, tick Immediate risks identified and describe them. Click Next: Services →."
      },
      {
        "text": "On Services, tick each service under Services Provided and fill in the fields marked * for each one. Click Next: Notes →."
      },
      {
        "text": "On Notes, write a progress note of at least 50 characters. You can click AI Suggest for a draft, then check it against what actually happened. Click Next: Checklist →."
      },
      {
        "text": "On Checklist, complete every item marked *, then click Next: Incidents →."
      },
      {
        "text": "On Incidents, tick Behavioural event occurred, Medication issue / error, Environmental / safety risk or Other incident occurred if any happened, and describe each one."
      },
      {
        "text": "If you started or finished more than 15 minutes away from the roster, explain why in Shift Variation (if applicable). Click Next: Exit →."
      },
      {
        "text": "On Exit, choose the Client Condition at End and add Handover Notes for the next worker. Click Next: Sign-Off →."
      },
      {
        "text": "On Sign-Off, sign in the Sign here box with your mouse or finger."
      },
      {
        "text": "Click ✓ Complete & Sign Off."
      }
    ],
    "notes": [
      "\"Shift completed with full compliance\" — the record is saved, the shift is marked completed and it leaves the Compliance tab.",
      "\"Added to {participant}'s invoice for the week of {week}.\" — the shift was billed on the client's weekly invoice.",
      "\"Shift completed, but it wasn't billed automatically.\" — your record is saved, but the office has to review the shift before it can be invoiced. You don't need to do anything.",
      "The Pending Compliance count at the top of the Worker Portal, and the Compliance tab, are the shifts still waiting for you to complete them. They are not about your documents or qualifications. If you never checked in to the shift, Arrival stays blocked, and a manager can't complete a shift you never checked in to either. Tell your manager straight away. The web portal can't complete a shift the office has approved. It shows \"workers cannot approve, authorise or lock their own shift\", but by then your notes and records have already been saved, so each new try adds them again. Closing the wizard throws away everything you typed, and you have to close it to reach Check Out. Check out before you open the wizard. Until about 10 am AEST (11 am in daylight saving time) that morning's shifts aren't on the Today tab. Use Complete Now on the Compliance tab instead. For an overnight shift, the countdown shows \"⏰ OVERDUE\" before the shift has even ended. If the help panel's Take me there link doesn't switch tabs, click the Today or Compliance tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "Arrival: no check-in record found — check in before completing",
        "meaning": "There is no check-in for this shift, or you opened the wizard with no signal.",
        "fix": "Close the wizard, check in (or get signal), and open it again."
      },
      {
        "message": "Arrival: client condition at arrival required",
        "meaning": "Client Condition at Arrival is empty.",
        "fix": "Choose Good, Fair or Poor."
      },
      {
        "message": "Arrival: describe the immediate risks identified (min 10 chars)",
        "meaning": "You ticked Immediate risks identified but wrote less than 10 characters.",
        "fix": "Describe the risks and what you did."
      },
      {
        "message": "At least one service type must be documented",
        "meaning": "No service is ticked.",
        "fix": "Tick at least one service under Services Provided."
      },
      {
        "message": "Service delivery: all mandatory fields must be filled",
        "meaning": "A ticked service has an empty field marked *.",
        "fix": "Fill in every field marked * for each ticked service."
      },
      {
        "message": "Progress notes must be at least {50} characters and describe what actually happened",
        "meaning": "The note is too short, is only a stock phrase, or repeats too few words.",
        "fix": "Write what you did, how the client responded and anything you noticed."
      },
      {
        "message": "Note uses only {n} distinct word{s} — add specific, objective detail.",
        "meaning": "The note uses fewer than 6 different words.",
        "fix": "Add specific detail about the shift."
      },
      {
        "message": "AI note generation failed",
        "meaning": "AI Suggest couldn't produce a draft.",
        "fix": "Write the note yourself."
      },
      {
        "message": "Mandatory checklist items incomplete",
        "meaning": "An item marked * on the checklist isn't done.",
        "fix": "Complete every item marked *."
      },
      {
        "message": "Incident descriptions required (min 20 chars each)",
        "meaning": "An incident you ticked has a description under 20 characters.",
        "fix": "Describe each ticked incident in at least 20 characters."
      },
      {
        "message": "Duration variance >15 min — shift variation explanation required (min 20 chars)",
        "meaning": "Your checked-in time differs from the roster by more than 15 minutes.",
        "fix": "Explain why in Shift Variation (if applicable), in at least 20 characters."
      },
      {
        "message": "Exit: worker must check out before completing shift",
        "meaning": "No check-out is recorded for this shift.",
        "fix": "Close the wizard, click Check Out, then open the wizard again."
      },
      {
        "message": "Exit: client condition at end required",
        "meaning": "Client Condition at End is empty.",
        "fix": "Choose Good, Fair or Poor."
      },
      {
        "message": "Exit: handover notes required (min 20 chars) — consecutive shift detected",
        "meaning": "The client has another shift today or tomorrow, so the next worker needs a handover.",
        "fix": "Write at least 20 characters in Handover Notes."
      },
      {
        "message": "Digital signature required",
        "meaning": "You haven't signed.",
        "fix": "Sign in the Sign here box."
      },
      {
        "message": "Shift is dated in the future",
        "meaning": "The shift hasn't happened yet.",
        "fix": "Complete it on or after the shift's date."
      },
      {
        "message": "Shift completion already queued — awaiting sync",
        "meaning": "You already queued a completion for this shift while offline.",
        "fix": "Wait until you're back online; it sends by itself."
      },
      {
        "message": "workers cannot approve, authorise or lock their own shift",
        "meaning": "The office approved this shift on the roster, and the web portal can't change an approved shift to completed for a worker. The shift stays on the Compliance tab.",
        "fix": "Ask your manager to complete it. Don't submit it again."
      }
    ],
    "doc": "docs/platform/worker/completing-a-shift.md#complete-a-shift-and-sign-off-web",
    "checks": [
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "Today"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check Out"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Complete"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Compliance"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Complete Now"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Arrival"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Client Condition at Arrival"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Immediate risks identified"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Next: Services →"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Services"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Services Provided"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Next: Notes →"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Notes"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "AI Suggest"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Next: Checklist →"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Checklist"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Next: Incidents →"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Incidents"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Behavioural event occurred"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Medication issue / error"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Environmental / safety risk"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Other incident occurred"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Shift Variation (if applicable)"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Next: Exit →"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Exit"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Client Condition at End"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Handover Notes"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Next: Sign-Off →"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Sign-Off"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Sign here"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "✓ Complete & Sign Off"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Shift completed with full compliance"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Added to"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "'s invoice for the week of"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Shift completed, but it wasn't billed automatically."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Pending Compliance"
      },
      {
        "file": "supabase/migrations/20260929090500_worker_shift_billing_guard.sql",
        "text": "workers cannot approve, authorise or lock their own shift"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "⏰ OVERDUE"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Arrival: no check-in record found — check in before completing"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Arrival: client condition at arrival required"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Good"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Fair"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Poor"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Arrival: describe the immediate risks identified (min 10 chars)"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "At least one service type must be documented"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Service delivery: all mandatory fields must be filled"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Progress notes must be at least"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "characters and describe what actually happened"
      },
      {
        "file": "src/lib/shift-note-validation.ts",
        "text": "Note uses only"
      },
      {
        "file": "src/lib/shift-note-validation.ts",
        "text": "distinct word"
      },
      {
        "file": "src/lib/shift-note-validation.ts",
        "text": "— add specific, objective detail."
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "AI note generation failed"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Mandatory checklist items incomplete"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Incident descriptions required (min 20 chars each)"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Duration variance >15 min — shift variation explanation required (min 20 chars)"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Exit: worker must check out before completing shift"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Exit: client condition at end required"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Exit: handover notes required (min 20 chars) — consecutive shift detected"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Digital signature required"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Shift is dated in the future"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Shift completion already queued — awaiting sync"
      }
    ]
  },
  {
    "id": "worker-sleepover-active-time",
    "version": 1,
    "title": "Log active time on a sleepover",
    "summary": "Record each time you get up with the participant during a sleepover, so the time awake is paid on top of the sleepover allowance.",
    "keywords": [
      "sleepover",
      "active time",
      "woke up",
      "up with participant",
      "back to sleep",
      "night shift",
      "overnight"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=today",
    "when": [
      "The shift must be marked as a sleepover. Only then does its card on the Today tab show Sleepover — active time.",
      "Log each period as it happens. You can't enter or change times afterwards."
    ],
    "steps": [
      {
        "text": "Open the Today tab and find the sleepover shift.",
        "route": "/worker?tab=today"
      },
      {
        "text": "Click I'm up when you get up with the participant."
      },
      {
        "text": "Click Back to sleep when you are done."
      },
      {
        "text": "Repeat for every time you get up during the night."
      }
    ],
    "notes": [
      "\"Active time started — tap again when you're back down\" — the period is running, and the card shows up since and the time you started.",
      "\"Active time ended\" — the period is listed on the card with its start, end and length.",
      "If you have no signal, the period is saved on your device and sent when you're back online.",
      "Sleepover active time can be logged only in the web Worker Portal. The worker app has no sleepover log. If the help panel's Take me there link doesn't switch tabs, click the Today tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "Couldn't start active time: {message}",
        "meaning": "Your device couldn't save the start of the period.",
        "fix": "Click I'm up again."
      },
      {
        "message": "Couldn't end active time: {message}",
        "meaning": "Your device couldn't save the end of the period.",
        "fix": "Click Back to sleep again."
      }
    ],
    "doc": "docs/platform/worker/completing-a-shift.md#log-active-time-on-a-sleepover",
    "checks": [
      {
        "file": "src/pages/mobile/ShiftDone.tsx",
        "text": "Today"
      },
      {
        "file": "src/components/worker/SleepoverActiveLog.tsx",
        "text": "Sleepover — active time"
      },
      {
        "file": "src/components/worker/SleepoverActiveLog.tsx",
        "text": "I'm up"
      },
      {
        "file": "src/components/worker/SleepoverActiveLog.tsx",
        "text": "Back to sleep"
      },
      {
        "file": "src/components/worker/SleepoverActiveLog.tsx",
        "text": "up since"
      },
      {
        "file": "src/components/worker/SleepoverActiveLog.tsx",
        "text": "Active time started — tap again when you're back down"
      },
      {
        "file": "src/components/worker/SleepoverActiveLog.tsx",
        "text": "Active time ended"
      },
      {
        "file": "src/components/worker/SleepoverActiveLog.tsx",
        "text": "Couldn't start active time:"
      },
      {
        "file": "src/components/worker/SleepoverActiveLog.tsx",
        "text": "Couldn't end active time:"
      }
    ]
  },
  {
    "id": "mobile-change-pin",
    "version": 1,
    "title": "Change your app PIN",
    "summary": "Replace the 4-digit PIN you use to sign in to and unlock the worker app.",
    "keywords": [
      "pin",
      "change pin",
      "passcode",
      "new pin",
      "app pin"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/profile",
    "when": [
      "You need a connection: the new PIN is saved by the server."
    ],
    "steps": [
      {
        "text": "Tap Profile at the bottom of the screen.",
        "route": "/m/profile"
      },
      {
        "text": "Scroll to Security and tap Change next to App PIN."
      },
      {
        "text": "On Create a 4-digit PIN, tap four new digits."
      },
      {
        "text": "On Confirm your PIN, tap the same four digits again."
      }
    ],
    "notes": [
      "The new PIN is saved, with no message. You go to Unlock faster if fingerprint unlock is off and your phone can do it, otherwise straight to Today.",
      "Use the new PIN from now on to sign in and unlock. The old PIN stops working, and any lock-out from wrong PINs is cleared.",
      "The app doesn't confirm that your new PIN was saved, and an ended sign-in shows the raw code invalid_session."
    ],
    "errors": [
      {
        "message": "PINs didn't match — start again",
        "meaning": "The two PINs were different.",
        "fix": "Create the new PIN again, then confirm it with the same digits."
      },
      {
        "message": "Couldn't save your PIN.",
        "meaning": "The server couldn't save the new PIN.",
        "fix": "Try again. Your old PIN still works until a new one is saved."
      },
      {
        "message": "invalid_session",
        "meaning": "Your sign-in on this phone has ended.",
        "fix": "Sign out, sign in again, then change your PIN."
      },
      {
        "message": "Couldn't reach the server — try again",
        "meaning": "The phone has no connection.",
        "fix": "Move to where you have signal and try again."
      }
    ],
    "doc": "docs/platform/worker/getting-started.md#change-your-app-pin",
    "checks": [
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Security"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Change"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "App PIN"
      },
      {
        "file": "src/pages/mobile/SetupPin.tsx",
        "text": "Create a 4-digit PIN"
      },
      {
        "file": "src/pages/mobile/SetupPin.tsx",
        "text": "Confirm your PIN"
      },
      {
        "file": "src/pages/mobile/Biometric.tsx",
        "text": "Unlock faster"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Today"
      },
      {
        "file": "src/pages/mobile/SetupPin.tsx",
        "text": "PINs didn’t match — start again"
      },
      {
        "file": "supabase/functions/worker-mobile-setup/index.ts",
        "text": "Couldn’t save your PIN."
      },
      {
        "file": "supabase/functions/worker-mobile-setup/index.ts",
        "text": "invalid_session"
      },
      {
        "file": "src/pages/mobile/SetupPin.tsx",
        "text": "Couldn’t reach the server — try again"
      }
    ]
  },
  {
    "id": "mobile-sign-out",
    "version": 1,
    "title": "Sign out of the worker app",
    "summary": "Sign out of the worker app on this phone, for example before someone else uses it.",
    "keywords": [
      "sign out",
      "log out",
      "logout",
      "sign off"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/profile",
    "when": [
      "If the bar at the top says Offline — changes saved to this device, get back online and let your saved items send first. Items waiting to be sent stay on the phone after you sign out."
    ],
    "steps": [
      {
        "text": "Tap Profile at the bottom of the screen.",
        "route": "/m/profile"
      },
      {
        "text": "Scroll down to Security."
      },
      {
        "text": "Tap Sign out."
      }
    ],
    "notes": [
      "Sign in opens. To use the app again, sign in with your email and PIN.",
      "Signing out doesn't clear items waiting to be sent. If another worker signs in on this phone, they are sent with that worker's sign-in. Signing out doesn't end your sign-in on the server. It stays valid until it expires after 30 days."
    ],
    "doc": "docs/platform/worker/getting-started.md#sign-out-of-the-worker-app",
    "checks": [
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Offline — changes saved to this device"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Security"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Sign out"
      },
      {
        "file": "src/pages/mobile/Login.tsx",
        "text": "Sign in"
      }
    ]
  },
  {
    "id": "mobile-message-office",
    "version": 1,
    "title": "Message your care team or the office",
    "summary": "Send a private message to the office or your care team from the worker app on your phone, and read their replies.",
    "keywords": [
      "message",
      "messages",
      "office",
      "coordinator",
      "contact manager",
      "message manager",
      "care team",
      "text the office"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/messages",
    "lead": "Messages need a staff login linked to your worker record. Without one, phone the office.",
    "when": [
      "You need signal. Messages aren't saved on the phone to send later.",
      "A message can be up to 4,000 characters."
    ],
    "steps": [
      {
        "text": "Tap Messages in the bar at the bottom of the screen.",
        "route": "/m/messages"
      },
      {
        "text": "Make sure Care team is chosen at the top."
      },
      {
        "text": "Tap a conversation to open it, or tap + Message the office to start a new one."
      },
      {
        "text": "Type your message in the box at the bottom."
      },
      {
        "text": "Tap Send."
      }
    ],
    "notes": [
      "Your message shows on the right of the conversation, with \"You\" and the time.",
      "\"Your message goes to your organisation’s managers.\" — shown above a new conversation before you send it.",
      "Back in the list, each conversation shows who it is with, their role, the last message and how many messages you haven't read. The list refreshes about every 30 seconds, and an open conversation about every 15 seconds.",
      "If your worker record has no staff login, Messages can't be used. A manager can't create a staff login in the app; your company admin asks ProtectorCare support. Until then, phone the office."
    ],
    "errors": [
      {
        "message": "Messages need a staff login linked to your worker record. Ask your manager to set one up — until then, call the office.",
        "meaning": "Your worker record has no staff login, so messages can't be sent or read.",
        "fix": "Phone the office. Your company admin can ask ProtectorCare support for a staff login."
      },
      {
        "message": "This needs a staff login linked to your worker record. Ask your manager to set one up.",
        "meaning": "Shown when sending fails for the same reason.",
        "fix": "Phone the office."
      },
      {
        "message": "not_a_participant",
        "meaning": "You aren't in that conversation any more.",
        "fix": "Go back to the list and start a new conversation with + Message the office."
      },
      {
        "message": "Couldn’t load {your messages}",
        "meaning": "The list couldn't be loaded, usually because you have no signal.",
        "fix": "Tap Try again when you have signal."
      },
      {
        "message": "Couldn’t load {this conversation}",
        "meaning": "One conversation couldn't be loaded.",
        "fix": "Tap Try again when you have signal."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your worker app sign-in has ended, and the app signs you out.",
        "fix": "Sign in again."
      }
    ],
    "doc": "docs/platform/worker/messages-chat-and-knowledge.md#message-your-care-team-or-the-office",
    "checks": [
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Messages"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Care team"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "+ Message the office"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Send"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "You"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Your message goes to your organisation’s managers."
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Messages need a staff login linked to your worker record. Ask your manager to set one up — until then, call the office."
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "This needs a staff login linked to your worker record. Ask your manager to set one up."
      },
      {
        "file": "supabase/migrations/20261002021200_subcontractor_space_messages.sql",
        "text": "not_a_participant"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "label=\"Messages\""
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "[\"inbox\", \"Care team\"]"
      }
    ]
  },
  {
    "id": "mobile-acknowledge-article",
    "version": 1,
    "title": "Acknowledge a policy article",
    "summary": "Read a policy or procedure in the worker app on your phone and confirm you have read and understood it, when your organisation asks you to.",
    "keywords": [
      "policy",
      "policies",
      "procedure",
      "acknowledge",
      "read and understood",
      "knowledge",
      "knowledge base",
      "confirm article"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/messages",
    "when": [
      "You need signal.",
      "Articles that ask you to confirm show To acknowledge in the list."
    ],
    "steps": [
      {
        "text": "Tap Messages in the bar at the bottom of the screen.",
        "route": "/m/messages"
      },
      {
        "text": "Tap Knowledge at the top."
      },
      {
        "text": "Tap an article marked To acknowledge."
      },
      {
        "text": "Read the article."
      },
      {
        "text": "Tap I’ve read and understood this at the end."
      }
    ],
    "notes": [
      "\"Acknowledged\" — your confirmation is saved, and the button is replaced by \"You acknowledged this version on {date}.\"",
      "If the article is changed into a new version, you are asked to confirm it again.",
      "\"No articles published for the team yet.\" — your organisation hasn't published any articles for workers.",
      "A subcontractor's worker sees \"Couldn’t load {the knowledge base}\" with \"Check your connection and try again.\" even when they have signal, because the screen doesn't say the Knowledge Base isn't open to them. A worker with no staff login is shown the Team chat message on Knowledge too, and a login the Knowledge Base refuses is told \"Your login isn’t on the team for chat — ask your manager.\""
    ],
    "errors": [
      {
        "message": "The knowledge base isn’t switched on for your organisation.",
        "meaning": "Your organisation doesn't use the Knowledge Base.",
        "fix": "Ask your manager where policies are kept."
      },
      {
        "message": "Team chat needs a staff login linked to your worker record. Ask your manager to set one up.",
        "meaning": "Shown on Knowledge too when your worker record has no staff login.",
        "fix": "Phone the office. Your company admin can ask ProtectorCare support for a staff login."
      },
      {
        "message": "Your acknowledgement wasn’t saved — try again.",
        "meaning": "The confirmation didn't reach ProtectorCare.",
        "fix": "Check your signal, then tap I’ve read and understood this again."
      },
      {
        "message": "Couldn’t load {the knowledge base}",
        "meaning": "The articles couldn't be loaded, usually because you have no signal. Subcontractor workers always see this.",
        "fix": "Tap Try again when you have signal."
      }
    ],
    "doc": "docs/platform/worker/messages-chat-and-knowledge.md#acknowledge-a-policy-article",
    "checks": [
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "To acknowledge"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Messages"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Knowledge"
      },
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "I’ve read and understood this"
      },
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "Acknowledged"
      },
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "You acknowledged this version on"
      },
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "No articles published for the team yet."
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Check your connection and try again."
      },
      {
        "file": "src/hooks/use-worker-chat.ts",
        "text": "Your login isn’t on the team for chat — ask your manager."
      },
      {
        "file": "src/hooks/use-worker-chat.ts",
        "text": "The knowledge base isn’t switched on for your organisation."
      },
      {
        "file": "src/hooks/use-worker-chat.ts",
        "text": "Team chat needs a staff login linked to your worker record. Ask your manager to set one up."
      },
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "Your acknowledgement wasn’t saved — try again."
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Try again"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "[\"kb\", \"Knowledge\"]"
      }
    ]
  },
  {
    "id": "worker-team-chat-knowledge",
    "version": 1,
    "title": "Open Team Chat or the Knowledge Base",
    "summary": "Get to your organisation's Team Chat and Knowledge Base from the web Worker Portal, through the cards on the Help tab.",
    "keywords": [
      "team chat",
      "chat",
      "channels",
      "knowledge base",
      "policies",
      "procedures",
      "read and confirm",
      "discuss"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=help",
    "when": [
      "If neither card shows, your organisation has neither switched on.",
      "Use a computer. On a phone, a worker login is sent back from these pages to the Worker Portal, or to the worker app if you are signed in to it on that phone. The worker app has Team chat and Knowledge under Messages."
    ],
    "steps": [
      {
        "text": "In the Worker Portal, open the Help tab.",
        "route": "/worker?tab=help"
      },
      {
        "text": "Click Team Chat to open your organisation's channels and direct messages, or Knowledge Base to open its procedures and policies."
      },
      {
        "text": "In the Knowledge Base, click an article marked Confirm. To list only those articles, turn on Only what I need to confirm first."
      },
      {
        "text": "Read the article, then click I’ve read and understood this at the bottom."
      }
    ],
    "notes": [
      "Team Chat opens the Team Chat page, with your Channels and Direct messages.",
      "\"Confirmed — thank you.\" — your confirmation of an article is saved, and the article shows \"You confirmed {date}\" instead of Read and confirm.",
      "If the article is changed into a new version, you are asked to confirm it again.",
      "The page shown when a module is switched off also shows Open Modules and Upgrade plan buttons. They are for admins, and don't work for workers. If you are already in the Worker Portal, a help guide's Take me there link may not switch to the Help tab. Click the Help tab yourself. In a phone's browser, Team Chat and the Knowledge Base don't open for a worker login: the link sends you back to the Worker Portal, or to the worker app if you are signed in to it on that phone. Use a computer, or Messages in the worker app."
    ],
    "errors": [
      {
        "message": "{Module} is not switched on",
        "meaning": "You opened Team Chat or the Knowledge Base from a link, but your organisation hasn't switched it on.",
        "fix": "Go back to the Worker Portal. Only an admin can switch a module on."
      }
    ],
    "doc": "docs/platform/worker/messages-chat-and-knowledge.md#open-team-chat-or-the-knowledge-base",
    "checks": [
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Team chat"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Knowledge"
      },
      {
        "file": "src/pages/mobile/Messages.tsx",
        "text": "Messages"
      },
      {
        "file": "src/components/worker/WorkerTeamLinks.tsx",
        "text": "Help"
      },
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "Team Chat"
      },
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "Knowledge Base"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Confirm"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Only what I need to confirm"
      },
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "I’ve read and understood this"
      },
      {
        "file": "src/pages/mobile/TeamChatPanel.tsx",
        "text": "Channels"
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "Direct messages"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Read and confirm"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Confirmed — thank you."
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "You confirmed"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Open Modules"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Upgrade plan"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<LifeBuoy className=\"h-3.5 w-3.5\" /> Help"
      },
      {
        "file": "src/components/worker/WorkerTeamLinks.tsx",
        "text": "title: \"Knowledge Base\""
      }
    ]
  },
  {
    "id": "mobile-accept-offer",
    "version": 1,
    "title": "Accept or decline a shift offer",
    "summary": "Take or turn down a shift the office has offered you, from the worker app on your phone.",
    "keywords": [
      "offer",
      "shift offer",
      "accept",
      "accept shift",
      "decline",
      "open shift",
      "new shift",
      "pick up shift"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/work?tab=offers",
    "when": [
      "The office has sent you the offer. The Offers tab lists only offers that are still open and haven't expired.",
      "You can answer with no signal: your answer waits on the phone and is sent when you are back online.",
      "Someone else can accept while your answer waits, so an answer sent later can arrive too late."
    ],
    "steps": [
      {
        "text": "Tap Work in the bottom bar.",
        "route": "/m/work"
      },
      {
        "text": "Tap the Offers tab.",
        "route": "/m/work?tab=offers"
      },
      {
        "text": "Read the offer card: the day and time, the client, the service, the funding, your hourly rate and how far away it is."
      },
      {
        "text": "Tap Accept to take the shift, or Decline to turn it down."
      }
    ],
    "notes": [
      "\"Shift added to your Today list\" — the card shows \"Accepted — added to Today\". The shift is now yours and is on Today on the day. The manager who offered it is notified.",
      "After Decline, the card shows \"Declined\". The manager who offered it is notified.",
      "With no signal you see \"Saved — will sync when online\", and the card shows \"Will send when back online\". When the phone is back online the answer is sent and you see \"Back online — {n} saved {items} sent\".",
      "The reason an offer can't be accepted is shown as the server words it, starting with a small letter, for example \"this shift has already been filled\". The table above says what each one means."
    ],
    "errors": [
      {
        "message": "this shift has already been filled",
        "meaning": "Another worker accepted first, or the shift was cancelled, completed or locked.",
        "fix": "Nothing to do. Look for other offers."
      },
      {
        "message": "you are on approved leave for this date",
        "meaning": "You have approved leave that covers the day of the shift.",
        "fix": "If you want to work it, talk to your manager about your leave first."
      },
      {
        "message": "you already have a shift booked at that time",
        "meaning": "You are already rostered on a shift that overlaps this one. Overnight shifts count.",
        "fix": "Decline the offer, or talk to your manager."
      },
      {
        "message": "a required compliance document is missing or expired — contact your coordinator",
        "meaning": "A screening or compliance document you need on the shift's date is missing, not accepted or expired.",
        "fix": "Contact your coordinator."
      },
      {
        "message": "this offer has expired",
        "meaning": "The time to answer the offer ran out.",
        "fix": "Ask the office whether the shift is still free."
      },
      {
        "message": "this offer is no longer open ({status}).",
        "meaning": "The offer was already answered or withdrawn. {status} says which.",
        "fix": "Nothing to do. The offer leaves the list when it refreshes."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your app session expired or was ended.",
        "fix": "Sign in to the app again."
      },
      {
        "message": "Couldn't load {shift offers}",
        "meaning": "The offers couldn't be loaded, usually because there is no signal.",
        "fix": "Check your signal, then tap Try again."
      }
    ],
    "doc": "docs/platform/worker/offers-roster-and-swaps.md#accept-or-decline-a-shift-offer",
    "checks": [
      {
        "file": "src/pages/mobile/Work.tsx",
        "text": "Offers"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Work"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Accept"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Decline"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Today"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Shift added to your Today list"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Accepted — added to Today"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Declined"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Saved — will sync when online"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Will send when back online"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Back online —"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "saved"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "sent"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "this shift has already been filled"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "you are on approved leave for this date"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "you already have a shift booked at that time"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "a required compliance document is missing or expired — contact your coordinator"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "this offer has expired"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "this offer is no longer open ("
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Try again"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "fn: \"worker_mobile_respond_offer\""
      }
    ]
  },
  {
    "id": "worker-accept-offer-web",
    "version": 1,
    "title": "Accept or decline a shift offer (web)",
    "summary": "Take or turn down a shift the office has offered you, in the web Worker Portal.",
    "keywords": [
      "offer",
      "shift offer",
      "accept shift",
      "open shift",
      "decline",
      "pick up shift",
      "first to accept"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=offers",
    "when": [
      "Your staff login is linked to your worker record. If it isn't, see Signing in to the web Worker Portal.",
      "You are online. The Offers tab doesn't open without a connection.",
      "The list can still show an offer after its expiry time, but it can't be accepted then."
    ],
    "steps": [
      {
        "text": "Open the Worker Portal.",
        "route": "/worker"
      },
      {
        "text": "Click the Offers tab.",
        "route": "/worker?tab=offers"
      },
      {
        "text": "Find the offer under Shift offers: the client, the day and time, any note from the office, and when the offer expires."
      },
      {
        "text": "If a warning says the shift clashes with your stated unavailability, decide whether you can still work it."
      },
      {
        "text": "Click Accept to take the shift, or Decline to turn it down."
      }
    ],
    "notes": [
      "\"Shift accepted — it's now on your roster.\" — the offer leaves the list and the shift is assigned to you. The manager who offered it is notified.",
      "\"Offer declined.\" — the offer leaves the list. The manager who offered it is notified.",
      "\"This clashes with your stated unavailability — you can still accept if you're able to work it.\" — shown under an offer on a day or time you told the office you can't work. It doesn't stop you accepting.",
      "The reason an offer can't be accepted is shown as the server words it, starting with a small letter, for example \"you already have a shift booked at that time\". The table above says what each one means. The Offers tab also lists offers whose expiry time has passed, and accepting one fails with \"this offer has expired\". If the list can't be loaded, it shows \"No shift offers right now.\" instead of an error. If the help panel's Take me there link doesn't switch tabs, click the Offers tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "this shift has already been filled",
        "meaning": "Another worker accepted first, or the shift was cancelled, completed or locked.",
        "fix": "Nothing to do. Look for other offers."
      },
      {
        "message": "you are on approved leave for this date",
        "meaning": "You have approved leave that covers the day of the shift.",
        "fix": "If you want to work it, talk to your manager about your leave first."
      },
      {
        "message": "you already have a shift booked at that time",
        "meaning": "You are already rostered on a shift that overlaps this one. Overnight shifts count.",
        "fix": "Decline the offer, or talk to your manager."
      },
      {
        "message": "a required compliance document is missing or expired — contact your coordinator",
        "meaning": "A screening or compliance document you need on the shift's date is missing, not accepted or expired.",
        "fix": "Contact your coordinator."
      },
      {
        "message": "this offer has expired",
        "meaning": "The offer's expiry time has passed, even though it was still listed.",
        "fix": "Ask the office whether the shift is still free."
      },
      {
        "message": "this offer is no longer open ({status}).",
        "meaning": "The offer was already answered or withdrawn. {status} says which.",
        "fix": "Refresh the page."
      },
      {
        "message": "{Shift offers} needs a connection",
        "meaning": "You are offline, so the Offers tab can't open.",
        "fix": "Reconnect, then open the tab again."
      }
    ],
    "doc": "docs/platform/worker/offers-roster-and-swaps.md#accept-or-decline-a-shift-offer-web",
    "checks": [
      {
        "file": "src/pages/mobile/Work.tsx",
        "text": "Offers"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Shift offers"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Accept"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Decline"
      },
      {
        "file": "src/components/worker/WorkerShiftOffersTab.tsx",
        "text": "Shift accepted — it's now on your roster."
      },
      {
        "file": "src/components/worker/WorkerShiftOffersTab.tsx",
        "text": "Offer declined."
      },
      {
        "file": "src/components/worker/WorkerShiftOffersTab.tsx",
        "text": "This clashes with your stated unavailability — you can still accept if you're able to work it."
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "you already have a shift booked at that time"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "this offer has expired"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "No shift offers right now."
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "this shift has already been filled"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "you are on approved leave for this date"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "a required compliance document is missing or expired — contact your coordinator"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "this offer is no longer open ("
      },
      {
        "file": "src/components/worker/RequiresOnline.tsx",
        "text": "needs a connection"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<TabsTrigger value=\"offers\""
      },
      {
        "file": "src/components/worker/WorkerShiftOffersTab.tsx",
        "text": "The first person to accept gets the shift."
      }
    ]
  },
  {
    "id": "mobile-roster-next-week",
    "version": 1,
    "title": "See next week's roster and cancellation pay",
    "summary": "See your shifts for this week or next, day by day, including shifts that were cancelled and whether you are paid for them.",
    "keywords": [
      "roster",
      "next week",
      "this week",
      "my shifts",
      "cancelled shift",
      "cancellation pay",
      "paid",
      "schedule",
      "cancel",
      "client cancelled",
      "client cancels",
      "paid for cancelled shift"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/work?tab=roster",
    "when": [
      "The Roster shows this week and next week only.",
      "A cancelled shift stays on the Roster, struck through, with who cancelled it and whether you are paid."
    ],
    "steps": [
      {
        "text": "Tap Work in the bottom bar.",
        "route": "/m/work"
      },
      {
        "text": "Tap the Roster tab.",
        "route": "/m/work?tab=roster"
      },
      {
        "text": "Read each day of this week. A day with no shifts says Nothing scheduled."
      },
      {
        "text": "Tap Next week → to see next week."
      },
      {
        "text": "Tap ← This week to go back."
      }
    ],
    "notes": [
      "Each shift shows the client, the service, the funding and the time. Today's date is marked \"· Today\".",
      "A cancelled shift is struck through, with \"Cancelled by {who}\": {who} is \"the provider\", \"you\" or \"client\".",
      "\"· paid\" means you are paid for the cancelled shift, and \"(under 48 h)\" is added when it was cancelled less than 48 hours before it started. \"· not paid\" means you are not paid for it.",
      "\"(under 48 h)\" always compares with 48 hours, even when your organisation's notice window is different. A shift cancelled without a cancellation record shows as cancelled by the client, with no paid or not paid part, whoever cancelled it."
    ],
    "errors": [
      {
        "message": "Couldn't load {your roster}",
        "meaning": "Your roster couldn't be loaded, usually because there is no signal.",
        "fix": "Check your signal, then tap Try again."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your app session expired or was ended, so the app signed you out.",
        "fix": "Sign in to the app again."
      }
    ],
    "doc": "docs/platform/worker/offers-roster-and-swaps.md#see-next-weeks-roster-and-cancellation-pay",
    "checks": [
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Work"
      },
      {
        "file": "src/pages/mobile/Work.tsx",
        "text": "Roster"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Nothing scheduled"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Next week →"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "← This week"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "· Today"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Cancelled by"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "the provider"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "you"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "client"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "· paid"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "(under 48 h)"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "· not paid"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Your session has ended — sign in again."
      }
    ]
  },
  {
    "id": "mobile-swap-shift",
    "version": 1,
    "title": "Ask a colleague to swap a shift",
    "summary": "Ask a colleague to take one of your upcoming shifts, and if you like, take one of theirs in return.",
    "keywords": [
      "swap",
      "shift swap",
      "exchange shift",
      "give away shift",
      "swap with colleague",
      "can't work shift"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/work?tab=roster",
    "when": [
      "Swap shows only on shifts on a day after today that aren't cancelled.",
      "The shift must not have started, been checked in to or been locked, or the request is refused.",
      "Only colleagues who are free and cleared for the shift are listed. You aren't told why anyone else is missing."
    ],
    "steps": [
      {
        "text": "Tap Work in the bottom bar.",
        "route": "/m/work"
      },
      {
        "text": "Tap the Roster tab.",
        "route": "/m/work?tab=roster"
      },
      {
        "text": "If the shift is next week, tap Next week →."
      },
      {
        "text": "Tap Swap next to the shift."
      },
      {
        "text": "Under Who could take it?, choose a colleague."
      },
      {
        "text": "To take one of their shifts in return, choose it under Take one of their shifts in return? (optional). Otherwise leave No — just hand this shift over."
      },
      {
        "text": "If you want, type a note in Note for your colleague and manager (optional)."
      },
      {
        "text": "Tap Send request."
      }
    ],
    "notes": [
      "\"Swap request sent — your colleague accepts first, then your manager decides.\" — the shift now shows Swap pending, and under Shift swaps the request says \"You asked {colleague} to take {shift}\", tagged Asked.",
      "When your colleague accepts, the request says \"{colleague} accepted — waiting for your manager\", tagged With manager. Your manager then approves or declines it.",
      "\"Approved — your roster is updated\" — the shift has moved to your colleague, and their shift to you if you chose one in return. If your colleague or your manager declines, the request ends with \"Roster unchanged.\" and any reason they gave.",
      "The note box is labelled Note for your colleague and manager (optional), but your colleague never sees the note. Tell them anything they need to know yourself. When the return shift you chose can no longer be swapped, the message talks about your own shift instead. Managers decide swaps on the Roster builder, which needs your organisation's Rostering module. If your organisation doesn't use it, an accepted swap stays With manager and nobody can decide it, so ask your manager before you send one. Your colleague isn't told about your request in the app outside the Shift swaps list: the notification saved for a staff login doesn't show in the worker app or the Worker Portal."
    ],
    "errors": [
      {
        "message": "No colleague is free and cleared for this shift. Message your coordinator instead.",
        "meaning": "Nobody else is both free and cleared to work the shift.",
        "fix": "Message your coordinator."
      },
      {
        "message": "This shift can't be swapped any more — it has started, changed or been locked.",
        "meaning": "Your shift has started, been checked in to, cancelled, changed or locked. The same message shows when the colleague's shift you chose in return can no longer be swapped.",
        "fix": "Close the form with Cancel and check the shift. If you chose a return shift, try another one, or none."
      },
      {
        "message": "There's already a swap request waiting for one of these shifts.",
        "meaning": "Your shift, or the return shift you chose, is already in an open swap request.",
        "fix": "Wait for that request to finish, or cancel yours under Shift swaps."
      },
      {
        "message": "That colleague isn't available for this shift",
        "meaning": "The colleague became busy, went on leave or is no longer cleared since the list loaded.",
        "fix": "Choose another colleague."
      },
      {
        "message": "{name} already has a shift at that time",
        "meaning": "Shown with your own name when you chose a return shift: you already have a shift that overlaps it.",
        "fix": "Choose another return shift, or none."
      },
      {
        "message": "{name} is on approved leave that day",
        "meaning": "Shown with your own name: you are on approved leave on the day of the return shift you chose.",
        "fix": "Choose another return shift, or none."
      },
      {
        "message": "Couldn't load {who can take this shift}",
        "meaning": "The list of colleagues couldn't be loaded.",
        "fix": "Check your signal, then tap Try again."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your app session expired or was ended.",
        "fix": "Sign in to the app again."
      },
      {
        "message": "Something went wrong — try again.",
        "meaning": "The request was refused for a reason the app doesn't explain.",
        "fix": "Try again. If it keeps happening, message your coordinator."
      }
    ],
    "doc": "docs/platform/worker/offers-roster-and-swaps.md#ask-a-colleague-to-swap-a-shift",
    "checks": [
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Swap"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Work"
      },
      {
        "file": "src/pages/mobile/Work.tsx",
        "text": "Roster"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Next week →"
      },
      {
        "file": "src/components/mobile/ShiftSwapForm.tsx",
        "text": "Who could take it?"
      },
      {
        "file": "src/components/mobile/ShiftSwapForm.tsx",
        "text": "Take one of their shifts in return? (optional)"
      },
      {
        "file": "src/components/mobile/ShiftSwapForm.tsx",
        "text": "No — just hand this shift over"
      },
      {
        "file": "src/components/mobile/ShiftSwapForm.tsx",
        "text": "Note for your colleague and manager (optional)"
      },
      {
        "file": "src/components/mobile/ShiftSwapForm.tsx",
        "text": "Send request"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Swap pending"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Shift swaps"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Asked"
      },
      {
        "file": "src/hooks/use-worker-work.ts",
        "text": "Swap request sent — your colleague accepts first, then your manager decides."
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "You asked"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "to take"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "With manager"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "accepted — waiting for your manager"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Approved — your roster is updated"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Roster unchanged."
      },
      {
        "file": "src/components/mobile/ShiftSwapForm.tsx",
        "text": "No colleague is free and cleared for this shift. Message your coordinator instead."
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "This shift can't be swapped any more — it has started, changed or been locked."
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Cancel"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "There's already a swap request waiting for one of these shifts."
      },
      {
        "file": "src/test/worker-gaps-round4.test.ts",
        "text": "That colleague isn't available for this shift"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "already has a shift at that time"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "is on approved leave that day"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Something went wrong — try again."
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "<ShiftSwapForm shiftId={i.id}"
      }
    ]
  },
  {
    "id": "mobile-answer-swap",
    "version": 1,
    "title": "Answer or cancel a swap request",
    "summary": "Accept or decline a colleague's request for you to take one of their shifts, or withdraw a swap request you sent.",
    "keywords": [
      "swap request",
      "accept swap",
      "decline swap",
      "cancel swap",
      "withdraw swap",
      "shift swap"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/work?tab=roster",
    "when": [
      "A request waiting for your answer is tagged Your answer under Shift swaps.",
      "You can cancel your own request while it is tagged Asked or With manager.",
      "A request shows the day and time only, never the other worker's client."
    ],
    "steps": [
      {
        "text": "Tap Work in the bottom bar.",
        "route": "/m/work"
      },
      {
        "text": "Tap the Roster tab.",
        "route": "/m/work?tab=roster"
      },
      {
        "text": "Scroll down to Shift swaps."
      },
      {
        "text": "To take the shift, tap Accept under the request tagged Your answer."
      },
      {
        "text": "To turn it down, tap Decline, type a reason in Reason (optional — your colleague sees it) if you want, then tap Decline again."
      },
      {
        "text": "To withdraw a request you sent, tap Cancel request under it."
      }
    ],
    "notes": [
      "\"Accepted — your manager decides next. Nothing changes until then.\" — the request is tagged With manager, and your organisation's managers are asked to approve or decline it.",
      "\"Declined — they keep the shift.\" — the request is tagged Declined. Your colleague sees your reason.",
      "\"Swap request cancelled\" — your request says \"You cancelled this request\", and your colleague's says \"Withdrawn\".",
      "Managers decide swaps on the Roster builder, which needs your organisation's Rostering module. If your organisation doesn't use it, a request you accept stays With manager and nobody can decide it. Check Shift swaps for news of a swap. The notification saved for a staff login doesn't show in the worker app or the Worker Portal."
    ],
    "errors": [
      {
        "message": "This request has already been answered or decided.",
        "meaning": "The request was answered, cancelled or decided before your tap reached the server.",
        "fix": "Nothing to do. Check where the request is up to under Shift swaps."
      },
      {
        "message": "That swap request isn't there any more.",
        "meaning": "The request no longer exists, or it isn't yours to answer or cancel.",
        "fix": "Nothing to do."
      },
      {
        "message": "The shift has changed since the request",
        "meaning": "Shown when you tap Accept: your colleague's shift has started, changed, been locked or been checked in to since they asked. A similar message says when your own shift in return has changed.",
        "fix": "Tell your colleague. They can send a new request."
      },
      {
        "message": "{name} already has a shift at that time",
        "meaning": "Shown with your own name when you tap Accept: you now have a shift that overlaps the one you were asked to take.",
        "fix": "Decline the request, or talk to your manager."
      },
      {
        "message": "{name} is on approved leave that day",
        "meaning": "Shown with your own name: you are on approved leave on the day of the shift.",
        "fix": "Decline the request."
      },
      {
        "message": "{name} can no longer take your shift in return",
        "meaning": "The colleague who asked can't take the shift you would give in return any more.",
        "fix": "Decline the request, or ask them to send a new one."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your app session expired or was ended.",
        "fix": "Sign in to the app again."
      },
      {
        "message": "Something went wrong — try again.",
        "meaning": "The answer was refused for a reason the app doesn't explain.",
        "fix": "Try again. If it keeps happening, message your coordinator."
      }
    ],
    "doc": "docs/platform/worker/offers-roster-and-swaps.md#answer-or-cancel-a-swap-request",
    "checks": [
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Your answer"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Shift swaps"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Asked"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "With manager"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Work"
      },
      {
        "file": "src/pages/mobile/Work.tsx",
        "text": "Roster"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Accept"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Decline"
      },
      {
        "file": "src/components/mobile/ShiftSwapAnswer.tsx",
        "text": "Reason (optional — your colleague sees it)"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "Cancel request"
      },
      {
        "file": "src/hooks/use-worker-work.ts",
        "text": "Accepted — your manager decides next. Nothing changes until then."
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Declined"
      },
      {
        "file": "src/hooks/use-worker-work.ts",
        "text": "Declined — they keep the shift."
      },
      {
        "file": "src/hooks/use-worker-work.ts",
        "text": "Swap request cancelled"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "You cancelled this request"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Withdrawn"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "This request has already been answered or decided."
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "That swap request isn't there any more."
      },
      {
        "file": "supabase/migrations/20261002040200_shift_swap_requests.sql",
        "text": "The shift has changed since the request"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "already has a shift at that time"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "is on approved leave that day"
      },
      {
        "file": "supabase/migrations/20261002040400_shift_swap_colleague_accept.sql",
        "text": "can no longer take your shift in return"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Something went wrong — try again."
      },
      {
        "file": "src/components/mobile/ShiftSwapAnswer.tsx",
        "text": "{answer.isPending ? \"Sending…\" : \"Accept\"}"
      },
      {
        "file": "src/components/mobile/ShiftSwapAnswer.tsx",
        "text": "{answer.isPending ? \"Sending…\" : \"Decline\"}"
      },
      {
        "file": "src/pages/mobile/work/Roster.tsx",
        "text": "{r.can_answer && <ShiftSwapAnswer id={r.id} />}"
      }
    ]
  },
  {
    "id": "mobile-pay-slips",
    "version": 1,
    "title": "See and save your pay slips",
    "summary": "Open each of your pay slips in the worker app on your phone, see how the pay is made up, and save the full pay slip as a PDF.",
    "keywords": [
      "pay slip",
      "payslip",
      "pay slips",
      "pay",
      "net pay",
      "gross",
      "tax",
      "super",
      "download pay slip",
      "pdf"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/work?tab=pay",
    "when": [
      "A pay slip appears only once the pay run it belongs to is approved.",
      "To save the PDF, your phone's browser must allow pop-ups for ProtectorCare."
    ],
    "steps": [
      {
        "text": "Tap Work in the bar at the bottom of the screen.",
        "route": "/m/work"
      },
      {
        "text": "Tap the Pay slips tab. If you can't see it, swipe the row of tabs sideways.",
        "route": "/m/work?tab=pay"
      },
      {
        "text": "Tap a pay. Each row shows the pay date and your net pay."
      },
      {
        "text": "Read the lines of the pay slip."
      },
      {
        "text": "Tap Download pay slip (PDF)."
      },
      {
        "text": "The pay slip opens in a new window, followed by your phone's print sheet. Choose to save it as a PDF."
      },
      {
        "text": "Tap ← All pay slips to go back to the list."
      }
    ],
    "notes": [
      "The pay slip starts with Gross earnings, then the hours by kind of day (ordinary hours with your SCHADS level, Saturday, Sunday, public holiday), any allowances or leave, any correction made by your manager, the travel allowance, Tax withheld, super, any extra super you chose, and Net pay.",
      "Tax worked out as says how your tax was calculated. When there is something you can do about it, advice follows, for example \"Complete your tax file number declaration so your tax is worked out on your own details.\"",
      "\"No pay slips yet. They appear here after each pay run.\" — you have no pay slips yet.",
      "A subcontractor's worker sees \"Couldn’t load {your pay slips}\" with \"Check your connection and try again.\" even when they have signal, because the screen doesn't say pay slips aren't kept here for them."
    ],
    "errors": [
      {
        "message": "Allow pop-ups to save your pay slip.",
        "meaning": "Your browser blocked the window the pay slip opens in.",
        "fix": "Allow pop-ups for ProtectorCare in your browser settings, then tap Download pay slip (PDF) again."
      },
      {
        "message": "Couldn’t open that pay slip — try again.",
        "meaning": "The pay slip couldn't be made, often because there is no signal.",
        "fix": "Try again when you have signal. If it keeps happening, tell your manager."
      },
      {
        "message": "Couldn’t load {your pay slips}",
        "meaning": "The list couldn't be loaded, usually because you have no signal.",
        "fix": "Tap Try again when you have signal."
      },
      {
        "message": "Couldn’t load {this pay slip}",
        "meaning": "The lines of one pay slip couldn't be loaded.",
        "fix": "Tap Try again when you have signal."
      },
      {
        "message": "not_available_in_subcontractor_space",
        "meaning": "Shown in a pop-up with \"Couldn't load some data on this page\". You work for a subcontractor that works under PRTCAS, which pays you itself.",
        "fix": "Ask your employer for your pay slips."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your worker app sign-in has ended.",
        "fix": "Sign in again."
      }
    ],
    "doc": "docs/platform/worker/pay-and-expenses.md#see-and-save-your-pay-slips",
    "checks": [
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Work"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Pay slips"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Download pay slip (PDF)"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "← All pay slips"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Gross earnings"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Tax withheld"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Net pay"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Tax worked out as"
      },
      {
        "file": "supabase/functions/_shared/payslip.ts",
        "text": "Complete your tax file number declaration so your tax is worked out on your own details."
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "No pay slips yet. They appear here after each pay run."
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Check your connection and try again."
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Allow pop-ups to save your pay slip."
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Couldn’t open that pay slip — try again."
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Try again"
      },
      {
        "file": "supabase/migrations/20261002020900_subcontractor_space_workers.sql",
        "text": "not_available_in_subcontractor_space"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "label=\"Work\""
      },
      {
        "file": "src/pages/mobile/Work.tsx",
        "text": "[\"pay\", \"Pay slips\"]"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "\"Download pay slip (PDF)\""
      }
    ]
  },
  {
    "id": "worker-payslip-download",
    "version": 1,
    "title": "Download a payslip",
    "summary": "Open a pay slip from the web Worker Portal so you can print it or save it as a PDF.",
    "keywords": [
      "payslip",
      "pay slip",
      "payslips",
      "download payslip",
      "pdf",
      "print payslip",
      "pay",
      "net pay"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=payslips",
    "when": [
      "You need a connection. The Payslips tab doesn't open while you are offline.",
      "Your browser must allow pop-ups for ProtectorCare, because the pay slip opens in a new window."
    ],
    "steps": [
      {
        "text": "In the Worker Portal, open the Payslips tab.",
        "route": "/worker?tab=payslips"
      },
      {
        "text": "Find the pay in the Payslips table. Each row shows the Period, Hours, Gross, Tax, Super and Net."
      },
      {
        "text": "In the PDF column, click the download icon for that pay."
      },
      {
        "text": "In the window that opens, use your browser's print command to print the pay slip or save it as a PDF."
      }
    ],
    "notes": [
      "The full pay slip opens in a new browser window.",
      "\"No payslips yet — they appear once your pay run is finalised.\" — you have no pay slips yet.",
      "Older pay slips that were entered by hand aren't listed here. They show only in the phone app.",
      "If the help panel's Take me there link doesn't switch tabs, click the Payslips tab yourself. The portal picks the tab from the link only when the page first opens. When a pay slip can't be made, the portal shows \"Edge Function returned a non-2xx status code\" instead of the reason, for example that the pay run isn't finalised yet."
    ],
    "errors": [
      {
        "message": "Pop-up blocked — allow pop-ups to download your payslip.",
        "meaning": "Your browser blocked the new window.",
        "fix": "Allow pop-ups for ProtectorCare, then click the download icon again."
      },
      {
        "message": "Edge Function returned a non-2xx status code",
        "meaning": "The pay slip couldn't be made. This message doesn't give the reason.",
        "fix": "Try again later. If it keeps happening, tell your manager which pay it is."
      },
      {
        "message": "Failed to send a request to the Edge Function",
        "meaning": "The pay slip service couldn't be reached, usually because the connection dropped.",
        "fix": "Check your connection, then click the download icon again."
      },
      {
        "message": "Your payslips could not be loaded: {message}",
        "meaning": "The list couldn't be read.",
        "fix": "Refresh the page. If it keeps happening, raise a support request."
      },
      {
        "message": "You're offline. This will be available again once you're back online",
        "meaning": "You have no connection, so the tab can't open.",
        "fix": "Reconnect, then open the tab again."
      }
    ],
    "doc": "docs/platform/worker/pay-and-expenses.md#download-a-payslip",
    "checks": [
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Payslips"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Period"
      },
      {
        "file": "supabase/functions/_shared/payslip.ts",
        "text": "Hours"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Gross"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Tax"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Super"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "Net"
      },
      {
        "file": "src/pages/mobile/work/PaySlips.tsx",
        "text": "PDF"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "No payslips yet — they appear once your pay run is finalised."
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Edge Function returned a non-2xx status code"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Pop-up blocked — allow pop-ups to download your payslip."
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Failed to send a request to the Edge Function"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Your payslips could not be loaded:"
      },
      {
        "file": "src/components/worker/RequiresOnline.tsx",
        "text": "You're offline. This will be available again once you're back online"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Wallet className=\"h-3.5 w-3.5\" /> Payslips"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "<TableHead className=\"text-right\">PDF</TableHead>"
      }
    ]
  },
  {
    "id": "worker-report-pay-problem",
    "version": 1,
    "title": "Report a pay problem",
    "summary": "Tell your manager when a pay looks wrong, for example a missing shift, from the web Worker Portal.",
    "keywords": [
      "pay wrong",
      "pay problem",
      "missing shift pay",
      "mismatch",
      "underpaid",
      "wrong pay",
      "report pay",
      "flag pay"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=payslips",
    "when": [
      "You need a connection. The Payslips tab doesn't open while you are offline.",
      "Describe the problem in at least 10 characters, for example which shift and which day."
    ],
    "steps": [
      {
        "text": "In the Worker Portal, open the Payslips tab.",
        "route": "/worker?tab=payslips"
      },
      {
        "text": "In the Payslips table, find the pay that looks wrong."
      },
      {
        "text": "Click the flag icon in that row, after the download icon. Its name for screen readers is Report a pay problem."
      },
      {
        "text": "In Report a pay mismatch, describe what looks wrong."
      },
      {
        "text": "Click Send to manager."
      }
    ],
    "notes": [
      "\"Mismatch flagged — a manager has been notified\" — the report is saved and the window closes. The managers and company admins in your organisation get a notification.",
      "Under the box, a count shows how many characters you have typed against the 10 needed. Send to manager stays greyed out until you reach 10.",
      "Reporting a pay problem is on the web Worker Portal only. If you use only the phone app, message the office or tell your manager. If the help panel's Take me there link doesn't switch tabs, click the Payslips tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "Flag not saved: {message}",
        "meaning": "The report wasn't saved. The message gives the reason, for example forbidden when the pay isn't yours.",
        "fix": "Check the pay is yours, then try again. If it keeps happening, raise a support request."
      },
      {
        "message": "You're offline. This will be available again once you're back online",
        "meaning": "You have no connection, so the tab can't open.",
        "fix": "Reconnect, then open the tab again."
      }
    ],
    "doc": "docs/platform/worker/pay-and-expenses.md#report-a-pay-problem",
    "checks": [
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Payslips"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Report a pay problem"
      },
      {
        "file": "src/components/payroll/PayrollCorrections.tsx",
        "text": "Report a pay mismatch"
      },
      {
        "file": "src/components/payroll/PayrollCorrections.tsx",
        "text": "Send to manager"
      },
      {
        "file": "src/components/payroll/PayrollCorrections.tsx",
        "text": "Mismatch flagged — a manager has been notified"
      },
      {
        "file": "src/components/payroll/PayrollCorrections.tsx",
        "text": "Flag not saved:"
      },
      {
        "file": "src/components/worker/RequiresOnline.tsx",
        "text": "You're offline. This will be available again once you're back online"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "<span className=\"sr-only\">Report a pay problem</span>"
      },
      {
        "file": "src/components/payroll/PayrollCorrections.tsx",
        "text": "}Send to manager"
      }
    ]
  },
  {
    "id": "worker-claim-expense-web",
    "version": 1,
    "title": "Claim an expense with a receipt",
    "summary": "Claim back money you spent while working, from the web Worker Portal, with a photo or PDF of the receipt attached.",
    "keywords": [
      "expense",
      "expenses",
      "claim",
      "receipt",
      "reimbursement",
      "claim money back",
      "money back",
      "out of pocket"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=expenses",
    "when": [
      "You need a connection. The Expenses tab doesn't open while you are offline.",
      "Have the receipt to hand: a clear photo works best. A receipt is optional, so you can still claim without one.",
      "The date can't be in the future."
    ],
    "steps": [
      {
        "text": "In the Worker Portal, open the Expenses tab.",
        "route": "/worker?tab=expenses"
      },
      {
        "text": "Under New expense claim, click Add receipt and take a photo or choose the file. If you have no receipt, go to step 4."
      },
      {
        "text": "Wait while the receipt is scanned, then check what it filled in."
      },
      {
        "text": "Check or choose the Category."
      },
      {
        "text": "Check or type the Amount (AUD)."
      },
      {
        "text": "Check or choose the Date."
      },
      {
        "text": "Check or type the Description."
      },
      {
        "text": "Click Submit claim."
      }
    ],
    "notes": [
      "\"Pre-filled from receipt{confidence} — please check.\" — the receipt was read and the amount, date, description and category were filled in where it could read them. Check each one before you submit.",
      "A message confirms the claim is submitted, with \"Awaiting approval.\" under it. The claim shows under My expenses with the amount, category, date and description, and the Awaiting approval badge.",
      "When the claim is decided, the badge shows Approved or Rejected, and later Paid.",
      "If your organisation hasn't set up an approval flow for expenses, a web claim notifies nobody. Tell your manager you have sent it. A PDF receipt is attached but usually not read, so fill in the boxes yourself. A photo of the receipt is read. If your claims can't be loaded, the list shows \"No expense claims yet.\" instead of an error. Reload the page before you claim again. If the help panel's Take me there link doesn't switch tabs, click the Expenses tab yourself. The portal picks the tab from the link only when the page first opens.",
      "Before about 10 am (11 am in daylight saving time), the Date box starts at yesterday's date and its calendar may not offer today, because the portal takes today's date from UTC. If you can't choose today, send the claim later in the day."
    ],
    "errors": [
      {
        "message": "Receipt scan isn't enabled here — fill the fields manually (receipt still attaches).",
        "meaning": "Your organisation hasn't set up receipt reading. The receipt is still attached when you submit.",
        "fix": "Fill in the boxes yourself."
      },
      {
        "message": "Couldn't read the receipt — fill the fields in manually.",
        "meaning": "The receipt couldn't be read, for example because the photo is blurry or the receipt is a PDF.",
        "fix": "Fill in the boxes yourself, or try a clearer photo. The receipt still attaches."
      },
      {
        "message": "Receipt scan failed — fill the fields in manually.",
        "meaning": "Something went wrong while reading the receipt.",
        "fix": "Fill in the boxes yourself."
      },
      {
        "message": "Couldn't upload the receipt — try again.",
        "meaning": "The receipt couldn't be stored, so the claim wasn't sent.",
        "fix": "Click Submit claim again. If it keeps failing, raise a support request."
      },
      {
        "message": "{field} is required",
        "meaning": "Amount (AUD) or Date is empty.",
        "fix": "Fill in the box named in the message."
      },
      {
        "message": "{field} must be at least {min}",
        "meaning": "The amount is zero or less.",
        "fix": "Type the amount you spent."
      },
      {
        "message": "Please fix the {n} highlighted fields",
        "meaning": "More than one box needs fixing.",
        "fix": "Read the message under each box, and fix it."
      },
      {
        "message": "{field} cannot be in the future",
        "meaning": "The date is after today.",
        "fix": "Choose the day you spent the money."
      },
      {
        "message": "You're offline. This will be available again once you're back online",
        "meaning": "You have no connection, so the tab can't open.",
        "fix": "Reconnect, then open the tab again."
      }
    ],
    "doc": "docs/platform/worker/pay-and-expenses.md#claim-an-expense-with-a-receipt",
    "checks": [
      {
        "file": "src/pages/mobile/work/Expenses.tsx",
        "text": "Expenses"
      },
      {
        "file": "src/pages/mobile/work/Expenses.tsx",
        "text": "New expense claim"
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Add receipt"
      },
      {
        "file": "src/pages/mobile/work/Expenses.tsx",
        "text": "Category"
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Amount (AUD)"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Date"
      },
      {
        "file": "supabase/functions/_shared/payslip.ts",
        "text": "Description"
      },
      {
        "file": "src/pages/mobile/work/Expenses.tsx",
        "text": "Submit claim"
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Pre-filled from receipt"
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "— please check."
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "My expenses"
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Awaiting approval"
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Awaiting approval."
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Approved"
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Rejected"
      },
      {
        "file": "supabase/functions/_shared/payslip.ts",
        "text": "Paid"
      },
      {
        "file": "src/pages/mobile/work/Expenses.tsx",
        "text": "No expense claims yet."
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Receipt scan isn't enabled here — fill the fields manually (receipt still attaches)."
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Couldn't read the receipt — fill the fields in manually."
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Receipt scan failed — fill the fields in manually."
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "Couldn't upload the receipt — try again."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "is required"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "must be at least"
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
        "file": "src/lib/form-feedback.ts",
        "text": "cannot be in the future"
      },
      {
        "file": "src/components/worker/RequiresOnline.tsx",
        "text": "You're offline. This will be available again once you're back online"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Receipt className=\"h-3.5 w-3.5\" /> Expenses"
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "{receiptFile ? \"Change receipt\" : \"Add receipt\"}"
      },
      {
        "file": "src/components/worker/WorkerExpensesTab.tsx",
        "text": "<Send className=\"h-4 w-4 mr-1\" />} Submit claim"
      }
    ]
  },
  {
    "id": "mobile-upload-document",
    "version": 1,
    "title": "Upload a licence, insurance, visa or contract",
    "summary": "Send a driver's licence, car insurance, rego, visa or signed contract from your phone to your employee record.",
    "keywords": [
      "licence",
      "drivers licence",
      "insurance",
      "car insurance",
      "rego",
      "registration",
      "visa",
      "work rights",
      "contract",
      "upload",
      "document"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/profile?sec=docs",
    "when": [
      "You need a connection. The upload isn't saved on the phone to send later.",
      "Have the document as a PDF, JPG or PNG, no bigger than 10 MB. HEIC photos aren't accepted here: on an iPhone, choose Most Compatible for photos.",
      "Certificates such as first aid or a police check go under Qualifications, not here."
    ],
    "steps": [
      {
        "text": "Tap Profile at the bottom of the screen.",
        "route": "/m/profile"
      },
      {
        "text": "Tap Other documents.",
        "route": "/m/profile?sec=docs"
      },
      {
        "text": "Tap Upload at the top right."
      },
      {
        "text": "In What is it?, choose Driver's licence, Car insurance, Vehicle registration, Visa / work rights, Signed contract or Other document."
      },
      {
        "text": "Check or type the Name (at least 2 characters). The app fills it in from the kind or the file name."
      },
      {
        "text": "If the document has an expiry date, enter it in Expiry date (if it has one)."
      },
      {
        "text": "In File (PDF, JPG or PNG, up to 10 MB), choose the file."
      },
      {
        "text": "Tap Upload at the bottom of the form."
      }
    ],
    "notes": [
      "While it sends, a bar shows \"Uploading… {percent}%\", then \"Checking and filing…\".",
      "\"Filed to your record (expires {date}) — your manager checks the details.\" or \"Filed to your record — your manager checks the details.\" — the document is saved and your managers are notified.",
      "It appears under Other documents tagged Awaiting manager check until a manager ticks it off, then Checked. Past its expiry date it is tagged Expired."
    ],
    "errors": [
      {
        "message": "That file is empty.",
        "meaning": "The file has nothing in it.",
        "fix": "Choose the file again, or export it again."
      },
      {
        "message": "File too large — max 10 MB.",
        "meaning": "The file is bigger than 10 MB.",
        "fix": "Use a smaller file."
      },
      {
        "message": "Use a PDF, JPG or PNG. On iPhone, choose “Most Compatible” for photos.",
        "meaning": "The file isn't a PDF, JPG or PNG, for example an iPhone HEIC photo.",
        "fix": "Save it as a PDF, JPG or PNG. On an iPhone, set photos to Most Compatible and take the photo again."
      },
      {
        "message": "That file isn't the type its name says — export it again as a PDF, JPG or PNG.",
        "meaning": "The file was renamed, so its contents don't match its type.",
        "fix": "Export or save it again as a real PDF, JPG or PNG."
      },
      {
        "message": "That expiry date doesn't look right.",
        "meaning": "The expiry date you typed is more than 10 years in the past or too far in the future.",
        "fix": "Check the date on the document and type it again."
      },
      {
        "message": "No connection — the document wasn't sent. Try again when you're back online.",
        "meaning": "The phone has no connection.",
        "fix": "Tap Try again when you have signal. What you entered is kept."
      },
      {
        "message": "The upload timed out — the document wasn't filed. Try again.",
        "meaning": "The upload took more than 2 minutes.",
        "fix": "Tap Try again with a better connection, or use a smaller file."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your sign-in on this phone has ended.",
        "fix": "Sign in to the worker app again, then upload the document again."
      },
      {
        "message": "Upload failed — try again.",
        "meaning": "The file couldn't be stored.",
        "fix": "Tap Try again."
      },
      {
        "message": "Couldn't file the document — try again.",
        "meaning": "The file was stored but couldn't be added to your record, so it was removed.",
        "fix": "Tap Try again. If it keeps failing, tell your manager."
      },
      {
        "message": "Failed virus scan",
        "meaning": "The tag on a document in the list: the virus scan flagged the file.",
        "fix": "Tell your manager, and upload a clean copy."
      }
    ],
    "doc": "docs/platform/worker/qualifications-and-documents.md#upload-a-licence-insurance-visa-or-contract",
    "checks": [
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Qualifications"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Other documents"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Upload"
      },
      {
        "file": "src/components/mobile/OtherDocumentUpload.tsx",
        "text": "What is it?"
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "Driver's licence"
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "Car insurance"
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "Vehicle registration"
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "Visa / work rights"
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "Signed contract"
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "Other document"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Name"
      },
      {
        "file": "src/components/mobile/OtherDocumentUpload.tsx",
        "text": "Expiry date (if it has one)"
      },
      {
        "file": "src/components/mobile/OtherDocumentUpload.tsx",
        "text": "File (PDF, JPG or PNG, up to 10 MB)"
      },
      {
        "file": "src/components/mobile/OtherDocumentUpload.tsx",
        "text": "Uploading…"
      },
      {
        "file": "src/components/mobile/OtherDocumentUpload.tsx",
        "text": "Checking and filing…"
      },
      {
        "file": "src/components/mobile/OtherDocumentUpload.tsx",
        "text": "Filed to your record (expires"
      },
      {
        "file": "src/components/mobile/OtherDocumentUpload.tsx",
        "text": ") — your manager checks the details."
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Filed to your record — your manager checks the details."
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Awaiting manager check"
      },
      {
        "file": "src/lib/worker-profile.ts",
        "text": "Checked"
      },
      {
        "file": "src/lib/worker-profile.ts",
        "text": "Expired"
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "That file is empty."
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "File too large — max 10 MB."
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "Use a PDF, JPG or PNG. On iPhone, choose “Most Compatible” for photos."
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "That file isn't the type its name says — export it again as a PDF, JPG or PNG."
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "That expiry date doesn't look right."
      },
      {
        "file": "src/lib/worker-document-upload.ts",
        "text": "No connection — the document wasn't sent. Try again when you're back online."
      },
      {
        "file": "src/components/mobile/OtherDocumentUpload.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/worker-document-upload.ts",
        "text": "The upload timed out — the document wasn't filed. Try again."
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "supabase/functions/worker-mobile-document-upload/index.ts",
        "text": "Upload failed — try again."
      },
      {
        "file": "supabase/functions/_shared/worker-document.ts",
        "text": "Couldn't file the document — try again."
      },
      {
        "file": "src/lib/worker-profile.ts",
        "text": "Failed virus scan"
      }
    ]
  },
  {
    "id": "worker-upload-document-web",
    "version": 1,
    "title": "Store a document in My documents",
    "summary": "Keep a copy of a personal document in your private folder on the web Worker Portal.",
    "keywords": [
      "document",
      "upload file",
      "store document",
      "my documents",
      "upload document",
      "certificate",
      "private"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=documents",
    "lead": "Files stored here are private and don't count as qualifications. Send certificates from the worker app on your phone.",
    "when": [
      "You need a connection. Offline, the tab says it needs a connection instead of showing your documents.",
      "The file can be a PDF, an image or a Word document, no bigger than 15 MB."
    ],
    "steps": [
      {
        "text": "Open the Documents tab of the Worker Portal.",
        "route": "/worker?tab=documents"
      },
      {
        "text": "Under My documents, click Upload document."
      },
      {
        "text": "Choose the file."
      }
    ],
    "notes": [
      "\"Document uploaded.\" — the file is listed under Uploaded documents, newest first, with the date and its size.",
      "Only you and staff of your organisation can open files in your folder.",
      "A file stored here isn't added to your qualifications or your compliance documents, doesn't tick off Screening & compliance documents, and your manager isn't notified. The web Worker Portal can't upload a qualification. Send certificates and documents your manager needs to check from the worker app: Profile → Qualifications or Other documents. The card says only you and your administrators can see these files, but no staff screen lists them, so your administrators won't come across them. If the help panel's Take me there link doesn't switch tabs, click the Documents tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "File is larger than 15 MB.",
        "meaning": "The file is bigger than 15 MB.",
        "fix": "Use a smaller file."
      },
      {
        "message": "Couldn't upload the file — try again.",
        "meaning": "The file couldn't be stored.",
        "fix": "Try again."
      },
      {
        "message": "{tab} needs a connection",
        "meaning": "You are offline.",
        "fix": "Reconnect, then open the tab again."
      }
    ],
    "doc": "docs/platform/worker/qualifications-and-documents.md#store-a-document-in-my-documents",
    "checks": [
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Documents"
      },
      {
        "file": "src/components/worker/WorkerDocumentsTab.tsx",
        "text": "My documents"
      },
      {
        "file": "src/components/worker/WorkerDocumentsTab.tsx",
        "text": "Upload document"
      },
      {
        "file": "src/components/worker/WorkerDocumentsTab.tsx",
        "text": "Uploaded documents"
      },
      {
        "file": "src/components/worker/WorkerDocumentsTab.tsx",
        "text": "Document uploaded."
      },
      {
        "file": "supabase/migrations/20260930030000_worker_onboarding_readiness.sql",
        "text": "Screening & compliance documents"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Qualifications"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Other documents"
      },
      {
        "file": "src/components/worker/WorkerDocumentsTab.tsx",
        "text": "File is larger than 15 MB."
      },
      {
        "file": "src/components/worker/WorkerDocumentsTab.tsx",
        "text": "Couldn't upload the file — try again."
      },
      {
        "file": "src/components/worker/RequiresOnline.tsx",
        "text": "needs a connection"
      }
    ]
  },
  {
    "id": "worker-raise-support-request",
    "version": 1,
    "title": "Raise a support request",
    "summary": "Ask your organisation for help with a question or problem from the web Worker Portal, and follow the replies in the same place.",
    "keywords": [
      "support",
      "support request",
      "help",
      "ticket",
      "question",
      "problem",
      "contact support",
      "raise a request"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=tickets",
    "when": [
      "You need a connection.",
      "Give the request a subject of at least 3 characters.",
      "Not for incidents or safety concerns. Report an incident in the incident step when you complete the shift (Report an incident in the worker app, the Incidents step on the web), or tell your manager straight away."
    ],
    "steps": [
      {
        "text": "In the Worker Portal, open the Support tab.",
        "route": "/worker?tab=tickets"
      },
      {
        "text": "Click New request."
      },
      {
        "text": "Type a short summary in Subject."
      },
      {
        "text": "Choose a Category."
      },
      {
        "text": "In How urgent?, choose how urgent it is."
      },
      {
        "text": "Describe the problem in Details."
      },
      {
        "text": "Click Send request."
      }
    ],
    "notes": [
      "\"Request {ref} sent — {who} notified. Their reply will appear here.\" — your organisation doesn't use the Helpdesk, so its admins and managers were notified directly. {who} says how many.",
      "\"Request {ref} sent to the helpdesk — {who} notified.\" — the request is in your organisation's Helpdesk and its managers were notified. If nobody could be notified, you see \"Request {ref} is in the helpdesk queue.\" instead.",
      "The request shows in the list with its reference, category, subject and the time you raised it. Its tag shows Received, Being looked at, Waiting on you, Resolved or Closed.",
      "Support requests can't be raised from the phone app. You aren't told in the portal when someone replies: open the Support tab to check.",
      "The Report an incident link on the Help tab doesn't reach your organisation: it files the report with PRTCAS.",
      "If the help panel's Take me there link doesn't switch tabs, click the Support tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "Your organisation has no admin or manager set up to receive support requests, so a request would reach no one. Contact your organisation directly.",
        "meaning": "Your organisation doesn't use the Helpdesk and has no admin or manager to notify, so New request isn't shown.",
        "fix": "Phone your organisation."
      },
      {
        "message": "Your organisation has no admin or manager set up to receive support requests, so it wasn't sent. Contact your organisation directly.",
        "meaning": "The last admin or manager was removed after the page opened, so the request wasn't saved.",
        "fix": "Phone your organisation."
      },
      {
        "message": "Support requests can't be raised from your account here.",
        "meaning": "Your login isn't set up to raise requests from the portal.",
        "fix": "Click Open messages to message your manager instead."
      },
      {
        "message": "Give the request a short subject (at least 3 characters).",
        "meaning": "The subject is too short.",
        "fix": "Type a longer subject."
      },
      {
        "message": "You've raised 20 requests today. Add to one of your open requests instead.",
        "meaning": "You have raised 20 requests in the last 24 hours.",
        "fix": "Reply on one of your open requests."
      },
      {
        "message": "This request is closed. Raise a new one if you still need help.",
        "meaning": "The request was closed while you were writing your reply.",
        "fix": "Click New request and raise a new one."
      },
      {
        "message": "You haven’t raised any support requests.",
        "meaning": "You have no requests yet.",
        "fix": "Click New request to raise one."
      }
    ],
    "doc": "docs/platform/worker/support-help-and-offline.md#raise-a-support-request",
    "checks": [
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Report an incident"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Incidents"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Support"
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "New request"
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "Subject"
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "Category"
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "How urgent?"
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "Details"
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "Send request"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Request"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "sent —"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "notified. Their reply will appear here."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "sent to the helpdesk —"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "notified."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "is in the helpdesk queue."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Received"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Being looked at"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Waiting on you"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Resolved"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Closed"
      },
      {
        "file": "src/pages/mobile/Help.tsx",
        "text": "Help"
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "Your organisation has no admin or manager set up to receive support requests, so a request would reach no one. Contact your organisation directly."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Your organisation has no admin or manager set up to receive support requests, so it wasn't sent. Contact your organisation directly."
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "Support requests can't be raised from your account here."
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "Open messages"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Give the request a short subject (at least 3 characters)."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "You've raised 20 requests today. Add to one of your open requests instead."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "This request is closed. Raise a new one if you still need help."
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "You haven’t raised any support requests."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Ticket className=\"h-3.5 w-3.5\" /> Support"
      },
      {
        "file": "src/components/WorkerSupportTickets.tsx",
        "text": "<Plus className=\"mr-1 h-3.5 w-3.5\" /> New request"
      }
    ]
  },
  {
    "id": "mobile-offline",
    "version": 1,
    "title": "What works without signal",
    "summary": "Without signal, the worker app keeps some of what you send on your phone and sends it when you are back online.",
    "kind": "explainer",
    "keywords": [
      "offline",
      "no signal",
      "no reception",
      "sync",
      "saved locally",
      "waiting to sync",
      "no internet",
      "connection"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/today",
    "steps": [
      {
        "text": "Without signal, the worker app keeps some of what you send on your phone and sends it when you are back online."
      },
      {
        "text": "What waits on the phone: answers to shift offers, manual timesheet entries, unavailability, leave requests and expense claims. A waiting timesheet entry, unavailability, leave request or expense claim shows Waiting to sync. An offer you answered shows Will send when back online."
      },
      {
        "text": "Everything else needs signal. That includes checking in to a shift and Submit & check out at the end of a shift. Your answers in the completion steps stay on the phone, so you can submit when you are back in signal."
      },
      {
        "text": "Open the screen you need while you still have signal. Each form is on its screen's list, and a screen that hasn't loaded can't show its list or its form until you are back in signal."
      },
      {
        "text": "When you are back online, waiting items are sent in the order you saved them. If one is refused, a red message names it and gives the reason."
      }
    ],
    "notes": [
      "With no signal, a bar at the top says \"Offline — changes saved to this device\", with the number of items waiting.",
      "\"Saved — will sync when online\" — shown when you save an offer answer, timesheet entry, unavailability, leave request or expense claim with no signal.",
      "\"Back online — {count} saved {items} sent\" — the waiting items were sent.",
      "The offline bar says \"Offline — changes saved to this device\", but a check-in and Submit & check out are not saved for later: without signal they fail. Check in and submit when you have signal.",
      "A refused item shows the server's code after its name, such as past_dates, instead of a sentence.",
      "Items waiting on the phone stay there after you sign out, and are sent as the next worker who signs in on that phone. On a shared phone, make sure nothing shows Waiting to sync before you sign out. Saving for later only works on a screen you opened while you had signal. A screen you didn't open first shows a spinner or \"Couldn’t load {what}\" instead of its form."
    ],
    "errors": [
      {
        "message": "Couldn’t load {what}",
        "meaning": "The screen hadn't loaded before you lost signal, so it can't show its list or its form.",
        "fix": "Wait until you have signal, then tap Try again."
      },
      {
        "message": "past_dates",
        "meaning": "Shown after the item's name. An unavailability block waited on the phone until its first day was more than a day in the past, so it was refused and removed.",
        "fix": "Add the block again from today."
      },
      {
        "message": "manual_entry_window",
        "meaning": "Shown after the item's name. A timesheet entry waited on the phone until its day was more than 28 days ago, so it was refused and removed.",
        "fix": "Ask your manager to record the time."
      }
    ],
    "doc": "docs/platform/worker/support-help-and-offline.md#what-works-without-signal",
    "checks": [
      {
        "file": "src/lib/worker-work.ts",
        "text": "Waiting to sync"
      },
      {
        "file": "src/pages/mobile/work/Offers.tsx",
        "text": "Will send when back online"
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "Submit & check out"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Offline — changes saved to this device"
      },
      {
        "file": "src/hooks/use-worker-work.ts",
        "text": "Saved — will sync when online"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Back online —"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "saved"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "sent"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/mobile/ds.tsx",
        "text": "Try again"
      },
      {
        "file": "supabase/migrations/20260927190000_worker_mobile_design_b.sql",
        "text": "past_dates"
      },
      {
        "file": "supabase/migrations/20260927190000_worker_mobile_design_b.sql",
        "text": "manual_entry_window"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "\"Waiting to sync\""
      },
      {
        "file": "src/pages/mobile/CompleteShift.tsx",
        "text": "\"Submit & check out\""
      }
    ]
  },
  {
    "id": "worker-refer",
    "version": 1,
    "title": "Refer a new worker or client",
    "summary": "Pass the details of someone who could work for your organisation, or a person who needs support, to your organisation from the web Worker Portal.",
    "keywords": [
      "refer",
      "referral",
      "referrals",
      "recommend a friend",
      "refer a worker",
      "refer a client",
      "new client",
      "new worker"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=referrals",
    "when": [
      "You need the person's full name. A phone number, address and notes are optional."
    ],
    "steps": [
      {
        "text": "In the Worker Portal, open the Referrals tab.",
        "route": "/worker?tab=referrals"
      },
      {
        "text": "In Referral Type, choose New Worker or New Client."
      },
      {
        "text": "In Care Type, choose NDIS or Aged Care."
      },
      {
        "text": "Type the person's name in Full Name."
      },
      {
        "text": "If you have them, fill in Contact Phone, Address and Notes."
      },
      {
        "text": "Click Submit Referral."
      }
    ],
    "notes": [
      "\"Referral submitted successfully\" — the referral is saved and the form is cleared.",
      "The referral shows under Past Referrals with its type, name, phone, care type, status and date. Its status starts as pending.",
      "Referrals can be made from the web Worker Portal only, not the phone app. The Referrals tab shows even when your organisation doesn't use referrals. Managers can't see portal referrals, and nobody is notified of a new one, so tell your manager or company admin after you submit.",
      "If the help panel's Take me there link doesn't switch tabs, click the Referrals tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "Missing data",
        "meaning": "The portal couldn't tell which organisation or login the referral is for, so it wasn't saved.",
        "fix": "Sign out and in again. If it keeps happening, raise a support request."
      }
    ],
    "doc": "docs/platform/worker/support-help-and-offline.md#refer-a-new-worker-or-client",
    "checks": [
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Referrals"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Referral Type"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "New Worker"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "New Client"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Care Type"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "NDIS"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Aged Care"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Full Name"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Contact Phone"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Address"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Notes"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Submit Referral"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Referral submitted successfully"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Past Referrals"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Missing data"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Users className=\"h-3.5 w-3.5\" /> Referrals"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "\"Submit Referral\""
      }
    ]
  },
  {
    "id": "mobile-manual-timesheet",
    "version": 1,
    "title": "Add a missed or corrected timesheet entry",
    "summary": "Add time you worked that the app didn't record from a check-in, so the office can approve it.",
    "keywords": [
      "timesheet",
      "manual entry",
      "new entry",
      "forgot to check out",
      "forgot to check in",
      "clock off",
      "wrong hours",
      "missing hours",
      "correct hours",
      "add hours"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/work?tab=timesheets",
    "when": [
      "The day must be today or one of the last 28 days. You can't add a day in the future.",
      "An entry can be up to 16 hours long. If the end time is earlier than the start time, the entry is counted as running past midnight.",
      "You don't need signal. An entry saved with no signal waits on your phone and is sent when you are back online."
    ],
    "steps": [
      {
        "text": "Tap Work in the bar at the bottom of the screen.",
        "route": "/m/work"
      },
      {
        "text": "Tap the Timesheets tab.",
        "route": "/m/work?tab=timesheets"
      },
      {
        "text": "Tap + New entry."
      },
      {
        "text": "In Day, choose the day you worked. It starts on today."
      },
      {
        "text": "In Start, enter the time you started."
      },
      {
        "text": "In End, enter the time you finished."
      },
      {
        "text": "Tap Save entry."
      }
    ],
    "notes": [
      "\"Timesheet entry submitted\" — the entry is saved. If its day is in this week, it shows in the list as Manual entry with \"awaiting coordinator approval\" and a Pending tag. The managers and admins in your organisation get a notification.",
      "\"Saved — will sync when online\" — you have no signal, so the entry waits on your phone with a Waiting to sync tag. When you are back online it is sent, and you see \"Back online — {count} saved {items} sent\".",
      "When the entry is approved, its tag changes to Approved and its hours are added to your recorded hours. If it is declined, the tag shows Declined, with the reason if one was given.",
      "When the server refuses an entry, the app shows its code (manual_entry_window, invalid_times, overlapping_entry, not_available_in_subcontractor_space) instead of a sentence. The table above says what each code means. An entry that repeats time already on your timesheet from a check-in is accepted, and approving it counts those hours twice. Add only time that no check-in recorded. An entry for a day in an earlier week disappears from the list after you save it, so you can't follow whether it was approved."
    ],
    "errors": [
      {
        "message": "Add the day, start and end.",
        "meaning": "Day, Start or End is empty.",
        "fix": "Fill in all three, then tap Save entry."
      },
      {
        "message": "manual_entry_window",
        "meaning": "The day is in the future, or more than 28 days ago.",
        "fix": "Choose a day in the last 28 days. For older time, ask your manager."
      },
      {
        "message": "invalid_times",
        "meaning": "The entry would be longer than 16 hours. This includes a start and end at the same time, which counts as 24 hours.",
        "fix": "Check Start and End, then save again."
      },
      {
        "message": "overlapping_entry",
        "meaning": "Another manual entry on the same day, waiting or approved, overlaps these times.",
        "fix": "Check the list. If the other entry is wrong, ask the office to decline it, then add the right one."
      },
      {
        "message": "not_available_in_subcontractor_space",
        "meaning": "You work for a subcontractor that works under PRTCAS, and manual entries aren't open to its workers in this app.",
        "fix": "Ask your employer how to record the time."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your worker app sign-in has ended.",
        "fix": "Sign in again, then add the entry again."
      }
    ],
    "doc": "docs/platform/worker/timesheets.md#add-a-missed-or-corrected-timesheet-entry",
    "checks": [
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Work"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Timesheets"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "+ New entry"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Day"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Start"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "End"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Save entry"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Manual entry"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Pending"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Timesheet entry submitted"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "awaiting coordinator approval"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Waiting to sync"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Saved — will sync when online"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Back online —"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "saved"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "sent"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Approved"
      },
      {
        "file": "src/hooks/use-worker-work.ts",
        "text": "Declined"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Add the day, start and end."
      },
      {
        "file": "supabase/migrations/20260927190000_worker_mobile_design_b.sql",
        "text": "manual_entry_window"
      },
      {
        "file": "supabase/migrations/20260927190000_worker_mobile_design_b.sql",
        "text": "invalid_times"
      },
      {
        "file": "supabase/migrations/20260927190000_worker_mobile_design_b.sql",
        "text": "overlapping_entry"
      },
      {
        "file": "supabase/migrations/20261002020900_subcontractor_space_workers.sql",
        "text": "not_available_in_subcontractor_space"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "label=\"Work\""
      },
      {
        "file": "src/pages/mobile/Work.tsx",
        "text": "[\"timesheets\", \"Timesheets\"]"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "openLabel=\"+ New entry\""
      }
    ]
  },
  {
    "id": "worker-submit-timesheet",
    "version": 1,
    "title": "Submit your weekly timesheet",
    "summary": "Send a week of recorded hours to your manager for approval from the web Worker Portal.",
    "keywords": [
      "timesheet",
      "submit timesheet",
      "submit week",
      "weekly timesheet",
      "hours",
      "rejected timesheet",
      "resubmit",
      "timesheet approval"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=timesheets",
    "when": [
      "You need a connection. The Timesheet tab doesn't open while you are offline.",
      "The hours come from your check-ins and from manual entries that have been approved. Manual entries still waiting for approval aren't included.",
      "Submit a week once it is complete. After you submit, you can't submit that week again unless your manager rejects it."
    ],
    "steps": [
      {
        "text": "In the Worker Portal, open the Timesheet tab.",
        "route": "/worker?tab=timesheets"
      },
      {
        "text": "Click the Previous week or Next week arrow until the week you want shows. This week takes you back to the current week."
      },
      {
        "text": "Check each row's Day, Client, In, Out and Hours, and the Total at the bottom."
      },
      {
        "text": "Click Submit week. If your manager rejected the week, the button says Resubmit week."
      }
    ],
    "notes": [
      "A message confirms the timesheet is submitted, with \"Awaiting your manager's approval.\" under it.",
      "The badge at the top of Weekly timesheet changes to Awaiting approval, the line under the table reads \"Submitted — awaiting your manager.\", and Submit week is greyed out.",
      "When your manager approves the week, the badge shows Approved and the line reads \"Approved — locked.\"",
      "The worker app on your phone has no weekly submit. If you only use the phone app, ask your manager how your week is approved. The web week starts at midnight UTC, not midnight in Australia, so a check-in in the first 10 to 11 hours of a Monday counts toward the week before. If a Monday shift is missing, look at the previous week. If the help panel's Take me there link doesn't switch tabs, click the Timesheet tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "No recorded hours for this week.",
        "meaning": "There are no check-ins or approved manual entries in this week, so Submit week is greyed out.",
        "fix": "Check that you chose the right week. If you worked and have no hours, add a manual entry in the worker app on your phone, or tell your manager."
      },
      {
        "message": "You're offline. This will be available again once you're back online",
        "meaning": "You have no connection, so the Timesheet tab can't open.",
        "fix": "Reconnect, then open the tab again."
      },
      {
        "message": "You're offline — reconnect and try again.",
        "meaning": "The connection dropped as you clicked Submit week.",
        "fix": "Reconnect, then click Submit week again."
      },
      {
        "message": "We couldn't reach the server — check your connection and try again.",
        "meaning": "The submit didn't reach ProtectorCare.",
        "fix": "Check your connection, then click Submit week again."
      },
      {
        "message": "Your session has expired — sign in again.",
        "meaning": "Your web sign-in has ended.",
        "fix": "Sign in again, then submit the week."
      }
    ],
    "doc": "docs/platform/worker/timesheets.md#submit-your-weekly-timesheet",
    "checks": [
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Timesheet"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Previous week"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Next week"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "This week"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "Day"
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Client"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "In"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Out"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Hours"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Total"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Submit week"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Resubmit week"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Awaiting your manager's approval."
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Weekly timesheet"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Awaiting approval"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Submitted — awaiting your manager."
      },
      {
        "file": "src/lib/worker-work.ts",
        "text": "Approved"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "Approved — locked."
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "No recorded hours for this week."
      },
      {
        "file": "src/components/worker/RequiresOnline.tsx",
        "text": "You're offline. This will be available again once you're back online"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "You're offline — reconnect and try again."
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "We couldn't reach the server — check your connection and try again."
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "Your session has expired — sign in again."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Timer className=\"h-3.5 w-3.5\" /> Timesheet"
      },
      {
        "file": "src/components/worker/WorkerTimesheetsTab.tsx",
        "text": "{status === \"rejected\" ? \"Resubmit week\" : \"Submit week\"}"
      }
    ]
  },
  {
    "id": "mobile-cant-start-shifts",
    "version": 1,
    "title": "Fix \"You can't start shifts\"",
    "summary": "Find out why the worker app has stopped you starting shifts, and who can clear it.",
    "keywords": [
      "can't start shifts",
      "blocked",
      "screening",
      "compliance",
      "cannot check in",
      "worker screening",
      "greyed out"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/today",
    "steps": [
      {
        "text": "Tap Today at the bottom of the screen.",
        "route": "/m/today"
      },
      {
        "text": "Read the reason on the You can’t start shifts card."
      },
      {
        "text": "Contact your coordinator or the office and tell them the reason on the card."
      },
      {
        "text": "When the office says it is fixed, tap another tab and then Today again to reload it."
      }
    ],
    "notes": [
      "While the block is on, the card stays at the top of Today and every Check in button is greyed out.",
      "When the office has fixed your record, the card goes away and Check in works again."
    ],
    "errors": [
      {
        "message": "NDIS screening clearance is barred, suspended, excluded or expired",
        "meaning": "Your NDIS worker screening record is barred, suspended, excluded or expired, or its expiry date has passed.",
        "fix": "Ask the office to record your current NDIS Worker Screening check."
      },
      {
        "message": "a required screening/compliance document is missing, invalid or expired",
        "meaning": "A document the office marked as needed for shifts is missing, not yet valid, or past its expiry date.",
        "fix": "Give the office the current document so they can update your record."
      },
      {
        "message": "no verified NDIS worker-screening record on file (this organisation requires one before rostering)",
        "meaning": "Your organisation needs a screening record before you work, and none is on your file.",
        "fix": "Give the office your NDIS Worker Screening clearance details."
      },
      {
        "message": "You can't start shifts right now: {reason}. Contact your coordinator.",
        "meaning": "You tried to check in while the block was on. The reason is one of the three above.",
        "fix": "Contact your coordinator with the reason shown."
      }
    ],
    "doc": "docs/platform/worker/today-and-check-in.md#fix-you-cant-start-shifts",
    "checks": [
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Today"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "You can’t start shifts"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Check in"
      },
      {
        "file": "supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql",
        "text": "NDIS screening clearance is barred, suspended, excluded or expired"
      },
      {
        "file": "supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql",
        "text": "a required screening/compliance document is missing, invalid or expired"
      },
      {
        "file": "supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql",
        "text": "no verified NDIS worker-screening record on file (this organisation requires one before rostering)"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "You can't start shifts right now:"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": ". Contact your coordinator."
      }
    ]
  },
  {
    "id": "mobile-check-in",
    "version": 1,
    "title": "Check in to a shift",
    "summary": "Record that you have arrived at a shift, within its check-in window, using your phone's location to show you are at the client's address.",
    "keywords": [
      "check in",
      "clock on",
      "start shift",
      "location",
      "outside service area",
      "geofence",
      "arrived",
      "check in window",
      "too early",
      "how early",
      "late"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/today",
    "when": [
      "Check-in opens 2 hours before the shift starts and closes 2 hours after it ends.",
      "Allow location for the worker app. If the client's address is pinned, you must be inside its check-in area (100 m unless the office set another distance).",
      "You need signal. A check-in isn't saved on the phone to send later."
    ],
    "steps": [
      {
        "text": "Tap Today at the bottom of the screen.",
        "route": "/m/today"
      },
      {
        "text": "Tap Check in on the shift."
      },
      {
        "text": "Allow location if your phone asks."
      },
      {
        "text": "Wait until the screen says You’ve arrived, or Ready to check in if the client's address has no pin."
      },
      {
        "text": "Tap the Check in button at the bottom of the screen. It shows the shift's start time."
      }
    ],
    "notes": [
      "\"Checked in\" — your check-in time and location are saved, the shift is in progress, and the on-shift screen opens with On shift at the top.",
      "On Today, the shift now reads \"On shift · checked in {time}\" and its button is Continue shift.",
      "If the client's address has no pin, the screen says \"This client has no service-address pin, so location isn’t checked. It’s recorded at check-in and check-out.\"",
      "The bar at the top of the app says \"Offline — changes saved to this device\" when you lose signal, but a check-in is not saved for later. Without signal the check-in fails, so check in when you have signal. Without signal the check-in shows a raw network error instead of a plain message."
    ],
    "errors": [
      {
        "message": "Outside service area",
        "meaning": "Your phone puts you further from the pinned address than the check-in area allows. The check-in button stays greyed out.",
        "fix": "Move closer to the service address. If the pin is in the wrong place, ask your coordinator to fix the client's address."
      },
      {
        "message": "Turn on location",
        "meaning": "Location is blocked for the app, so the check-in button stays greyed out.",
        "fix": "Allow location for this app in your phone's settings."
      },
      {
        "message": "Location unavailable",
        "meaning": "Your phone can't get a location fix right now.",
        "fix": "Move to an open spot and wait, or go Back and open the shift again."
      },
      {
        "message": "You're {distance} m from the client's address — check-in works within {radius} m. Your coordinator has been told.",
        "meaning": "The server measured your location outside the check-in area. The attempt is logged and the office gets a high-priority alert.",
        "fix": "Move closer and try again. If the pin is wrong, ask your coordinator to fix it."
      },
      {
        "message": "Turn on location to check in — this client's visits are checked against their address.",
        "meaning": "The app couldn't get your location within 8 seconds when you tapped the button.",
        "fix": "Allow location, wait for You’ve arrived, and try again."
      },
      {
        "message": "Check-in opens 2 hours before the shift starts and closes 2 hours after it ends.",
        "meaning": "You are outside the check-in window for this shift.",
        "fix": "Check in within the window. If the rostered time is wrong, ask the office to change it."
      },
      {
        "message": "You can't start shifts right now: {reason}. Contact your coordinator.",
        "meaning": "A screening or compliance block is on.",
        "fix": "See Fix \"You can't start shifts\"."
      },
      {
        "message": "This shift is already closed.",
        "meaning": "The shift has been cancelled or completed.",
        "fix": "Nothing to check in to. Open Today to see the shift's status."
      },
      {
        "message": "Shift not found for this worker",
        "meaning": "The shift is no longer rostered to you.",
        "fix": "Ask the office."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your worker-app sign-in has expired.",
        "fix": "Sign in again, then check in."
      },
      {
        "message": "Couldn’t load {this shift}",
        "meaning": "The app couldn't read the shift, often because there is no signal.",
        "fix": "Tap Try again when you have signal."
      }
    ],
    "doc": "docs/platform/worker/today-and-check-in.md#check-in-to-a-shift",
    "checks": [
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Today"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Check in"
      },
      {
        "file": "src/pages/mobile/CheckIn.tsx",
        "text": "You’ve arrived"
      },
      {
        "file": "src/pages/mobile/CheckIn.tsx",
        "text": "Ready to check in"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "On shift"
      },
      {
        "file": "src/pages/mobile/OnShift.tsx",
        "text": "Checked in"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Continue shift"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "On shift · checked in"
      },
      {
        "file": "src/pages/mobile/CheckIn.tsx",
        "text": "This client has no service-address pin, so location isn’t checked. It’s recorded at check-in and check-out."
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Offline — changes saved to this device"
      },
      {
        "file": "src/pages/mobile/CheckIn.tsx",
        "text": "Outside service area"
      },
      {
        "file": "src/pages/mobile/CheckIn.tsx",
        "text": "Turn on location"
      },
      {
        "file": "src/pages/mobile/CheckIn.tsx",
        "text": "Location unavailable"
      },
      {
        "file": "src/pages/mobile/CheckIn.tsx",
        "text": "Back"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "You're"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "m from the client's address — check-in works within"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "m. Your coordinator has been told."
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Turn on location to check in — this client's visits are checked against their address."
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Check-in opens 2 hours before the shift starts and closes 2 hours after it ends."
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "You can't start shifts right now:"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": ". Contact your coordinator."
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "This shift is already closed."
      },
      {
        "file": "supabase/migrations/20260926140000_worker_mobile_app.sql",
        "text": "Shift not found for this worker"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "worker-check-in-web",
    "version": 1,
    "title": "Check in and out of a shift (web)",
    "summary": "Start a shift from the web Worker Portal with the Pre-Shift Compliance Check, and check out at the top of the portal when you finish.",
    "keywords": [
      "check in",
      "clock on",
      "check out",
      "clock off",
      "start shift",
      "pre-shift check",
      "finish shift",
      "check in window",
      "too early",
      "how early",
      "late"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=today",
    "when": [
      "Check-in opens 2 hours before the shift starts and closes 2 hours after it ends.",
      "Allow location for this site in your browser. The portal needs your location for every check-in, and if the client's address is pinned you must be inside its check-in area.",
      "You need a connection to check in."
    ],
    "steps": [
      {
        "text": "Open the Today tab.",
        "route": "/worker?tab=today"
      },
      {
        "text": "Click Check In on the shift you are starting."
      },
      {
        "text": "In Pre-Shift Compliance Check, read the shift details, the care plan and any alerts."
      },
      {
        "text": "Tick all five boxes under Verification Checklist."
      },
      {
        "text": "Click Proceed to Check-In."
      },
      {
        "text": "Allow location if your browser asks."
      },
      {
        "text": "When the shift ends, click Check Out at the top of the portal."
      }
    ],
    "notes": [
      "\"Checked in ✓\" — your check-in time and location are saved. Once the check-in has reached the server, the Currently Checked In card shows the client and the time, and the Check In buttons are hidden until you check out.",
      "\"Checked out\" — your check-out is saved, with the hours from your check-in to now. Next, click Complete on the shift to fill in its completion record.",
      "\"Check-out queued offline\" — you had no signal. The check-out is saved in this browser and sent when you are back online.",
      "Check-in on the web needs a connection. The offline banner says \"Clock-ons are saved and sync automatically when you're back online.\", but Proceed to Check-In first saves the pre-shift check to the server, so without signal you get an error and stay checked out. Check-out is saved in the browser and sent later. Until about 10 am AEST (11 am in daylight saving time), or once you have more than 50 past shifts, today's shift may not be on the Today tab, so it has no Check In button. Check in on the phone app instead. \"Checked in ✓\" shows before the server has accepted the check-in. If the server refuses it, you only see \"{count} need attention\", and clicking Check In again can record a second check-in. The web check-in doesn't check your NDIS worker screening record the way the phone app does. If the phone app says \"You can’t start shifts\", don't check in on the web: ask the office. The Check In to {client} button at the top always opens the first shift on the Today tab, even one you've finished. Use Check In on the shift itself. If the help panel's Take me there link doesn't switch tabs, click the Today tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "No shifts scheduled for today",
        "meaning": "The shift isn't on the Today tab, so there is no Check In button. The portal takes today's date from UTC, so until 10 am AEST (11 am in daylight saving time) it still shows yesterday, and it loads only your 50 earliest shifts.",
        "fix": "Check in on the phone app instead, or ask the office."
      },
      {
        "message": "Check-in opens 2 hours before the shift starts and closes 2 hours after it ends.",
        "meaning": "By your device's clock, you are outside the check-in window.",
        "fix": "Check in within the window. If the rostered time is wrong, ask the office."
      },
      {
        "message": "Location access is required for check-in. Please enable GPS.",
        "meaning": "The browser gave no location within 10 seconds, or location is blocked for this site.",
        "fix": "Allow location for this site and try again."
      },
      {
        "message": "Check-in blocked: You are {distance}m from the client (max {radius}m). Admin has been notified.",
        "meaning": "You are outside the client's check-in area. The attempt is logged and the office gets a high-priority alert.",
        "fix": "Go to the service address and try again. If the pin is wrong, ask the office to fix the client's address."
      },
      {
        "message": "Check-in blocked: Expired documents — {documents}. Please contact admin.",
        "meaning": "A document on your record that blocks shifts has an expiry date of today or earlier.",
        "fix": "Give the office the renewed document."
      },
      {
        "message": "Failed to record pre-shift check",
        "meaning": "The pre-shift check couldn't be saved, so check-in stopped. These words show only when the error has no text of its own: usually the pop-up shows the server's own error text instead, or a network error when you have no connection.",
        "fix": "Check your connection and try again. If it keeps happening, ask the office."
      },
      {
        "message": "{count} need attention",
        "meaning": "A check-in or check-out saved in this browser was refused when it was sent, so it isn't recorded.",
        "fix": "Click it to open Sync Queue, read the reason, then ask the office."
      }
    ],
    "doc": "docs/platform/worker/today-and-check-in.md#check-in-and-out-of-a-shift-web",
    "checks": [
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "Today"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check In"
      },
      {
        "file": "src/components/compliance/PreShiftComplianceDialog.tsx",
        "text": "Pre-Shift Compliance Check"
      },
      {
        "file": "src/components/compliance/PreShiftComplianceDialog.tsx",
        "text": "Verification Checklist"
      },
      {
        "file": "src/components/compliance/PreShiftComplianceDialog.tsx",
        "text": "Proceed to Check-In"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check Out"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Currently Checked In"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Checked in ✓"
      },
      {
        "file": "src/pages/mobile/OnShift.tsx",
        "text": "Complete"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Checked out"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check-out queued offline"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check In to"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Clock-ons are saved and sync automatically when you're back online."
      },
      {
        "file": "src/components/OfflineIndicator.tsx",
        "text": "need attention"
      },
      {
        "file": "src/pages/mobile/Today.tsx",
        "text": "You can’t start shifts"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "No shifts scheduled for today"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Check-in opens 2 hours before the shift starts and closes 2 hours after it ends."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Location access is required for check-in. Please enable GPS."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check-in blocked: You are"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "m from the client (max"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "m). Admin has been notified."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check-in blocked: Expired documents —"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": ". Please contact admin."
      },
      {
        "file": "src/components/compliance/PreShiftComplianceDialog.tsx",
        "text": "Failed to record pre-shift check"
      },
      {
        "file": "src/components/OfflineIndicator.tsx",
        "text": "Sync Queue"
      }
    ]
  },
  {
    "id": "worker-link-account",
    "version": 1,
    "title": "Link your login to your worker record",
    "summary": "Get the Worker Portal to show your shifts when it says no employee record matches your email address.",
    "keywords": [
      "no employee record",
      "link account",
      "request access",
      "worker record",
      "not linked",
      "account inactive",
      "employee record found"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker",
    "lead": "Workers don't get a Link This Account button. Your login links itself when you sign in.",
    "when": [
      "The email address on your employee record must be the same as your login email. Capital letters don't matter.",
      "Your employee record must not already be linked to a different login."
    ],
    "steps": [
      {
        "text": "Open the Worker Portal.",
        "route": "/worker"
      },
      {
        "text": "If it says \"No employee record matches your email address.\", refresh the page once so the link runs again."
      },
      {
        "text": "If the message is still there, click Request Access."
      },
      {
        "text": "Ask your manager to tell you when your request is approved, then refresh the page.",
        "route": "/worker"
      }
    ],
    "notes": [
      "\"Welcome, {your name}\" — your login is linked and the portal shows your shifts.",
      "\"Access request submitted. An admin will review it.\" — Request Access changes to Request Submitted. Your request waits on your organisation's Requests page until an admin picks your worker record.",
      "Request Submitted shows only until you leave or refresh the page. After that Request Access shows again while your request is still waiting, so don't send it again.",
      "Link This Account on the Employee Record Found card isn't something a worker can use. A worker login can't read a record that isn't linked to it yet, so the card doesn't appear for workers. The automatic link when you sign in, or Request Access, is how your login gets linked. Request Submitted isn't remembered after you leave or refresh the page, and the portal doesn't tell you when your request is approved or declined. The automatic link may still be running when the portal first loads, so \"No employee record matches your email address.\" can show until you refresh once."
    ],
    "errors": [
      {
        "message": "No employee record matches your email address.",
        "meaning": "No worker record is linked to your login, and the automatic link found none to link. The email on your record may be different, the record may be linked to another login, or there may be no record for you.",
        "fix": "Refresh the page once. If it stays, click Request Access, or ask your manager to check the email on your employee record."
      },
      {
        "message": "Failed to submit request",
        "meaning": "Your access request couldn't be saved.",
        "fix": "Check your connection and click Request Access again. If it keeps failing, tell your manager."
      },
      {
        "message": "Your employee record is currently inactive. Please contact your administrator to restore access.",
        "meaning": "Your login is linked, but your employee record has been made inactive.",
        "fix": "Contact your manager or administrator. Click Sign out to leave."
      },
      {
        "message": "Couldn't load {your employee record}",
        "meaning": "The portal couldn't read your employee record, usually because of a connection problem. It doesn't mean you have no record.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/worker/web-login.md#link-your-login-to-your-worker-record",
    "checks": [
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Request Access"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Welcome,"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Request Submitted"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Access request submitted. An admin will review it."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Link This Account"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Employee Record Found"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "No employee record matches your email address."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Failed to submit request"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Your employee record is currently inactive. Please contact your administrator to restore access."
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Sign out"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "mobile-emergency-contact",
    "version": 1,
    "title": "Add or change your emergency contact",
    "summary": "Keep one emergency contact on file in the worker app, with their name, relationship to you and phone number.",
    "keywords": [
      "emergency contact",
      "next of kin",
      "emergency",
      "contact person",
      "in case of emergency"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/profile?sec=emergency",
    "when": [
      "Have your contact's full name and phone number. You need both.",
      "You need a connection. The change isn't kept on your phone to send later."
    ],
    "steps": [
      {
        "text": "Tap Profile in the bar at the bottom of the screen.",
        "route": "/m/profile"
      },
      {
        "text": "Tap Emergency contacts.",
        "route": "/m/profile?sec=emergency"
      },
      {
        "text": "Tap Add emergency contact, or Change emergency contact if one is already on file."
      },
      {
        "text": "Fill in Name, Relationship and Phone."
      },
      {
        "text": "Tap Save contact."
      }
    ],
    "notes": [
      "\"Saved\" — the contact is on your record straight away and shows under Emergency contacts.",
      "Your onboarding checklist ticks off Emergency contact once a name and a phone number are on file.",
      "When your sign-in has ended, the form shows the raw text \"Invalid or expired session\" and doesn't sign you out."
    ],
    "errors": [
      {
        "message": "An emergency contact needs a name and a phone number.",
        "meaning": "You filled in the name or the phone number, but not both.",
        "fix": "Fill in both."
      },
      {
        "message": "Enter the contact’s full name.",
        "meaning": "The name is only one character long.",
        "fix": "Type their full name."
      },
      {
        "message": "Enter the contact’s phone number, like 0401 882 145.",
        "meaning": "The phone number isn't an Australian number.",
        "fix": "Type their 10-digit number starting with 0, or their number starting with +61."
      },
      {
        "message": "That’s too long — shorten it.",
        "meaning": "The relationship is longer than 60 characters.",
        "fix": "Shorten it."
      },
      {
        "message": "Invalid or expired session",
        "meaning": "Your worker app sign-in has ended.",
        "fix": "Sign in again, then make the change again."
      }
    ],
    "doc": "docs/platform/worker/your-details-bank-and-super.md#add-or-change-your-emergency-contact",
    "checks": [
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Emergency contacts"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Add emergency contact"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Change emergency contact"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Name"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Relationship"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Phone"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Save contact"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Saved"
      },
      {
        "file": "supabase/migrations/20260930030000_worker_onboarding_readiness.sql",
        "text": "Emergency contact"
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "Invalid or expired session"
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "An emergency contact needs a name and a phone number."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Enter the contact’s full name."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "Enter the contact’s phone number, like 0401 882 145."
      },
      {
        "file": "src/lib/worker-readiness.ts",
        "text": "That’s too long — shorten it."
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "label=\"Profile\""
      },
      {
        "file": "src/hooks/use-worker-readiness.ts",
        "text": "toast.success(\"Saved\")"
      }
    ]
  },
  {
    "id": "worker-edit-contact-web",
    "version": 1,
    "title": "Update your phone, email, address or emergency contact (web)",
    "summary": "Change the phone number, email, home address and emergency contact on your worker record from the web Worker Portal.",
    "keywords": [
      "phone",
      "email",
      "address",
      "emergency contact",
      "contact details",
      "my details",
      "next of kin",
      "update details"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=profile",
    "when": [
      "Your details must show on the Profile tab. If the Worker Portal can't find your worker record, link your login first.",
      "The web form doesn't check the phone number or email before saving, so check them yourself."
    ],
    "steps": [
      {
        "text": "Open the Profile tab in the Worker Portal.",
        "route": "/worker?tab=profile"
      },
      {
        "text": "In Personal Information, click Edit Contact Details."
      },
      {
        "text": "Change Phone, Email or Address."
      },
      {
        "text": "Under Emergency Contact, change Name, Phone or Relationship."
      },
      {
        "text": "Click Save."
      }
    ],
    "notes": [
      "\"Profile updated\" — the new details are on your worker record straight away.",
      "To leave without saving, click Cancel instead.",
      "Edit Contact Details saves what you type without checking it. A mistyped mobile or email is saved as it is, and a new email also becomes the email you sign in to the worker app with. Check each box before you click Save. If the help panel's Take me there link doesn't switch tabs, click the Profile tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "doc": "docs/platform/worker/your-details-bank-and-super.md#update-your-phone-email-address-or-emergency-contact-web",
    "checks": [
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Personal Information"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Edit Contact Details"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Phone"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Email"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Address"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Emergency Contact"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Name"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Relationship"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Save"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Profile updated"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Cancel"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<User className=\"h-3.5 w-3.5\" /> Profile"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Label className=\"text-xs text-muted-foreground\">Phone</Label>"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Label className=\"text-xs text-muted-foreground\">Email</Label>"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Label className=\"text-xs text-muted-foreground\">Address</Label>"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Label className=\"text-xs text-muted-foreground\">Name</Label>"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<Label className=\"text-xs text-muted-foreground\">Relationship</Label>"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "disabled={saveProfile.isPending}>Save</Button>"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "onClick={() => setEditing(false)}>Cancel</Button>"
      }
    ]
  },
  {
    "id": "worker-change-bank-web",
    "version": 1,
    "title": "Change your bank account or super fund (web)",
    "summary": "Ask for your bank account or super fund details to be changed from the web Worker Portal.",
    "keywords": [
      "bank",
      "super",
      "account",
      "bsb",
      "change bank",
      "bank details",
      "superannuation",
      "super fund",
      "change super"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=profile",
    "when": [
      "Have all your new details ready, and fill in every box, even ones that aren't changing. When the change applies, an empty box clears that detail.",
      "Some boxes start with what's on file. The account number, member number and USI start empty because they are stored hidden.",
      "The web form doesn't check the BSB or account number, so check them before you submit."
    ],
    "steps": [
      {
        "text": "Open the Profile tab in the Worker Portal.",
        "route": "/worker?tab=profile"
      },
      {
        "text": "On the Bank Details card (or the Superannuation card), click Request Change."
      },
      {
        "text": "Fill in every box: BSB, Account Number and Account Name for bank, or Super Fund Name, Member Number and USI for super."
      },
      {
        "text": "Click Submit Request."
      }
    ],
    "notes": [
      "\"Change request submitted for admin approval\" — the request shows in Pending Change Requests with the status pending.",
      "After an admin approves it, the status shows \"queued (24h)\" and Takes effect shows when it applies. You can cancel it until then.",
      "Once it applies, the status shows \"applied\" and the new details show on the card. A declined request shows \"rejected\".",
      "When a change applies, any box you left empty clears that detail on file. The account number, member number and USI start empty, so changing only the BSB or the fund name would wipe them: fill in every box. The form doesn't check the BSB, account number or USI before sending. The Worker Portal doesn't show you a notification when an admin approves, declines or applies your change. Check the request on the Profile tab. If the help panel's Take me there link doesn't switch tabs, click the Profile tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "Missing data",
        "meaning": "The page hadn't finished loading your sign-in or your worker record.",
        "fix": "Reload the page and try again."
      }
    ],
    "doc": "docs/platform/worker/your-details-bank-and-super.md#change-your-bank-account-or-super-fund-web",
    "checks": [
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Bank Details"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Superannuation"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Request Change"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "BSB"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Account Number"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Account Name"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Super Fund Name"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Member Number"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "USI"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Submit Request"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Pending Change Requests"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Change request submitted for admin approval"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Takes effect"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "queued (24h)"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "applied"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "rejected"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Missing data"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "<User className=\"h-3.5 w-3.5\" /> Profile"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "{ label: \"BSB\", key: \"bank_bsb\" }"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "{ label: \"USI\", key: \"super_usi\" }"
      }
    ]
  },
  {
    "id": "mobile-extra-super",
    "version": 1,
    "title": "Put extra money into super",
    "summary": "Choose to put an extra 5%, 10% or 20% of your gross pay into super from the worker app, on top of your employer's contribution.",
    "keywords": [
      "extra super",
      "salary sacrifice",
      "voluntary super",
      "super contribution",
      "more super",
      "superannuation"
    ],
    "roles": [
      "employee"
    ],
    "modules": [],
    "surface": "mobile",
    "route": "/m/profile?sec=bank",
    "when": [
      "You need a connection."
    ],
    "steps": [
      {
        "text": "Tap Profile in the bar at the bottom of the screen.",
        "route": "/m/profile"
      },
      {
        "text": "Tap Bank & super.",
        "route": "/m/profile?sec=bank"
      },
      {
        "text": "Under Extra super contribution, tap +5%, +10% or +20%, or tap None to stop extra super."
      }
    ],
    "notes": [
      "\"Extra super set to {n}% from your next pay\" — your choice is highlighted, with \"+{n}% of gross\" and \"Applies from the next payroll run\" under it.",
      "\"Extra super turned off from your next pay\" — after you tap None."
    ],
    "errors": [
      {
        "message": "not_available_in_subcontractor_space",
        "meaning": "You work for a PRTCAS subcontractor space. Your pay and super are handled by that subcontractor.",
        "fix": "Ask your employer (the subcontractor)."
      },
      {
        "message": "Your session has ended — sign in again.",
        "meaning": "Your worker app sign-in has ended.",
        "fix": "Sign in again, then choose again."
      }
    ],
    "doc": "docs/platform/worker/your-details-bank-and-super.md#put-extra-money-into-super",
    "checks": [
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Profile"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Bank & super"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Extra super contribution"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "None"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Extra super set to"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "% from your next pay"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "% of gross"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Applies from the next payroll run"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Extra super turned off from your next pay"
      },
      {
        "file": "supabase/migrations/20261002020900_subcontractor_space_workers.sql",
        "text": "not_available_in_subcontractor_space"
      },
      {
        "file": "src/lib/worker-mobile.ts",
        "text": "Your session has ended — sign in again."
      },
      {
        "file": "src/components/mobile/MobileLayout.tsx",
        "text": "label=\"Profile\""
      },
      {
        "file": "src/hooks/use-worker-mobile.ts",
        "text": "Extra super set to ${r.pct}% from your next pay"
      }
    ]
  },
  {
    "id": "worker-extra-super-web",
    "version": 1,
    "title": "Put extra money into super (web)",
    "summary": "Choose to put an extra 5%, 10% or 20% of your pay into super from the web Worker Portal.",
    "keywords": [
      "extra super",
      "salary sacrifice",
      "voluntary super",
      "super contribution",
      "more super"
    ],
    "roles": [],
    "personas": [
      "worker"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/worker?tab=payslips",
    "when": [
      "You need a connection. The Payslips tab doesn't open offline.",
      "The card asks you to check your concessional cap before you choose a high amount."
    ],
    "steps": [
      {
        "text": "Open the Payslips tab in the Worker Portal.",
        "route": "/worker?tab=payslips"
      },
      {
        "text": "On the Extra super card, click +5%, +10% or +20%, or click None to stop extra super."
      }
    ],
    "notes": [
      "\"Extra super set to {n}% from your next pay\" — the button you chose is highlighted.",
      "\"Extra super turned off from your next pay\" — after you click None.",
      "If the help panel's Take me there link doesn't switch tabs, click the Payslips tab yourself. The portal picks the tab from the link only when the page first opens."
    ],
    "errors": [
      {
        "message": "Couldn’t change your extra super — try again.",
        "meaning": "The change wasn't saved.",
        "fix": "Try again. If it keeps failing, tell your manager."
      },
      {
        "message": "{tab} needs a connection",
        "meaning": "You're offline, so the Payslips tab can't open.",
        "fix": "Reconnect, then open the tab again."
      }
    ],
    "doc": "docs/platform/worker/your-details-bank-and-super.md#put-extra-money-into-super-web",
    "checks": [
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Payslips"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "Extra super"
      },
      {
        "file": "src/pages/mobile/Profile.tsx",
        "text": "None"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Extra super set to"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "% from your next pay"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Extra super turned off from your next pay"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "Couldn’t change your extra super — try again."
      },
      {
        "file": "src/components/worker/RequiresOnline.tsx",
        "text": "needs a connection"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "<CardTitle className=\"text-base\">Extra super</CardTitle>"
      },
      {
        "file": "src/components/worker/WorkerPayslipsTab.tsx",
        "text": "{pct === 0 ? \"None\" : `+${pct}%`}"
      }
    ]
  }
];
