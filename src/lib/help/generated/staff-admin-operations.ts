// GENERATED FILE — do not edit. Built from docs/platform/staff-admin/operations/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- staff-admin/operations
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "create-care-plan",
    "version": 1,
    "title": "Create or edit a care plan",
    "summary": "Add a participant's NDIS, aged-care or private care plan, or change one: programme, plan management, dates, budget and status.",
    "keywords": [
      "care plan",
      "ndis plan",
      "new care plan",
      "edit care plan",
      "goals",
      "supports",
      "plan management",
      "budget",
      "plan dates"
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
    "route": "/client-management?tab=care_plans",
    "when": [
      "The client already has a record. If the client list is empty, add the client in Clients first.",
      "Have the participant's plan in front of you: its dates, budget and, for an NDIS plan, how it is managed."
    ],
    "steps": [
      {
        "text": "Open Client Management, expand Clinical in the page menu and click Care Plans.",
        "route": "/client-management?tab=care_plans"
      },
      {
        "text": "Click New Care Plan. To change a plan instead, click Edit plan (the pencil) on its row."
      },
      {
        "text": "In Select client, choose the client."
      },
      {
        "text": "In the programme box under it, choose NDIS, Aged Care or Private."
      },
      {
        "text": "For an NDIS plan, choose how the plan is managed in Plan management: NDIA-managed (agency), Plan-managed or Self-managed, as stated on the participant's NDIS plan."
      },
      {
        "text": "For an NDIS plan, type the participant's number in NDIS Number."
      },
      {
        "text": "Enter the Start Date and the End Date."
      },
      {
        "text": "Type the names in Plan Manager and Support Coordinator if the plan has them. For an aged-care plan these boxes read Care Manager and Care Partner."
      },
      {
        "text": "Type the Total Budget ($), or leave it blank if the plan doesn't state a budget."
      },
      {
        "text": "Choose the plan's status: Active for a plan in force, or Expired, Under Review or Cancelled."
      },
      {
        "text": "Add anything else in Notes."
      },
      {
        "text": "Click Create (or Update when you are editing)."
      },
      {
        "text": "To add the plan's goals and funded supports, click Goals & supports on its row."
      }
    ],
    "notes": [
      "A confirmation appears, the dialog closes and the plan is listed with its client, Type, masked NDIS number, Period, Budget and Status.",
      "A plan you create here is live at once: it doesn't wait for approval. If it is Active and its shifts can't be invoiced yet, a red badge appears under its status (see Fix \"Can't invoice\" on a care plan).",
      "A new plan with a budget above $0 also gets the plan's funding buckets, split from that budget. Changing the budget later doesn't change the buckets.",
      "A plan saved with New Care Plan never gets a service agreement: no screen drafts one for a plan that is already live. If the client needs an agreement, add their plan with Manual Entry in the upload dialog instead."
    ],
    "errors": [
      {
        "message": "{field} is required",
        "meaning": "Select client, Start Date or End Date is empty.",
        "fix": "Fill in the box shown in red, then click Create or Update again."
      },
      {
        "message": "{End date} must be on or after {start date}",
        "meaning": "The end date is before the start date.",
        "fix": "Correct one of the dates."
      },
      {
        "message": "NDIS number must be 9 digits starting with 43",
        "meaning": "The NDIS number has the wrong number of digits, or doesn't start with 43.",
        "fix": "Check the number on the participant's NDIS plan, or leave the box empty."
      },
      {
        "message": "Enter a valid number",
        "meaning": "The budget box holds something that isn't a number.",
        "fix": "Type the amount in dollars and cents, without letters."
      },
      {
        "message": "Please fix the {n} highlighted fields",
        "meaning": "More than one box needs fixing.",
        "fix": "Fix each box shown in red."
      },
      {
        "message": "The care plan was not updated — you don't have permission to change this client's plan.",
        "meaning": "The database refused the change for your login.",
        "fix": "Ask a company admin to check your role."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/care-plans-and-intake.md#create-or-edit-a-care-plan",
    "checks": [
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Clients"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Clinical"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Care Plans"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "New Care Plan"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Edit plan"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Select client"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "NDIS"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Aged Care"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Private"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Plan management"
      },
      {
        "file": "src/lib/care-plan-form.ts",
        "text": "NDIA-managed (agency)"
      },
      {
        "file": "src/lib/care-plan-form.ts",
        "text": "Plan-managed"
      },
      {
        "file": "src/lib/care-plan-form.ts",
        "text": "Self-managed"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "NDIS Number"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Start Date"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "End Date"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Plan Manager"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Support Coordinator"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Care Manager"
      },
      {
        "file": "src/lib/segment-config.ts",
        "text": "Care Partner"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Total Budget ($)"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Active"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Expired"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Under Review"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Cancelled"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Notes"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Create"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Update"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Goals & supports"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Type"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Period"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Budget"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Status"
      },
      {
        "file": "src/lib/intake-chain.ts",
        "text": "Can't invoice"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Manual Entry"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "is required"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "must be on or after"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "NDIS number must be 9 digits starting with 43"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "Enter a valid number"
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
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "The care plan was not updated — you don't have permission to change this client's plan."
      }
    ]
  },
  {
    "id": "care-plan-cant-invoice",
    "version": 1,
    "title": "Fix \"Can't invoice\" on a care plan",
    "summary": "Clear a red \"Can't invoice\" badge on a care plan by filling in what the plan is missing, so its shifts can be invoiced.",
    "keywords": [
      "can't invoice",
      "cant invoice",
      "plan management",
      "billing status",
      "not invoiced",
      "choose programme",
      "billing classification"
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
    "route": "/client-management?tab=care_plans",
    "when": [
      "The plan has been approved. A plan that shows Awaiting manager approval is approved first on Care plan intake.",
      "For an NDIS plan, know how it is managed. The participant's NDIS plan says whether it is NDIA-managed, plan-managed or self-managed."
    ],
    "steps": [
      {
        "text": "Open Client Management, expand Clinical in the page menu and click Care Plans.",
        "route": "/client-management?tab=care_plans"
      },
      {
        "text": "Find the plan with a red badge in the Status column and read the sentence under the badge."
      },
      {
        "text": "Click Edit plan (the pencil) on that plan's row."
      },
      {
        "text": "If the badge reads Can't invoice: set plan management, choose NDIA-managed (agency), Plan-managed or Self-managed in Plan management, as the participant's NDIS plan states."
      },
      {
        "text": "If the badge reads Can't invoice: choose programme, choose NDIS or Aged Care in the programme box under the client."
      },
      {
        "text": "If the badge reads Can't invoice shifts and the sentence says the plan has no billing classification yet, change nothing."
      },
      {
        "text": "Click Update."
      },
      {
        "text": "Check that the badge has gone from the plan's row."
      }
    ],
    "notes": [
      "The red badge and its sentence disappear once the plan can be invoiced.",
      "Setting the plan management type on a plan that was waiting for it makes its shifts invoiceable from the plan's start date.",
      "If you change the programme or management type of a plan that already had a confirmed classification, the change applies from today (or from the plan start, if that is later). Shifts delivered before keep the old route."
    ],
    "errors": [
      {
        "message": "Can't invoice: set plan management",
        "meaning": "An NDIS plan has no plan management type, so ProtectorCare doesn't know who to invoice or claim from.",
        "fix": "Choose the type in Plan management and click Update."
      },
      {
        "message": "Can't invoice: choose programme",
        "meaning": "The plan's programme is missing, or its two programme fields disagree.",
        "fix": "Choose NDIS or Aged Care and click Update."
      },
      {
        "message": "Can't invoice shifts",
        "meaning": "Something else blocks it. A Private plan is never invoiced from shifts. Otherwise the plan has no billing classification recorded yet.",
        "fix": "Read the sentence under the badge. For a missing classification, open the plan with Edit plan and click Update without changes. For a plan that is really NDIS or aged care, change the programme."
      },
      {
        "message": "Billing status unavailable",
        "meaning": "The billing check couldn't run, so no badge can be shown.",
        "fix": "Reload the page. Point at the badge to see the reason."
      },
      {
        "message": "Awaiting manager approval",
        "meaning": "The plan was read from a document and isn't approved yet, so it isn't checked.",
        "fix": "Approve it on Care plan intake (see Upload a care plan and approve it)."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/care-plans-and-intake.md#fix-cant-invoice-on-a-care-plan",
    "checks": [
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Awaiting manager approval"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Clinical"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Care Plans"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Status"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Edit plan"
      },
      {
        "file": "src/lib/intake-chain.ts",
        "text": "Can't invoice: set plan management"
      },
      {
        "file": "src/lib/care-plan-form.ts",
        "text": "NDIA-managed (agency)"
      },
      {
        "file": "src/lib/care-plan-form.ts",
        "text": "Plan-managed"
      },
      {
        "file": "src/lib/care-plan-form.ts",
        "text": "Self-managed"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Plan management"
      },
      {
        "file": "src/lib/intake-chain.ts",
        "text": "Can't invoice: choose programme"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "NDIS"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Aged Care"
      },
      {
        "file": "src/lib/intake-chain.ts",
        "text": "Can't invoice shifts"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Update"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Private"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Billing status unavailable"
      }
    ]
  },
  {
    "id": "upload-care-plan",
    "version": 1,
    "title": "Upload a care plan and approve it",
    "summary": "Upload a participant's care plan or referral pack, check what was read from it, then approve it so its visits, agreement and portal invites are set up.",
    "keywords": [
      "upload plan",
      "upload care plan",
      "extract",
      "intake",
      "care plan intake",
      "approve chain",
      "approve care plan",
      "referral pack"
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
    "route": "/ops/care-plan",
    "when": [
      "Have the plan as a PDF or DOCX file with selectable text. A scanned image has no text to read, so type that plan in with Manual Entry instead.",
      "If the document names a client ProtectorCare can't match, a new client record is created as soon as the document is read, before you save.",
      "If your organisation runs both NDIS and aged care, choose the right segment first with the selector at the top right of Client Management. The upload uses the segment chosen there."
    ],
    "steps": [
      {
        "text": "Open Care plan intake.",
        "route": "/ops/care-plan"
      },
      {
        "text": "Click Upload care plan, or + Upload another when plans are already waiting."
      },
      {
        "text": "Leave Upload & Extract selected and click Choose document."
      },
      {
        "text": "Pick the PDF or DOCX file, then wait while it is read."
      },
      {
        "text": "Check the client in Client and choose the right one if it is wrong."
      },
      {
        "text": "Check each field against the document, especially Plan management, Start Date, End Date and the lines under Support categories."
      },
      {
        "text": "Add a missing support with Add support category, or remove a wrong line with the cross at its end."
      },
      {
        "text": "Click Create Plan & Generate Roster, or Create Plan (no shifts) if the plan has no support lines."
      },
      {
        "text": "On Care plan intake, click the client's name in the row of waiting plans."
      },
      {
        "text": "Check Extracted from the care plan and the staged steps beside it."
      },
      {
        "text": "Click Approve chain & run."
      }
    ],
    "notes": [
      "After saving: \"Care plan drafted from AI extraction — awaiting admin approval.\" The plan waits on Care plan intake and in Client Management → AI Review Queue, and its visits are drafts until it is approved.",
      "After approving: a message that starts \"Approved — record live\" and goes on to say whether the agreement was drafted, how many visits were scheduled and how many portal invites were sent. The heading changes to \"Approved — the chain is running\".",
      "The visits are scheduled without a worker. Allocate workers from the Schedule.",
      "In the Aged Care view the upload dialog's title still names a \"Home Care Package\" and the dialog asks for an HCP Level, although Support at Home replaced Home Care Packages. Choose the level the dialog offers; the plan is filed as an aged-care plan.",
      "The dialog says \"One weekly recurring shift is generated per line\", but each support line gets one shift only, on the plan's start date. Roster the later weeks from the Schedule.",
      "If ProtectorCare can't match the client, it creates a new client record as soon as the document is read. Closing the dialog or discarding the plan doesn't remove it."
    ],
    "errors": [
      {
        "message": "{file} can't be read here — AI extraction supports PDF and DOCX only. Use Manual Entry for anything else.",
        "meaning": "The file isn't a PDF or DOCX.",
        "fix": "Save it as PDF or DOCX, or type the plan in with Manual Entry."
      },
      {
        "message": "Could not read any text from the care plan. Try a text-based PDF/DOCX or use manual entry.",
        "meaning": "The file has no selectable text, for example a scan.",
        "fix": "Use a text-based copy, or Manual Entry."
      },
      {
        "message": "AI extraction returned no data. Use manual entry, or try again shortly.",
        "meaning": "The reading service gave nothing back.",
        "fix": "Try again shortly, or use Manual Entry."
      },
      {
        "message": "AI extraction returned an invalid format. Please review manually.",
        "meaning": "The reading came back in a form ProtectorCare couldn't use.",
        "fix": "Type over the fields yourself, or use Manual Entry."
      },
      {
        "message": "The document could not be filed in storage",
        "meaning": "The plan will still be read, but the saved plan won't link to a copy of the document.",
        "fix": "Carry on, and file the document in the client's documents yourself."
      },
      {
        "message": "Could not auto-create client: {error}",
        "meaning": "No client matched and a new one couldn't be created.",
        "fix": "Choose the client in Client, or add the client first."
      },
      {
        "message": "The care plan was not saved: {error}",
        "meaning": "The plan record was refused. Nothing was created.",
        "fix": "Check the dates and client, then try again."
      },
      {
        "message": "The plan's shifts were not created ({error}) — roster them from the Schedule.",
        "meaning": "The plan saved, but its shifts were refused, for example because the client or worker is already booked then.",
        "fix": "Roster the shifts from the Schedule."
      },
      {
        "message": "Only a manager or company admin can approve care plans.",
        "meaning": "Your login doesn't have a role that can approve.",
        "fix": "Ask a manager or company admin to approve it."
      },
      {
        "message": "Already approved or rejected.",
        "meaning": "Someone approved or discarded this plan already.",
        "fix": "Reload the page to see where it is now."
      },
      {
        "message": "This care plan is no longer staged.",
        "meaning": "The plan you picked has been approved or discarded since the page loaded.",
        "fix": "Pick another waiting plan, or open the plan in Care Plans."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/care-plans-and-intake.md#upload-a-care-plan-and-approve-it",
    "checks": [
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Manual Entry"
      },
      {
        "file": "src/pages/provider/CarePlanIntake.tsx",
        "text": "Care plan intake"
      },
      {
        "file": "src/pages/provider/CarePlanIntake.tsx",
        "text": "Upload care plan"
      },
      {
        "file": "src/pages/provider/CarePlanIntake.tsx",
        "text": "+ Upload another"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Upload & Extract"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Choose document"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Client"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Plan management"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "Start Date"
      },
      {
        "file": "src/components/client-management/CarePlansTab.tsx",
        "text": "End Date"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Support categories"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Add support category"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Create Plan & Generate Roster"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Create Plan (no shifts)"
      },
      {
        "file": "src/pages/provider/CarePlanIntake.tsx",
        "text": "Extracted from the care plan"
      },
      {
        "file": "src/pages/provider/CarePlanIntake.tsx",
        "text": "Approve chain & run"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "AI Review Queue"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Care plan drafted from AI extraction — awaiting admin approval."
      },
      {
        "file": "src/pages/provider/CarePlanIntake.tsx",
        "text": "Approved — record live"
      },
      {
        "file": "src/pages/provider/CarePlanIntake.tsx",
        "text": "Approved — the chain is running"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "HCP Level"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Home Care Package"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "One weekly recurring shift is generated per line"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "can't be read here — AI extraction supports PDF and DOCX only. Use Manual Entry for anything else."
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Could not read any text from the care plan. Try a text-based PDF/DOCX or use manual entry."
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "AI extraction returned no data. Use manual entry, or try again shortly."
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "AI extraction returned an invalid format. Please review manually."
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "The document could not be filed in storage"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "Could not auto-create client:"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "The care plan was not saved:"
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": "The plan's shifts were not created ("
      },
      {
        "file": "src/components/client-management/CarePlanUpload.tsx",
        "text": ") — roster them from the Schedule."
      },
      {
        "file": "src/lib/intake-chain.ts",
        "text": "Only a manager or company admin can approve care plans."
      },
      {
        "file": "src/lib/intake-chain.ts",
        "text": "Already approved or rejected."
      },
      {
        "file": "src/pages/provider/CarePlanIntake.tsx",
        "text": "This care plan is no longer staged."
      }
    ]
  },
  {
    "id": "invite-client-portal",
    "version": 1,
    "title": "Invite a client to the client portal",
    "summary": "Send a client an invitation to set a password and sign in to the client portal.",
    "keywords": [
      "client portal",
      "invite client",
      "login for client",
      "portal invite",
      "client login",
      "participant portal",
      "portal access",
      "set password"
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
    "route": "/client-management?tab=clients",
    "when": [
      "The client has an email address on their record. Without one, the key icon is greyed out and shows Add an email to this client first.",
      "Use the client's own email address. If it already belongs to a ProtectorCare login, that login is linked to the client and given client portal access.",
      "Protector & Care participants (marked Protector & Care participant in the list) can't be invited from here."
    ],
    "steps": [
      {
        "text": "Open Client Management: company admins click Client Management under Care Operations in the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose Client Management under Navigation.",
        "route": "/client-management"
      },
      {
        "text": "In the page menu, click Clinical, then Clients.",
        "route": "/client-management?tab=clients"
      },
      {
        "text": "Find the client's row. If its key icon is greyed out, hover over it to see why."
      },
      {
        "text": "Click the key icon (Invite client to the portal) on the client's row."
      }
    ],
    "notes": [
      "\"Portal invite sent — the client will get an email to set a password\" — the key icon turns green, and hovering over it shows Client portal login enabled.",
      "To suspend or remove the client's portal access later, use the Client portal tab on the Portals page.",
      "If the email address already belonged to a ProtectorCare login, no new email is sent, although the message says one is. That login is linked to the client, so the client signs in with their existing password."
    ],
    "errors": [
      {
        "message": "Add an email to this client first",
        "meaning": "You hovered over a greyed-out key icon. The client has no email address on their record.",
        "fix": "Click the pencil, fill in Email, click Update, then click the key icon."
      },
      {
        "message": "Protector & Care manages this participant's portal access",
        "meaning": "You hovered over a greyed-out key icon. The client is a Protector & Care participant your organisation delivers for.",
        "fix": "Ask Protector & Care if the participant needs portal access."
      },
      {
        "message": "Supabase Auth could not invite {email}: {reason}",
        "meaning": "The sign-in service couldn't create the invitation. The reason follows the colon.",
        "fix": "Check the email address on the client's record and try again. If it keeps failing, contact ProtectorCare support."
      },
      {
        "message": "Could not invite or locate an account for {email}",
        "meaning": "No invitation could be created, and no existing login has that email address.",
        "fix": "Check the email address and try again. If it keeps failing, contact ProtectorCare support."
      },
      {
        "message": "{email} belongs to an auditor login. Auditor logins stay read-only and can't be given portal access — use a different email address.",
        "meaning": "The email address belongs to an external auditor's login. Nothing was changed.",
        "fix": "Use a different email address for the client."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/clients.md#invite-a-client-to-the-client-portal",
    "checks": [
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Add an email to this client first"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Protector & Care participant"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/App.tsx",
        "text": "Care Operations"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Clinical"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Clients"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Invite client to the portal"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Client portal login enabled"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Portal invite sent — the client will get an email to set a password"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Client portal"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Email"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Update"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Protector & Care manages this participant's portal access"
      },
      {
        "file": "supabase/functions/portal-invite/index.ts",
        "text": "Supabase Auth could not invite"
      },
      {
        "file": "supabase/functions/portal-invite/index.ts",
        "text": "Could not invite or locate an account for"
      },
      {
        "file": "supabase/functions/portal-invite/index.ts",
        "text": "belongs to an auditor login. Auditor logins stay read-only and can't be given portal access — use a different email address."
      }
    ]
  },
  {
    "id": "assign-workers-to-client",
    "version": 1,
    "title": "Assign preferred workers to a client",
    "summary": "Link the workers who regularly support a client to the client's record.",
    "keywords": [
      "assign worker",
      "preferred worker",
      "care team",
      "assign workers",
      "client workers",
      "regular worker",
      "remove worker",
      "carer"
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
    "route": "/client-management?tab=clients",
    "when": [
      "The worker has an active employee record. Select worker lists only active employees who aren't already assigned to this client."
    ],
    "steps": [
      {
        "text": "Open Client Management: company admins click Client Management under Care Operations in the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose Client Management under Navigation.",
        "route": "/client-management"
      },
      {
        "text": "In the page menu, click Clinical, then Clients.",
        "route": "/client-management?tab=clients"
      },
      {
        "text": "On the client's row, click the person-plus icon, the first icon under Actions."
      },
      {
        "text": "In Assign Workers, open Select worker and choose the worker."
      },
      {
        "text": "Click Assign."
      },
      {
        "text": "To take a worker off the client, click the cross next to their name under Current Workers."
      }
    ],
    "notes": [
      "\"Worker assigned\" — the worker is listed under Current Workers, and in the client list's Workers column on a wide screen.",
      "\"Worker removed\" — the worker leaves Current Workers and is offered in Select worker again, but assigning them a second time fails (see below).",
      "Assigning a worker doesn't roster them. Roster their shifts on the Schedule.",
      "The person-plus icon has no label or tooltip, so hovering over it shows nothing. It is the first icon under Actions on each client row.",
      "A worker you removed from a client can't be assigned to that client again: Assign fails with \"duplicate key value violates unique constraint {name}\". Contact ProtectorCare support to restore the link."
    ],
    "errors": [
      {
        "message": "No active workers on file — add one under Employees first.",
        "meaning": "Your organisation has no active employee records.",
        "fix": "Add the worker as an employee on the HR page first."
      },
      {
        "message": "Every active worker is already assigned to this client.",
        "meaning": "Everyone you could choose is already listed under Current Workers.",
        "fix": "Nothing to do, or add another employee first."
      },
      {
        "message": "Choose a worker from the list first.",
        "meaning": "Assign stays greyed out until you choose someone.",
        "fix": "Choose a worker in Select worker."
      },
      {
        "message": "duplicate key value violates unique constraint {name}",
        "meaning": "The worker was assigned to this client before and later removed. The old link is still stored, so ProtectorCare can't add a new one.",
        "fix": "Contact ProtectorCare support to restore the link."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/clients.md#assign-preferred-workers-to-a-client",
    "checks": [
      {
        "file": "src/components/client-management/AssignWorkerDialog.tsx",
        "text": "Select worker"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/App.tsx",
        "text": "Care Operations"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Clinical"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Clients"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Actions"
      },
      {
        "file": "src/components/client-management/AssignWorkerDialog.tsx",
        "text": "Assign Workers"
      },
      {
        "file": "src/components/client-management/AssignWorkerDialog.tsx",
        "text": "Assign"
      },
      {
        "file": "src/components/client-management/AssignWorkerDialog.tsx",
        "text": "Current Workers"
      },
      {
        "file": "src/components/client-management/ClientsTab.tsx",
        "text": "Workers"
      },
      {
        "file": "src/components/client-management/AssignWorkerDialog.tsx",
        "text": "Worker assigned"
      },
      {
        "file": "src/components/client-management/AssignWorkerDialog.tsx",
        "text": "Worker removed"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "duplicate key value violates unique constraint"
      },
      {
        "file": "src/components/client-management/AssignWorkerDialog.tsx",
        "text": "No active workers on file — add one under Employees first."
      },
      {
        "file": "src/components/client-management/AssignWorkerDialog.tsx",
        "text": "Every active worker is already assigned to this client."
      },
      {
        "file": "src/components/client-management/AssignWorkerDialog.tsx",
        "text": "Choose a worker from the list first."
      }
    ]
  },
  {
    "id": "complete-shift-for-worker",
    "version": 1,
    "title": "Complete a shift from the Schedule",
    "summary": "Fill in and sign the 7-step completion record for a worker's shift, so the shift is marked completed, locked and sent for billing.",
    "keywords": [
      "complete shift",
      "sign off",
      "completion wizard",
      "progress note",
      "no check-in record",
      "check out",
      "shift completion",
      "digital signature",
      "not billed"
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
    "route": "/client-management?tab=schedule",
    "lead": "You can complete a shift only after the worker has checked in and out for it; you can't record that for them.",
    "when": [
      "The worker has checked in and checked out for this visit, for example on the web Worker Portal. The wizard can't be completed without both, and you can't record them for the worker.",
      "The shift shows Scheduled or Approved, has a worker, and has started. A shift the worker checked in to on the phone app shows In progress instead, and is completed from the phone.",
      "The shift has a support item and rate. If its details say Not set — it can't be approved or claimed yet, click Edit and set them first, because a completed shift can't be edited from the Schedule."
    ],
    "steps": [
      {
        "text": "Open Schedule in Client Management's page menu.",
        "route": "/client-management?tab=schedule"
      },
      {
        "text": "Click the shift on the calendar to open its details, then click Complete."
      },
      {
        "text": "On Arrival, check that a check-in time is shown, choose the Client Condition at Arrival, tick Immediate risks identified if there were any and describe them, then click Next: Services →."
      },
      {
        "text": "On Services, tick each service given under Services Provided, fill in its fields marked *, then click Next: Notes →."
      },
      {
        "text": "On Notes, write a progress note of at least 50 characters that says what actually happened, then click Next: Checklist →. AI Suggest drafts a note from the shift's details for you to check and correct."
      },
      {
        "text": "On Checklist, complete every item marked * (click Upload where it says Photo required), then click Next: Incidents →."
      },
      {
        "text": "On Incidents, tick Behavioural event occurred, Medication issue / error, Environmental / safety risk or Other incident occurred for anything that happened and describe each one, explain any difference of more than 15 minutes from the rostered time under Shift Variation (if applicable), then click Next: Exit →."
      },
      {
        "text": "On Exit, choose the Client Condition at End, write Handover Notes if the client has another shift that day or the next, check that a check-out time is shown, then click Next: Sign-Off →."
      },
      {
        "text": "On Sign-Off, check the summary, sign in the box under Digital Signature, and tick Client / Guardian acknowledgment received (optional) if it applies."
      },
      {
        "text": "Click ✓ Complete & Sign Off."
      }
    ],
    "notes": [
      "\"Shift completed with full compliance\" — the shift is completed and locked. Its details now show Completed under Compliance, and Print instead of Complete.",
      "\"Added to {participant}'s invoice for the week of {week}.\" — the visit is now a line on the participant's draft invoice for that week. If the visit was already on an invoice, no billing message appears.",
      "\"Shift completed, but it wasn't billed automatically.\" — the completion still stands. The message gives the reason and ends \"Your office will need to review it before it can be invoiced.\" For most reasons the shift also gets an alert under Open alerts in its details.",
      "You can't record a check-in or check-out for a worker, so you can't complete a shift the worker never checked in to. The Attendance tab's Check In records only your own attendance. If the worker forgot to check in, they can add the hours with + New entry on the phone app's Timesheets screen, within 28 days. An entry that starts between 2 hours before the shift and 2 hours after it ends is linked to that shift. When you approve it on Timesheet Approvals, it counts as their check-in and check-out for the shift, and you can complete it. The notification you get for the worker's entry links to a page that doesn't exist, so open Timesheet Approvals from the sidebar under Human Resources instead."
    ],
    "errors": [
      {
        "message": "Arrival: no check-in record found — check in before completing",
        "meaning": "No check-in was found for this shift, or for the same worker and client on the shift date.",
        "fix": "The worker checks in and out for the visit. If the visit is over, they can add the hours with + New entry in the phone app, and you approve the entry on Timesheet Approvals (sidebar → Human Resources)."
      },
      {
        "message": "Exit: worker must check out before completing shift",
        "meaning": "The worker checked in but hasn't checked out.",
        "fix": "Ask the worker to check out, then open the shift and click Complete again. Closing the window clears what you entered."
      },
      {
        "message": "Arrival: client condition at arrival required",
        "meaning": "No condition is chosen on the Arrival step.",
        "fix": "Choose Good, Fair or Poor under Client Condition at Arrival."
      },
      {
        "message": "Arrival: describe the immediate risks identified (min 10 chars)",
        "meaning": "Immediate risks identified is ticked, but the description is shorter than 10 characters.",
        "fix": "Describe the risks and what was done about them."
      },
      {
        "message": "At least one service type must be documented",
        "meaning": "No service is ticked on the Services step.",
        "fix": "Tick at least one service under Services Provided."
      },
      {
        "message": "Service delivery: all mandatory fields must be filled",
        "meaning": "A ticked service has an empty field marked *.",
        "fix": "Fill in every field marked * for each ticked service."
      },
      {
        "message": "Progress notes must be at least {minimum} characters and describe what actually happened",
        "meaning": "No note reaches the 50-character minimum, or each note only repeats a stock phrase or a handful of words.",
        "fix": "Write what support was given, how the client responded and anything you noticed."
      },
      {
        "message": "Mandatory checklist items incomplete",
        "meaning": "An item marked * on the checklist isn't done.",
        "fix": "Complete every item marked *, including any Photo required upload."
      },
      {
        "message": "Incident descriptions required (min 20 chars each)",
        "meaning": "An incident box is ticked but its description is shorter than 20 characters.",
        "fix": "Describe each ticked incident in at least 20 characters, or untick it."
      },
      {
        "message": "Duration variance >15 min — shift variation explanation required (min 20 chars)",
        "meaning": "The checked-in hours differ from the rostered hours by more than 15 minutes.",
        "fix": "Explain the difference under Shift Variation (if applicable) in at least 20 characters."
      },
      {
        "message": "Exit: client condition at end required",
        "meaning": "No condition is chosen on the Exit step.",
        "fix": "Choose Good, Fair or Poor under Client Condition at End."
      },
      {
        "message": "Exit: handover notes required (min 20 chars) — consecutive shift detected",
        "meaning": "The client has another shift that day or the next, so a handover is needed.",
        "fix": "Write at least 20 characters under Handover Notes."
      },
      {
        "message": "Digital signature required",
        "meaning": "The signature box is empty.",
        "fix": "Sign in the box under Digital Signature."
      },
      {
        "message": "Shift is dated in the future",
        "meaning": "The shift's date is after today.",
        "fix": "Complete it on or after the day of the shift."
      },
      {
        "message": "Cannot mark a future-dated shift as completed (shift on {date})",
        "meaning": "The server refused because the shift starts more than 15 minutes from now in your organisation's time zone.",
        "fix": "Complete it once the shift has started."
      },
      {
        "message": "Shift completion already queued — awaiting sync",
        "meaning": "A completion for this shift is already waiting in this browser to be sent.",
        "fix": "Reconnect and wait for it to sync instead of completing the shift again."
      },
      {
        "message": "The assistant returned an empty note — write the note manually.",
        "meaning": "AI Suggest didn't produce a note.",
        "fix": "Write the note yourself."
      },
      {
        "message": "Upload failed",
        "meaning": "The checklist photo couldn't be uploaded.",
        "fix": "Try Upload again."
      },
      {
        "message": "Couldn't confirm the pay calculation for this shift: {error}",
        "meaning": "The shift was completed, but the pay record couldn't be read back.",
        "fix": "Check the shift's pay later; the completion itself is saved."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/completing-shifts.md#complete-a-shift-from-the-schedule",
    "checks": [
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Scheduled"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Approved"
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "In progress"
      },
      {
        "file": "src/components/schedule/ShiftDetailSheet.tsx",
        "text": "Not set — it can't be approved or claimed yet"
      },
      {
        "file": "src/components/schedule/ShiftDetailSheet.tsx",
        "text": "Edit"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Schedule"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Complete"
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
        "text": "Next: Checklist →"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "AI Suggest"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Checklist"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Upload"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Photo required"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Next: Incidents →"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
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
        "text": "Digital Signature"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Client / Guardian acknowledgment received (optional)"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "✓ Complete & Sign Off"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Completed"
      },
      {
        "file": "src/components/schedule/ShiftDetailSheet.tsx",
        "text": "Print"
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
        "file": "src/components/schedule/ShiftDetailSheet.tsx",
        "text": "Open alerts"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Shift completed, but it wasn't billed automatically."
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Your office will need to review it before it can be invoiced."
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Attendance"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Check In"
      },
      {
        "file": "src/pages/mobile/work/Timesheets.tsx",
        "text": "+ New entry"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Timesheet Approvals"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Human Resources"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Arrival: no check-in record found — check in before completing"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Exit: worker must check out before completing shift"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Arrival: client condition at arrival required"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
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
        "file": "supabase/migrations/20260927100000_fix_first_hardening.sql",
        "text": "Cannot mark a future-dated shift as completed (shift on"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Shift completion already queued — awaiting sync"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "The assistant returned an empty note — write the note manually."
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Upload failed"
      },
      {
        "file": "src/components/compliance/ShiftCompletionWizard.tsx",
        "text": "Couldn't confirm the pay calculation for this shift:"
      }
    ]
  },
  {
    "id": "client-documents-share",
    "version": 1,
    "title": "Upload, request or share a client document",
    "summary": "Keep a client's files on their record, note a document you are waiting for, and choose which files the participant sees in their app.",
    "keywords": [
      "document",
      "documents",
      "client documents",
      "upload",
      "upload document",
      "share",
      "share with client",
      "client app",
      "participant app",
      "request document",
      "in client app"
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
    "route": "/client-management?tab=documents",
    "lead": "Request Document only adds a placeholder row; it doesn't ask the participant or anyone else for the document.",
    "when": [
      "The client must already exist in Client Management.",
      "Sharing only reaches people who can sign in to the participant or family app: the participant's own login, or a family member who has full access."
    ],
    "steps": [
      {
        "text": "Open Client Management and, in the page menu, click Admin & Billing, then Documents.",
        "route": "/client-management?tab=documents"
      },
      {
        "text": "In Filter by client, choose the client."
      },
      {
        "text": "In the box next to it, choose the document type: General, Contract, ID Document or Report."
      },
      {
        "text": "To add a file, click Upload and choose the file on your computer."
      },
      {
        "text": "To note a document you are still waiting for, click Request Document instead."
      },
      {
        "text": "To show an uploaded document in the participant's app, turn on the switch in its In client app column. Turn it off again to stop sharing."
      }
    ],
    "notes": [
      "After Upload, a short Document uploaded message appears and the file is added to the top of the list with the status uploaded.",
      "After you turn the switch on: \"Shared — it’s now in the participant’s app\". The participant, and any family member with full access, gets a \"New document in your app\" notification, and the file is listed under \"Shared with you\" on the Documents screen of their app.",
      "After you turn the switch off: \"No longer shared in the app\". The file leaves their app straight away, and nobody is told.",
      "Request Document doesn't ask anyone for anything. It only adds a \"Pending Upload\" row to this list: the participant, their family and your team aren't notified, the row doesn't appear in their app, and uploading the file later adds a separate row, so the placeholder stays requested. Ask for the document yourself, then upload it when it arrives.",
      "Choosing All Clients in the client filter shows \"Couldn’t load documents.\" instead of every client's documents. Reload the page to see the newest documents across all clients.",
      "You can't delete a document, or change its client or type, on this tab. A file uploaded to the wrong client stays on that client's list; leave it unshared.",
      "Managers have no sidebar link to Client Management. Use Ctrl+K (Cmd+K on a Mac) and choose Client Management under Navigation, or this guide's Take me there link."
    ],
    "errors": [
      {
        "message": "Couldn’t load documents.",
        "meaning": "The list couldn't be read. It also appears every time you choose All Clients in the client filter.",
        "fix": "Click Try again, or choose a single client. To see every client's documents again, reload the page."
      },
      {
        "message": "Only managers, admins and the participant’s coordinator can share documents.",
        "meaning": "Your login doesn't have the company admin or manager role, and you aren't the participant's assigned coordinator.",
        "fix": "Ask a company admin or a manager to share it."
      },
      {
        "message": "This document has no file to share yet.",
        "meaning": "The row has no file of its own in the participant's folder: it's a placeholder, or the file was filed another way (for example, a report sent in by a partner firm).",
        "fix": "Share a file you uploaded with Upload on this tab."
      },
      {
        "message": "Couldn't {verb} the {item}. Please try again.",
        "meaning": "The upload or the request wasn't saved.",
        "fix": "Try again. If it keeps failing, reload the page."
      },
      {
        "message": "That file is too large to upload.",
        "meaning": "The file is bigger than the file store accepts.",
        "fix": "Use a smaller file, for example a compressed PDF."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/documents.md#upload-request-or-share-a-client-document",
    "checks": [
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Admin & Billing"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "Documents"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Filter by client"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "General"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Contract"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "ID Document"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Report"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Upload"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Request Document"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "In client app"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Shared — it’s now in the participant’s app"
      },
      {
        "file": "supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql",
        "text": "New document in your app"
      },
      {
        "file": "src/pages/mobile/portal/Documents.tsx",
        "text": "Shared with you"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "No longer shared in the app"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Pending Upload"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "All Clients"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Couldn’t load documents."
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Try again"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "Only managers, admins and the participant’s coordinator can share documents."
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "This document has no file to share yet."
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "Couldn't"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "the"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": ". Please try again."
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "That file is too large to upload."
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "reportSaveSuccess(\"Document\", \"uploaded\")"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "reportSaveSuccess(\"Document\", \"requested\")"
      }
    ]
  },
  {
    "id": "org-documents-folders",
    "version": 1,
    "title": "Store files in Documents",
    "summary": "Keep your organisation's own files in folders on the Documents page.",
    "keywords": [
      "documents",
      "folder",
      "folders",
      "files",
      "upload",
      "upload file",
      "new folder",
      "file store",
      "organisation documents"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "documents"
    ],
    "surface": "desktop",
    "route": "/documents",
    "lead": "Files you upload here can't be opened or downloaded from this page yet.",
    "when": [
      "Your organisation has the Documents module switched on."
    ],
    "steps": [
      {
        "text": "In the sidebar, click Documents.",
        "route": "/documents"
      },
      {
        "text": "Click New Folder."
      },
      {
        "text": "Type a name in Folder name, then click Create."
      },
      {
        "text": "Click the folder's row in the table to open it."
      },
      {
        "text": "Click Upload File and choose the file on your computer."
      },
      {
        "text": "Click ← Back to return to the top level."
      }
    ],
    "notes": [
      "After Create, a short Folder created message appears and the folder is listed with the type Folder. If you are inside a folder when you click New Folder, the new folder is made inside it.",
      "While the file uploads, the button reads Uploading…. Then a short File uploaded message appears and the file is listed in the folder with its file type and the date.",
      "An empty folder, or a page with no folders yet, shows \"No documents yet\".",
      "Files in a folder are listed by name, type and date only. You can't open, download, rename or delete a file on this page, and you can't rename or delete a folder.",
      "The E-Signatures button at the top of the page opens U-Sign, which these pages don't cover yet. It opens only when your organisation has the U-Sign module switched on."
    ],
    "errors": [
      {
        "message": "Couldn't {verb} the {item}. Please try again.",
        "meaning": "The folder or the file wasn't saved.",
        "fix": "Try again. If a file keeps failing, rename it using only letters, numbers, dots, dashes and underscores, then upload it again."
      },
      {
        "message": "That file is too large to upload.",
        "meaning": "The file is bigger than the file store accepts.",
        "fix": "Use a smaller file."
      },
      {
        "message": "{module} is not switched on",
        "meaning": "The Documents module is switched off for your organisation.",
        "fix": "A company admin switches it on in App Store. Managers: ask a company admin."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/documents.md#store-files-in-documents",
    "checks": [
      {
        "file": "src/pages/Documents.tsx",
        "text": "Documents"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "New Folder"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "Folder name"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "Create"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "Upload File"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "← Back"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "Folder"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "Uploading…"
      },
      {
        "file": "src/components/client-management/DocumentsTab.tsx",
        "text": "No documents yet"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "E-Signatures"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "Couldn't"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "the"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": ". Please try again."
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "That file is too large to upload."
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "reportSaveSuccess(\"Folder\", \"created\")"
      },
      {
        "file": "src/pages/Documents.tsx",
        "text": "reportSaveSuccess(\"File\", \"uploaded\")"
      }
    ]
  },
  {
    "id": "reply-helpdesk-request",
    "version": 1,
    "title": "Reply to, assign and resolve a helpdesk request",
    "summary": "Answer a support request, keep notes for your team, and set who owns it, how urgent it is and when it's done.",
    "keywords": [
      "helpdesk",
      "ticket",
      "reply",
      "assign",
      "resolve",
      "support request",
      "internal note",
      "priority",
      "close request"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "helpdesk"
    ],
    "surface": "desktop",
    "route": "/helpdesk",
    "when": [
      "The Helpdesk module must be switched on for your organisation.",
      "A closed request can't be changed or answered, so check its status first."
    ],
    "steps": [
      {
        "text": "Open the Helpdesk: company admins from the sidebar under Operations; managers with Ctrl+K (Cmd+K on a Mac), then Helpdesk under Navigation.",
        "route": "/helpdesk"
      },
      {
        "text": "Choose a filter above the list (Active, Open, In progress, Waiting, Resolved, Closed or All), or switch on Assigned to me."
      },
      {
        "text": "Click a request in the list to open it."
      },
      {
        "text": "Read the request and the conversation under it."
      },
      {
        "text": "Type your answer in the box at the bottom, then click Send reply."
      },
      {
        "text": "To write something only your team sees, switch on Internal note, type it, then click Add note."
      },
      {
        "text": "Change Status, Priority, Category or Assigned to as needed. Each change saves straight away."
      },
      {
        "text": "When the request is sorted, click Mark resolved."
      }
    ],
    "notes": [
      "\"Reply sent — the requester has been notified.\" — your reply shows in the conversation, and the person gets a notification and sees the reply in their app.",
      "\"Reply saved, but the requester has no login to see it. Contact them directly.\" — the person has no login, or their access has ended. The reply stays on the request as a record of what you told them.",
      "\"Internal note added — the requester can't see it.\" — the note shows with an Internal tag, for your team only.",
      "Messages family members send from Support Chat in the family portal don't come to the Helpdesk. They go to the Live Chat inbox (/live-chat), and the chat opens even when Live Chat isn't switched on for your organisation, so those messages can go unseen. If families use the family portal, switch on Live Chat and check it.",
      "An internal note on an Open request also moves it to In progress and makes you its owner, so the person who asked sees Being looked at before anyone has replied to them. The request still counts as overdue until you send a reply."
    ],
    "errors": [
      {
        "message": "Only managers and admins of this organisation can be assigned.",
        "meaning": "The person you picked is no longer a manager or admin of your organisation.",
        "fix": "Pick someone else in Assigned to."
      },
      {
        "message": "This request is closed. Raise a new one if you still need help.",
        "meaning": "Someone closed the request while you had it open. A closed request can't be changed or answered.",
        "fix": "Log a new request if more needs doing."
      },
      {
        "message": "That request no longer exists or isn't yours.",
        "meaning": "The request isn't in your organisation's Helpdesk, for example from an old link.",
        "fix": "Go back to the list and choose the request again."
      },
      {
        "message": "Couldn’t load team",
        "meaning": "The list of people you can assign didn't load, so Assigned to is greyed out.",
        "fix": "Reload the page."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "The Helpdesk list, or the request you opened, didn't load. The line under the message says why.",
        "fix": "Click Try again."
      },
      {
        "message": "{module} is not switched on",
        "meaning": "The Helpdesk module is off for your organisation.",
        "fix": "An admin switches it on with Open Modules."
      },
      {
        "message": "Your organisation hasn't switched on the Helpdesk, so requests can't be raised here. Message your manager or care team instead.",
        "meaning": "The Helpdesk was switched off while you had the page open.",
        "fix": "Ask an admin to switch the Helpdesk back on. Until then, workers' requests go to Worker support."
      },
      {
        "message": "You don't have access to the helpdesk.",
        "meaning": "Your login is no longer a manager or admin of this organisation.",
        "fix": "Ask a company admin to check your role."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/helpdesk-and-worker-support.md#reply-to-assign-and-resolve-a-helpdesk-request",
    "checks": [
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Helpdesk"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Operations"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Active"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Open"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "In progress"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Waiting"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Resolved"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Closed"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "All"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Assigned to me"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Send reply"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Internal note"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Add note"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Status"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Priority"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Category"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Assigned to"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Mark resolved"
      },
      {
        "file": "src/hooks/use-helpdesk.ts",
        "text": "Reply sent — the requester has been notified."
      },
      {
        "file": "src/hooks/use-helpdesk.ts",
        "text": "Reply saved, but the requester has no login to see it. Contact them directly."
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Internal"
      },
      {
        "file": "src/hooks/use-helpdesk.ts",
        "text": "Internal note added — the requester can't see it."
      },
      {
        "file": "src/components/family-portal/FamilyChatWidget.tsx",
        "text": "Support Chat"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Live Chat"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Being looked at"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Only managers and admins of this organisation can be assigned."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "This request is closed. Raise a new one if you still need help."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "That request no longer exists or isn't yours."
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Couldn’t load team"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Couldn't load"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Try again"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Open Modules"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "Your organisation hasn't switched on the Helpdesk, so requests can't be raised here. Message your manager or care team instead."
      },
      {
        "file": "src/pages/SupportRequests.tsx",
        "text": "Worker support"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "You don't have access to the helpdesk."
      }
    ]
  },
  {
    "id": "answer-worker-support",
    "version": 1,
    "title": "Answer worker support requests (no Helpdesk)",
    "summary": "Answer the support requests your workers raise when your organisation doesn't use the Helpdesk.",
    "keywords": [
      "worker support",
      "support request",
      "reply worker",
      "worker question",
      "mark resolved",
      "no helpdesk"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/support-requests",
    "when": [
      "Your organisation hasn't switched on the Helpdesk. If it has, answer workers in the Helpdesk instead.",
      "A worker has raised a request from their Support tab, or handed a help assistant conversation to a person."
    ],
    "steps": [
      {
        "text": "Open Worker support: company admins from the sidebar under Communications; managers from the worker support notification under Notifications.",
        "route": "/support-requests"
      },
      {
        "text": "Make sure Needs attention is selected above the list."
      },
      {
        "text": "Click a request to open it."
      },
      {
        "text": "Read the worker's message and any replies under it."
      },
      {
        "text": "Type your answer in Reply to the worker."
      },
      {
        "text": "Click Send reply, or click Reply and mark resolved if your answer settles it."
      },
      {
        "text": "To close a request off without writing anything, leave the box empty and click Mark resolved."
      }
    ],
    "notes": [
      "\"{action} — the worker has been notified.\" — the action is \"Reply sent\" or \"Marked resolved\". The worker gets a notification and sees your reply in their Support tab.",
      "\"{action}, but the worker no longer has access to see it. Contact them directly.\" — the worker has no login, has left, or their login is no longer linked to their staff record. Contact them another way.",
      "A reply on a new request moves it to In progress and makes you its owner. A resolved request moves from Needs attention to Resolved.",
      "With the Helpdesk switched on, this page still lists every worker request, new ones included, although its note says only \"Requests from before are still listed here.\" Answer each request in one place, preferably the Helpdesk, so a worker doesn't get two different answers.",
      "\"This worker can no longer sign in to see replies — contact them directly.\" shows only for a request with no worker login at all. A worker who has left or been unlinked gets no warning until you send a reply."
    ],
    "errors": [
      {
        "message": "That request is already resolved.",
        "meaning": "Someone else resolved it while you had the page open.",
        "fix": "Nothing to do. To add something, type a reply and click Send reply."
      },
      {
        "message": "That request no longer exists or isn't yours.",
        "meaning": "The request isn't one of your organisation's worker requests, for example from an old link.",
        "fix": "Go back to the list and choose it again."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "The list of worker requests didn't load. The line under the message says why.",
        "fix": "Click Try again."
      },
      {
        "message": "You don't have access to the helpdesk.",
        "meaning": "Your login is no longer a manager or admin of this organisation.",
        "fix": "Ask a company admin to check your role."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/helpdesk-and-worker-support.md#answer-worker-support-requests-no-helpdesk",
    "checks": [
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Helpdesk"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Communications"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Notifications"
      },
      {
        "file": "src/pages/SupportRequests.tsx",
        "text": "Needs attention"
      },
      {
        "file": "src/pages/SupportRequests.tsx",
        "text": "Reply to the worker"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Send reply"
      },
      {
        "file": "src/pages/SupportRequests.tsx",
        "text": "Reply and mark resolved"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Mark resolved"
      },
      {
        "file": "src/hooks/use-helpdesk.ts",
        "text": "— the worker has been notified."
      },
      {
        "file": "src/hooks/use-helpdesk.ts",
        "text": "Reply sent"
      },
      {
        "file": "src/hooks/use-helpdesk.ts",
        "text": "Marked resolved"
      },
      {
        "file": "src/hooks/use-helpdesk.ts",
        "text": ", but the worker no longer has access to see it. Contact them directly."
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "In progress"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Resolved"
      },
      {
        "file": "src/pages/SupportRequests.tsx",
        "text": "Requests from before are still listed here."
      },
      {
        "file": "src/pages/SupportRequests.tsx",
        "text": "This worker can no longer sign in to see replies — contact them directly."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "That request is already resolved."
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "That request no longer exists or isn't yours."
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Couldn't load"
      },
      {
        "file": "src/pages/Helpdesk.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/helpdesk.ts",
        "text": "You don't have access to the helpdesk."
      }
    ]
  },
  {
    "id": "broadcast-vacant-shift",
    "version": 1,
    "title": "Offer a vacant shift to workers",
    "summary": "Send a vacant shift to the workers you choose; the first to accept gets it.",
    "keywords": [
      "vacant",
      "vacant shift",
      "open shift",
      "offer",
      "broadcast",
      "fill shift",
      "offer shift"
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
    "route": "/client-management?tab=schedule",
    "when": [
      "The shift has no worker and isn't completed or cancelled. To make one, choose Add a vacant shift from the arrow beside Add Shift."
    ],
    "steps": [
      {
        "text": "Company admins: in the sidebar, open Client Management. Managers: press Ctrl+K (Cmd+K on a Mac) and choose Client Management under Navigation."
      },
      {
        "text": "In the page's menu, under Operations, click Schedule.",
        "route": "/client-management?tab=schedule"
      },
      {
        "text": "Click the shift's card in the Vacant Shift row."
      },
      {
        "text": "In the shift panel, click Broadcast."
      },
      {
        "text": "Tick the suggested workers you want to offer it to. Each shows a score, and skills gap or excluded where that applies."
      },
      {
        "text": "To offer it to someone who isn't suggested, tick Show all workers (override), then tick them in the list below."
      },
      {
        "text": "Type a Note (optional) if you want to add one."
      },
      {
        "text": "Click the Broadcast button, which now shows how many workers you ticked."
      }
    ],
    "notes": [
      "\"Offer sent to {n} worker{s}.\" — each worker gets an app notice, \"New shift offer\", that opens their Worker Portal, where they accept or decline it under Shift offers.",
      "The shift's card reads \"Offered to {n}, awaiting\", and the panel's Offers list shows each offer's status. Recent offers in the three-dot menu lists the latest offers for every shift.",
      "The first worker to accept gets the shift. Leave, double-booking and compliance are checked again when they accept."
    ],
    "errors": [
      {
        "message": "Tick at least one worker above — an offer with no recipients can't be sent.",
        "meaning": "You pointed at Broadcast while it is greyed out: it stays greyed out until you tick a worker.",
        "fix": "Tick at least one worker."
      },
      {
        "message": "No conflict-free workers suggested.",
        "meaning": "Nobody passed the checks for a suggestion.",
        "fix": "Tick Show all workers (override) and choose from the full list. The hard checks still apply when they accept."
      },
      {
        "message": "Couldn't rank workers: {reason}.",
        "meaning": "The suggestions couldn't be worked out.",
        "fix": "Tick Show all workers (override) to offer it anyway."
      },
      {
        "message": "this shift is not open for offers",
        "meaning": "The shift already has a worker, or it is cancelled, completed or locked.",
        "fix": "Close the dialog and check the shift."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/schedule.md#offer-a-vacant-shift-to-workers",
    "checks": [
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Add a vacant shift"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Add Shift"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Operations"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Schedule"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Vacant Shift"
      },
      {
        "file": "src/components/schedule/ShiftDetailSheet.tsx",
        "text": "Broadcast"
      },
      {
        "file": "src/components/schedule/BroadcastDialog.tsx",
        "text": "skills gap"
      },
      {
        "file": "src/components/schedule/BroadcastDialog.tsx",
        "text": "excluded"
      },
      {
        "file": "src/components/schedule/BroadcastDialog.tsx",
        "text": "Show all workers (override)"
      },
      {
        "file": "src/components/schedule/BroadcastDialog.tsx",
        "text": "Note (optional)"
      },
      {
        "file": "src/components/schedule/BroadcastDialog.tsx",
        "text": "Offer sent to"
      },
      {
        "file": "src/components/schedule/BroadcastDialog.tsx",
        "text": "worker"
      },
      {
        "file": "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql",
        "text": "New shift offer"
      },
      {
        "file": "src/components/schedule/ScheduleGrid.tsx",
        "text": "Offers"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Recent offers"
      },
      {
        "file": "src/components/schedule/ScheduleGrid.tsx",
        "text": "Offered to"
      },
      {
        "file": "src/components/schedule/ScheduleGrid.tsx",
        "text": ", awaiting"
      },
      {
        "file": "src/components/schedule/BroadcastDialog.tsx",
        "text": "Tick at least one worker above — an offer with no recipients can't be sent."
      },
      {
        "file": "src/components/schedule/BroadcastDialog.tsx",
        "text": "No conflict-free workers suggested."
      },
      {
        "file": "src/components/schedule/BroadcastDialog.tsx",
        "text": "Couldn't rank workers:"
      },
      {
        "file": "supabase/migrations/20260809120000_timezone_and_shift_span_fixes.sql",
        "text": "this shift is not open for offers"
      }
    ]
  },
  {
    "id": "move-shift",
    "version": 1,
    "title": "Move or reassign a shift",
    "summary": "Give a shift to another worker or move it to another day, by dragging it, with Edit, or for many shifts at once with Bulk edit.",
    "keywords": [
      "move shift",
      "reassign",
      "drag",
      "change worker",
      "bulk edit",
      "assign worker",
      "swap worker",
      "reschedule",
      "reschedule shift",
      "change shift time",
      "change shift date",
      "priced shift"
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
    "route": "/client-management?tab=schedule",
    "when": [
      "The shift is scheduled or draft, and not completed, cancelled or pay-locked.",
      "A priced shift (one with a billing item and a rate) keeps its day and hours. You can change only its worker."
    ],
    "steps": [
      {
        "text": "Company admins: in the sidebar, open Client Management. Managers: press Ctrl+K (Cmd+K on a Mac) and choose Client Management under Navigation."
      },
      {
        "text": "In the page's menu, under Operations, click Schedule.",
        "route": "/client-management?tab=schedule"
      },
      {
        "text": "To move one shift, drag its card to another worker's row, to the Vacant Shift row, or to another day. Use Staff rows to change the worker."
      },
      {
        "text": "To change the worker without dragging, click the shift and click Edit in its panel."
      },
      {
        "text": "Choose the new worker in the worker box and click Save changes."
      },
      {
        "text": "To reassign several shifts, click Bulk edit and tick the shifts."
      },
      {
        "text": "Click Assign worker, choose the worker in Choose a worker, then click Assign to and the number of shifts."
      }
    ],
    "notes": [
      "\"Moved to {worker} on {day}.\" after a drag, or \"Shift updated\" after Save changes.",
      "After Bulk edit, each shift is listed as Done, Done, with a problem or Not done, with the reason. When every shift was done cleanly, a single message says so and bulk edit closes.",
      "Moving or filling a vacant shift withdraws its pending offers. If the shift belongs to a subcontractor and had been authorised, you see \"Its subcontractor authorisation no longer covers it — it's back on the list for the support coordinator and PRTCAS to authorise {where}.\""
    ],
    "errors": [
      {
        "message": "Not moved: {reason}",
        "meaning": "The drag was refused before anything was saved. The reason follows.",
        "fix": "Read the reason in this table."
      },
      {
        "message": "Locked by a finalised pay run — it can't be moved.",
        "meaning": "The shift is in a finalised pay run.",
        "fix": "Leave it. Roster a new shift if something must change."
      },
      {
        "message": "Its pay is locked — it can't be moved.",
        "meaning": "The shift's pay is locked.",
        "fix": "Leave it."
      },
      {
        "message": "Already completed — it can't be moved.",
        "meaning": "The shift has been completed.",
        "fix": "Leave it."
      },
      {
        "message": "Cancelled — it can't be moved.",
        "meaning": "The shift is cancelled.",
        "fix": "Roster a new shift instead."
      },
      {
        "message": "This shift is {status} — only a scheduled shift can be moved. Open it to change it.",
        "meaning": "The shift is approved, in progress or in another state that can't be dragged.",
        "fix": "Open the shift to see what you can do with it."
      },
      {
        "message": "It is priced ({item}) for its day and hours — the {billingItem} and the budget hold don't follow a move.",
        "meaning": "A priced shift can't change day or time. The message goes on to say what you can do.",
        "fix": "Change only the worker, or cancel it and roster a new shift."
      },
      {
        "message": "A shift stays with its client — drop it on another day in its own row.",
        "meaning": "In Client rows you can only move a shift to another day in the same client's row.",
        "fix": "Drop it in its own row, or switch to Staff rows."
      },
      {
        "message": "The worker is on approved leave on {day}.",
        "meaning": "The worker has approved leave that day.",
        "fix": "Choose someone else, or open the shift and use Edit if you mean to roster them."
      },
      {
        "message": "The worker has marked themselves unavailable then.",
        "meaning": "The worker marked those hours unavailable.",
        "fix": "Choose someone else, or use Edit to roster them anyway."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/schedule.md#move-or-reassign-a-shift",
    "checks": [
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Operations"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Schedule"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Vacant Shift"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Staff"
      },
      {
        "file": "src/components/schedule/ShiftFormDialog.tsx",
        "text": "Edit"
      },
      {
        "file": "src/components/schedule/ShiftFormDialog.tsx",
        "text": "Save changes"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Bulk edit"
      },
      {
        "file": "src/components/schedule/BulkEditBar.tsx",
        "text": "Assign worker"
      },
      {
        "file": "src/components/schedule/ShiftFormDialog.tsx",
        "text": "Choose a worker"
      },
      {
        "file": "src/components/schedule/BulkEditBar.tsx",
        "text": "Assign to"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Moved to"
      },
      {
        "file": "src/components/schedule/ShiftFormDialog.tsx",
        "text": "Shift updated"
      },
      {
        "file": "src/components/schedule/BulkEditBar.tsx",
        "text": "Done"
      },
      {
        "file": "src/components/schedule/BulkEditBar.tsx",
        "text": "Done, with a problem"
      },
      {
        "file": "src/components/schedule/BulkEditBar.tsx",
        "text": "Not done"
      },
      {
        "file": "src/lib/schedule-actions.ts",
        "text": "Its subcontractor authorisation no longer covers it — it's back on the list for the support coordinator and PRTCAS to authorise"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Not moved:"
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "Locked by a finalised pay run — it can't be moved."
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "Its pay is locked — it can't be moved."
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "Already completed — it can't be moved."
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "Cancelled — it can't be moved."
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "This shift is"
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "— only a scheduled shift can be moved. Open it to change it."
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "It is priced ("
      },
      {
        "file": "src/lib/schedule.ts",
        "text": ") for its day and hours — the"
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "and the budget hold don't follow a move."
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "A shift stays with its client — drop it on another day in its own row."
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Client"
      },
      {
        "file": "src/lib/schedule-actions.ts",
        "text": "The worker is on approved leave on"
      },
      {
        "file": "src/lib/schedule-actions.ts",
        "text": "The worker has marked themselves unavailable then."
      }
    ]
  },
  {
    "id": "approve-shift",
    "version": 1,
    "title": "Approve a shift",
    "summary": "Mark a scheduled shift as approved once it has a worker, a billing item and a rate.",
    "keywords": [
      "approve shift",
      "approve",
      "support item",
      "rate",
      "no rate",
      "no support item",
      "shift approval"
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
    "route": "/client-management?tab=schedule",
    "when": [
      "The shift's status is Scheduled.",
      "It has a worker, a billing item and a rate. The panel says \"Not set\" next to a missing billing item."
    ],
    "steps": [
      {
        "text": "Company admins: in the sidebar, open Client Management. Managers: press Ctrl+K (Cmd+K on a Mac) and choose Client Management under Navigation."
      },
      {
        "text": "In the page's menu, under Operations, click Schedule.",
        "route": "/client-management?tab=schedule"
      },
      {
        "text": "Click the shift's card to open its panel."
      },
      {
        "text": "Click Approve. To approve several shifts, click Bulk edit, tick them, then click Approve in the bar."
      }
    ],
    "notes": [
      "\"Shift approved\" — the shift's status changes from Scheduled to Approved, and your login is recorded as the approver.",
      "An approved shift can no longer be dragged. Open it to complete it."
    ],
    "errors": [
      {
        "message": "No worker is assigned to this shift — assign one before approving.",
        "meaning": "The shift is vacant.",
        "fix": "Assign a worker first, or offer the shift."
      },
      {
        "message": "This shift has no {item} — without a {code} it cannot be claimed. Set one before approving.",
        "meaning": "The shift has no billing item, for example one generated from a template.",
        "fix": "Set its billing item with Bulk edit, then approve."
      },
      {
        "message": "This shift has no rate ($0.00) — approving it would send a claim worth nothing. Set the rate first.",
        "meaning": "The shift's rate is zero.",
        "fix": "Give the shift a billing item that has a price, then approve."
      },
      {
        "message": "It is {status}, not scheduled.",
        "meaning": "In Bulk edit, a ticked shift wasn't in the Scheduled status.",
        "fix": "Leave that shift out. Only scheduled shifts can be approved."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/schedule.md#approve-a-shift",
    "checks": [
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Operations"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Schedule"
      },
      {
        "file": "src/components/schedule/ShiftDetailSheet.tsx",
        "text": "Approve"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Bulk edit"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Shift approved"
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "No worker is assigned to this shift — assign one before approving."
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "This shift has no"
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "— without a"
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "it cannot be claimed. Set one before approving."
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "This shift has no rate ($0.00) — approving it would send a claim worth nothing. Set the rate first."
      },
      {
        "file": "src/lib/schedule-actions.ts",
        "text": "It is"
      },
      {
        "file": "src/lib/schedule-actions.ts",
        "text": ", not scheduled."
      }
    ]
  },
  {
    "id": "publish-roster-week",
    "version": 1,
    "title": "Publish next week's roster",
    "summary": "Publish a week's roster once nothing in it blocks publishing, so every rostered worker is told their week is ready.",
    "keywords": [
      "publish",
      "publish roster",
      "roster",
      "week",
      "award flags",
      "blocks publish",
      "notify workers",
      "award checks"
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
    "route": "/client-management?tab=schedule",
    "when": [
      "Nothing in the week is flagged Blocks publish. Open Award checks under the calendar to see the flags.",
      "Use the Weekly or Fortnightly view. They stop you publishing a week with nothing rostered."
    ],
    "steps": [
      {
        "text": "Company admins: in the sidebar, open Client Management. Managers: press Ctrl+K (Cmd+K on a Mac) and choose Client Management under Navigation."
      },
      {
        "text": "In the page's menu, under Operations, click Schedule.",
        "route": "/client-management?tab=schedule"
      },
      {
        "text": "Move to the week you want with the arrows or the calendar button."
      },
      {
        "text": "Open Award checks under the calendar and fix every flag marked Blocks publish: click the shift in the list to open it."
      },
      {
        "text": "Click Publish week. It reads Re-publish if the week was published before. In the Fortnightly view, click Publish and choose the week."
      }
    ],
    "notes": [
      "\"Roster published — {shifts} shifts, {workers} worker{s} notified{warnings}.\" — the week is recorded as published. On a wide screen, the time shows beside the button as \"Published {date}\".",
      "Every worker with a login who has a shift that week gets an app notice, \"Your roster is published\", that opens their Worker Portal.",
      "Warnings don't stop publishing; their number is recorded with the week.",
      "In the Daily view, Publish week isn't stopped when the week has nothing rostered, and the database doesn't refuse an empty week either. Publish from the Weekly or Fortnightly view."
    ],
    "errors": [
      {
        "message": "Fix the {n} blocking flag{s} first",
        "meaning": "Publish week is greyed out because the week still has blocking flags.",
        "fix": "Open Award checks and fix each Blocks publish flag."
      },
      {
        "message": "Fix the {n} blocking flag(s) before publishing.",
        "meaning": "The database refused to publish because blocking flags remain.",
        "fix": "Fix the flags, then publish again."
      },
      {
        "message": "Nothing rostered that week",
        "meaning": "The week has no live shifts.",
        "fix": "Roster shifts first."
      },
      {
        "message": "Only managers can publish the roster.",
        "meaning": "Your login isn't a manager or admin.",
        "fix": "Ask a manager or company admin to publish."
      },
      {
        "message": "Pick a week starting on Monday.",
        "meaning": "The week asked for didn't start on a Monday.",
        "fix": "Move to the week in the Weekly view and publish from there."
      },
      {
        "message": "Only {hours} h rest since the previous day's shift — at least 10 h is required.",
        "meaning": "Blocks publish: the worker has less than 10 hours between days.",
        "fix": "Move or reassign one of the shifts."
      },
      {
        "message": "{n} engagements on one day — a broken shift allows at most 2 breaks (3 engagements).",
        "meaning": "Blocks publish: too many separate shifts on one day.",
        "fix": "Combine or reassign shifts."
      },
      {
        "message": "The day's work spans {hours} h — a broken shift must finish within 12 h of starting.",
        "meaning": "Blocks publish: the day's first start and last finish are more than 12 hours apart.",
        "fix": "Move or reassign a shift."
      },
      {
        "message": "Worker has approved leave this day.",
        "meaning": "Blocks publish: the worker is on approved leave.",
        "fix": "Reassign the shift."
      },
      {
        "message": "Overlaps this worker's {day} shift {start}–{end}{client} — a worker can only be on one shift at a time.",
        "meaning": "Blocks publish: the worker is double-booked.",
        "fix": "Move or reassign one of the shifts."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/schedule.md#publish-next-weeks-roster",
    "checks": [
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Blocks publish"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Award checks"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Weekly"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Fortnightly"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Operations"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Schedule"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Publish week"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Re-publish"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Publish"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Roster published —"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "shifts,"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "worker"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "notified"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Published"
      },
      {
        "file": "supabase/migrations/20260927110000_roster_flags_publish.sql",
        "text": "Your roster is published"
      },
      {
        "file": "src/lib/schedule.ts",
        "text": "Daily"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Fix the"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "blocking flag"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "first"
      },
      {
        "file": "src/lib/roster.ts",
        "text": "Fix the"
      },
      {
        "file": "src/lib/roster.ts",
        "text": "blocking flag(s) before publishing."
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Nothing rostered that week"
      },
      {
        "file": "src/lib/roster.ts",
        "text": "Only managers can publish the roster."
      },
      {
        "file": "src/lib/roster.ts",
        "text": "Pick a week starting on Monday."
      },
      {
        "file": "supabase/migrations/20260927110000_roster_flags_publish.sql",
        "text": "Only"
      },
      {
        "file": "supabase/migrations/20260927110000_roster_flags_publish.sql",
        "text": "h rest since the previous day’s shift — at least 10 h is required."
      },
      {
        "file": "supabase/migrations/20260927110000_roster_flags_publish.sql",
        "text": "engagements on one day — a broken shift allows at most 2 breaks (3 engagements)."
      },
      {
        "file": "supabase/migrations/20260927110000_roster_flags_publish.sql",
        "text": "The day’s work spans"
      },
      {
        "file": "supabase/migrations/20260927110000_roster_flags_publish.sql",
        "text": "h — a broken shift must finish within 12 h of starting."
      },
      {
        "file": "supabase/migrations/20260927110000_roster_flags_publish.sql",
        "text": "Worker has approved leave this day."
      },
      {
        "file": "supabase/migrations/20261028100000_worker_shift_guards.sql",
        "text": "Overlaps this worker’s"
      },
      {
        "file": "supabase/migrations/20261028100000_worker_shift_guards.sql",
        "text": "shift"
      },
      {
        "file": "supabase/migrations/20261028100000_worker_shift_guards.sql",
        "text": "— a worker can only be on one shift at a time."
      }
    ]
  },
  {
    "id": "roster-templates",
    "version": 1,
    "title": "Fill a week from roster templates",
    "summary": "Create a week's shifts from a repeating pattern instead of adding them one by one.",
    "keywords": [
      "template",
      "roster template",
      "repeat",
      "recurring roster",
      "generate week",
      "copy week",
      "pattern"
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
    "route": "/client-management?tab=schedule",
    "when": [
      "Move the Schedule to the week you want to fill. Generate fills that week, and it must be this week or a later one.",
      "Give every template shift a client. The form marks the client as optional, but the database needs a client on every shift, so a template shift without one stops Generate."
    ],
    "steps": [
      {
        "text": "Company admins: in the sidebar, open Client Management. Managers: press Ctrl+K (Cmd+K on a Mac) and choose Client Management under Navigation."
      },
      {
        "text": "In the page's menu, under Operations, click Schedule.",
        "route": "/client-management?tab=schedule"
      },
      {
        "text": "Move to the week you want to fill."
      },
      {
        "text": "Click the arrow beside Add Shift and choose Templates — generate the week of, which ends with the Monday of the week on screen."
      },
      {
        "text": "To start a new pattern, click New Template, type a Name, choose the Recurrence and click Create."
      },
      {
        "text": "Choose the template in Select template."
      },
      {
        "text": "Click Add Shift to add a shift to the template."
      },
      {
        "text": "In Add Template Shift, set the Day of Week, Start Time and End Time, choose the client and a Worker, then click Add Shift."
      },
      {
        "text": "Click Generate This Week. For another week it reads Generate week of and that week's Monday."
      }
    ],
    "notes": [
      "\"{n} shift{s} generated for {week}\" — the shifts appear on the Schedule as scheduled shifts.",
      "\"Set each shift's billing item before it is completed — generated shifts have no support item or rate yet.\" Use Bulk edit to set it.",
      "If some template shifts clash with the worker's other shifts, you see \"{n} shift{s} generated for {week}; {m} left out\", with the reason for each one left out.",
      "A template's Recurrence is saved and shown, but nothing uses it: generating always fills just the week on screen. Generate each week you need.",
      "The client box in Add Template Shift says \"Optional\", but every template shift needs a client. One without a client makes generating fail for the whole week, so choose a client for every template shift."
    ],
    "errors": [
      {
        "message": "That week has passed — templates only generate into this week or a later one.",
        "meaning": "The week on screen is in the past.",
        "fix": "Move to this week or a later one."
      },
      {
        "message": "{worker}, {when}: overlaps another row of this template",
        "meaning": "Two shifts in the template give the same worker overlapping hours. That shift was left out.",
        "fix": "Fix the template, or roster that shift by hand."
      },
      {
        "message": "{when}: start and end time are the same",
        "meaning": "A template shift starts and ends at the same time. It was left out.",
        "fix": "Remove it from the template and add it again with the right times."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/schedule.md#fill-a-week-from-roster-templates",
    "checks": [
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Operations"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Schedule"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Add Shift"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Templates — generate the week of"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "New Template"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "Name"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "Recurrence"
      },
      {
        "file": "src/components/schedule/ShiftFormDialog.tsx",
        "text": "Create"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "Select template"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "Add Template Shift"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "Day of Week"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "Start Time"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "End Time"
      },
      {
        "file": "src/components/schedule/ScheduleGrid.tsx",
        "text": "Worker"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "Generate This Week"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "shift"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "generated for"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Bulk edit"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "Set each shift's billing item before it is completed — generated shifts have no support item or rate yet."
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "left out"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "Optional"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": "That week has passed — templates only generate into this week or a later one."
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": ": overlaps another row of this template"
      },
      {
        "file": "src/components/client-management/RosteringTab.tsx",
        "text": ": start and end time are the same"
      }
    ]
  },
  {
    "id": "resolve-shift-alerts",
    "version": 1,
    "title": "Resolve shift alerts and approve extra hours",
    "summary": "Clear the open shift alerts in your organisation, and approve extra time a worker recorded beyond the roster.",
    "keywords": [
      "alerts",
      "shift alerts",
      "overrun",
      "extra hours",
      "late check out",
      "resolve alert",
      "overtime",
      "approve overtime",
      "over rostered hours",
      "worked over rostered hours",
      "hours capped",
      "paid hours capped"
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
    "route": "/client-management?tab=schedule",
    "when": [
      "The Alerts button on the Schedule shows how many alerts are open. It turns red when there are any."
    ],
    "steps": [
      {
        "text": "Company admins: in the sidebar, open Client Management. Managers: press Ctrl+K (Cmd+K on a Mac) and choose Client Management under Navigation."
      },
      {
        "text": "In the page's menu, under Operations, click Schedule.",
        "route": "/client-management?tab=schedule"
      },
      {
        "text": "Click Alerts to open Alerts and offers on the Shift alerts tab."
      },
      {
        "text": "For an alert titled Hours over the roster — approval needed, click Approve extra hours."
      },
      {
        "text": "For any other alert, click Resolve."
      },
      {
        "text": "Type at least 10 characters in the resolution notes and click Resolve."
      }
    ],
    "notes": [
      "\"Extra time approved — pay uses the recorded hours.\" — the worker's recorded hours replace the rostered hours on their attendance, and the alert is resolved.",
      "\"Alert resolved\" — the alert moves from Open to Resolved, with your notes.",
      "Show on schedule on an alert takes you to its shift on the calendar.",
      "The message after Approve extra hours also says billing stays at the rostered hours. It doesn't: a shift billed after you approve bills the approved hours."
    ],
    "errors": [
      {
        "message": "Nothing left to approve on this shift.",
        "meaning": "The extra time was already approved, or there is no held figure to approve.",
        "fix": "Resolve the alert instead if it is still open."
      },
      {
        "message": "Couldn't load alerts: {reason}",
        "meaning": "The alerts couldn't be read.",
        "fix": "Reload the page."
      },
      {
        "message": "No open alerts — all clear!",
        "meaning": "There are no open alerts.",
        "fix": "Nothing to do."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/schedule.md#resolve-shift-alerts-and-approve-extra-hours",
    "checks": [
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Alerts"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Operations"
      },
      {
        "file": "src/components/schedule/ScheduleView.tsx",
        "text": "Schedule"
      },
      {
        "file": "src/components/schedule/AlertsSheet.tsx",
        "text": "Alerts and offers"
      },
      {
        "file": "src/components/schedule/AlertsSheet.tsx",
        "text": "Shift alerts"
      },
      {
        "file": "src/components/ShiftAlertsManager.tsx",
        "text": "Approve extra hours"
      },
      {
        "file": "src/components/schedule/ShiftFormDialog.tsx",
        "text": "Resolve"
      },
      {
        "file": "src/components/ShiftAlertsManager.tsx",
        "text": "Extra time approved — pay uses the recorded hours."
      },
      {
        "file": "src/components/schedule/ShiftDetailSheet.tsx",
        "text": "Open"
      },
      {
        "file": "src/components/ShiftAlertsManager.tsx",
        "text": "Resolved"
      },
      {
        "file": "src/components/ShiftAlertsManager.tsx",
        "text": "Alert resolved"
      },
      {
        "file": "src/components/ShiftAlertsManager.tsx",
        "text": "Show on schedule"
      },
      {
        "file": "src/components/ShiftAlertsManager.tsx",
        "text": "Nothing left to approve on this shift."
      },
      {
        "file": "src/components/ShiftAlertsManager.tsx",
        "text": "Couldn't load alerts:"
      },
      {
        "file": "src/components/ShiftAlertsManager.tsx",
        "text": "No open alerts — all clear!"
      }
    ]
  },
  {
    "id": "approve-shift-swap",
    "version": 1,
    "title": "Approve a shift swap",
    "summary": "Approve or decline a shift swap two workers have agreed on their phones.",
    "keywords": [
      "swap",
      "shift swap",
      "exchange shift",
      "swap request",
      "decline swap",
      "roster builder"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "planning"
    ],
    "surface": "desktop",
    "route": "/ops/roster",
    "when": [
      "A worker asked a named colleague on their phone, and the colleague accepted."
    ],
    "steps": [
      {
        "text": "Open Roster builder. Managers: in the sidebar under Care Operations. Company admins: from the Shift swap to approve notification.",
        "route": "/ops/roster"
      },
      {
        "text": "In the shift swap requests panel above the calendar, read the request: who asks whom to take which shift, and any shift given in return."
      },
      {
        "text": "Click Approve to make the swap."
      },
      {
        "text": "To refuse it instead, click Decline."
      },
      {
        "text": "Type the reason (the workers see it) and click Decline swap."
      }
    ],
    "notes": [
      "\"Swap approved, roster updated\" — the shift (and any shift given in return) moves to the other worker on the calendar.",
      "\"Swap declined\" — the roster doesn't change.",
      "Both workers get an app notice, and a text where one can be sent. Recent outcomes shows how each worker was told.",
      "Company admins and platform admins have no sidebar link to Roster builder, the only page where shift swaps are decided. Open the Shift swap to approve notification, or use this guide's Take me there link."
    ],
    "errors": [
      {
        "message": "Can't approve: {reason}",
        "meaning": "Something would stop the swap now, such as leave, a clash, compliance, or the shift having changed. Approve is greyed out.",
        "fix": "Decline it with a reason, or fix the cause and reload."
      },
      {
        "message": "This request has already been answered or decided.",
        "meaning": "Someone else decided it, or the worker cancelled it.",
        "fix": "Reload the page."
      },
      {
        "message": "Give a reason when declining.",
        "meaning": "The reason is shorter than 3 characters.",
        "fix": "Type a longer reason."
      },
      {
        "message": "You don't have permission to do that.",
        "meaning": "Your login isn't a manager or admin of this organisation.",
        "fix": "Ask a manager or company admin."
      },
      {
        "message": "Nothing to decide. Requests appear here once the named colleague accepts on their phone.",
        "meaning": "There are no requests waiting for you.",
        "fix": "Nothing to do."
      }
    ],
    "doc": "docs/platform/staff-admin/operations/schedule.md#approve-a-shift-swap",
    "checks": [
      {
        "file": "src/components/schedule/ScheduleGrid.tsx",
        "text": "Roster builder"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Care Operations"
      },
      {
        "file": "src/components/schedule/ShiftDetailSheet.tsx",
        "text": "Approve"
      },
      {
        "file": "src/components/provider/ShiftSwapRequests.tsx",
        "text": "Decline"
      },
      {
        "file": "src/components/provider/ShiftSwapRequests.tsx",
        "text": "Decline swap"
      },
      {
        "file": "src/components/provider/ShiftSwapRequests.tsx",
        "text": "Swap approved, roster updated"
      },
      {
        "file": "src/components/provider/ShiftSwapRequests.tsx",
        "text": "Swap declined"
      },
      {
        "file": "src/components/provider/ShiftSwapRequests.tsx",
        "text": "Recent outcomes"
      },
      {
        "file": "src/components/provider/ShiftSwapRequests.tsx",
        "text": "Can’t approve:"
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "This request has already been answered or decided."
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "Give a reason when declining."
      },
      {
        "file": "src/lib/shift-swap.ts",
        "text": "You don't have permission to do that."
      },
      {
        "file": "src/components/provider/ShiftSwapRequests.tsx",
        "text": "Nothing to decide. Requests appear here once the named colleague accepts on their phone."
      }
    ]
  }
];
