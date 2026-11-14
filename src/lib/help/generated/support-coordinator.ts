// GENERATED FILE — do not edit. Built from docs/platform/support-coordinator/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- support-coordinator
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "sc-chase-agreement",
    "version": 1,
    "title": "Chase an agreement or request a consent",
    "summary": "Ask the participant's provider to follow up an unsigned service agreement, or a consent that is missing, expiring, expired or revoked.",
    "keywords": [
      "agreement",
      "consent",
      "chase",
      "signature",
      "service agreement",
      "request consent"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "agreements",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=agreements",
    "when": [
      "The participant must be on your caseload: your firm has an active coordination engagement with them.",
      "You can chase each participant's agreements once every 24 hours, and request their consents once every 24 hours."
    ],
    "steps": [
      {
        "text": "Open Agreements & consents.",
        "route": "/entity?s=agreements"
      },
      {
        "text": "Find the participant's row. Rows tagged Not yet given, Revoked, Expired, Expiring, Signature awaited or Variation pending are listed first. The rest follow by participant name, including Draft agreements, which still have Chase."
      },
      {
        "text": "Read the Instrument, Status and Expiry / review columns for that row."
      },
      {
        "text": "Click Chase on an agreement row, or Request on a consent row."
      }
    ],
    "notes": [
      "\"{action} sent — the participant's provider is notified\" — the managers and admins of the organisation that holds the participant's record get a notification in ProtectorCare: \"Service agreement signature awaited\" for a chase, or \"Consent requested by the support coordinator\" for a request.",
      "\"Recorded — the participant's provider has no manager on the platform to notify\" — your request is logged, but nobody was told. Contact the provider directly.",
      "The button changes to Chased ✓ or Requested ✓ and stays greyed out for 24 hours. It changes on every agreement row (or every consent row) for that participant, because the 24 hours count per participant, not per row.",
      "Accepting a request you logged or imported in RFS inbox, or onboarding a client with + Onboard client, doesn't add the person to this list: it links nobody to your firm. Only accepting a provider's referral, or Protector & Care recording your firm as the participant's support coordinator, does."
    ],
    "errors": [
      {
        "message": "Already sent in the last 24 hours.",
        "meaning": "Someone in your firm already chased this participant's agreement, or requested their consent, in the last 24 hours.",
        "fix": "Wait until the 24 hours have passed, or contact the provider directly."
      },
      {
        "message": "You don't have access to this request.",
        "meaning": "Your firm is no longer actively engaged to coordinate this participant, or your membership of the firm is no longer active.",
        "fix": "Refresh the page. If the participant should still be on your caseload, contact Protector & Care support."
      },
      {
        "message": "Couldn't load instruments: {message}",
        "meaning": "The list could not be read.",
        "fix": "Refresh the page. If it keeps happening, contact Protector & Care support and quote the message."
      },
      {
        "message": "No participants on your caseload yet.",
        "meaning": "No participant has an active coordination engagement with your firm.",
        "fix": "Accept a provider's referral in RFS inbox, or, once a participant has chosen your firm, ask Protector & Care to record your firm as their support coordinator."
      }
    ],
    "doc": "docs/platform/support-coordinator/agreements-approvals-and-job-board.md#chase-an-agreement-or-request-a-consent",
    "checks": [
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Agreements & consents"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Not yet given"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Revoked"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Expired"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Expiring"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Signature awaited"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Variation pending"
      },
      {
        "file": "src/lib/pm-intake-lines.ts",
        "text": "Draft"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Chase"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Instrument"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Status"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Expiry / review"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Request"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "sent — the participant’s provider is notified"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Service agreement signature awaited"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Consent requested by the support coordinator"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Recorded — the participant’s provider has no manager on the platform to notify"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Chased"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Requested"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "RFS inbox"
      },
      {
        "file": "src/pages/EntityPortal.tsx",
        "text": "+ Onboard client"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Already sent in the last 24 hours."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Couldn’t load instruments:"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "No participants on your caseload yet."
      }
    ]
  },
  {
    "id": "sc-release-shift",
    "version": 1,
    "title": "Release a delivered shift for payment",
    "summary": "Tell the provider, and the plan manager when there is one, that you are satisfied a completed shift was delivered.",
    "keywords": [
      "release shift",
      "approve shift",
      "payment",
      "satisfied",
      "delivered shift",
      "mark satisfied"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "approvals",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=approvals",
    "when": [
      "The provider must have marked the shift completed. Only completed shifts from the last 45 days are listed.",
      "Know what was delivered, so you can check the date, times, hours, service, worker and funding type on the card."
    ],
    "steps": [
      {
        "text": "Open Approvals.",
        "route": "/entity?s=approvals"
      },
      {
        "text": "On the Approvals tab, find the shift under Shift reviews — release for payment. Each waiting shift is tagged Awaiting review."
      },
      {
        "text": "Check the card: the date, start and end times and hours, the participant and service, the worker, and the funding type."
      },
      {
        "text": "Click Mark satisfied — release for payment."
      },
      {
        "text": "Open the Approved tab to see the shift tagged Released."
      }
    ],
    "notes": [
      "\"Released for payment — {where}; {who} notified\" — the shift leaves the list. The middle part says how the provider bills it, and the end says who was told: the provider, the plan manager, or both.",
      "The provider's managers and admins get a notification, \"Coordinator released a shift for payment\", that says how to bill the shift and links to their billing page.",
      "For a plan-managed participant, the members of their plan-management firm on the platform are told \"Shift released for payment by the coordinator\" and to expect the provider's invoice. While they review that invoice, it shows \"Coordinator released ✓\" on their claims board.",
      "The release message says the shift is \"routed to the plan manager\", \"routed to the provider’s NDIA claim\" and so on, and the Approved tab says \"Queued for the provider’s NDIA claim batch (bulk claim).\" Releasing doesn't route or queue anything: it records your sign-off and sends the notifications. The provider still bills the shift, and the plan manager still decides whether to pay. When the shifts can't be loaded, the list still shows \"No delivered shifts waiting for your review.\", and the only sign of the failure is the pop-up \"Couldn't load some data on this page\". Refresh the page before you rely on an empty list."
    ],
    "errors": [
      {
        "message": "This shift was already released.",
        "meaning": "Someone in your firm released it while your list was open.",
        "fix": "Refresh the page. The shift is on the Approved tab."
      },
      {
        "message": "Only completed shifts can be released.",
        "meaning": "The provider has changed the shift, and it is no longer marked completed.",
        "fix": "Refresh the page. If you think the shift was delivered, contact the provider."
      },
      {
        "message": "You don't have access to this request.",
        "meaning": "Your firm is no longer actively engaged to coordinate this participant.",
        "fix": "Refresh the page. If the participant should still be on your caseload, contact Protector & Care support."
      },
      {
        "message": "No delivered shifts waiting for your review.",
        "meaning": "Nothing is waiting, or the shift is older than 45 days or isn't marked completed. The list also shows this message when the shifts could not be read; then the pop-up \"Couldn't load some data on this page\" appears as well.",
        "fix": "Refresh the page. If the shift still doesn't appear, ask the provider whether it is marked completed."
      },
      {
        "message": "Couldn't load some data on this page",
        "meaning": "A list on the page could not be read, so it may look empty when it isn't. The line under the message gives the reason and warns that what you see may be incomplete.",
        "fix": "Refresh the page before you rely on an empty list. If it keeps happening, contact Protector & Care support and quote the message."
      }
    ],
    "doc": "docs/platform/support-coordinator/agreements-approvals-and-job-board.md#release-a-delivered-shift-for-payment",
    "checks": [
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Approvals"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Shift reviews — release for payment"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Awaiting review"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Mark satisfied — release for payment"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Approved"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Released"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Released for payment —"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "notified"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Coordinator released a shift for payment"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Shift released for payment by the coordinator"
      },
      {
        "file": "src/lib/pm-intake-lines.ts",
        "text": "Coordinator released ✓"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "routed to the plan manager"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "routed to the provider’s NDIA claim"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Queued for the provider’s NDIA claim batch (bulk claim)."
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "No delivered shifts waiting for your review."
      },
      {
        "file": "src/lib/query-errors.ts",
        "text": "Couldn't load some data on this page"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "This shift was already released."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Only completed shifts can be released."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      }
    ]
  },
  {
    "id": "sc-service-request-decide",
    "version": 1,
    "title": "Approve or decline a client or family service request",
    "summary": "Approve or decline an extra service or extra hours that a participant or their family asked for in their portal.",
    "keywords": [
      "extra hours",
      "service request",
      "family request",
      "client request",
      "approve request",
      "decline request"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "approvals",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=approvals",
    "when": [
      "A participant or family member has sent an extra service or extra hours request from their portal. It shows under Service requests from clients & family, tagged Awaiting approval.",
      "Before you decline, decide what to tell the requester. They see your reason."
    ],
    "steps": [
      {
        "text": "Open Approvals.",
        "route": "/entity?s=approvals"
      },
      {
        "text": "On the Approvals tab, find the request under Service requests from clients & family. It is marked Extra hours request or Extra service request, with the participant, their message and the portal it came from."
      },
      {
        "text": "To approve, click Approve. It is approved straight away, with no confirmation step."
      },
      {
        "text": "To decline instead, click Decline."
      },
      {
        "text": "Type your reason in Reason (the requester sees this)."
      },
      {
        "text": "Click Decline in the dialog."
      }
    ],
    "notes": [
      "\"Approved — the provider is notified to match a suitable worker\" — the provider's managers and admins are told to match a worker or send the request to the job board. The requester is told \"Your request was approved\".",
      "\"Declined — the requester sees your reason\" — the requester is told \"Your request was not approved\", with \"Your support coordinator: {reason}\".",
      "The request moves to the Approved tab, tagged Approved with \"Approved by the support coordinator\", or tagged Declined with your reason. Decided requests stay there for 60 days.",
      "\"Approved — the provider is notified to match a suitable worker\" appears even when the provider has no manager or admin on ProtectorCare to notify. If nothing happens after you approve, contact the provider directly. When the requests can't be loaded, the list still shows \"No service requests waiting for you.\", and the only sign of the failure is the pop-up \"Couldn't load some data on this page\". Refresh the page before you rely on an empty list."
    ],
    "errors": [
      {
        "message": "Someone in your team has already decided this request.",
        "meaning": "The request was decided while your list was open: by someone in your firm, by a coordinator at the provider, or the provider sent it to the job board.",
        "fix": "Refresh the page and check the Approved tab."
      },
      {
        "message": "You don't have access to this request.",
        "meaning": "Your firm is no longer actively engaged to coordinate this participant.",
        "fix": "Refresh the page. If the participant should still be on your caseload, contact Protector & Care support."
      },
      {
        "message": "No service requests waiting for you.",
        "meaning": "Nothing is waiting. The list also shows this message when the requests could not be read; then the pop-up \"Couldn't load some data on this page\" appears as well.",
        "fix": "Refresh the page."
      },
      {
        "message": "Couldn't load some data on this page",
        "meaning": "A list on the page could not be read, so it may look empty when it isn't. The line under the message gives the reason and warns that what you see may be incomplete.",
        "fix": "Refresh the page before you rely on an empty list. If it keeps happening, contact Protector & Care support and quote the message."
      }
    ],
    "doc": "docs/platform/support-coordinator/agreements-approvals-and-job-board.md#approve-or-decline-a-client-or-family-service-request",
    "checks": [
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Service requests from clients & family"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Awaiting approval"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Approvals"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Extra hours request"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Extra service request"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Approve"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Decline"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Reason (the requester sees this)"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Approved — the provider is notified to match a suitable worker"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Your request was approved"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Declined — the requester sees your reason"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Your request was not approved"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Your support coordinator:"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Approved"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Declined"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Approved by the support coordinator"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "No service requests waiting for you."
      },
      {
        "file": "src/lib/query-errors.ts",
        "text": "Couldn't load some data on this page"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Someone in your team has already decided this request."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      }
    ]
  },
  {
    "id": "sc-job-board-approve",
    "version": 1,
    "title": "Approve or decline a job board listing",
    "summary": "Decide whether a service one of your participants needs is offered to other PRTCAS subcontractors.",
    "keywords": [
      "job board",
      "listing",
      "approve listing",
      "consent",
      "decline listing",
      "subcontractor"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "job-board",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=job-board",
    "when": [
      "Ask the participant (or their nominee) whether they agree to the service being offered to a different subcontractor. You can't approve without confirming they did.",
      "Listings come from client and family requests the provider sent to the job board, from a subcontractor that can't deliver a service, from PRTCAS staff, and from coordinators."
    ],
    "steps": [
      {
        "text": "Open Job board approvals.",
        "route": "/entity?s=job-board"
      },
      {
        "text": "Find the listing tagged Awaiting your approval, and read its Request, Client and Source columns."
      },
      {
        "text": "To approve, click Approve & list."
      },
      {
        "text": "Tick The participant (or their nominee) consented to this service being offered to a different subcontractor."
      },
      {
        "text": "If you want, type a note in Note (optional)."
      },
      {
        "text": "Click Approve & list in the dialog."
      },
      {
        "text": "To decline instead, click Decline."
      },
      {
        "text": "Type the reason in Reason."
      },
      {
        "text": "Click Decline listing."
      }
    ],
    "notes": [
      "\"Approved — listed on the job board; {n} eligible subcontractor{s} notified\" — the owners and admins of each subcontractor offered it get a \"New job offer\" notification with the service, the suburb and the date to respond by. They don't see the participant's name until one of them accepts.",
      "\"Declined — reason recorded on the listing\" — the person who raised the listing (when it wasn't you), and the client or family member when it came from their request, get a notification with your reason.",
      "The listing's status changes to \"Approved {date} — live on job board\", with the number of subcontractors offered it. When one accepts, it changes to \"Filled — {firm}\".",
      "A listing can't be withdrawn or offered again. An approved listing that was offered to 0 subcontractors, or whose offers passed their respond-by date, keeps reading \"Approved {date} — live on job board\" for 90 days, but nobody can accept it. Contact Protector & Care support to find a subcontractor another way."
    ],
    "errors": [
      {
        "message": "Only the participant's support coordinator can decide this listing.",
        "meaning": "Your firm is no longer actively engaged to coordinate this participant.",
        "fix": "Refresh the page. If the participant should still be on your caseload, contact Protector & Care support."
      },
      {
        "message": "This listing has already been decided.",
        "meaning": "Someone else decided it while your list was open: a member of your firm, or a coordinator at the provider.",
        "fix": "Refresh the page to see the decision."
      },
      {
        "message": "Couldn't load job board approvals.",
        "meaning": "The list could not be read.",
        "fix": "Refresh the page. If it keeps happening, contact Protector & Care support."
      },
      {
        "message": "No listings waiting for your approval.",
        "meaning": "Nothing has been raised for your participants in the last 90 days.",
        "fix": "Nothing to do."
      }
    ],
    "doc": "docs/platform/support-coordinator/agreements-approvals-and-job-board.md#approve-or-decline-a-job-board-listing",
    "checks": [
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Job board approvals"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Awaiting your approval"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Request"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Client"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Source"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Approve &amp; list"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "The participant (or their nominee) consented to this service being offered to a different subcontractor."
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Note (optional)"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Decline"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Reason"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Decline listing"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "Approved — listed on the job board;"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "eligible subcontractor"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "notified"
      },
      {
        "file": "supabase/migrations/20260926130000_job_board_flow.sql",
        "text": "New job offer"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "Declined — reason recorded on the listing"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "Approved"
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "— live on job board"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Filled —"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "Only the participant’s support coordinator can decide this listing."
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "This listing has already been decided."
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Couldn’t load job board approvals."
      },
      {
        "file": "src/components/entities/sc/ScApprovalsSections.tsx",
        "text": "No listings waiting for your approval."
      }
    ]
  },
  {
    "id": "sc-raise-listing",
    "version": 1,
    "title": "Raise a new job board listing",
    "summary": "Ask for another PRTCAS subcontractor to deliver a service for one of your participants.",
    "keywords": [
      "new listing",
      "job board",
      "find provider",
      "raise listing",
      "another subcontractor"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "job-board",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=job-board",
    "when": [
      "Know the service the participant needs, and if you can, how often, how long each visit is and when it should start.",
      "Keep the participant's name and address out of the details: subcontractors see the suburb only until they accept.",
      "The participant must be on your caseload. When no participant is, + New listing is greyed out."
    ],
    "steps": [
      {
        "text": "Open Job board approvals.",
        "route": "/entity?s=job-board"
      },
      {
        "text": "Click + New listing."
      },
      {
        "text": "In Participant, choose the participant."
      },
      {
        "text": "In Service needed, describe the service in a few words."
      },
      {
        "text": "If you know them, set Frequency, Hours per visit and From."
      },
      {
        "text": "In Details for subcontractors, say what the visit involves, without the participant's name or address."
      },
      {
        "text": "Click Raise listing."
      },
      {
        "text": "Find the new listing, tagged Awaiting your approval, and approve it with Approve & list once the participant has consented."
      }
    ],
    "notes": [
      "\"Listing raised — it reaches the job board once the support coordinator approves it\" — the listing is in the table, tagged Awaiting your approval, with the source Raised by coordinator.",
      "Every member of your firm, you included, gets a \"Job board approval needed\" notification for it.",
      "Nothing is offered to subcontractors until a coordinator approves it with the participant's consent."
    ],
    "errors": [
      {
        "message": "You can't act on this listing.",
        "meaning": "Your firm is no longer actively engaged to coordinate this participant.",
        "fix": "Refresh the page. If the participant should still be on your caseload, contact Protector & Care support."
      }
    ],
    "doc": "docs/platform/support-coordinator/agreements-approvals-and-job-board.md#raise-a-new-job-board-listing",
    "checks": [
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "+ New listing"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Job board approvals"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Participant"
      },
      {
        "file": "src/components/job-board/RaiseListingDialog.tsx",
        "text": "Service needed"
      },
      {
        "file": "src/components/job-board/RaiseListingDialog.tsx",
        "text": "Frequency"
      },
      {
        "file": "src/components/job-board/RaiseListingDialog.tsx",
        "text": "Hours per visit"
      },
      {
        "file": "src/components/job-board/RaiseListingDialog.tsx",
        "text": "From"
      },
      {
        "file": "src/components/job-board/RaiseListingDialog.tsx",
        "text": "Details for subcontractors"
      },
      {
        "file": "src/components/job-board/RaiseListingDialog.tsx",
        "text": "Raise listing"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Awaiting your approval"
      },
      {
        "file": "src/components/job-board/JobBoardApprovalsPanel.tsx",
        "text": "Approve &amp; list"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "Raised by coordinator"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "Listing raised — it reaches the job board once the support coordinator approves it"
      },
      {
        "file": "supabase/migrations/20260926130000_job_board_flow.sql",
        "text": "Job board approval needed"
      },
      {
        "file": "src/hooks/use-job-board.ts",
        "text": "You can’t act on this listing."
      }
    ]
  },
  {
    "id": "sc-case-note-billable",
    "version": 1,
    "title": "Write a case note and bill your time",
    "summary": "Record what you did for a participant and how long it took; billable time becomes a draft Coordination of Supports (07_002) entry.",
    "keywords": [
      "case note",
      "billable",
      "time",
      "bill coordination",
      "billable case note",
      "write case note",
      "notes",
      "hours",
      "non-billable",
      "07_002"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "notes",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=notes",
    "when": [
      "The participant must be engaged with your firm for support coordination. Only those participants appear as buttons at the top of Case notes.",
      "Know how long the work took, in hours. The hours box takes decimals, up to 10 hours, and starts at 0.3.",
      "Check the note before you click Add. You can't edit or delete a case note afterwards, and a billable note's draft entry stays in My billing."
    ],
    "steps": [
      {
        "text": "Open Case notes.",
        "route": "/entity?s=notes"
      },
      {
        "text": "Click the participant's name at the top of the section."
      },
      {
        "text": "Type the note in the Add a case note… box."
      },
      {
        "text": "To link the note to one of the participant's goals, choose the goal in the list that shows No goal."
      },
      {
        "text": "Type the time in hours in the box marked h."
      },
      {
        "text": "Leave the button next to it on Billable for time you bill, or click it so it reads Non-billable."
      },
      {
        "text": "Click Add, or press Enter."
      }
    ],
    "notes": [
      "\"Note saved — {hours} h billable to support coordination\", followed by \"(draft for the provider to approve)\" — for a billable note. The time is rounded to a tenth of an hour, and a draft entry for that time appears in My billing.",
      "\"Note saved\" — for a non-billable note.",
      "The note appears at the top of the list, marked \"Linked: {goal}\" or \"Not linked to a goal\", with the time, your name, the date and a Billable or Non-billable tag.",
      "There's no phone app for support-coordination firms. The coordinator phone app and the Coordination page are for coordinators employed inside a provider's organisation. On a phone, open the workspace in your browser and choose Case notes in the section list. Billable time for an aged-care participant is still recorded as NDIS support coordination (07_002_0106_8_3). Check with the participant's provider before you bill time for an aged-care participant. You can't edit or delete a case note, or withdraw the draft entry a billable note creates. If you marked a note Billable by mistake, tell the participant's provider before they bill it."
    ],
    "errors": [
      {
        "message": "Enter the time in hours, up to 10.",
        "meaning": "The hours box is empty, zero, not a number, or more than 10. Add stays greyed out.",
        "fix": "Type the time in hours, above 0 and no more than 10."
      },
      {
        "message": "You don't have access to this request.",
        "meaning": "The note wasn't saved: your firm is no longer engaged with this participant for support coordination, or your membership or the firm isn't active.",
        "fix": "Refresh the page. If the participant is still listed, contact your firm's owner or Protector & Care support."
      },
      {
        "message": "That goal isn't on this participant's plan.",
        "meaning": "The goal you picked was removed from the participant's plan after the page loaded.",
        "fix": "Refresh the page, then pick the goal again or choose No goal."
      },
      {
        "message": "No case notes for this participant yet.",
        "meaning": "There are no notes yet, or the notes couldn't be read: the list shows the same message for both. When the notes couldn't be read, the pop-up \"Couldn't load some data on this page\" appears as well.",
        "fix": "Refresh the page."
      },
      {
        "message": "Couldn't load some data on this page",
        "meaning": "Something on the page couldn't be read, so a list may look empty when it isn't. The line under the message gives the reason and warns that what you see may be incomplete.",
        "fix": "Refresh the page before you rely on an empty list. If it keeps happening, contact Protector & Care support and quote the message."
      }
    ],
    "doc": "docs/platform/support-coordinator/case-notes-goals-and-reports.md#write-a-case-note-and-bill-your-time",
    "checks": [
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Case notes"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Add"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "My billing"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Add a case note…"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "No goal"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Billable"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Non-billable"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Note saved —"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "h billable to support coordination"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "(draft for the provider to approve)"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Note saved"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Linked:"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Not linked to a goal"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Enter the time in hours, up to 10."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "That goal isn’t on this participant’s plan."
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "No case notes for this participant yet."
      },
      {
        "file": "src/lib/query-errors.ts",
        "text": "Couldn't load some data on this page"
      }
    ]
  },
  {
    "id": "sc-goal-progress",
    "version": 1,
    "title": "Update goal progress",
    "summary": "Record where a participant is up to with a goal on their plan: its status, a progress percentage and an optional note.",
    "keywords": [
      "goals",
      "progress",
      "at risk",
      "achieved",
      "goal progress",
      "update goal",
      "progress note",
      "on track",
      "goal status"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "goals",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=goals",
    "when": [
      "The participant's care plan must have goals. You can't add, rename or remove goals here: they come from the participant's care plan."
    ],
    "steps": [
      {
        "text": "Open Goals.",
        "route": "/entity?s=goals"
      },
      {
        "text": "Click the participant's name at the top of the section."
      },
      {
        "text": "Find the goal under its plan area and click Update."
      },
      {
        "text": "Choose the status: Not started, Progressing, On track, At risk, Achieved or Discontinued."
      },
      {
        "text": "Type a number from 0 to 100 in Progress %."
      },
      {
        "text": "If you want to, type what you saw or heard in What progress did you see or hear about? (optional)."
      },
      {
        "text": "Click Save."
      }
    ],
    "notes": [
      "\"Goal progress saved\" — the goal's tag and progress bar change. The bar of its plan area shows the average of the percentages its goals have.",
      "\"Progress note linked to the goal\" — when you typed a note of at least 3 characters. The note appears under Progress timeline, and in Case notes as a non-billable note with no time.",
      "A plan area's tag reads At risk if any of its goals is at risk, Achieved when all of them are achieved, and On track otherwise.",
      "Save always saves the status shown in the list. For a goal whose status isn't one of the six, the list starts at Progressing, so saving only a percentage or a note changes that goal to Progressing. Choose the right status before you click Save."
    ],
    "errors": [
      {
        "message": "Progress is a percentage from 0 to 100.",
        "meaning": "The progress box holds something other than a number from 0 to 100. Save stays greyed out.",
        "fix": "Type a number from 0 to 100, or clear the box."
      },
      {
        "message": "That goal isn't on this participant's plan.",
        "meaning": "The goal was removed from the plan after the page loaded.",
        "fix": "Refresh the page."
      },
      {
        "message": "You don't have access to this request.",
        "meaning": "Nothing was saved: your firm is no longer engaged with this participant for support coordination, or your membership or the firm isn't active.",
        "fix": "Refresh the page. If it keeps happening, contact your firm's owner or Protector & Care support."
      },
      {
        "message": "No plan goals are recorded for this participant yet.",
        "meaning": "The plan has no goals, or the goals couldn't be read: the section shows the same message for both. When the goals couldn't be read, the pop-up \"Couldn't load some data on this page\" appears as well.",
        "fix": "Refresh the page. If the goals are still missing, ask the participant's provider to add them to the care plan."
      }
    ],
    "doc": "docs/platform/support-coordinator/case-notes-goals-and-reports.md#update-goal-progress",
    "checks": [
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Goals"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Update"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Not started"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Progressing"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "On track"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "At risk"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Achieved"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Discontinued"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Progress %"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "What progress did you see or hear about? (optional)"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Save"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Goal progress saved"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Progress timeline"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Case notes"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Progress note linked to the goal"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Progress is a percentage from 0 to 100."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "That goal isn’t on this participant’s plan."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "No plan goals are recorded for this participant yet."
      }
    ]
  },
  {
    "id": "sc-compile-report",
    "version": 1,
    "title": "Compile an NDIA progress report",
    "summary": "Draft an 8-week progress, mid-term review or reassessment report from a participant's goals, shifts and budgets, then edit and print it.",
    "keywords": [
      "report",
      "8-week",
      "progress report",
      "reassessment",
      "mid-term review",
      "ndia report",
      "report builder",
      "print report",
      "pdf"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "reports",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=reports",
    "when": [
      "Have your recommendations ready: the builder leaves Recommendations blank for you to write.",
      "Finish the report in one sitting. Choosing another participant, report type or section, or leaving the section, clears the draft and your edits."
    ],
    "steps": [
      {
        "text": "Open Report builder.",
        "route": "/entity?s=reports"
      },
      {
        "text": "Click the participant's name at the top of the section."
      },
      {
        "text": "Click the report type: 8-week progress, Mid-term review or Reassessment."
      },
      {
        "text": "Under Sections to include, click the sections to add or remove. All but Risks & incidents are selected at the start."
      },
      {
        "text": "Click Compile report."
      },
      {
        "text": "Read each section of the draft and edit the text in its box, including your own text under Recommendations."
      },
      {
        "text": "Click Print / save as PDF, then print the report or save it as a PDF from your browser's print window."
      }
    ],
    "notes": [
      "\"Report compiled from records — review below\" — the draft appears below the buttons, headed with the report type and the participant's name.",
      "The line under the heading reads \"Compiled {date} · {author} · period {from} – {to} · draft for review before submission\". An 8-week progress report covers the last 8 weeks; a Mid-term review or Reassessment covers the plan start date to today.",
      "Each section is filled from the records: Goals & progress lists each goal with its status and latest note; Supports delivered counts completed shifts, their hours, the workers and any cancelled shifts in the period; Budget utilisation shows how much of the plan has elapsed and each support category's spending; Risks & incidents gives only the number of incidents recorded in the period.",
      "When incidents were recorded, Risks & incidents tells the reader to \"see the incident register for detail and outcomes\", but your workspace has no incident register. Rewrite that sentence before you print. The builder compiles, and shows \"Report compiled from records — review below\", even when some records couldn't be read: a section then reads as if there were nothing to report. The only sign is the pop-up \"Couldn't load some data on this page\" when the records failed to load. If you saw it, or a section looks empty when it shouldn't be, refresh the page and compile again."
    ],
    "errors": [
      {
        "message": "No participants have chosen your service yet.",
        "meaning": "No participant is engaged with your firm for support coordination, so there is no one to report on.",
        "fix": "Ask Protector & Care to record your firm for each participant who has chosen you. Accepting a provider's referral in RFS inbox also links the participant."
      },
      {
        "message": "Loading records…",
        "meaning": "Shown on the greyed-out button: the participant's goals, shifts and budgets are still loading.",
        "fix": "Wait until the button reads Compile report."
      },
      {
        "message": "No completed shifts are recorded in this period.",
        "meaning": "No completed shift falls inside the report period, or the shifts couldn't be read: the builder compiles from whatever it could read. When a read failed, the pop-up \"Couldn't load some data on this page\" appeared as well.",
        "fix": "Check the report type, then refresh the page and click Compile report again."
      }
    ],
    "doc": "docs/platform/support-coordinator/case-notes-goals-and-reports.md#compile-an-ndia-progress-report",
    "checks": [
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Recommendations"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Report builder"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "8-week progress"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Mid-term review"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Reassessment"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Sections to include"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Risks & incidents"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Compile report"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Print / save as PDF"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Report compiled from records — review below"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Compiled"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "· period"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "· draft for review before submission"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Goals & progress"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Supports delivered"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Budget utilisation"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "see the incident register for detail and outcomes"
      },
      {
        "file": "src/lib/query-errors.ts",
        "text": "Couldn't load some data on this page"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "No participants have chosen your service yet."
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "RFS inbox"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Loading records…"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "No completed shifts are recorded in this period."
      }
    ]
  },
  {
    "id": "sc-my-billing",
    "version": 1,
    "title": "See your coordination billing",
    "summary": "See the support-coordination time your firm has billed against participants' coordination budgets, and whether each entry is on an invoice yet.",
    "keywords": [
      "my billing",
      "coordination billing",
      "invoiced",
      "not yet invoiced",
      "billed time",
      "invoice",
      "draft entry",
      "coordination time"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "billing",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=billing",
    "steps": [
      {
        "text": "Open My billing.",
        "route": "/entity?s=billing"
      },
      {
        "text": "Read the four totals: Not yet invoiced, On an invoice, Coordination time billed and Entries."
      },
      {
        "text": "In the table, find the entry by its Date, Participant and Coordinator."
      },
      {
        "text": "Check Status and Invoice to see whether the participant's provider has billed it."
      }
    ],
    "notes": [
      "Not yet invoiced adds up the entries that aren't on an invoice, and On an invoice adds up those that are. Coordination time billed is the time of all entries, invoiced or not, and Entries counts them.",
      "Status shows draft until the participant's provider bills the entry, then billed. Invoice shows Not invoiced, or the invoice number with the invoice's status under it.",
      "Each row shows the Line item, the Time in hours, the hourly Rate and the Amount. A billable case note shows L2 Coordination of Supports with \"Support Coordination — case note ({minutes} min)\"."
    ],
    "errors": [
      {
        "message": "Couldn't load your coordination billing: {message}",
        "meaning": "The entries couldn't be read.",
        "fix": "Refresh the page. If it keeps happening, contact Protector & Care support and quote the message."
      }
    ],
    "doc": "docs/platform/support-coordinator/case-notes-goals-and-reports.md#see-your-coordination-billing",
    "checks": [
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "My billing"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Not yet invoiced"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "On an invoice"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Coordination time billed"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Entries"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Date"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Participant"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Coordinator"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Status"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Invoice"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Not invoiced"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Line item"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Time"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Rate"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Amount"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "L2 Coordination of Supports"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "Support Coordination — case note ("
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "min)"
      },
      {
        "file": "src/components/entities/CoordinationBillingPanel.tsx",
        "text": "Couldn't load your coordination billing:"
      }
    ]
  },
  {
    "id": "sc-upload-report",
    "version": 1,
    "title": "Upload an OT, physio or GP report",
    "summary": "Add an external report you've received, such as an OT, physio, GP or specialist report, to a participant's record.",
    "keywords": [
      "report",
      "upload report",
      "external report",
      "ot",
      "ot report",
      "physio",
      "gp",
      "doctor report",
      "specialist report",
      "allied health"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "participants",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=participants",
    "when": [
      "Have the report as a PDF, Word document, JPG or PNG file smaller than 15 MB.",
      "The participant must be in your Participants list."
    ],
    "steps": [
      {
        "text": "Open Participants.",
        "route": "/entity?s=participants"
      },
      {
        "text": "Click the participant's name in the row of names at the top of the page."
      },
      {
        "text": "Under External reports, choose the kind of report: OT report, Physio report, GP / doctor report, Specialist report or Other report."
      },
      {
        "text": "If you want the report listed under a title rather than its file name, type it in Title (optional)."
      },
      {
        "text": "Click Upload report."
      },
      {
        "text": "Choose the file. It uploads as soon as you choose it."
      }
    ],
    "notes": [
      "\"Report uploaded to the participant's record.\" — the report appears at the top of the list under External reports, with its title (or file name) and kind.",
      "To read a report again, click the open icon (a box with an arrow) beside it. It opens in a new tab.",
      "The report is filed on the participant's record with Protector & Care and marked as received, so it also appears under Documents once the page refreshes.",
      "When ProtectorCare refuses or can't store a report, you see only \"Edge Function returned a non-2xx status code\", never the reason. Check that the participant is still in your list and that the file is under 15 MB, then try again. You can't delete or replace a report once it's uploaded. Ask Protector & Care to remove one filed by mistake."
    ],
    "errors": [
      {
        "message": "File must be under 15 MB",
        "meaning": "The file is larger than 15 MB. Nothing was sent.",
        "fix": "Save a smaller copy of the report, for example a PDF at a lower resolution, and upload that."
      },
      {
        "message": "Edge Function returned a non-2xx status code",
        "meaning": "ProtectorCare refused the report, couldn't store it, or couldn't open it, and the screen doesn't say why. The usual reasons: your firm's link with the participant has ended, or your sign-in has expired.",
        "fix": "Refresh the page and check the participant is still in your list, then try again. If it keeps happening, contact Protector & Care."
      },
      {
        "message": "Failed to send a request to the Edge Function",
        "meaning": "The request didn't reach ProtectorCare, usually because the connection dropped.",
        "fix": "Check your internet connection and try again."
      },
      {
        "message": "Couldn't load {list}",
        "meaning": "The list of reports you've uploaded didn't load. This is a loading error, not an empty list.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/support-coordinator/participants-and-budgets.md#upload-an-ot-physio-or-gp-report",
    "checks": [
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Participants"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "External reports"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "OT report"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "Physio report"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "GP / doctor report"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "Specialist report"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "Other report"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "Title (optional)"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "Upload report"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "Report uploaded to the participant's record."
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Documents"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Edge Function returned a non-2xx status code"
      },
      {
        "file": "src/components/entities/ParticipantReports.tsx",
        "text": "File must be under 15 MB"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Failed to send a request to the Edge Function"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "sc-plan-statement",
    "version": 1,
    "title": "Download a participant's plan statement",
    "summary": "See where a participant's plan money has gone in a period, by budget category, provider and invoice, and save it as a CSV file.",
    "keywords": [
      "plan statement",
      "statement",
      "spending",
      "transactions",
      "invoices",
      "where did the money go",
      "download statement",
      "csv"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "participants",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=participants",
    "when": [
      "The participant must be in your Participants list.",
      "The statement covers 1 July of the current financial year to today unless you change the dates."
    ],
    "steps": [
      {
        "text": "Open Participants.",
        "route": "/entity?s=participants"
      },
      {
        "text": "Click the participant's name in the row of names at the top of the page."
      },
      {
        "text": "Click Plan statement."
      },
      {
        "text": "Set From and To to the first and last day of the period you want."
      },
      {
        "text": "Check the totals and the By budget category, By provider and Transactions tables."
      },
      {
        "text": "Click Download to save the statement as a CSV file."
      }
    ],
    "notes": [
      "A CSV file named after the participant and the period downloads. It lists the participant, the period, each budget category's figures and every transaction, but not the By provider table.",
      "\"In this period {invoiced} was invoiced and {paid} paid.\" — the first figure adds up the invoices issued between your dates. The second adds up those same invoices that have a payment recorded against them, whenever it was paid, even after To; an invoice paid only in part counts in full. Allocated, Spent, Committed and Remaining are the plan's current balances, not figures for the period.",
      "In Transactions, an invoice shows \"Paid {date}\" once a payment is recorded against it, and its status until then. An invoice that isn't charged to a budget category shows Not charged.",
      "The budget category on the statement comes only from a plan manager's payment runs in ProtectorCare. For an NDIA-managed or self-managed participant, every transaction shows Not charged, and the warning that the category totals won't add up appears on every statement. Use the Transactions table for those participants."
    ],
    "errors": [
      {
        "message": "No statement available.",
        "meaning": "The statement couldn't be built, usually because From or To is empty.",
        "fix": "Fill in both dates."
      },
      {
        "message": "Not authorised to view this participant",
        "meaning": "The full message ends with the words participant's statement. Your firm's link with the participant has ended, or your membership of the firm is no longer active.",
        "fix": "Refresh the page. If the participant is still in your list, contact Protector & Care."
      },
      {
        "message": "Participant not found",
        "meaning": "The participant's record has been removed.",
        "fix": "Contact Protector & Care."
      }
    ],
    "doc": "docs/platform/support-coordinator/participants-and-budgets.md#download-a-participants-plan-statement",
    "checks": [
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Participants"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Plan statement"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "From"
      },
      {
        "file": "src/pages/EntityPortal.tsx",
        "text": "To"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "By budget category"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "By provider"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "Transactions"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "Download"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "Allocated"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Spent"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Committed"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "Remaining"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "In this period"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "was invoiced and"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "paid."
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "Not charged"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "Paid"
      },
      {
        "file": "src/components/entities/ParticipantStatementDialog.tsx",
        "text": "No statement available."
      },
      {
        "file": "supabase/migrations/20261028150000_resync_function_text_to_repo.sql",
        "text": "Not authorised to view this participant"
      },
      {
        "file": "supabase/functions/participant-reports/index.ts",
        "text": "Participant not found"
      }
    ]
  },
  {
    "id": "sc-budgets-burn",
    "version": 1,
    "title": "Check plan budgets and burn rate",
    "summary": "See how much of each support category in a participant's plan is used, and whether any category will run out before the plan ends.",
    "keywords": [
      "budget",
      "budgets",
      "burn rate",
      "plan elapsed",
      "over-utilised",
      "under-utilised",
      "utilisation",
      "funding",
      "alerts",
      "run out",
      "plan and budgets"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "budgets",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=budgets",
    "when": [
      "The participant must be in your Participants list.",
      "The participant's plan budgets must be loaded on their record. Protector & Care loads them; you can't add them here.",
      "The elapsed marker and the burn-rate alert need both the plan's start and end dates. A category that is fully used is flagged \"Fully used.\" either way."
    ],
    "steps": [
      {
        "text": "Open Plan & budgets.",
        "route": "/entity?s=budgets"
      },
      {
        "text": "Click the participant's name in the row of names at the top of the page."
      },
      {
        "text": "Read the totals: Plan total, Spent to date, Committed and Alerts."
      },
      {
        "text": "Read each support category's bar. The filled part is what is used, and the thin marker shows how much of the plan has elapsed."
      },
      {
        "text": "Read any alert under a category."
      },
      {
        "text": "Scroll down to Whole caseload to compare all your participants."
      }
    ],
    "notes": [
      "\"Burn rate {rate}× plan pace — funds exhaust ~{weeks} before plan end. Suggest plan review or frequency change.\" — at its average rate so far, the category will run out more than two weeks before the plan ends.",
      "\"Fully used with {n} weeks of the plan left — supports in this category stop unless the plan is reviewed.\" — the category's money is all spent or committed while weeks of the plan remain. \"Fully used.\" appears instead when the plan has ended or its dates aren't recorded.",
      "The page heading adds \"Plan elapsed: {percent}%.\" when the plan's dates are recorded. Spent to date also shows the share used and the share of the plan elapsed; the share used counts committed money (agreements and bookings) as used."
    ],
    "errors": [
      {
        "message": "No funding categories are loaded for this participant yet.",
        "meaning": "No active funding categories are on the participant's record.",
        "fix": "Ask Protector & Care to load the participant's plan budgets."
      },
      {
        "message": "Plan dates not recorded",
        "meaning": "Shown under Plan total: the plan has no start date, so there is no elapsed marker and no burn-rate alert.",
        "fix": "Ask Protector & Care to record the plan's start and end dates."
      },
      {
        "message": "No participants have chosen your service yet. Participants select their coordinator themselves — you’ll see them here once engaged.",
        "meaning": "No participant has an active link with your firm yet.",
        "fix": "Once a participant has chosen your firm, ask Protector & Care to record your firm as their support coordinator."
      }
    ],
    "doc": "docs/platform/support-coordinator/participants-and-budgets.md#check-plan-budgets-and-burn-rate",
    "checks": [
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Participants"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Plan & budgets"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Plan total"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Spent to date"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Committed"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Alerts"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Whole caseload"
      },
      {
        "file": "src/lib/sc-burn-rate.ts",
        "text": "Burn rate"
      },
      {
        "file": "src/lib/sc-burn-rate.ts",
        "text": "× plan pace — funds exhaust ~"
      },
      {
        "file": "src/lib/sc-burn-rate.ts",
        "text": "before plan end. Suggest plan review or frequency change."
      },
      {
        "file": "src/lib/sc-burn-rate.ts",
        "text": "Fully used with"
      },
      {
        "file": "src/lib/sc-burn-rate.ts",
        "text": "weeks of the plan left — supports in this category stop unless the plan is reviewed."
      },
      {
        "file": "src/lib/sc-burn-rate.ts",
        "text": "Fully used."
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Plan elapsed:"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "No funding categories are loaded for this participant yet."
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Plan dates not recorded"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "No participants have chosen your service yet. Participants select their coordinator themselves — you’ll see them here once engaged."
      }
    ]
  },
  {
    "id": "sc-recommend-providers",
    "version": 1,
    "title": "Recommend providers to a participant",
    "summary": "Offer a participant a choice of at least 3 providers for a service, with your reasoning, so they can choose freely.",
    "keywords": [
      "recommend",
      "recommend providers",
      "providers",
      "options",
      "three options",
      "3 options",
      "choice of providers",
      "reasoning",
      "check reasoning",
      "affiliated",
      "disclosure",
      "conflict of interest",
      "provider choice"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "providers",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=providers",
    "when": [
      "The participant has chosen your firm for support coordination. Only those participants are in the row of names on Provider directory.",
      "You have at least 3 different providers to offer. If one carries the Affiliated badge, tell the participant about the affiliation before you save.",
      "Your reasoning needs at least 40 characters and should be about this participant. If the participant has a portal login, they can read it there."
    ],
    "steps": [
      {
        "text": "Open Provider directory.",
        "route": "/entity?s=providers"
      },
      {
        "text": "Click the participant's name in the row of names at the top."
      },
      {
        "text": "Click Recommend options. The button ends with the participant's name."
      },
      {
        "text": "Type the service in Service type."
      },
      {
        "text": "Type the support category in Category."
      },
      {
        "text": "Under Provider options, tick at least 3 providers. Type in Filter providers… to find one by name."
      },
      {
        "text": "In Reasoning, write why these options suit this participant, in at least 40 characters."
      },
      {
        "text": "Optional: click Check reasoning with AI, read the verdict, and improve your reasoning if it is flagged."
      },
      {
        "text": "Optional: in Excluded options note (optional), say why an obvious provider was left out."
      },
      {
        "text": "If any option you ticked shows Affiliated, tick the box that starts \"An affiliated provider is among the options\"."
      },
      {
        "text": "Click Save recommendation."
      }
    ],
    "notes": [
      "\"Recommendation saved\" — the window closes and the recommendation is kept with its options, your reasoning and whether you confirmed a disclosure.",
      "After you save, your reasoning is scored by AI. The result shows in the Reasoning column of Recommendations sent, or \"not checked\" if the scoring didn't run.",
      "If the participant has a portal login, they see the options and your full reasoning in their web portal under \"Choose your provider\", and can choose there. Saving doesn't send them a message, so tell them yourself.",
      "After you save, each option shows as \"Provider\" instead of the provider's name, both under Recommendations sent and in the participant's portal. Until this is fixed, name each provider in your Reasoning, in the order they appear in the list: the participant sees your reasoning in full.",
      "A new recommendation doesn't appear under Recommendations sent straight away. Reload the page to see it before you make another one."
    ],
    "errors": [
      {
        "message": "Couldn't load {list}",
        "meaning": "The list of providers in the window couldn't be loaded.",
        "fix": "Click Try again. If it keeps happening, close the window and reload the page."
      },
      {
        "message": "not authorised for this participant",
        "meaning": "Your firm's support-coordination engagement with this participant has ended, or your membership of the firm isn't active.",
        "fix": "Reload the page. If the participant should still be yours, contact ProtectorCare support."
      },
      {
        "message": "affiliation_disclosure_required_before_save",
        "meaning": "A provider you ticked was recorded as related to Protector & Care after the window opened, so the server needs the disclosure.",
        "fix": "Close the window, open it again, tick the providers again and tick the disclosure box."
      }
    ],
    "doc": "docs/platform/support-coordinator/providers-recommendations-and-referrals.md#recommend-providers-to-a-participant",
    "checks": [
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Provider directory"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Affiliated"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Recommend options"
      },
      {
        "file": "src/components/entities/ScRecommendationDialog.tsx",
        "text": "Service type"
      },
      {
        "file": "src/components/entities/ScRecommendationDialog.tsx",
        "text": "Category"
      },
      {
        "file": "src/components/entities/ScRecommendationDialog.tsx",
        "text": "Provider options"
      },
      {
        "file": "src/components/entities/ScRecommendationDialog.tsx",
        "text": "Filter providers…"
      },
      {
        "file": "src/components/entities/ScRecommendationHistory.tsx",
        "text": "Reasoning"
      },
      {
        "file": "src/components/entities/ScRecommendationDialog.tsx",
        "text": "Check reasoning with AI"
      },
      {
        "file": "src/components/entities/ScRecommendationDialog.tsx",
        "text": "Excluded options note (optional)"
      },
      {
        "file": "src/components/entities/ScRecommendationDialog.tsx",
        "text": "Save recommendation"
      },
      {
        "file": "src/components/entities/ScRecommendationDialog.tsx",
        "text": "Recommendation saved"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Recommendations sent"
      },
      {
        "file": "src/components/entities/ScRecommendationHistory.tsx",
        "text": "not checked"
      },
      {
        "file": "src/components/ProviderChoicePanel.tsx",
        "text": "Choose your provider"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Provider"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Couldn’t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "not authorised for this participant"
      },
      {
        "file": "supabase/migrations/20260805091000_sc_affiliation_server_authoritative.sql",
        "text": "affiliation_disclosure_required_before_save"
      }
    ]
  },
  {
    "id": "sc-send-referral",
    "version": 1,
    "title": "Send a referral to a provider",
    "summary": "Send a provider a short summary of what a participant needs, once the participant has agreed to share their information with providers.",
    "keywords": [
      "referral",
      "send referral",
      "refer provider",
      "refer",
      "provider referral",
      "consent to share",
      "referral sent",
      "provider directory",
      "participant summary"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "providers",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=providers",
    "when": [
      "The participant's consent to share their information with providers is on record. A consent limited to someone else, such as family or a plan manager, doesn't count, and neither does the referrer's word. Check the Consents row on Participants.",
      "Your firm hasn't referred this participant to this provider before. Once it has, the card shows Referral sent ✓.",
      "Know what the provider needs to know. The summary needs at least 5 characters and holds up to 2,000."
    ],
    "steps": [
      {
        "text": "Open Provider directory.",
        "route": "/entity?s=providers"
      },
      {
        "text": "Click the participant's name in the row of names at the top."
      },
      {
        "text": "Type part of the provider's name, address or email in Search providers."
      },
      {
        "text": "On the provider's card, click Send referral. The card's tag shows On the platform, Independent or Affiliated — disclose."
      },
      {
        "text": "In Participant summary (what the provider needs to know), write what the provider needs to know."
      },
      {
        "text": "Click Send referral."
      }
    ],
    "notes": [
      "\"Referral sent with consented participant summary\" — the owners and admins of the provider's firm on ProtectorCare, and the provider's own linked logins, get a notification titled \"New referral from a support coordinator\". It names your firm and the participant and includes your summary.",
      "\"Referral recorded — this provider isn’t on the platform yet, so contact them directly with the details shown\" — nobody was notified. Use the email address and phone number on the provider's card.",
      "The button on the provider's card changes to Referral sent ✓ for this participant.",
      "Once your firm has referred a participant to a provider, that card's button stays on Referral sent ✓ for the participant, even after the 24 hours the server waits before it accepts another referral. You can't send a follow-up referral to the same provider from here: contact the provider directly. \"Referral recorded — this provider isn’t on the platform yet, so contact them directly with the details shown\" appears whenever nobody was notified. That includes a provider that is on ProtectorCare but has no active owner or admin to notify. Either way, contact the provider directly."
    ],
    "errors": [
      {
        "message": "No consent to share is on record for this participant — request it first.",
        "meaning": "There is no current consent to share the participant's information with providers. A consent limited to someone else, such as family or a plan manager, doesn't count, and neither does the referrer's word.",
        "fix": "Ask the participant's provider to record the consent. You can ask for it from Agreements & consents."
      },
      {
        "message": "You referred this participant to that provider in the last 24 hours.",
        "meaning": "Someone in your firm sent this referral less than 24 hours ago, after your page loaded.",
        "fix": "Reload the page. The card now shows Referral sent ✓."
      },
      {
        "message": "That provider is no longer in the directory.",
        "meaning": "The provider's record has been removed since the page loaded.",
        "fix": "Reload the page and choose another provider."
      },
      {
        "message": "You don’t have access to this request.",
        "meaning": "Despite the wording, this means your firm no longer coordinates this participant, or your membership or your firm isn't active.",
        "fix": "Reload the page. If the participant should still be yours, contact ProtectorCare support."
      },
      {
        "message": "Couldn’t load the provider directory.",
        "meaning": "The directory couldn't be loaded.",
        "fix": "Reload the page. If it keeps happening, contact ProtectorCare support."
      },
      {
        "message": "No providers match.",
        "meaning": "No provider's name, address or email contains what you typed. With nothing typed, your firm isn't active, so the directory is empty.",
        "fix": "Clear or change your search. If the list is empty with no search, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/support-coordinator/providers-recommendations-and-referrals.md#send-a-referral-to-a-provider",
    "checks": [
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Consents"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Participants"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Referral sent ✓"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Provider directory"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Search providers"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Send referral"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "On the platform"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Independent"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Affiliated — disclose"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Participant summary (what the provider needs to know)"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Referral sent with consented participant summary"
      },
      {
        "file": "supabase/migrations/20260928100000_sc_design.sql",
        "text": "New referral from a support coordinator"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Referral recorded — this provider isn’t on the platform yet, so contact them directly with the details shown"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "No consent to share is on record for this participant — request it first."
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Agreements & consents"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You referred this participant to that provider in the last 24 hours."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "That provider is no longer in the directory."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Couldn’t load the provider directory."
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "No providers match."
      }
    ]
  },
  {
    "id": "sc-accept-request",
    "version": 1,
    "title": "Accept or decline a request for service",
    "summary": "Take on a person referred to your firm, or turn the request down with a reason.",
    "keywords": [
      "request for service",
      "rfs",
      "referral",
      "accept",
      "decline",
      "rfs inbox",
      "accept referral",
      "decline referral",
      "provider referral"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "rfs",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=rfs",
    "when": [
      "Your firm must be approved. Until it is, the portal shows only your firm's onboarding form.",
      "Only a request tagged New can be accepted or declined."
    ],
    "steps": [
      {
        "text": "Open RFS inbox.",
        "route": "/entity?s=rfs"
      },
      {
        "text": "Read the card tagged New. Its first line says where the request came from and when it arrived; the lines under the name show the plan dates, amounts, region and what was asked for."
      },
      {
        "text": "To take the person on, click Accept — start onboarding."
      },
      {
        "text": "To turn the request down instead, click Decline."
      },
      {
        "text": "Type your reason in the box under Reason. The label says whether the reason goes to the referring provider or is only recorded with the request."
      },
      {
        "text": "Click Decline in the dialog."
      }
    ],
    "notes": [
      "\"Accepted — added to the onboarding board\" — the card stays in the inbox tagged Accepted, and the person appears on the Onboarding board in the Referral column.",
      "\"Declined — the referring provider is notified with your reason\" — shown for a provider referral. The request moves to the Declined list with your reason.",
      "\"Declined — the reason is recorded with the request\" — shown for a request you logged or imported. Nobody is told, so let the NDIA, My Aged Care or the family know through their own channel.",
      "Accept — start onboarding on a request you logged or imported puts the person on the Onboarding board only. It doesn't create a participant record or link them to your firm, and nothing links the card to a participant later, so the card can reach Active while the person never appears under Participants. Ask Protector & Care to record your firm as their support coordinator."
    ],
    "errors": [
      {
        "message": "Someone in your team has already decided this request.",
        "meaning": "Another member of your firm accepted or declined it first.",
        "fix": "Reload the page to see what they decided."
      },
      {
        "message": "You don’t have access to this request.",
        "meaning": "Your membership of the firm, or the firm itself, is no longer active.",
        "fix": "Ask your firm's owner to check your membership, or contact Protector & Care."
      },
      {
        "message": "Couldn’t load requests: {reason}",
        "meaning": "The inbox couldn't be loaded.",
        "fix": "Reload the page. If it keeps happening, contact Protector & Care."
      }
    ],
    "doc": "docs/platform/support-coordinator/requests-and-onboarding.md#accept-or-decline-a-request-for-service",
    "checks": [
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "New"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "RFS inbox"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Accept — start onboarding"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Decline"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Reason"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Accepted"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Onboarding board"
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Referral"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Accepted — added to the onboarding board"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Declined"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Declined — the referring provider is notified with your reason"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Declined — the reason is recorded with the request"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Active"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Participants"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Someone in your team has already decided this request."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Couldn’t load requests:"
      }
    ]
  },
  {
    "id": "sc-log-rfs",
    "version": 1,
    "title": "Log a PACE RFS or My Aged Care referral",
    "summary": "Record a PACE request for service or a My Aged Care referral you were sent outside ProtectorCare, so it sits in your RFS inbox.",
    "keywords": [
      "log request",
      "pace",
      "my aged care",
      "referral",
      "mac referral",
      "log rfs",
      "ndia rfs",
      "self referral",
      "family referral",
      "add to inbox"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "rfs",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=rfs",
    "lead": "Logging records the request in ProtectorCare only. Nothing is sent to the NDIA or My Aged Care.",
    "when": [
      "Your firm must be approved and active.",
      "Have the request in front of you: the person's name is required, and everything else is optional."
    ],
    "steps": [
      {
        "text": "Open RFS inbox.",
        "route": "/entity?s=rfs"
      },
      {
        "text": "Click + Log a request."
      },
      {
        "text": "In Received from, choose NDIA RFS (PACE), My Aged Care referral or Self / family referral."
      },
      {
        "text": "Type the Person’s name."
      },
      {
        "text": "Type the NDIS number (for a My Aged Care referral, the Aged care ID) and the Reference (RFS or referral code), if you have them."
      },
      {
        "text": "Enter Plan start and Plan end."
      },
      {
        "text": "Type the amounts in Core $ and Capacity Building $, and choose the Funding type if the request states it."
      },
      {
        "text": "Type the Region, and choose Yes or No in Consent to share if the request says."
      },
      {
        "text": "Describe the request in What was requested."
      },
      {
        "text": "Click Add to inbox."
      }
    ],
    "notes": [
      "\"Request logged in your inbox\" — the dialog closes and the request appears in the RFS inbox tagged New.",
      "Accept or decline it like any other request. A decision on a request you logged is recorded only in ProtectorCare.",
      "The RFS inbox description reads \"Requests for service from the NDIA (PACE payloads) and My Aged Care referrals.\", and the text at the top of the inbox says logging puts a request \"on the onboarding board\". Neither happens by itself: ProtectorCare has no connection to PACE or My Aged Care, so you log each one, and a logged request reaches the Onboarding board only when you accept it."
    ],
    "errors": [
      {
        "message": "The plan end is before its start.",
        "meaning": "Plan end is earlier than Plan start. Add to inbox stays greyed out.",
        "fix": "Check both dates against the request."
      },
      {
        "message": "Amounts must be numbers.",
        "meaning": "Core $ or Capacity Building $ holds something other than a plain number, such as a $ sign or a comma. Add to inbox stays greyed out.",
        "fix": "Type digits only, for example with a decimal point for cents."
      },
      {
        "message": "You don’t have access to this request.",
        "meaning": "The server refused it: your membership of the firm, or the firm itself, is no longer active.",
        "fix": "Ask your firm's owner to check your membership, or contact Protector & Care."
      }
    ],
    "doc": "docs/platform/support-coordinator/requests-and-onboarding.md#log-a-pace-rfs-or-my-aged-care-referral",
    "checks": [
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "RFS inbox"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "+ Log a request"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Received from"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "NDIA RFS (PACE)"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "My Aged Care referral"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Self / family referral"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Person’s name"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "NDIS number"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Aged care ID"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Reference (RFS or referral code)"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Plan start"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Plan end"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Core $"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Capacity Building $"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Funding"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Region"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Yes"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "No"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Consent to share"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "What was requested"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Add to inbox"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "New"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Request logged in your inbox"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Onboarding board"
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Requests for service from the NDIA (PACE payloads) and My Aged Care referrals."
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "on the onboarding board"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "The plan end is before its start."
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Amounts must be numbers."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      }
    ]
  },
  {
    "id": "sc-onboard-client",
    "version": 1,
    "title": "Onboard a client yourself",
    "summary": "Put a person who came to your firm directly onto your Onboarding board, without a request for service.",
    "keywords": [
      "onboard client",
      "new participant",
      "new client",
      "onboard participant",
      "ndis plan",
      "read plan",
      "referral document"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "participants",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=participants",
    "lead": "This puts the person on your Onboarding board only. They appear under Participants once Protector & Care records your firm as their support coordinator.",
    "when": [
      "Your firm must be approved and active.",
      "To have the details read for you, have the plan or referral as a PDF or Word (.docx) file with real text in it, not a scan."
    ],
    "steps": [
      {
        "text": "Open Participants.",
        "route": "/entity?s=participants"
      },
      {
        "text": "Click + Onboard client at the top of the page."
      },
      {
        "text": "To have the details read for you, choose the file in NDIS plan or referral (PDF or DOCX) and wait until the reading message goes away."
      },
      {
        "text": "Check every field the plan filled in, then complete Participant name and NDIS number / Aged care ID."
      },
      {
        "text": "Under Funding, choose Plan-managed, NDIA-managed, Self-managed or Aged care."
      },
      {
        "text": "Enter Plan start and Plan end."
      },
      {
        "text": "Add or correct anything else in Supports & notes."
      },
      {
        "text": "Click Onboard participant."
      }
    ],
    "notes": [
      "\"Onboarding started — the client is on your Onboarding board\" — the dialog closes and the person's card sits in the Referral column, marked Onboarded by you. It doesn't appear in the RFS inbox.",
      "The person isn't added under Participants: onboarding here creates no participant record and doesn't link them to your firm. They appear there once Protector & Care records your firm as their support coordinator.",
      "After a plan is read: \"Extracted from {file} — review every field below. Nothing is saved until you confirm.\" It also shows how confident the reading was and any fields it was unsure about.",
      "Onboarding a client here doesn't create a participant record or link them to your firm, although the message reads \"Onboarding started — the client is on your Onboarding board\". Nothing links the card to a participant later. Until Protector & Care records your firm as their support coordinator, the person isn't under Participants, Plan & budgets, Goals or Case notes."
    ],
    "errors": [
      {
        "message": "{file} is attached, but only PDF and DOCX plans can be read automatically — enter the details below by hand.",
        "meaning": "The file isn't a PDF or a Word (.docx) file, for example a photo.",
        "fix": "Type the details yourself."
      },
      {
        "message": "Could not read any text from the plan. Try a text-based PDF/DOCX, or enter the details by hand.",
        "meaning": "The file has no text in it, for example a scanned plan.",
        "fix": "Type the details yourself."
      },
      {
        "message": "Rate limit exceeded. Please try again later.",
        "meaning": "Too many plans were read in a short time, or your organisation's AI allowance is used up.",
        "fix": "Wait a minute and choose the file again, or type the details yourself."
      },
      {
        "message": "AI extraction returned no data. Enter the details by hand, or try again shortly.",
        "meaning": "The reading service didn't answer.",
        "fix": "Try again shortly, or type the details yourself."
      },
      {
        "message": "AI extraction returned an invalid format. Enter the details by hand.",
        "meaning": "The answer couldn't be used.",
        "fix": "Type the details yourself, or choose the file again."
      },
      {
        "message": "The plan end is before its start.",
        "meaning": "Plan end is earlier than Plan start. Onboard participant stays greyed out.",
        "fix": "Check both dates against the plan."
      },
      {
        "message": "You don’t have access to this request.",
        "meaning": "The server refused it: your membership of the firm, or the firm itself, is no longer active.",
        "fix": "Ask your firm's owner to check your membership, or contact Protector & Care."
      }
    ],
    "doc": "docs/platform/support-coordinator/requests-and-onboarding.md#onboard-a-client-yourself",
    "checks": [
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Participants"
      },
      {
        "file": "src/pages/EntityPortal.tsx",
        "text": "+ Onboard client"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "NDIS plan or referral (PDF or DOCX)"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Participant name"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "NDIS number / Aged care ID"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Funding"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Plan-managed"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "NDIA-managed"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Self-managed"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Aged care"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Plan start"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Plan end"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Supports & notes"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Onboard participant"
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Referral"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Onboarded by you"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Onboarding started — the client is on your Onboarding board"
      },
      {
        "file": "src/components/plan-extraction/PlanExtractPanel.tsx",
        "text": "Extracted from"
      },
      {
        "file": "src/components/plan-extraction/PlanExtractPanel.tsx",
        "text": "— review every field below. Nothing is saved until you confirm."
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Plan & budgets"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Goals"
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Case notes"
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
        "file": "supabase/functions/ai-assistant/index.ts",
        "text": "Rate limit exceeded. Please try again later."
      },
      {
        "file": "src/lib/plan-extraction.ts",
        "text": "AI extraction returned no data. Enter the details by hand, or try again shortly."
      },
      {
        "file": "src/lib/plan-extraction.ts",
        "text": "AI extraction returned an invalid format. Enter the details by hand."
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "The plan end is before its start."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      }
    ]
  },
  {
    "id": "sc-import-export-caseload",
    "version": 1,
    "title": "Import referrals or export your caseload",
    "summary": "Bring requests from another system into your RFS inbox from a CSV file, or download your caseload as a CSV file.",
    "keywords": [
      "import",
      "export",
      "csv",
      "caseload",
      "import records",
      "export caseload",
      "spreadsheet",
      "another system"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "participants",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=participants",
    "when": [
      "To import, save the list as a CSV file whose first row holds the column names, with a Name column.",
      "Optional columns are Source, NDIS number, Plan start, Plan end, Region and Details. Write dates as YYYY-MM-DD."
    ],
    "steps": [
      {
        "text": "Open Participants.",
        "route": "/entity?s=participants"
      },
      {
        "text": "To import, click Import records at the top of the page."
      },
      {
        "text": "Choose your CSV file. The import starts straight away."
      },
      {
        "text": "To export instead, click Export caseload. Your browser downloads a file named with today's date."
      }
    ],
    "notes": [
      "\"Import complete — {count} request{s} added to your RFS inbox\" — each row is a new request tagged New in the RFS inbox. Its details end with \"(imported)\", or read \"Imported from another system\" when the row had none.",
      "\"Caseload export ready — {rows} row{s} (CSV)\" — the file has the columns Participant, Service, Engaged since, Plan start, Plan end, Funding, Plan total, Spent and Committed.",
      "People who are only on your RFS inbox or Onboarding board aren't in the export: it lists participants linked to your firm.",
      "If the server refuses a row partway through an import, for example a date that has the right pattern but doesn't exist, the import stops at that row and the message is the server's own wording. Check the RFS inbox to see which rows arrived before you import the rest again."
    ],
    "errors": [
      {
        "message": "Add a “Name” column.",
        "meaning": "The first row of the file has no column the import recognises as the name.",
        "fix": "Name the column Name and import again."
      },
      {
        "message": "The file is empty.",
        "meaning": "The file has no rows at all.",
        "fix": "Check you chose the right file."
      },
      {
        "message": "Row {n}: no name.",
        "meaning": "That row's name is empty or shorter than 2 characters. The row is skipped; the others are imported.",
        "fix": "Add the name and import that row again."
      },
      {
        "message": "Row {n}: dates must be YYYY-MM-DD.",
        "meaning": "A plan date on that row is written another way. The row is skipped.",
        "fix": "Rewrite the date, for example as year-month-day with leading zeros."
      },
      {
        "message": "Row {n}: plan end is before its start.",
        "meaning": "The plan end on that row is earlier than the plan start. The row is skipped.",
        "fix": "Correct the dates and import that row again."
      },
      {
        "message": "You don’t have access to this request.",
        "meaning": "The server refused a row because your membership of the firm, or the firm itself, is no longer active. Rows before it are already in your inbox.",
        "fix": "Ask your firm's owner to check your membership, or contact Protector & Care."
      },
      {
        "message": "Couldn’t export the caseload.",
        "meaning": "The export failed. When the server gives a reason, you see that reason instead.",
        "fix": "Try Export caseload again. If it keeps failing, contact Protector & Care."
      }
    ],
    "doc": "docs/platform/support-coordinator/requests-and-onboarding.md#import-referrals-or-export-your-caseload",
    "checks": [
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Participants"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Import records"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Export caseload"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "New"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "RFS inbox"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "Import complete —"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "request"
      },
      {
        "file": "src/hooks/use-sc-workspace.ts",
        "text": "added to your RFS inbox"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "(imported)"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Imported from another system"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Caseload export ready —"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "row"
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "(CSV)"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Add a “Name” column."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "The file is empty."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Row"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": ": no name."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": ": dates must be YYYY-MM-DD."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": ": plan end is before its start."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      },
      {
        "file": "src/components/entities/sc/ScSections.tsx",
        "text": "Couldn’t export the caseload."
      }
    ]
  },
  {
    "id": "sc-onboarding-board",
    "version": 1,
    "title": "Move a client along the onboarding board",
    "summary": "Track each person you have taken on through referral, consent, agreement, service booking and active by moving their card across the Onboarding board.",
    "keywords": [
      "onboarding board",
      "stage",
      "consent",
      "agreement",
      "service booking",
      "move card",
      "drag",
      "onboarding stage"
    ],
    "roles": [],
    "personas": [
      "support_coordinator"
    ],
    "entitySection": "onboarding",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=onboarding",
    "when": [
      "The person must be on the board: accept their request in the RFS inbox, or onboard them from Participants."
    ],
    "steps": [
      {
        "text": "Open Onboarding board.",
        "route": "/entity?s=onboarding"
      },
      {
        "text": "Drag the person's card to another column: Referral, Consent, Agreement, Service booking or Active."
      },
      {
        "text": "To use the keyboard instead, click the card (or Tab to it) and press the right arrow key to move it one column on, or the left arrow key to move it one column back."
      }
    ],
    "notes": [
      "\"Moved to {stage}\" — the card is saved in its new column.",
      "A card for a provider-referred participant shows what their record is still missing before the next column: \"No consent is recorded for this participant yet.\", \"No signed service agreement is on file yet.\" or \"No supports are booked yet.\" You can still move it.",
      "Card tags: New (at Referral, within 3 days), Awaiting consent, Docs complete (consent and a signed agreement are on record) and Complete (in Active).",
      "When the board can't be read, it shows \"Nothing is onboarding. Accept a request in the RFS inbox, or onboard a client from Participants.\", just as when no one is on it. The only sign of the failure is the pop-up \"Couldn't load some data on this page\". Refresh the page before you accept or onboard anyone again, or you may create a second card for the same person."
    ],
    "errors": [
      {
        "message": "You don’t have access to this request.",
        "meaning": "The server refused the move: your membership of the firm, or the firm itself, is no longer active. The card goes back to its column.",
        "fix": "Ask your firm's owner to check your membership, or contact Protector & Care."
      },
      {
        "message": "Nothing is onboarding. Accept a request in the RFS inbox, or onboard a client from Participants.",
        "meaning": "No one is on the board yet, or the board couldn't be read. When it couldn't be read, the pop-up \"Couldn't load some data on this page\" appears as well.",
        "fix": "Refresh the page and check the RFS inbox before you accept or onboard anyone again. If the board is still empty, accept a request in the RFS inbox, or use + Onboard client on Participants."
      },
      {
        "message": "Couldn't load some data on this page",
        "meaning": "The board couldn't be read, so it may look empty when it isn't. The line under the message gives the reason and warns that what you see may be incomplete.",
        "fix": "Refresh the page before you accept or onboard anyone again. If it keeps happening, contact Protector & Care support and quote the message."
      }
    ],
    "doc": "docs/platform/support-coordinator/requests-and-onboarding.md#move-a-client-along-the-onboarding-board",
    "checks": [
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Onboarding board"
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Referral"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Consent"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Agreement"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Service booking"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Active"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Moved to"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "No consent is recorded for this participant yet."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "No signed service agreement is on file yet."
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "No supports are booked yet."
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "New"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Awaiting consent"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Docs complete"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "Complete"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Nothing is onboarding. Accept a request in the RFS inbox, or onboard a client from Participants."
      },
      {
        "file": "src/lib/query-errors.ts",
        "text": "Couldn't load some data on this page"
      },
      {
        "file": "src/lib/sc-workspace.ts",
        "text": "You don’t have access to this request."
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "RFS inbox"
      },
      {
        "file": "src/pages/EntityPortal.tsx",
        "text": "+ Onboard client"
      },
      {
        "file": "src/components/entities/sc/ScWorkspaceSections.tsx",
        "text": "Participants"
      }
    ]
  }
];
