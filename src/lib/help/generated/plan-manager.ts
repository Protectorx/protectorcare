// GENERATED FILE — do not edit. Built from docs/platform/plan-manager/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- plan-manager
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "pm-approve-invoice",
    "version": 1,
    "title": "Approve, query or reject an invoice",
    "summary": "Decide what happens to a provider invoice on the Claims board: approve it so it can be claimed and paid, query it, or reject it.",
    "keywords": [
      "approve invoice",
      "query",
      "reject",
      "affiliated",
      "disclosure",
      "claims board",
      "subcontractor",
      "prtcas",
      "send back",
      "bill via prtcas"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "claims",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=claims",
    "when": [
      "The invoice's card is in Awaiting Approval, or in Exceptions with the tag \"Queried with provider\".",
      "Check the card's tags: \"Plan funds ✓\" or \"Plan funds short\" compares the invoice with what is left across the participant's current budgets, and \"Coordinator released ✓\" or \"Not yet released by the coordinator\" shows whether their support coordinator has released the shifts behind it.",
      "Open Validation first if the card says some lines failed validation. Neither the tags nor failed lines stop you approving."
    ],
    "steps": [
      {
        "text": "Open Claims board.",
        "route": "/entity?s=claims"
      },
      {
        "text": "Find the invoice's card in Awaiting Approval, or a queried card in Exceptions."
      },
      {
        "text": "To approve it, click Approve."
      },
      {
        "text": "If Affiliated provider — disclosure required opens, type why this provider is in the participant's interest (at least 20 characters), then click Approve with disclosure."
      },
      {
        "text": "To query it instead, click Query, type what needs checking in Reason, then click Query invoice."
      },
      {
        "text": "To reject it, click Reject. The box says \"The invoice won’t be paid or claimed. Say why — the reason is kept on the record.\" Type why in Reason, then click Reject invoice."
      },
      {
        "text": "If the card carries the tag \"PRTCAS subcontractor — must bill through PRTCAS\", it can't be approved: click Send back — bill via PRTCAS instead."
      }
    ],
    "notes": [
      "\"Decision recorded\" — an approved invoice moves to Ready for Claim with the tag \"Approved — draft claim\" (or \"Provider paid — claim NDIA\"), ready for Draft claim.",
      "A queried invoice moves to Exceptions with the tag \"Queried with provider\". ProtectorCare doesn't send your reason to the provider, so contact them yourself. You can approve or reject the invoice later from the same card.",
      "\"Decision recorded\" — a rejected invoice moves to Exceptions with the tag \"Rejected\". The card has no button, so a rejection can't be undone.",
      "ProtectorCare doesn't tell the provider about a query, although the card's tag reads \"Queried with provider\" and the Query box says the invoice waits \"until the provider answers\". Contact the provider yourself.",
      "The Affiliated provider — disclosure required box says your reason \"is logged as a conflict-of-interest disclosure\". It is saved only as the reason on the decision, with your login and the time.",
      "Invoices entered through Invoice intake are never linked to a provider record, so they never ask for the affiliated-provider disclosure, even when the provider is affiliated with the umbrella. Check the provider yourself before you approve."
    ],
    "errors": [
      {
        "message": "not authorised for this invoice",
        "meaning": "You are no longer an active owner or admin of the firm, or the participant is no longer actively engaged with your firm.",
        "fix": "Ask your firm's owner to check your role. If the participant is no longer with your firm, contact ProtectorCare about the invoice."
      },
      {
        "message": "This provider is a PRTCAS subcontractor — it must bill through PRTCAS, so this invoice can’t be approved, paid or claimed. Send it back.",
        "meaning": "The provider is a PRTCAS subcontractor, so the invoice must come through PRTCAS.",
        "fix": "Refresh the page, then click Send back — bill via PRTCAS on the card."
      },
      {
        "message": "No plan-management business is linked to your account.",
        "meaning": "Your login has no active membership of an active plan-management firm.",
        "fix": "Contact ProtectorCare."
      }
    ],
    "doc": "docs/platform/plan-manager/claims-board-validation-and-risk.md#approve-query-or-reject-an-invoice",
    "checks": [
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Awaiting Approval"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Exceptions"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Validation"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Claims board"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Approve"
      },
      {
        "file": "src/pages/EntityPortal.tsx",
        "text": "Affiliated provider — disclosure required"
      },
      {
        "file": "src/pages/EntityPortal.tsx",
        "text": "Approve with disclosure"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Query"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Reason"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Query invoice"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Reject"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Reject invoice"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Send back — bill via PRTCAS"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Ready for Claim"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Draft claim"
      },
      {
        "file": "src/pages/EntityPortal.tsx",
        "text": "Decision recorded"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "Approved — draft claim"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "Provider paid — claim NDIA"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "Queried with provider"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "Rejected"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "until the provider answers"
      },
      {
        "file": "src/pages/EntityPortal.tsx",
        "text": "is logged as a conflict-of-interest disclosure"
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Invoice intake"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "not authorised for this invoice"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "This provider is a PRTCAS subcontractor — it must bill through PRTCAS, so this invoice can’t be approved, paid or claimed. Send it back."
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "No plan-management business is linked to your account."
      }
    ]
  },
  {
    "id": "pm-validation-results",
    "version": 1,
    "title": "Read validation results",
    "summary": "Check each invoice line under review against the NDIS support catalogue and price limits before you approve or claim it.",
    "keywords": [
      "validation",
      "price cap",
      "over limit",
      "unknown item",
      "support item",
      "price limit"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "validation",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=validation",
    "when": [
      "Lines appear for invoices waiting for your decision, and for invoices decided in the last 30 days, while the participant is still engaged with your firm.",
      "In the rail, the number beside Validation counts invoices waiting for your decision that have at least one failed line."
    ],
    "steps": [
      {
        "text": "Open Validation.",
        "route": "/entity?s=validation"
      },
      {
        "text": "Read the Result of each line. Lines that fail are listed first."
      },
      {
        "text": "For a failed line, read the hint under the result and do what it says."
      },
      {
        "text": "Go back to Claims board to approve, query or reject the invoice.",
        "route": "/entity?s=claims"
      }
    ],
    "notes": [
      "\"Fail — over price cap\" — the unit price is above the price limit for the service date. The hint says \"Ask the provider to reissue at or below the limit, or check a quote was agreed.\"",
      "\"Fail — unknown item\" — the support item number isn't in the catalogue on the service date. The hint says \"The support item isn’t in the NDIS catalogue for that date — check the number and service date.\"",
      "\"Fail — no support item\" — the line has no support item number. The hint says \"Add the NDIS support item number before claiming.\""
    ],
    "errors": [
      {
        "message": "Couldn’t run validation: {message}",
        "meaning": "The check couldn't run.",
        "fix": "Refresh the page. If it keeps happening, contact ProtectorCare."
      }
    ],
    "doc": "docs/platform/plan-manager/claims-board-validation-and-risk.md#read-validation-results",
    "checks": [
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Validation"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Result"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Claims board"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Fail — over price cap"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Ask the provider to reissue at or below the limit, or check a quote was agreed."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Fail — unknown item"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "The support item isn’t in the NDIS catalogue for that date — check the number and service date."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Fail — no support item"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Add the NDIS support item number before claiming."
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Couldn’t run validation:"
      }
    ]
  },
  {
    "id": "pm-risk-review",
    "version": 1,
    "title": "Hold or clear a risk-flagged invoice",
    "summary": "Review invoices that have a risk score, then hold one and query the provider, or clear the flag.",
    "keywords": [
      "risk score",
      "flagged",
      "hold invoice",
      "fraud",
      "risk review",
      "manifest"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "risk",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=risk",
    "when": [
      "An invoice is listed while it waits for your decision, or is approved but not yet claimed or in a payment run, if it reached your firm in the last 120 days and its score is above 0.",
      "Hold & query provider appears only on cards with a score of 50 or more (tag \"Hold suggested\"). Below 50 the tag is \"Low\" and you can only clear the flag.",
      "In the rail, the number beside Risk review counts the flags with a score of 50 or more."
    ],
    "steps": [
      {
        "text": "Open Risk review.",
        "route": "/entity?s=risk"
      },
      {
        "text": "Read the card: the risk score out of 100, the tag, and the evidence manifest under the invoice details."
      },
      {
        "text": "To hold an invoice with a score of 50 or more, click Hold & query provider."
      },
      {
        "text": "If you want to, type a question in Your question for the provider (optional), then click Hold & query."
      },
      {
        "text": "To clear the flag instead, click Clear flag (or Clear on a card with a score under 50)."
      }
    ],
    "notes": [
      "\"Held — the invoice is queried with the manifest and the provider has been notified\" — the invoice was raised in ProtectorCare, so the managers of the organisation that raised it get a notification. On the Claims board it moves to Exceptions with the tag \"Queried with provider\".",
      "\"Held — the invoice is queried with the manifest. This provider isn’t on the platform: send them the query yourself.\" — the invoice came in by upload or email, so nobody is notified. Send the query to the provider yourself.",
      "\"Flag cleared — noted in the audit log\" — the card leaves the list. It comes back only if the invoice's score rises above the score you cleared it at."
    ],
    "errors": [
      {
        "message": "This invoice is no longer flagged — refresh the list.",
        "meaning": "Since the list loaded, the invoice was decided, claimed, put in a payment run or reviewed, or its score fell to 0.",
        "fix": "Refresh the page."
      },
      {
        "message": "Couldn’t load risk flags.",
        "meaning": "The list couldn't be loaded.",
        "fix": "Refresh the page. If it keeps happening, contact ProtectorCare."
      },
      {
        "message": "Only your firm’s owners and admins can claim.",
        "meaning": "The server's owner-or-admin check failed: your role in the firm changed, or the firm is no longer active. The message talks about claiming, but it is the same check.",
        "fix": "Ask your firm's owner to check your role."
      }
    ],
    "doc": "docs/platform/plan-manager/claims-board-validation-and-risk.md#hold-or-clear-a-risk-flagged-invoice",
    "checks": [
      {
        "file": "src/components/entities/pm/PmRiskSection.tsx",
        "text": "Hold & query provider"
      },
      {
        "file": "src/components/entities/pm/PmRiskSection.tsx",
        "text": "Risk review"
      },
      {
        "file": "src/components/entities/pm/PmRiskSection.tsx",
        "text": "Your question for the provider (optional)"
      },
      {
        "file": "src/components/entities/pm/PmRiskSection.tsx",
        "text": "Hold & query"
      },
      {
        "file": "src/components/entities/pm/PmRiskSection.tsx",
        "text": "Clear flag"
      },
      {
        "file": "src/components/entities/pm/PmRiskSection.tsx",
        "text": "Clear"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Claims board"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Exceptions"
      },
      {
        "file": "src/hooks/use-pm-design.ts",
        "text": "Held — the invoice is queried with the manifest and the provider has been notified"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "Queried with provider"
      },
      {
        "file": "src/hooks/use-pm-design.ts",
        "text": "Held — the invoice is queried with the manifest. This provider isn’t on the platform: send them the query yourself."
      },
      {
        "file": "src/hooks/use-pm-design.ts",
        "text": "Flag cleared — noted in the audit log"
      },
      {
        "file": "src/hooks/use-pm-design.ts",
        "text": "This invoice is no longer flagged — refresh the list."
      },
      {
        "file": "src/components/entities/pm/PmRiskSection.tsx",
        "text": "Couldn’t load risk flags."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Only your firm’s owners and admins can claim."
      }
    ]
  },
  {
    "id": "pm-upload-invoice",
    "version": 1,
    "title": "Add a provider invoice by upload or email",
    "summary": "Get a provider's invoice into ProtectorCare by uploading the PDF or photo, or by having providers email it to your firm's intake address.",
    "keywords": [
      "upload invoice",
      "email invoice",
      "intake address",
      "add invoice",
      "attach invoice",
      "pdf invoice",
      "intake email",
      "invoice intake"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "invoices",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=invoices",
    "when": [
      "Have the invoice as a PDF, JPG, PNG or WEBP file of 15 MB or less.",
      "You can add an invoice before the participant has engaged your firm, but you can't enter it until they have."
    ],
    "steps": [
      {
        "text": "Open Invoice intake.",
        "route": "/entity?s=invoices"
      },
      {
        "text": "Click Add invoice."
      },
      {
        "text": "Choose the invoice file on your computer or phone."
      },
      {
        "text": "Wait while the file uploads and is read. The button shows a spinner until it has finished."
      },
      {
        "text": "If an intake address is shown above the list, click Copy beside it and send it to your providers so they can email their invoices instead."
      }
    ],
    "notes": [
      "\"Invoice received\" — a new card for the invoice appears at the top of the list, tagged Received.",
      "\"Details read from the document — please check them.\" — the reader filled in what it could and the card is tagged Extracted — review. The card's last line lists what was found: the line items against their price limits, the ABN, the invoice number and the total, each marked ✓ or missing.",
      "\"Automatic reading isn’t set up — enter the invoice details yourself.\" or \"The document couldn’t be read automatically. Enter the details yourself.\" — the invoice was still added. The card stays Received and you type the details when you check it.",
      "An emailed invoice can be opened or read only after malware scanning has passed it. If no malware scanner is set up for the platform, the scan never passes and emailed documents stay closed. Until you know emailed invoices open, keep uploading invoices with Add invoice, and tell Protector & Care if an emailed one keeps waiting."
    ],
    "errors": [
      {
        "message": "That file is larger than 15 MB. Please attach a smaller copy.",
        "meaning": "The file is over 15 MB, so nothing was uploaded.",
        "fix": "Save a smaller copy of the invoice and add it again."
      },
      {
        "message": "The invoice couldn’t be uploaded. Please try again.",
        "meaning": "The file couldn't be stored. The card may already have been made before the file failed.",
        "fix": "Try again. If a card with no document is left in the list, reject it (see Reject an invoice at intake)."
      },
      {
        "message": "Not an administrator of this plan management entity",
        "meaning": "Your login is no longer an active owner or admin of the firm, for example because your role changed after the page opened.",
        "fix": "Refresh the page. If Invoice intake has gone from your sections, ask your firm's owner."
      },
      {
        "message": "{message} — the server could not be reached. Check your connection and try again.",
        "meaning": "The message starts \"Couldn’t read the document\". The invoice was uploaded, but the reader couldn't be reached.",
        "fix": "Check your connection, then click Read again on the card, or type the details yourself when you check it."
      },
      {
        "message": "Document is too large to read automatically — enter the details manually.",
        "meaning": "The invoice was uploaded, but the reader only reads documents up to 8 MB.",
        "fix": "Type the details yourself when you check the invoice."
      },
      {
        "message": "Only your firm’s owners and admins can read invoices in this intake.",
        "meaning": "The reader refused because your login isn't an active owner or admin of the firm.",
        "fix": "Refresh the page. If it keeps happening, ask your firm's owner."
      }
    ],
    "doc": "docs/platform/plan-manager/invoice-intake.md#add-a-provider-invoice-by-upload-or-email",
    "checks": [
      {
        "file": "src/lib/pm-intake-read.ts",
        "text": "Invoice intake"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Add invoice"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Copy"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Received"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Invoice received"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Extracted — review"
      },
      {
        "file": "src/lib/pm-intake-read.ts",
        "text": "Details read from the document — please check them."
      },
      {
        "file": "src/lib/pm-intake-read.ts",
        "text": "Automatic reading isn’t set up — enter the invoice details yourself."
      },
      {
        "file": "src/lib/pm-intake-read.ts",
        "text": "The document couldn’t be read automatically. Enter the details yourself."
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "That file is larger than 15 MB. Please attach a smaller copy."
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "The invoice couldn’t be uploaded. Please try again."
      },
      {
        "file": "supabase/migrations/20260806100000_pm_invoice_intake.sql",
        "text": "Not an administrator of this plan management entity"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "— the server could not be reached. Check your connection and try again."
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Read again"
      },
      {
        "file": "supabase/functions/extract-provider-invoice/index.ts",
        "text": "Document is too large to read automatically — enter the details manually."
      },
      {
        "file": "src/lib/pm-intake-read.ts",
        "text": "Only your firm’s owners and admins can read invoices in this intake."
      }
    ]
  },
  {
    "id": "pm-enter-invoice",
    "version": 1,
    "title": "Check and enter a provider invoice",
    "summary": "Check every figure on a received invoice against the document, then enter it so it goes onto the Claims board for approval.",
    "keywords": [
      "invoice",
      "enter",
      "check",
      "provider invoice",
      "lines",
      "gst",
      "duplicate",
      "enter invoice",
      "line items"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "invoices",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=invoices",
    "when": [
      "The participant must have engaged your firm for plan management. Only those participants are listed in Participant.",
      "To have the invoice beside you, click Open PDF (or Open document for a photo) on its card. It opens in a new tab.",
      "If the card says \"sender not verified\", check the invoice and the provider's bank details with the provider directly before it is paid."
    ],
    "steps": [
      {
        "text": "Open Invoice intake.",
        "route": "/entity?s=invoices"
      },
      {
        "text": "On the invoice's card, click Add to claims board. If the card shows Review flagged lines or Check details instead, click that."
      },
      {
        "text": "In Check the invoice before entering it, choose who the invoice is for in Participant."
      },
      {
        "text": "Check Provider, Provider ABN, Invoice number, Invoice date, Due date, Total (inc. GST) and GST against the document, and correct anything that is wrong."
      },
      {
        "text": "Under Lines (before GST), check each line's support item, service date, quantity and unit price, and fill in anything marked \"To confirm\"."
      },
      {
        "text": "Click Add line for each charged line that is missing."
      },
      {
        "text": "Check that the sum under the lines ends in ✓ rather than \"must match\"."
      },
      {
        "text": "Click Enter invoice."
      }
    ],
    "notes": [
      "\"Added to the claims board — {lines}, all within the price limits\" — the invoice is on the Claims board under Awaiting Approval, and its card here is tagged On claims board.",
      "\"Added to the claims board — {lines} failed validation (see Validation).\" — the invoice is on the Claims board, but some lines have no support item, an item that isn't in the price list on that date, or a price over the limit. Validation shows which.",
      "Owners and admins of your firm get the notification \"New invoice to review\", which opens the Claims board."
    ],
    "errors": [
      {
        "message": "This provider has already sent an invoice with this number (same ABN, or the same provider name when there’s no ABN), and it has already been received or entered. A re-sent invoice can’t be paid twice, so nothing was entered.",
        "meaning": "Your firm already has an invoice from this provider with this number.",
        "fix": "If it is a copy, dismiss it (see Dismiss a duplicate copy). If the ABN or number was typed or read wrongly, correct it and click Enter invoice again."
      },
      {
        "message": "The sender {email} couldn’t be verified — anyone can put a provider’s address on an email.",
        "meaning": "The emailed invoice's sending domain didn't pass the mail service's check, so the sender could be someone pretending to be the provider.",
        "fix": "Check the invoice and the provider's bank details with the provider directly before it is paid."
      },
      {
        "message": "No participants have engaged you for plan management yet, so there is nobody to bill this to.",
        "meaning": "Nobody is listed in Participant, because no participant has an active plan-management engagement with your firm.",
        "fix": "Onboard the client in Onboard client. You can enter their invoices once the provider has confirmed the request."
      },
      {
        "message": "This participant hasn’t engaged your firm for plan management.",
        "meaning": "The participant's engagement with your firm isn't active, for example because it ended after the page opened.",
        "fix": "Refresh the page and check the participant."
      },
      {
        "message": "An ABN has 11 digits.",
        "meaning": "The provider ABN has more or fewer than 11 digits. Spaces don't count.",
        "fix": "Correct the ABN, or clear the box if the invoice has none."
      },
      {
        "message": "The due date is before the invoice date.",
        "meaning": "The due date is earlier than the invoice date.",
        "fix": "Correct one of the dates."
      },
      {
        "message": "Check the total and GST — the total must be more than zero and at least the GST.",
        "meaning": "The GST is below zero or more than the total.",
        "fix": "Correct the total or the GST."
      },
      {
        "message": "An invoice can have at most 100 lines here.",
        "meaning": "The invoice has more than 100 lines.",
        "fix": "Contact Protector & Care."
      },
      {
        "message": "This invoice has already been entered.",
        "meaning": "Someone else in your firm entered it after your page opened.",
        "fix": "Refresh the page. The invoice is already on the Claims board."
      },
      {
        "message": "This invoice was rejected at intake.",
        "meaning": "Someone else in your firm rejected it after your page opened.",
        "fix": "Refresh the page."
      },
      {
        "message": "Only your firm’s owners and admins can do this.",
        "meaning": "Your login is no longer an active owner or admin of the firm.",
        "fix": "Refresh the page. If Invoice intake has gone, ask your firm's owner."
      },
      {
        "message": "Couldn’t load your participants: {message}",
        "meaning": "The list of participants didn't load.",
        "fix": "Close the box, refresh the page and try again."
      }
    ],
    "doc": "docs/platform/plan-manager/invoice-intake.md#check-and-enter-a-provider-invoice",
    "checks": [
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Participant"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Open"
      },
      {
        "file": "src/lib/pm-intake-read.ts",
        "text": "Invoice intake"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Add to claims board"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Review flagged lines"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Check details"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Check the invoice before entering it"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Provider"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Provider ABN"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Invoice number"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Invoice date"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Due date"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Total (inc. GST)"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "GST"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Lines (before GST)"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Add line"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Enter invoice"
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Claims board"
      },
      {
        "file": "src/lib/pm-intake-lines.ts",
        "text": "Awaiting Approval"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "On claims board"
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "Added to the claims board —"
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": ", all within the price limits"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Validation"
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "failed validation (see Validation)."
      },
      {
        "file": "supabase/migrations/20260926120000_pm_workspace.sql",
        "text": "New invoice to review"
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "This provider has already sent an invoice with this number (same ABN, or the same provider name when there’s no ABN), and it has already been received or entered. A re-sent invoice can’t be paid twice, so nothing was entered."
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "The sender"
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "couldn’t be verified — anyone can put a provider’s address on an email."
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "No participants have engaged you for plan management yet, so there is nobody to bill this to."
      },
      {
        "file": "src/lib/entity-sections.ts",
        "text": "Onboard client"
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "This participant hasn’t engaged your firm for plan management."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "An ABN has 11 digits."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "The due date is before the invoice date."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "Check the total and GST — the total must be more than zero and at least the GST."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "An invoice can have at most 100 lines here."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "This invoice has already been entered."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "This invoice was rejected at intake."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "Only your firm’s owners and admins can do this."
      },
      {
        "file": "src/components/entities/PmInvoiceIntakePanel.tsx",
        "text": "Couldn’t load your participants:"
      }
    ]
  },
  {
    "id": "pm-draft-ndia-claim",
    "version": 1,
    "title": "Draft an NDIA claim from an approved invoice",
    "summary": "Turn an approved provider invoice into NDIA claim lines, one per support item and delivery period, checked against the NDIS price limits.",
    "keywords": [
      "draft claim",
      "claim ndia",
      "ndia claim",
      "claim lines",
      "support item",
      "price limit",
      "ready for claim"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "claims",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=claims",
    "when": [
      "The invoice is approved: its card is in Ready for Claim with the tag Approved — draft claim or Provider paid — claim NDIA.",
      "The participant is still engaged with your firm for plan management.",
      "You know the NDIS support item number for each support on the invoice."
    ],
    "steps": [
      {
        "text": "Open the Claims board.",
        "route": "/entity?s=claims"
      },
      {
        "text": "On the invoice's card in Ready for Claim, click Draft claim."
      },
      {
        "text": "In Claim from the NDIA, check each line the dialog started from the invoice: Support item, From, To, Measured in (Hours or Quantity), Unit price, Location and GST."
      },
      {
        "text": "Lower the Unit price of any line whose hint under it says the line is over the price limit."
      },
      {
        "text": "To claim a support the invoice's lines don't show, click Add line and fill it in."
      },
      {
        "text": "Check that the total under the lines is not more than the invoice total."
      },
      {
        "text": "Click Draft claim lines."
      }
    ],
    "notes": [
      "\"{n} claim line{s} drafted\" — the dialog closes and the lines are saved as drafts.",
      "The card stays in Ready for Claim with the tag \"Draft · {n} line{s}\", and its button becomes Export in queue, which opens the Submission queue.",
      "The lines are listed in Submission queue under Validated — ready for the next NDIA upload, ready to export."
    ],
    "errors": [
      {
        "message": "Only your firm's owners and admins can claim.",
        "meaning": "Your login isn't an owner or admin of an active plan-management firm.",
        "fix": "Ask an owner or admin of your firm to draft the claim."
      },
      {
        "message": "Approve the invoice before claiming it.",
        "meaning": "The invoice hasn't been approved.",
        "fix": "Click Approve on its card on the Claims board first."
      },
      {
        "message": "This participant isn't currently engaged with your firm for plan management.",
        "meaning": "Your firm's plan-management engagement with the participant isn't active.",
        "fix": "You can't claim for them here. Contact Protector & Care if the engagement should still be active."
      },
      {
        "message": "This invoice already has a live claim.",
        "meaning": "Lines for this invoice are already drafted, exported or paid.",
        "fix": "Find them in Submission queue. Withdraw the drafts first if you need to draft them again."
      },
      {
        "message": "Line for {item} is over the NDIS price limit (${limit}).",
        "meaning": "The line's unit price is above the price limit for that support item, location and delivery date.",
        "fix": "Lower the Unit price to the limit or below, or check the Location and From date."
      },
      {
        "message": "Lines total ${total}, more than the invoice (${invoice}).",
        "meaning": "Together the lines claim more than the invoice total.",
        "fix": "Reduce the hours, quantity or price, or remove a line."
      },
      {
        "message": "{item} isn't in the NDIS support catalogue for that date.",
        "meaning": "The support item number isn't in the NDIS catalogue on the line's From date.",
        "fix": "Check the number against the invoice, and the delivery date."
      },
      {
        "message": "Each line needs either hours or a quantity, not both.",
        "meaning": "A line has both hours and a quantity, or neither.",
        "fix": "Choose Hours or Quantity in Measured in and enter one number."
      },
      {
        "message": "This provider is a PRTCAS subcontractor — it must bill through PRTCAS, so this invoice can't be approved, paid or claimed. Send it back.",
        "meaning": "The invoice came straight from a PRTCAS subcontractor, which must bill through PRTCAS.",
        "fix": "Don't claim it. Send it back so the subcontractor bills PRTCAS, and PRTCAS invoices your firm."
      },
      {
        "message": "Couldn't load the invoice's lines ({error}) — enter them below.",
        "meaning": "The invoice's own lines couldn't be read, so the dialog starts with one empty line.",
        "fix": "Enter the lines yourself, or close the dialog and try again."
      }
    ],
    "doc": "docs/platform/plan-manager/ndia-claiming.md#draft-an-ndia-claim-from-an-approved-invoice",
    "checks": [
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Ready for Claim"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "Approved — draft claim"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "Provider paid — claim NDIA"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Claims board"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Draft claim"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Claim from the NDIA"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Support item"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "From"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "To"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Measured in"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Hours"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Quantity"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Unit price"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Location"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "GST"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Add line"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Draft claim lines"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "claim line"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "drafted"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Export in queue"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "Draft ·"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "line"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Submission queue"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Validated — ready for the next NDIA upload"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Only your firm’s owners and admins can claim."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Approve the invoice before claiming it."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Approve"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "This participant isn’t currently engaged with your firm for plan management."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "This invoice already has a live claim."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Line for"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "is over the NDIS price limit ($"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Lines total $"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": ", more than the invoice ($"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "isn’t in the NDIS support catalogue for that date."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Each line needs either hours or a quantity, not both."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "This provider is a PRTCAS subcontractor — it must bill through PRTCAS, so this invoice can’t be approved, paid or claimed. Send it back."
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Couldn’t load the invoice’s lines ("
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": ") — enter them below."
      }
    ]
  },
  {
    "id": "pm-export-bulk-claim",
    "version": 1,
    "title": "Export a bulk claim batch for myplace",
    "summary": "Put your drafted claim lines into one NDIA bulk payment request file, then upload that file in the myplace provider portal yourself.",
    "keywords": [
      "export claim",
      "export",
      "bulk claim",
      "bulk payment request",
      "myplace",
      "csv",
      "batch",
      "submission queue",
      "upload claim",
      "submit claim",
      "retry",
      "download again"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "submissions",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=submissions",
    "lead": "ProtectorCare doesn't send claims to the NDIA. You export the file here and upload it in myplace yourself.",
    "when": [
      "Your firm's NDIS registration ID is on record. You can see it under Organisation.",
      "Every participant on the lines has an NDIS number on record.",
      "You can sign in to the myplace provider portal for your firm."
    ],
    "steps": [
      {
        "text": "Open Submission queue.",
        "route": "/entity?s=submissions"
      },
      {
        "text": "In the table under Validated — ready for the next NDIA upload, untick any line you don't want in this upload. Every draft starts ticked."
      },
      {
        "text": "Click Export. The button shows how many lines are ticked and their total."
      },
      {
        "text": "Save the CSV file your browser downloads. It is named after the batch number."
      },
      {
        "text": "Sign in to the myplace provider portal and upload the file as a bulk payment request."
      }
    ],
    "notes": [
      "\"{batch} exported — upload the file in the myplace provider portal, then import the results here\" — the lines leave the drafts table and a batch card appears: \"Exported {date} · awaiting NDIA results\", tagged Awaiting results.",
      "If myplace refuses the file, click Retry — download again on the batch card and upload the new file.",
      "On the Claims board, once all of an invoice's draft lines are exported, its card moves to Pending Payment with the tag \"Claimed {date}\".",
      "A firm approved without an NDIS registration ID can't add one itself: the export message says to add it under Organisation, but NDIS registration ID there is read-only. Contact Protector & Care to have it recorded."
    ],
    "errors": [
      {
        "message": "Add your firm's NDIS registration number under Organisation before exporting.",
        "meaning": "Your firm has no NDIS registration ID on record.",
        "fix": "The NDIS registration ID on Organisation is read-only, so contact Protector & Care to have it recorded."
      },
      {
        "message": "A participant on these lines has no NDIS number on record.",
        "meaning": "At least one ticked line is for a participant whose NDIS number isn't recorded, and the NDIA file needs it.",
        "fix": "Untick that participant's lines and export the rest. Ask Protector & Care to add the participant's NDIS number."
      },
      {
        "message": "Some lines are no longer drafts — refresh and try again.",
        "meaning": "A ticked line was exported or withdrawn since the page loaded.",
        "fix": "Refresh the page, check the ticks and click Export again."
      },
      {
        "message": "Only your firm's owners and admins can claim.",
        "meaning": "Your login isn't an owner or admin of an active plan-management firm.",
        "fix": "Ask an owner or admin of your firm to export."
      },
      {
        "message": "Nothing was exported",
        "meaning": "No lines came back to put in the file.",
        "fix": "Refresh the page and try again."
      }
    ],
    "doc": "docs/platform/plan-manager/ndia-claiming.md#export-a-bulk-claim-batch-for-myplace",
    "checks": [
      {
        "file": "src/components/entities/EntityOrganisationPanel.tsx",
        "text": "NDIS registration ID"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Organisation"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Submission queue"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Validated — ready for the next NDIA upload"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Export"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Awaiting results"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "exported — upload the file in the myplace provider portal, then import the results here"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Exported"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "· awaiting NDIA results"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Retry — download again"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Pending Payment"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "Claimed"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Add your firm’s NDIS registration number under Organisation before exporting."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "A participant on these lines has no NDIS number on record."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Some lines are no longer drafts — refresh and try again."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Only your firm’s owners and admins can claim."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Nothing was exported"
      }
    ]
  },
  {
    "id": "pm-import-ndia-results",
    "version": 1,
    "title": "Import NDIA payment results",
    "summary": "Record what the NDIA paid or rejected by importing the payment results file you downloaded from myplace.",
    "keywords": [
      "import results",
      "ndia results",
      "payment results",
      "results file",
      "import",
      "paid",
      "ndia paid"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "submissions",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=submissions",
    "when": [
      "You've downloaded the NDIA's payment results file for your upload from myplace, as a CSV file.",
      "The file has a claim reference column: each row is matched to your lines on its claim reference.",
      "Choose the results file, not the file you exported. A row with no status and no reject code is recorded as paid in full."
    ],
    "steps": [
      {
        "text": "Open Submission queue.",
        "route": "/entity?s=submissions"
      },
      {
        "text": "Click Import NDIA results."
      },
      {
        "text": "Choose the payment results CSV file."
      }
    ],
    "notes": [
      "\"{n} line{s} updated\" — each matched line is now paid, partly paid or rejected. The message adds \"· {n} already recorded\" for lines that already had a result, and \"· {n} reference{s} not matched ({references}) — listed under Remittance to investigate\" for references that match none of your waiting lines.",
      "On the Claims board, an invoice the NDIA has paid shows the tag NDIA paid — pay provider in Pending Payment until you pay the provider. Rejected lines appear under Rejections.",
      "References that match no waiting line are kept under Remittance, tagged Unmatched, for you to investigate.",
      "ProtectorCare doesn't check that the file you import is an NDIA payment results file. Every row with no status and no reject code is recorded as paid in full, so importing the bulk claim file you exported marks all of its lines as paid, and a later import can't correct them. If that happens, contact Protector & Care before you pay any provider."
    ],
    "errors": [
      {
        "message": "No claim references found in that file",
        "meaning": "No row in the file has a claim reference: there is no column called ClaimReference, Claim Ref or Reference, or the file is empty.",
        "fix": "Check that you chose the NDIA's payment results CSV file."
      },
      {
        "message": "Only your firm's owners and admins can claim.",
        "meaning": "Your login isn't an owner or admin of an active plan-management firm.",
        "fix": "Ask an owner or admin of your firm to import the results."
      }
    ],
    "doc": "docs/platform/plan-manager/ndia-claiming.md#import-ndia-payment-results",
    "checks": [
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Submission queue"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Import NDIA results"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "line"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "updated"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "already recorded"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "reference"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "not matched ("
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": ") — listed under Remittance to investigate"
      },
      {
        "file": "src/lib/pm-claims-board.ts",
        "text": "NDIA paid — pay provider"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Pending Payment"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Rejections"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Remittance"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Unmatched"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "No claim references found in that file"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Only your firm’s owners and admins can claim."
      }
    ]
  },
  {
    "id": "pm-fix-rejection",
    "version": 1,
    "title": "Fix an NDIA rejection",
    "summary": "Work through each line the NDIA rejected: void a duplicate, alert the coordinator, fix the service booking, or correct the claim and draft it again.",
    "keywords": [
      "rejection",
      "rejected claim",
      "error code",
      "re-claim",
      "reclaim",
      "void",
      "alert coordinator",
      "insufficient funds",
      "service booking",
      "duplicate claim"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "rejections",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=rejections",
    "when": [
      "The NDIA's results are imported, and the line is listed under Rejections."
    ],
    "steps": [
      {
        "text": "Open Rejections.",
        "route": "/entity?s=rejections"
      },
      {
        "text": "Find the line and read its Code, Meaning and Fix."
      },
      {
        "text": "If the NDIA says the line duplicates a claim already paid, click Void."
      },
      {
        "text": "If the plan or funding period has run out of funds, click Alert coordinator. The line stays in the list afterwards: its row has no other button."
      },
      {
        "text": "If there is no service booking, click Open myplace and create or extend the booking there. The line stays in the list: its row has no other button."
      },
      {
        "text": "For any other reason, click Fix & re-claim."
      },
      {
        "text": "Correct the lines in Claim from the NDIA, then click Draft claim lines."
      },
      {
        "text": "If the row shows Close instead, click it, type a Reason and click Close line."
      }
    ],
    "notes": [
      "After Void or Close: \"Line closed\" — the line leaves the open rejections. If no live lines are left on the invoice, its card goes back to Ready for Claim: don't draft a voided duplicate again.",
      "After Alert coordinator: \"Coordinator alerted — they can raise a budget reallocation or plan review\" — members of each support-coordination firm engaged with the participant get the notification \"Plan funds: claim rejected\", and the button becomes Coordinator alerted ✓.",
      "After Fix & re-claim: \"{n} claim line{s} drafted\" — the new lines wait in Submission queue for your next export, and the rejected line leaves the open rejections.",
      "A no-funds or missing-booking rejection has no Close or Fix & re-claim button on its row, so the line stays in the open rejections for good, even after you alert the coordinator or fix the booking, and that invoice can't be claimed again here. Contact Protector & Care if it needs to be claimed again."
    ],
    "errors": [
      {
        "message": "This participant has no support coordinator on the platform to alert.",
        "meaning": "No support-coordination firm is actively engaged with the participant on ProtectorCare.",
        "fix": "Contact the participant or their support coordinator yourself."
      },
      {
        "message": "Only rejected lines can be raised with the coordinator.",
        "meaning": "The line is no longer rejected.",
        "fix": "Refresh the page."
      },
      {
        "message": "Only drafts and rejected lines can be closed.",
        "meaning": "The line was closed or claimed again since the page loaded.",
        "fix": "Refresh the page."
      },
      {
        "message": "This invoice already has a live claim.",
        "meaning": "Other lines of the invoice are still drafted, exported or paid, so it can't be claimed again yet.",
        "fix": "Wait until every line of the invoice is rejected or closed."
      },
      {
        "message": "Only your firm's owners and admins can claim.",
        "meaning": "Your login isn't an owner or admin of an active plan-management firm.",
        "fix": "Ask an owner or admin of your firm."
      }
    ],
    "doc": "docs/platform/plan-manager/ndia-claiming.md#fix-an-ndia-rejection",
    "checks": [
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Rejections"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Code"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Meaning"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Fix"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Void"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Alert coordinator"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Open myplace"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Fix & re-claim"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Claim from the NDIA"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Draft claim lines"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Close"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Reason"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Close line"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Ready for Claim"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Line closed"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Coordinator alerted ✓"
      },
      {
        "file": "src/hooks/use-pm-design.ts",
        "text": "Coordinator alerted — they can raise a budget reallocation or plan review"
      },
      {
        "file": "supabase/migrations/20260928110000_pm_design.sql",
        "text": "Plan funds: claim rejected"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Submission queue"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "claim line"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "drafted"
      },
      {
        "file": "src/hooks/use-pm-design.ts",
        "text": "This participant has no support coordinator on the platform to alert."
      },
      {
        "file": "src/hooks/use-pm-design.ts",
        "text": "Only rejected lines can be raised with the coordinator."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Only drafts and rejected lines can be closed."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "This invoice already has a live claim."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Only your firm’s owners and admins can claim."
      }
    ]
  },
  {
    "id": "pm-onboard-client",
    "version": 1,
    "title": "Onboard a plan-managed client",
    "summary": "Send a new plan-managed client's details, NDIS plan and plan budgets to the provider, who creates the client record when they confirm.",
    "keywords": [
      "onboard client",
      "new participant",
      "new client",
      "plan",
      "ndis plan",
      "budgets",
      "read plan",
      "send to provider"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "pmonboard",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=pmonboard",
    "when": [
      "Your firm must be approved, and you must be one of its owners or admins.",
      "Have the participant's NDIS plan. A PDF plan can be read for you; a photo of the plan can be attached, but you type its details yourself.",
      "To stage budgets, you need the plan's start and end dates."
    ],
    "steps": [
      {
        "text": "Open Onboard client.",
        "route": "/entity?s=pmonboard"
      },
      {
        "text": "Click + Onboard client."
      },
      {
        "text": "If you have the plan as a file, choose it in NDIS plan (PDF or photo)."
      },
      {
        "text": "For a PDF plan, click Read details from the plan and wait until Reading the plan… goes away."
      },
      {
        "text": "In Read from the plan — check before using, untick anything that is wrong (look closely at anything marked unsure — check it), then click Use ticked values. Click Discard to use none of it."
      },
      {
        "text": "Check or type Participant's name, and fill in Email (for their portal invite), Phone and Date of birth if you have them."
      },
      {
        "text": "Check or enter Plan start and Plan end."
      },
      {
        "text": "Under Plan budgets by support category, click Add budget for each category on the plan that isn't listed yet, choose its Support category and type the amount in Amount $."
      },
      {
        "text": "Type anything the provider should know in Notes for the provider."
      },
      {
        "text": "Click Send to provider."
      }
    ],
    "notes": [
      "\"Sent to the provider — you’ll be notified when they confirm\" — the form closes and the request appears at the top of Requests as Awaiting provider.",
      "\"{budgets} staged — loaded when the provider confirms\" — shown under the request when you staged budgets.",
      "When the provider decides, your firm's owners and admins get a notification: \"Client onboarded\" (\"{name} is now on your caseload.\") or \"Onboarding declined\" with the provider's reason. The request then shows Onboarded or Declined, and a decline reason appears after the date it was sent.",
      "The Read from the plan — check before using box says \"NDIS number on the plan: {number} (the provider records it when they confirm).\" The NDIS number isn't sent with your request, and confirming doesn't save it, so a new client record has no NDIS number until Protector & Care adds it. Put the number in Notes for the provider and ask Protector & Care to record it. Until it is recorded, the NDIA claim export refuses that participant's lines with \"A participant on these lines has no NDIS number on record.\""
    ],
    "errors": [
      {
        "message": "Enter the person’s name.",
        "meaning": "Participant's name is empty or shorter than 2 characters.",
        "fix": "Type the participant's full name."
      },
      {
        "message": "The email address doesn’t look right.",
        "meaning": "The email isn't in the form name@domain.",
        "fix": "Correct it, or clear the box. The email is optional."
      },
      {
        "message": "The plan end is before its start.",
        "meaning": "Plan end is earlier than Plan start.",
        "fix": "Check both dates against the plan."
      },
      {
        "message": "Enter the plan start and end — budgets are loaded for the plan period.",
        "meaning": "You staged a budget but left a plan date empty.",
        "fix": "Enter both dates, or remove the budgets."
      },
      {
        "message": "Choose the support category for every budget.",
        "meaning": "A budget row has no category. A budget read from the plan whose wording matched no category arrives without one.",
        "fix": "Choose its Support category, or remove the row."
      },
      {
        "message": "Every budget needs an amount above zero.",
        "meaning": "A budget row has no amount, zero, or more than $5,000,000. The message doesn't mention the upper limit.",
        "fix": "Type the amount shown on the plan."
      },
      {
        "message": "Each support category can only be entered once.",
        "meaning": "Two rows have the same category.",
        "fix": "Put the amount in one row and remove the other."
      },
      {
        "message": "The plan file is larger than 15 MB.",
        "meaning": "The file you chose is too big.",
        "fix": "Attach a smaller copy of the plan."
      },
      {
        "message": "Attach the plan as a PDF or an image.",
        "meaning": "The file isn't a PDF or an image, for example a Word document. A Word plan can be read with Read details from the plan, but it can't be sent.",
        "fix": "Attach a PDF or a photo of the plan instead. To send without a plan, click Cancel and start again without choosing a file."
      },
      {
        "message": "No text could be read from this plan (it may be a scan). Enter the details by hand.",
        "meaning": "The PDF is a scanned picture with no text in it.",
        "fix": "Type the details yourself. You can still attach and send the plan."
      },
      {
        "message": "Nothing usable was found in this plan. Enter the details by hand.",
        "meaning": "No name, dates or budgets could be read from the plan.",
        "fix": "Type the details yourself."
      },
      {
        "message": "Rate limit exceeded. Please try again later.",
        "meaning": "Too many plans were read in a short time, or your organisation's AI allowance is used up.",
        "fix": "Wait a minute and click Read details from the plan again, or type the details yourself."
      },
      {
        "message": "The AI didn't return the plan's details. Enter them by hand, or try again shortly.",
        "meaning": "The reading service didn't answer.",
        "fix": "Try again shortly, or type the details yourself."
      },
      {
        "message": "The AI's answer wasn't in the expected format. Enter the details by hand.",
        "meaning": "The answer couldn't be used.",
        "fix": "Type the details yourself, or try Read details from the plan again."
      },
      {
        "message": "The NDIS plan couldn’t be attached: only active owners and admins of an active plan-management firm can attach plans for it.",
        "meaning": "The plan upload was refused: you aren't an active owner or admin, or the firm isn't active. Nothing was sent to the provider.",
        "fix": "Ask your firm's owner to check your role, or contact Protector & Care."
      },
      {
        "message": "{reason} Nothing was sent to the provider.",
        "meaning": "The plan didn't upload for another reason, so the request wasn't created.",
        "fix": "Click Send to provider again."
      },
      {
        "message": "Only your firm’s owners and admins can do this.",
        "meaning": "The server refused the request: you aren't an active owner or admin of an active plan-management firm.",
        "fix": "Ask your firm's owner to check your role."
      },
      {
        "message": "Couldn’t open the plan file",
        "meaning": "The link to the attached plan couldn't be created.",
        "fix": "Try Plan again shortly."
      },
      {
        "message": "Something went wrong — please try again.",
        "meaning": "Something unexpected stopped the request.",
        "fix": "Click Send to provider again."
      }
    ],
    "doc": "docs/platform/plan-manager/onboard-clients.md#onboard-a-plan-managed-client",
    "checks": [
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Onboard client"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "+ Onboard client"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "NDIS plan (PDF or photo)"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Read details from the plan"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Reading the plan…"
      },
      {
        "file": "src/components/entities/pm/PlanExtractionReview.tsx",
        "text": "Read from the plan — check before using"
      },
      {
        "file": "src/components/entities/pm/PlanExtractionReview.tsx",
        "text": "unsure — check it"
      },
      {
        "file": "src/components/entities/pm/PlanExtractionReview.tsx",
        "text": "Use ticked values"
      },
      {
        "file": "src/components/entities/pm/PlanExtractionReview.tsx",
        "text": "Discard"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Participant’s name"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Email (for their portal invite)"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Phone"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Date of birth"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Plan start"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Plan end"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Plan budgets by support category"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Add budget"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Support category"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Amount $"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Notes for the provider"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Send to provider"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Requests"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Awaiting provider"
      },
      {
        "file": "src/hooks/use-pm-workspace.ts",
        "text": "Sent to the provider — you’ll be notified when they confirm"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "staged — loaded when the provider confirms"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Onboarded"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Declined"
      },
      {
        "file": "supabase/migrations/20260926120000_pm_workspace.sql",
        "text": "Client onboarded"
      },
      {
        "file": "supabase/migrations/20260926120000_pm_workspace.sql",
        "text": "is now on your caseload."
      },
      {
        "file": "supabase/migrations/20260926120000_pm_workspace.sql",
        "text": "Onboarding declined"
      },
      {
        "file": "src/components/entities/pm/PlanExtractionReview.tsx",
        "text": "NDIS number on the plan:"
      },
      {
        "file": "src/components/entities/pm/PlanExtractionReview.tsx",
        "text": "(the provider records it when they confirm)."
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "A participant on these lines has no NDIS number on record."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Enter the person’s name."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "The email address doesn’t look right."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "The plan end is before its start."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Enter the plan start and end — budgets are loaded for the plan period."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Choose the support category for every budget."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Every budget needs an amount above zero."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Each support category can only be entered once."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "The plan file is larger than 15 MB."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Attach the plan as a PDF or an image."
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Cancel"
      },
      {
        "file": "src/lib/plan-extraction.ts",
        "text": "No text could be read from this plan (it may be a scan). Enter the details by hand."
      },
      {
        "file": "src/components/entities/pm/PlanExtractionReview.tsx",
        "text": "Nothing usable was found in this plan. Enter the details by hand."
      },
      {
        "file": "supabase/functions/ai-assistant/index.ts",
        "text": "Rate limit exceeded. Please try again later."
      },
      {
        "file": "src/lib/plan-extraction.ts",
        "text": "The AI didn't return the plan's details. Enter them by hand, or try again shortly."
      },
      {
        "file": "src/lib/plan-extraction.ts",
        "text": "The AI's answer wasn't in the expected format. Enter the details by hand."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "The NDIS plan couldn’t be attached: only active owners and admins of an active plan-management firm can attach plans for it."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Nothing was sent to the provider."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Only your firm’s owners and admins can do this."
      },
      {
        "file": "src/hooks/use-pm-workspace.ts",
        "text": "Couldn’t open the plan file"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Plan"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Something went wrong — please try again."
      }
    ]
  },
  {
    "id": "pm-withdraw-onboarding",
    "version": 1,
    "title": "Withdraw an onboarding request",
    "summary": "Cancel an onboarding request you sent, while the provider hasn't confirmed or declined it yet.",
    "keywords": [
      "withdraw",
      "cancel onboarding",
      "cancel request",
      "withdraw request"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "pmonboard",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=pmonboard",
    "when": [
      "The request must still show Awaiting provider. Withdraw appears only on those requests."
    ],
    "steps": [
      {
        "text": "Open Onboard client.",
        "route": "/entity?s=pmonboard"
      },
      {
        "text": "Under Requests, find the participant's request marked Awaiting provider."
      },
      {
        "text": "Click Withdraw on that request. It is withdrawn straight away, without a second question."
      }
    ],
    "notes": [
      "\"Request withdrawn\" — the request now shows Withdrawn. This can't be undone: to send it again, start a new request with + Onboard client.",
      "The provider isn't notified. The request simply leaves their list of clients to onboard."
    ],
    "errors": [
      {
        "message": "Only your firm’s owners and admins can do this.",
        "meaning": "You are no longer an owner or admin of the firm, or the provider confirmed or declined the request after your page loaded. The same message is shown for both.",
        "fix": "Reload the page. If the request now shows Onboarded or Declined, it can't be withdrawn. Otherwise ask your firm's owner to check your role."
      },
      {
        "message": "Something went wrong — please try again.",
        "meaning": "Something unexpected stopped the withdrawal.",
        "fix": "Click Withdraw again."
      }
    ],
    "doc": "docs/platform/plan-manager/onboard-clients.md#withdraw-an-onboarding-request",
    "checks": [
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Awaiting provider"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Withdraw"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Onboard client"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "Requests"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Withdrawn"
      },
      {
        "file": "src/components/entities/pm/PmWorkspaceSections.tsx",
        "text": "+ Onboard client"
      },
      {
        "file": "src/hooks/use-pm-workspace.ts",
        "text": "Request withdrawn"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Only your firm’s owners and admins can do this."
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Onboarded"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Declined"
      },
      {
        "file": "src/lib/pm-workspace.ts",
        "text": "Something went wrong — please try again."
      }
    ]
  },
  {
    "id": "pm-send-statement",
    "version": 1,
    "title": "Send a participant statement",
    "summary": "Email a participant their plan statement at the address on their record, and keep a record of what was sent.",
    "keywords": [
      "statement",
      "participant statement",
      "email statement",
      "send statement",
      "plan statement",
      "resend statement",
      "quarterly statement"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "statements",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=statements",
    "when": [
      "The participant's record needs an email address. The provider that holds your participants' records (Protector & Care) keeps it, so ask Protector & Care to add or correct it.",
      "Build the statement first. Email to participant is under the statement.",
      "Early in the day, a period that ends today (this quarter, or Full plan to date) can't be emailed yet: until 10 am AEST (11 am AEDT, earlier in Adelaide and Perth) the server's date is still yesterday's. Last quarter can be emailed at any time."
    ],
    "steps": [
      {
        "text": "Open Statements.",
        "route": "/entity?s=statements"
      },
      {
        "text": "Click the participant's name in the row of names at the top."
      },
      {
        "text": "Pick the period: this quarter, last quarter or Full plan to date."
      },
      {
        "text": "Click Build statement and check the statement."
      },
      {
        "text": "Click Email to participant."
      },
      {
        "text": "Check the new line at the top of the Sent to list at the bottom of the page."
      }
    ],
    "notes": [
      "\"Statement queued for email to {address}\" — the statement is queued to the address on the participant's record. The button reads Sending… while that happens.",
      "A new line appears at the top of Sent to, with the period, the address, when it was sent, who sent it and \"Queued\". The status changes once the email service has sent it (see Check what was sent to a participant).",
      "The participant gets an email with the subject \"Your plan statement — {from} to {to}\". It has the totals invoiced and paid in the period, what is left in each budget and the list of invoices, but no logo and no Charged to column.",
      "The statement email doesn't always come from your firm. It is filed under the organisation that holds the participant's record (Protector & Care). When Protector & Care sends email from its own verified domain, the statement goes out under Protector & Care's name and address. Otherwise it comes from a no-reply address under your firm's name. Either way, replies don't reach your firm, although the email says \"If anything here looks wrong, reply to your plan manager.\" Tell the participant how to reach you."
    ],
    "errors": [
      {
        "message": "There’s no email address on file for this participant. Ask the provider to add it to their record.",
        "meaning": "The participant's record has no email address, or what's there isn't a valid address. The provider that keeps the record is Protector & Care.",
        "fix": "Ask Protector & Care to add the address to the participant's record, then send again. Meanwhile you can print the statement."
      },
      {
        "message": "Email to this participant’s address has bounced or been unsubscribed, so nothing was sent.",
        "meaning": "Email to this address bounced before, or the address was unsubscribed, so ProtectorCare won't send to it.",
        "fix": "Ask the participant for another address and ask Protector & Care to update the record. Meanwhile, print the statement or save it as a PDF and give them that."
      },
      {
        "message": "This statement was emailed to the participant in the last 10 minutes — check “Sent to” before sending it again.",
        "meaning": "Someone in your firm emailed this participant the statement for the same dates less than 10 minutes ago.",
        "fix": "Check Sent to. If it really needs to go again, wait 10 minutes."
      },
      {
        "message": "The statement period can’t end in the future.",
        "meaning": "The period ends today, but the server's date is still yesterday's. This happens until 10 am AEST (11 am AEDT, earlier in Adelaide and Perth).",
        "fix": "Send it later in the day, or send last quarter instead."
      },
      {
        "message": "The statement period isn’t valid.",
        "meaning": "The period starts after it ends. This happens with Full plan to date when all of the participant's budgets start after today.",
        "fix": "Pick this quarter or last quarter instead."
      },
      {
        "message": "This participant hasn’t engaged your firm for plan management.",
        "meaning": "The participant's plan-management engagement with your firm has ended.",
        "fix": "Refresh the page. If you think the engagement should still be active, contact ProtectorCare."
      },
      {
        "message": "Only your firm’s owners and admins can do this.",
        "meaning": "Despite the wording, any member can send statements: this means your membership of the firm is no longer active.",
        "fix": "Ask your firm's owner or an admin to check your membership."
      },
      {
        "message": "Something went wrong — please try again.",
        "meaning": "The send failed for another reason.",
        "fix": "Try again. If it keeps happening, contact ProtectorCare."
      }
    ],
    "doc": "docs/platform/plan-manager/participant-statements.md#send-a-participant-statement",
    "checks": [
      {
        "file": "src/components/entities/pm/PmStatementsSection.tsx",
        "text": "Email to participant"
      },
      {
        "file": "src/components/entities/pm/PmStatementsSection.tsx",
        "text": "Full plan to date"
      },
      {
        "file": "src/components/entities/pm/PmStatementsSection.tsx",
        "text": "Statements"
      },
      {
        "file": "src/components/entities/pm/PmStatementsSection.tsx",
        "text": "Build statement"
      },
      {
        "file": "src/components/entities/pm/PmStatementsSection.tsx",
        "text": "Sent to"
      },
      {
        "file": "src/components/entities/pm/PmStatementsSection.tsx",
        "text": "Sending…"
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "Statement queued for email to"
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "Queued"
      },
      {
        "file": "src/components/entities/pm/PmStatementsSection.tsx",
        "text": "Charged to"
      },
      {
        "file": "supabase/migrations/20260930010000_pm_gaps.sql",
        "text": "Your plan statement —"
      },
      {
        "file": "supabase/migrations/20260930010000_pm_gaps.sql",
        "text": "If anything here looks wrong, reply to your plan manager."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "There’s no email address on file for this participant. Ask the provider to add it to their record."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "Email to this participant’s address has bounced or been unsubscribed, so nothing was sent."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "This statement was emailed to the participant in the last 10 minutes — check “Sent to” before sending it again."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "The statement period can’t end in the future."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "The statement period isn’t valid."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "This participant hasn’t engaged your firm for plan management."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "Only your firm’s owners and admins can do this."
      },
      {
        "file": "src/hooks/use-pm-gaps.ts",
        "text": "Something went wrong — please try again."
      }
    ]
  },
  {
    "id": "pm-investigate-remittance",
    "version": 1,
    "title": "Investigate an unmatched remittance line",
    "summary": "Record what you found about a line in an NDIA results file that matched none of your claims.",
    "keywords": [
      "unmatched",
      "remittance",
      "reconcile",
      "unmatched line",
      "investigate",
      "ndia results",
      "no claim",
      "unreferenced"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "remittance",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=remittance",
    "when": [
      "Unmatched lines appear after you import an NDIA results file under Submission queue. When a reference in the file matches none of your claims, the import message says it is listed under Remittance to investigate.",
      "Look the line up in myplace or your bank records first, so you can say what it was."
    ],
    "steps": [
      {
        "text": "Open Remittance.",
        "route": "/entity?s=remittance"
      },
      {
        "text": "Find the line tagged Unmatched. Its Remittance line column starts with NDIA results file, and its Claim column says Unreferenced line — matches no claim."
      },
      {
        "text": "Click Investigate."
      },
      {
        "text": "Read the reference, amount and status at the top of the Unmatched remittance line box."
      },
      {
        "text": "Type what you found in What you found."
      },
      {
        "text": "Click Mark resolved."
      }
    ],
    "notes": [
      "\"Resolved — your note is kept with the remittance line\" — the line is tagged Resolved, and your note replaces Unreferenced line — matches no claim in the Claim column.",
      "Resolved lines stay in the table for 30 days after they are resolved, then drop off the list. The note is still kept."
    ],
    "errors": [
      {
        "message": "not_found",
        "meaning": "The line was resolved in the meantime, probably by another owner or admin, or it no longer exists. The raw code is what ProtectorCare shows.",
        "fix": "Refresh the page and read the note on the line."
      },
      {
        "message": "Only your firm's owners and admins can claim.",
        "meaning": "You are no longer an owner or admin of the firm, or the firm is no longer active. The message talks about claiming, but it is the same check.",
        "fix": "Ask an owner of your firm to check your role, or to resolve the line."
      }
    ],
    "doc": "docs/platform/plan-manager/remittance-and-provider-payments.md#investigate-an-unmatched-remittance-line",
    "checks": [
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Submission queue"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Remittance"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Unmatched"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Remittance line"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "NDIA results file"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Claim"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Unreferenced line — matches no claim"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Investigate"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Unmatched remittance line"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "What you found"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Mark resolved"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Resolved"
      },
      {
        "file": "src/hooks/use-pm-design.ts",
        "text": "Resolved — your note is kept with the remittance line"
      },
      {
        "file": "src/hooks/use-pm-design.ts",
        "text": "not_found"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "Only your firm’s owners and admins can claim."
      }
    ]
  },
  {
    "id": "pm-pay-providers",
    "version": 1,
    "title": "Pay providers with a payment run",
    "summary": "Pay approved provider invoices together, record the bank transfer, and charge each invoice to the participant's budget.",
    "keywords": [
      "pay provider",
      "payment run",
      "remittance advice",
      "bank transfer",
      "ready to pay",
      "mark paid",
      "charge to",
      "budget category"
    ],
    "roles": [],
    "personas": [
      "plan_manager"
    ],
    "entitySection": "remittance",
    "entityCap": "pmAdmin",
    "modules": [],
    "surface": "desktop",
    "route": "/entity?s=remittance",
    "lead": "ProtectorCare doesn't send the money. You transfer it from your own bank, then record the payment here.",
    "when": [
      "Approve the invoices first on the Claims board. Only approved invoices that aren't paid and aren't in another open run are listed under Ready to pay.",
      "Ready to pay doesn't wait for the NDIA result. An approved invoice is listed as soon as it is approved.",
      "Have access to your bank, because you make the transfer outside ProtectorCare."
    ],
    "steps": [
      {
        "text": "Open Remittance and scroll down to Provider payments.",
        "route": "/entity?s=remittance"
      },
      {
        "text": "Under Ready to pay, tick each invoice you want to pay."
      },
      {
        "text": "For each ticked invoice, choose the participant's budget category in Charge to."
      },
      {
        "text": "Check the count and total under the list, then click Create payment run."
      },
      {
        "text": "In your own bank, transfer the run's total to the providers, and note the transfer reference."
      },
      {
        "text": "Under Payment runs, find the run marked Awaiting payment and click Mark paid."
      },
      {
        "text": "In Record the payment, type the reference in Bank transfer reference."
      },
      {
        "text": "Click Confirm paid."
      }
    ],
    "notes": [
      "\"Payment run {number} created with {invoices}\" — the run appears under Payment runs as Awaiting payment, and its invoices leave Ready to pay. The amounts are set aside (committed) on the participants' budgets.",
      "\"{invoices} marked paid\" — after Confirm paid, the run shows Paid with the date and your reference. Each invoice is marked paid, and its amount moves from committed to spent on the participant's budget.",
      "Providers whose invoices were raised in ProtectorCare get a notification in ProtectorCare, \"Plan manager paid your invoices\", with the transfer reference. Providers whose invoices came in through your invoice intake aren't told, so send them the remittance advice (see Download a payment run's remittance advice).",
      "A payment run always pays the provider the full invoice total, and charges that total to the budget chosen in Charge to, even when the NDIA paid less on the claim (a Short line under Remittance). Ready to pay doesn't show what the NDIA paid. Check Remittance for Short lines and sort them out with the provider before you tick those invoices."
    ],
    "errors": [
      {
        "message": "Nothing waiting to be paid. Invoices appear here once you have approved them in the review queue.",
        "meaning": "No approved invoice is waiting. Each one is already paid or in an open run. The review queue it mentions is the Claims board.",
        "fix": "Approve invoices on the Claims board first."
      },
      {
        "message": "{count} will be paid without being charged to a budget",
        "meaning": "Some ticked invoices have nothing chosen in Charge to. They will be paid, but not charged to any participant's plan.",
        "fix": "Choose a category in Charge to for each one, unless you mean to leave it out of the plan."
      },
      {
        "message": "Couldn’t load budgets",
        "meaning": "The participant's budget categories couldn't be read, so Charge to can't be filled in.",
        "fix": "Refresh the page and tick the invoice again."
      },
      {
        "message": "Invoice {number} is already in an open payment run",
        "meaning": "Another run that isn't paid yet already holds this invoice, perhaps one another admin just created. Nothing was created.",
        "fix": "Refresh the page. The invoice is under Payment runs."
      },
      {
        "message": "Invoice {number} has not been approved (currently {decision})",
        "meaning": "The invoice's decision changed after the list loaded. Nothing was created.",
        "fix": "Refresh the page and check the invoice on the Claims board."
      },
      {
        "message": "Invoice {number} is already marked paid",
        "meaning": "The invoice was paid in the meantime. Nothing was created.",
        "fix": "Refresh the page and leave it out."
      },
      {
        "message": "payee_restricted",
        "meaning": "Protector & Care has restricted payments to this provider's ABN. Nothing was created.",
        "fix": "Untick the invoice and create the run without it. Contact Protector & Care about the restriction."
      },
      {
        "message": "subcontractor_must_bill_via_prtcas",
        "meaning": "The invoice came straight from a PRTCAS subcontractor, which must bill PRTCAS instead. Ready to pay still lists such an invoice. Nothing was created.",
        "fix": "Untick it, then click Send back — bill via PRTCAS on its Claims board card."
      },
      {
        "message": "Payment run {number} was already marked paid on {date}",
        "meaning": "Someone recorded this run's payment already.",
        "fix": "Refresh the page. Don't transfer the money again."
      },
      {
        "message": "Payment run {number} was cancelled",
        "meaning": "The run was cancelled before you confirmed it. Its invoices are back in Ready to pay.",
        "fix": "If you already made the transfer, put those invoices in a new run and mark it paid with the same reference."
      },
      {
        "message": "Not an administrator of this plan management entity",
        "meaning": "You are no longer an owner or admin of the firm.",
        "fix": "Ask an owner of your firm to check your role."
      }
    ],
    "doc": "docs/platform/plan-manager/remittance-and-provider-payments.md#pay-providers-with-a-payment-run",
    "checks": [
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Claims board"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Ready to pay"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Remittance"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Provider payments"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Charge to"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Create payment run"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Payment runs"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Awaiting payment"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Mark paid"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Record the payment"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Bank transfer reference"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Confirm paid"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Payment run"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "created with"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Paid"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "marked paid"
      },
      {
        "file": "supabase/migrations/20260930010000_pm_gaps.sql",
        "text": "Plan manager paid your invoices"
      },
      {
        "file": "src/components/entities/pm/PmNdiaSections.tsx",
        "text": "Short"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Nothing waiting to be paid. Invoices appear here once you have approved them in the review queue."
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "will be paid without being charged to a budget"
      },
      {
        "file": "src/components/entities/PmPaymentRunPanel.tsx",
        "text": "Couldn’t load budgets"
      },
      {
        "file": "supabase/migrations/20260806101000_pm_payment_runs.sql",
        "text": "Invoice"
      },
      {
        "file": "supabase/migrations/20260806101000_pm_payment_runs.sql",
        "text": "is already in an open payment run"
      },
      {
        "file": "supabase/migrations/20260806101000_pm_payment_runs.sql",
        "text": "has not been approved (currently"
      },
      {
        "file": "supabase/migrations/20260806101000_pm_payment_runs.sql",
        "text": "is already marked paid"
      },
      {
        "file": "supabase/migrations/20260928130000_admin_prtcas_design.sql",
        "text": "payee_restricted"
      },
      {
        "file": "src/hooks/use-pm-ndia.ts",
        "text": "subcontractor_must_bill_via_prtcas"
      },
      {
        "file": "src/components/entities/pm/PmClaimsBoard.tsx",
        "text": "Send back — bill via PRTCAS"
      },
      {
        "file": "supabase/migrations/20260806101000_pm_payment_runs.sql",
        "text": "Payment run"
      },
      {
        "file": "supabase/migrations/20260806101000_pm_payment_runs.sql",
        "text": "was already marked paid on"
      },
      {
        "file": "supabase/migrations/20260806101000_pm_payment_runs.sql",
        "text": "was cancelled"
      },
      {
        "file": "supabase/migrations/20260806101000_pm_payment_runs.sql",
        "text": "Not an administrator of this plan management entity"
      }
    ]
  }
];
