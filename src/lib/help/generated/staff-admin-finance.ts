// GENERATED FILE — do not edit. Built from docs/platform/staff-admin/finance/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- staff-admin/finance
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "sah-claims",
    "version": 1,
    "title": "Build and export Support at Home claims (staged)",
    "summary": "Turn delivered aged-care services into Support at Home claims, check them against your price caps, and export them as a file.",
    "keywords": [
      "support at home",
      "sah",
      "aged care claim",
      "sah claims",
      "staged",
      "build claims",
      "validate claims",
      "export claims",
      "mark submitted",
      "services australia"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/client-management?tab=aged_care_claims",
    "lead": "Claims can't be built yet, because nothing in ProtectorCare approves the service records they are built from. ProtectorCare also doesn't send Support at Home claims to Services Australia; you enter them in the Aged Care Provider Portal yourself.",
    "when": [
      "Your organisation's aged-care registration is declared and verified by PRTCAS. Until then Build claims stays greyed out and a banner says why.",
      "A company admin has entered the Support at Home price caps for the services you deliver (Price Guide in the Aged Care view). A claim with no matching cap is built but fails validation.",
      "The services are on service records marked approved or invoiced. Completing an aged-care shift creates its service record as a draft, and no screen in ProtectorCare approves service records."
    ],
    "steps": [
      {
        "text": "Open Client Management and choose Aged Care in the selector at the top right."
      },
      {
        "text": "In the menu on the left, open Admin & Billing and click SaH Claims.",
        "route": "/client-management?tab=aged_care_claims"
      },
      {
        "text": "Click Build claims. The number in brackets is how many approved or invoiced service records aren't claimed yet."
      },
      {
        "text": "In Build Support at Home claims, tick the service records to claim. The box in the header row ticks them all."
      },
      {
        "text": "Click Build at the bottom of the dialog."
      },
      {
        "text": "Click Validate drafts and read the Result column. Drafts with errors stay as drafts."
      },
      {
        "text": "Click Mark {n} validated."
      },
      {
        "text": "Click Export CSV. Your browser downloads the claim file."
      },
      {
        "text": "Once you have entered the exported claims in the Aged Care Provider Portal, click Mark submitted (staged)."
      }
    ],
    "notes": [
      "\"{n} draft claim(s) built\" — the new claims appear in the table as draft, each with a reference starting SAH-. The message adds \"{n} already claimed (skipped)\" or \"{n} with no loaded SaH cap (will fail validation)\" when that applies.",
      "\"{n} claim(s) validated\" — the drafts that passed move to validated.",
      "\"Exported {n} claim line(s) to SaH bulk CSV (DRAFT format)\" — the file sah-bulk-claim-{date}.csv downloads, and those claims move to exported.",
      "Claims can't be built today. Build claims offers only service records marked approved or invoiced, but completing an aged-care shift saves its service record as a draft and nothing in ProtectorCare approves it, so Build claims stays at 0. Contact ProtectorCare support.",
      "A claim is matched to a price cap by the service record's service type, which shift completion records as personal_care or community_access, so a cap entered under an official Support at Home service code never matches. A draft that fails validation can't be edited or cancelled.",
      "ProtectorCare doesn't lodge Support at Home claims. Mark submitted (staged) only records the change here, and its message reads \"{n} claim(s) marked submitted (staged — not lodged to Services Australia)\". Enter the claims in the Aged Care Provider Portal yourself. The exported file has a draft column layout because Services Australia hasn't published the bulk-claim format, so it may not upload there as it is."
    ],
    "errors": [
      {
        "message": "Registration not declared for {program}.",
        "meaning": "Your organisation hasn't said whether it is a registered aged-care provider, so Build claims is greyed out.",
        "fix": "A company admin declares it in Admin → Registration."
      },
      {
        "message": "Your {program} registration is pending Protector & Care verification.",
        "meaning": "Your registration is declared but PRTCAS hasn't verified it yet. Until it does, your services are claimed through your umbrella provider.",
        "fix": "Wait for PRTCAS to verify it, or contact ProtectorCare support."
      },
      {
        "message": "Your organisation isn't {program}-registered — you can't claim {program} directly.",
        "meaning": "Your organisation is declared as not registered for aged care.",
        "fix": "Complete shifts as usual: your umbrella provider claims them."
      },
      {
        "message": "Build claims ({n})",
        "meaning": "The button shows 0 and is greyed out: no service record marked approved or invoiced is waiting to be claimed. Completing an aged-care shift saves its service record as a draft, and no screen approves it.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "No current Support at Home price caps are loaded for this organisation.",
        "meaning": "No price cap is active and in effect today, so every claim will fail validation.",
        "fix": "Ask a company admin to enter the caps (see Enter Support at Home price caps and contribution rates)."
      },
      {
        "message": "No Support at Home price cap loaded for service {code}",
        "meaning": "No active cap has that exact service code.",
        "fix": "Ask a company admin to add a cap with that Service code, then click Validate drafts again."
      },
      {
        "message": "UnitPrice ${price} exceeds the SaH cap ${cap}",
        "meaning": "The cap for that service was lowered after the claim was built.",
        "fix": "Contact ProtectorCare support: claims can't be edited or cancelled on this screen."
      },
      {
        "message": "Quantity must be greater than 0",
        "meaning": "The service record has no hours.",
        "fix": "Contact ProtectorCare support: claims can't be edited or cancelled on this screen."
      },
      {
        "message": "No validated claims pass re-validation — reload the SaH price guide",
        "meaning": "Since you validated them, the caps for those services were retired, ended or lowered.",
        "fix": "Check the caps on Price Guide, then export again."
      },
      {
        "message": "Could not build claims",
        "meaning": "Saving the claims failed without a reason.",
        "fix": "Try again. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/aged-care-claims-and-budgets.md#build-and-export-support-at-home-claims-staged",
    "checks": [
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Build claims"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Price Guide"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Aged Care"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Admin & Billing"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "SaH Claims"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Build Support at Home claims"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Build"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Validate drafts"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Result"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Mark"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "validated"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Export CSV"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Mark submitted (staged)"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "draft claim(s) built"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "already claimed (skipped)"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "with no loaded SaH cap (will fail validation)"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "claim(s) validated"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Exported"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "claim line(s) to SaH bulk CSV (DRAFT format)"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "claim(s) marked submitted (staged — not lodged to Services Australia)"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "Registration not declared for"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "Admin → Registration"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "Your"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "registration is pending Protector &amp; Care verification."
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "Your organisation isn't"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "-registered — you can't claim"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "directly."
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Build claims ("
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "No current Support at Home price caps are loaded for this organisation."
      },
      {
        "file": "src/lib/agedcare-bulk-claim.ts",
        "text": "No Support at Home price cap loaded for service"
      },
      {
        "file": "src/components/client-management/SahPriceGuideTab.tsx",
        "text": "Service code"
      },
      {
        "file": "src/lib/agedcare-bulk-claim.ts",
        "text": "UnitPrice $"
      },
      {
        "file": "src/lib/agedcare-bulk-claim.ts",
        "text": "exceeds the SaH cap $"
      },
      {
        "file": "src/lib/agedcare-bulk-claim.ts",
        "text": "Quantity must be greater than 0"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "No validated claims pass re-validation — reload the SaH price guide"
      },
      {
        "file": "src/components/client-management/AgedCareClaimsTab.tsx",
        "text": "Could not build claims"
      }
    ]
  },
  {
    "id": "sah-quarter-budget",
    "version": 1,
    "title": "Provision a Support at Home quarter budget",
    "summary": "Create this quarter's Support at Home budget for one participant, from their classification.",
    "keywords": [
      "sah budget",
      "quarter budget",
      "provision quarter",
      "support at home budget",
      "classification",
      "care management"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/sah-budgets",
    "when": [
      "The participant is a client in the aged-care segment. Only those clients are listed.",
      "The national budget for the participant's classification is loaded. Check Classification budgets at the top of the page.",
      "Know the participant's classification (1 to 8). The page doesn't fill it in from their record."
    ],
    "steps": [
      {
        "text": "Open the Support at Home budgets page.",
        "route": "/settings/sah-budgets"
      },
      {
        "text": "Under Participant quarter budget, choose the participant in Aged-care participant."
      },
      {
        "text": "Choose the participant's Classification."
      },
      {
        "text": "Click Provision this quarter."
      }
    ],
    "notes": [
      "\"Quarter provisioned (from {date})\" — two buckets appear in the table, one for services and one for care management, with Allocated, Spent, Committed, Available and Quarter.",
      "The date in brackets on the button and in the message is the date the page uses as the quarter's start.",
      "The page works out the quarter's start in your browser, so in Australian time zones it is the day before the quarter starts (for example 30 June for the July quarter), and the budget ends the day before the quarter ends.",
      "If the participant already has this quarter provisioned, nothing changes, even if you chose a different classification, but the message still says \"Quarter provisioned\"."
    ],
    "errors": [
      {
        "message": "No Support at Home budget is loaded for classification {n} effective by {date}.",
        "meaning": "No national budget for that classification is in effect for this quarter, so Provision this quarter is greyed out.",
        "fix": "Check the classification. If it is right, ask ProtectorCare support to load the national figure."
      },
      {
        "message": "No classification budgets loaded — provisioning is blocked until they are loaded.",
        "meaning": "No national budgets are loaded at all.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "Couldn't load classification budgets: {error}",
        "meaning": "The national budgets couldn't be read, so provisioning is blocked.",
        "fix": "Refresh the page. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/aged-care-claims-and-budgets.md#provision-a-support-at-home-quarter-budget",
    "checks": [
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Classification budgets"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Support at Home budgets"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Participant quarter budget"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Aged-care participant"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Classification"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Provision this quarter"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Allocated"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Spent"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Committed"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Available"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Quarter"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Quarter provisioned (from"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Quarter provisioned"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "No Support at Home budget is loaded for classification"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "effective by"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "No classification budgets loaded — provisioning is blocked until they are loaded."
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Couldn't load classification budgets:"
      }
    ]
  },
  {
    "id": "sah-carryover",
    "version": 1,
    "title": "Carry over last quarter's unspent funds",
    "summary": "Move a participant's unspent Support at Home services funds from last quarter into this quarter, up to the carryover cap.",
    "keywords": [
      "carryover",
      "carry over",
      "unspent",
      "sah carryover",
      "carryover cap",
      "forfeited",
      "support at home budget",
      "quarter budget"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/sah-budgets",
    "lead": "In Australian time zones carryover fails in the April, July and October quarters. Each click adds the amount again, so click it once and check Allocated afterwards.",
    "when": [
      "Provision this quarter for the participant first.",
      "Run it once per quarter for each participant. Each click adds the carryover again.",
      "Last quarter must have been provisioned with the start date that this page works out for it, three months before this quarter's start date."
    ],
    "steps": [
      {
        "text": "Open the Support at Home budgets page.",
        "route": "/settings/sah-budgets"
      },
      {
        "text": "Under Participant quarter budget, choose the participant in Aged-care participant."
      },
      {
        "text": "Click Carry over last quarter's unspent into this one."
      }
    ],
    "notes": [
      "\"Carried over {amount}\" — the amount is added to Allocated for this quarter's services bucket.",
      "When some of the unspent amount is over the cap, the message ends \"({amount} forfeited over the cap)\".",
      "Carryover fails in three quarters out of four. In Australian time zones, the date the page works out for last quarter's start differs from the one last quarter was provisioned with in the April, July and October quarters, so you see \"No SaH service budget found for the {date} quarter\".",
      "Nothing records that a carryover has run, so each click adds the carried amount to this quarter again."
    ],
    "errors": [
      {
        "message": "Provision the {date} quarter (provision_sah_quarter_budget) before running carryover",
        "meaning": "This quarter isn't provisioned for the participant yet.",
        "fix": "Click Provision this quarter first, then carry over."
      },
      {
        "message": "No SaH service budget found for the {date} quarter",
        "meaning": "No services budget for this participant starts on that date. Either last quarter wasn't provisioned, or it was provisioned with a different start date.",
        "fix": "Check the Quarter column. If last quarter was provisioned, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/aged-care-claims-and-budgets.md#carry-over-last-quarters-unspent-funds",
    "checks": [
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Support at Home budgets"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Participant quarter budget"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Aged-care participant"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Carry over last quarter's unspent into this one"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Allocated"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Carried over"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "forfeited over the cap)"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "No SaH service budget found for the"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "quarter"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "Provision the"
      },
      {
        "file": "supabase/migrations/20261029130000_two_person_identity.sql",
        "text": "quarter (provision_sah_quarter_budget) before running carryover"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Provision this quarter"
      },
      {
        "file": "src/pages/SahBudgets.tsx",
        "text": "Quarter"
      }
    ]
  },
  {
    "id": "invoice-completed-shifts",
    "version": 1,
    "title": "Get completed shifts onto invoices",
    "summary": "Add completed shifts that automatic billing missed to their participant's weekly invoice, and see why a shift wasn't billed.",
    "keywords": [
      "invoice shifts",
      "not invoiced",
      "billing",
      "weekly invoice",
      "from shifts",
      "unbilled shifts",
      "no price",
      "bill shifts"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "finance"
    ],
    "surface": "desktop",
    "route": "/finance?tab=shifts",
    "when": [
      "The shift must be completed and dated today or earlier. Shifts already on an invoice are not listed.",
      "The shift needs a price: a support item and rate. A shift showing No price can't be invoiced.",
      "A care plan must cover the shift date and be ready to bill. For NDIS, that means its plan management type is set."
    ],
    "steps": [
      {
        "text": "Open the From Shifts tab.",
        "route": "/finance?tab=shifts"
      },
      {
        "text": "Under Completed Shifts Ready to Invoice, tick each shift you want to bill, or tick the box in the header row to select every shift."
      },
      {
        "text": "Check the Rate column and untick any shift that shows No price."
      },
      {
        "text": "Click Add to weekly invoices. The button shows how many shifts are ticked."
      },
      {
        "text": "Check the Invoice Preview: one card per participant and week, with an estimated total."
      },
      {
        "text": "Click Add to invoices."
      }
    ],
    "notes": [
      "\"{n} shift(s) added to {m} weekly invoice(s)\" — each shift is now a line on its participant's draft invoice for that week, listed under Weekly invoices in draft.",
      "\"They are issued automatically after each week closes.\" — shown when every week is still open. When a week has already closed, the message tells you to use Issue now, \"or they are issued automatically by the hourly run from 6am on the Monday after the week.\"",
      "\"{n} shift(s) were already invoiced — no duplicate created.\" — those shifts were already on an invoice, so nothing changed for them."
    ],
    "errors": [
      {
        "message": "{n} selected shift(s) have no price and can't be invoiced:",
        "meaning": "At least one ticked shift has no rate, so Add to weekly invoices stays greyed out.",
        "fix": "Set the support item and price on each shift, or untick them."
      },
      {
        "message": "Not invoiced — {n} shift(s)",
        "meaning": "The server refused some shifts. Each line gives the participant, the date and the reason.",
        "fix": "Fix each reason, then tick the shifts and add them again."
      },
      {
        "message": "{participant} has no {programme} care plan covering {date}.",
        "meaning": "No care plan for that participant covers the shift date. The message goes on to say how to fix it.",
        "fix": "Add or extend the care plan, or link the shift to the plan it was delivered under, then add it again."
      },
      {
        "message": "Set the NDIS plan management type (NDIA-managed, plan-managed or self-managed) on {care plan} in {where} → Plan management.",
        "meaning": "The care plan doesn't say who manages the funding, so billing can't tell who pays.",
        "fix": "Set the plan management type on the care plan, then add the shift again."
      },
      {
        "message": "its subcontractor claim still needs both sign-offs (Subcontractor claims)",
        "meaning": "The shift was delivered by a subcontractor and needs two sign-offs before it is billed.",
        "fix": "The sign-offs are given in Subcontractor Claims. The shift is billed when both are given."
      },
      {
        "message": "Couldn't invoice {visit} — billing failed; nothing was charged for this visit. The team has been alerted.",
        "meaning": "A database error stopped that one shift. The other shifts were billed. The shift is marked Billing failed — not invoiced and a shift alert was raised.",
        "fix": "Try again later. If it keeps failing, contact ProtectorCare support with the shift's date and participant."
      },
      {
        "message": "Only managers and admins can invoice shifts. Nothing was invoiced.",
        "meaning": "Your login has no manager or admin role.",
        "fix": "Ask a company admin to do it."
      },
      {
        "message": "Some selected shifts no longer exist in your organisation, so nothing was invoiced. Reload the list and try again.",
        "meaning": "A ticked shift was deleted or moved since the list loaded.",
        "fix": "Reload the page and select again."
      },
      {
        "message": "The server didn't confirm what was invoiced — reload the list to check before invoicing again.",
        "meaning": "The answer from the server was incomplete, so the page can't say what was billed.",
        "fix": "Reload the page and check the list before adding the shifts again."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/invoicing-and-payments.md#get-completed-shifts-onto-invoices",
    "checks": [
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "No price"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "From Shifts"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Completed Shifts Ready to Invoice"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Rate"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Add to weekly invoices"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Invoice Preview"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Add to invoices"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Weekly invoices in draft"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "shift(s) added to"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "weekly invoice(s)"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Issue now"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "They are issued automatically after each week closes."
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "or they are issued automatically by the hourly run from 6am on the Monday after the week."
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "shift(s) were already invoiced — no duplicate created."
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "selected shift(s) have no price and can't be invoiced:"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Not invoiced —"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "shift(s)"
      },
      {
        "file": "supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql",
        "text": "has no"
      },
      {
        "file": "supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql",
        "text": "care plan covering"
      },
      {
        "file": "supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql",
        "text": "Set the NDIS plan management type (NDIA-managed, plan-managed or self-managed) on"
      },
      {
        "file": "supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql",
        "text": "→ Plan management."
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "its subcontractor claim still needs both sign-offs (Subcontractor claims)"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Couldn't invoice"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "— billing failed; nothing was charged for this visit. The team has been alerted."
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Billing failed — not invoiced"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Only managers and admins can invoice shifts. Nothing was invoiced."
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Some selected shifts no longer exist in your organisation, so nothing was invoiced. Reload the list and try again."
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "The server didn't confirm what was invoiced — reload the list to check before invoicing again."
      }
    ]
  },
  {
    "id": "issue-weekly-invoices",
    "version": 1,
    "title": "Issue weekly invoices",
    "summary": "Number and issue a participant's weekly invoice as soon as its week has closed, instead of waiting for the automatic issue from 6am on Monday.",
    "keywords": [
      "issue invoices",
      "weekly",
      "draft invoice",
      "issue now",
      "week closed",
      "monday",
      "invoice number"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "finance"
    ],
    "surface": "desktop",
    "route": "/finance?tab=shifts",
    "when": [
      "The week (Monday to Sunday) must have ended in your organisation's time zone. A week that is still open shows Open — issues and the time it will be issued.",
      "Shifts reach a weekly draft when they are billed, automatically or with Add to weekly invoices."
    ],
    "steps": [
      {
        "text": "Open the From Shifts tab.",
        "route": "/finance?tab=shifts"
      },
      {
        "text": "Scroll to Weekly invoices in draft. Weeks that have closed are listed first."
      },
      {
        "text": "Click Issue now on the row, or click Issue all closed to issue every closed week at once. Issue all closed appears when more than one week has closed."
      }
    ],
    "notes": [
      "\"{n} weekly invoice(s) issued\" — with the new invoice numbers. The invoice is now approved, dated today, due in 14 days and locked, and it leaves Weekly invoices in draft.",
      "For NDIA-managed participants, issuing drafts one NDIS claim for each line. For participants whose route collects through a plan manager, it queues the invoice for the plan manager's review.",
      "\"Issued, but some follow-up steps need attention\" — the invoice was issued, but a claim or the plan-manager review couldn't be created. The message names each invoice and the problem.",
      "Issuing an invoice doesn't send it and doesn't lodge anything. Its NDIS claims are only drafted: there is no direct PRODA lodgement, so claims would go to the NDIA through the bulk claim file, and that file can't be exported at the moment. Use Send on the Invoices tab to send the invoice to its contact."
    ],
    "errors": [
      {
        "message": "{n} invoice(s) were NOT issued",
        "meaning": "Some invoices were refused. The message gives the reason for each one.",
        "fix": "Read the reason in the rows below."
      },
      {
        "message": "the week hasn't closed yet",
        "meaning": "The week has not ended in your organisation's time zone.",
        "fix": "Wait until Monday. It is issued automatically from 6am."
      },
      {
        "message": "no billable lines left — the empty draft was withdrawn",
        "meaning": "Every line had been removed, so the draft was deleted instead of being issued for $0.",
        "fix": "Nothing to do."
      },
      {
        "message": "it is a disputed invoice under correction — use Re-issue in the invoice list",
        "meaning": "The invoice was disputed and reverted to draft.",
        "fix": "Correct it and use Re-issue as on the Invoices tab."
      },
      {
        "message": "failed: {error}",
        "meaning": "A database error stopped this invoice. It stays a draft.",
        "fix": "Try again. If it keeps failing, contact ProtectorCare support with the error."
      },
      {
        "message": "{number}: {n} NDIS claim(s) refused (see shift alerts)",
        "meaning": "The invoice was issued, but some draft NDIS claims couldn't be created.",
        "fix": "Open the shift alerts for those shifts and fix what they name."
      },
      {
        "message": "Weekly invoice could not be issued",
        "meaning": "A notification to managers: the automatic issue failed for one invoice. It stays a draft and is retried the next hour.",
        "fix": "Read the error in the notification, fix it, or use Issue now."
      },
      {
        "message": "Couldn't load weekly invoices",
        "meaning": "The drafts list didn't load.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/invoicing-and-payments.md#issue-weekly-invoices",
    "checks": [
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Open — issues"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Add to weekly invoices"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "From Shifts"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Weekly invoices in draft"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Issue now"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Issue all closed"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "weekly invoice(s) issued"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Issued, but some follow-up steps need attention"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Send"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Invoices"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "invoice(s) were NOT issued"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "the week hasn't closed yet"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "no billable lines left — the empty draft was withdrawn"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "it is a disputed invoice under correction — use Re-issue in the invoice list"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Re-issue as"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "failed:"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "NDIS claim(s) refused (see shift alerts)"
      },
      {
        "file": "supabase/migrations/20260929040000_weekly_participant_invoices.sql",
        "text": "Weekly invoice could not be issued"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Couldn't load weekly invoices"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "manage-invoice",
    "version": 1,
    "title": "Send, dispute, correct or re-issue an invoice",
    "summary": "Send an invoice to its contact, or put a weekly invoice in dispute, correct its lines and re-issue it under a revision number.",
    "keywords": [
      "invoice",
      "send invoice",
      "email invoice",
      "dispute",
      "re-issue",
      "reissue",
      "revert to draft",
      "correct lines",
      "invoice history"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "finance"
    ],
    "surface": "desktop",
    "route": "/finance?tab=invoices",
    "when": [
      "Send uses the email address and phone number of the contact in the invoice's Customer column. On a weekly invoice that is the plan manager or support coordinator named on the care plan. A contact ProtectorCare creates for them has a name only, so add an email or phone to it first.",
      "Only an issued weekly invoice that is approved, sent, overdue or rejected can be disputed.",
      "Send isn't shown on a weekly invoice that is still collecting shifts or back in draft after a dispute. Issue or re-issue it first."
    ],
    "steps": [
      {
        "text": "Open the Invoices tab.",
        "route": "/finance?tab=invoices"
      },
      {
        "text": "Find the invoice: type in Search invoices... or choose a Status."
      },
      {
        "text": "To send it to its contact by email and text message, click Send on its row."
      },
      {
        "text": "If the payer disputes a weekly invoice, click Dispute."
      },
      {
        "text": "Describe the problem in What is disputed? and click Mark disputed."
      },
      {
        "text": "To correct it, click Revert to draft, say why in Why is it being corrected? and click Revert to draft in the box."
      },
      {
        "text": "Click Correct lines and type a Reason for these corrections."
      },
      {
        "text": "Change a line's Qty or Rate and click Save, or click the bin icon (Remove line) to take the line off."
      },
      {
        "text": "When the dispute is resolved, click Re-issue as. The button shows the new number: the original number with -01 added (-02 for a second re-issue)."
      },
      {
        "text": "Describe the outcome in How was the dispute resolved? and click Re-issue."
      },
      {
        "text": "Click History to see every dispute, reversion, correction and re-issue of the invoice."
      }
    ],
    "notes": [
      "\"Invoice sent via {channels}\" — the invoice was handed to the email and SMS services for its contact, and its status becomes sent.",
      "\"{number} marked disputed\" — the invoice is on hold with status disputed. It keeps its number.",
      "\"{number} is back in draft. Correct it, then re-issue it as {next}.\" — it keeps its number and shifts and shows In correction. It doesn't collect new shifts: shifts from the same week completed now go on a separate invoice.",
      "\"Invoice sent via {channels}\" appears even when the email or text message service fails, because the page doesn't check their answer. An invoice is also emailed only once: clicking Send again, including after a re-issue, sends no second email, although the message still says it was sent.",
      "A weekly invoice's contact is the plan manager or, failing that, the support coordinator named on the care plan, even though a support coordinator doesn't pay the invoice. A contact ProtectorCare creates for them has a name only, and a care plan that names neither (for example for a self-managed participant) leaves the invoice with no contact, so Send can't send it.",
      "The Correct lines box says to bill a removed shift again from \"Shift invoices\". That tab is labelled From Shifts."
    ],
    "errors": [
      {
        "message": "No email or phone on client record — add contact details first",
        "meaning": "The invoice's contact has no email address or phone number. Nothing was sent and the status didn't change.",
        "fix": "Add an email address or phone number to that contact, then click Send again."
      },
      {
        "message": "Failed to send invoice",
        "meaning": "Sending failed.",
        "fix": "Try again. If it keeps failing, contact ProtectorCare support."
      },
      {
        "message": "Only an issued, unpaid weekly invoice can be disputed (this one is {status})",
        "meaning": "The invoice is paid, cancelled or still a draft.",
        "fix": "Nothing to dispute. Record a credit note under Adjustments if needed."
      },
      {
        "message": "{n} NDIS claim(s) on {number} have already been submitted or paid. They will NOT be changed by this correction; adjust or cancel them with the NDIA separately.",
        "meaning": "A warning after Revert to draft: some claims for this invoice have left draft. Managers are notified too.",
        "fix": "Correct the invoice here, and adjust or cancel those claims with the NDIA yourself."
      },
      {
        "message": "Quantity and rate must be numbers above zero",
        "meaning": "A corrected line has an empty, zero or negative quantity or rate.",
        "fix": "Enter numbers above zero. To take the shift off the invoice, remove the line."
      },
      {
        "message": "This invoice has no billable lines left. Cancel or delete it instead of re-issuing it.",
        "meaning": "Every line was removed during the correction.",
        "fix": "Delete the invoice instead of re-issuing it."
      },
      {
        "message": "This invoice was already sent to {provider} as {number}. The accounting system still holds that version; update or credit it there.",
        "meaning": "A warning after re-issue: the earlier version was pushed to your accounting software and is not pushed again.",
        "fix": "Update or credit the invoice in your accounting software."
      },
      {
        "message": "Only managers and admins can change issued invoices",
        "meaning": "Your login has no manager or admin role.",
        "fix": "Ask a company admin to do it."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/invoicing-and-payments.md#send-dispute-correct-or-re-issue-an-invoice",
    "checks": [
      {
        "file": "src/pages/Finance.tsx",
        "text": "Send"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Customer"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Invoices"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Search invoices..."
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Status"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Dispute"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "What is disputed?"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "Mark disputed"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Revert to draft"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "Why is it being corrected?"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Correct lines"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "Reason for these corrections"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "Qty"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Rate"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "Save"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "Remove line"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Re-issue as"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "How was the dispute resolved?"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Re-issue"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "History"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Invoice sent via"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "marked disputed"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "In correction"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "is back in draft. Correct it, then re-issue it as"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "From Shifts"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Shift invoices"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "No email or phone on client record — add contact details first"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Failed to send invoice"
      },
      {
        "file": "supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql",
        "text": "Only an issued, unpaid weekly invoice can be disputed (this one is"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Adjustments"
      },
      {
        "file": "supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql",
        "text": "NDIS claim(s) on"
      },
      {
        "file": "supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql",
        "text": "have already been submitted or paid. They will NOT be changed by this correction; adjust or cancel them with the NDIA separately."
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "Quantity and rate must be numbers above zero"
      },
      {
        "file": "supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql",
        "text": "This invoice has no billable lines left. Cancel or delete it instead of re-issuing it."
      },
      {
        "file": "supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql",
        "text": "This invoice was already sent to"
      },
      {
        "file": "supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql",
        "text": ". The accounting system still holds that version; update or credit it there."
      },
      {
        "file": "supabase/migrations/20260929090100_weekly_invoice_dispute_reissue.sql",
        "text": "Only managers and admins can change issued invoices"
      }
    ]
  },
  {
    "id": "record-payment",
    "version": 1,
    "title": "Record a payment or partial payment",
    "summary": "Record money received against an invoice, in full or in part.",
    "keywords": [
      "payment",
      "paid",
      "partial payment",
      "receipt",
      "record payment",
      "mark paid",
      "balance owing"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "finance"
    ],
    "surface": "desktop",
    "route": "/finance?tab=invoices",
    "when": [
      "A weekly invoice must be issued first: one still collecting shifts, or back in draft after a dispute, can't take a payment.",
      "Paid, cancelled and rejected invoices have no Partial Pay button."
    ],
    "steps": [
      {
        "text": "Open the Invoices tab.",
        "route": "/finance?tab=invoices"
      },
      {
        "text": "Find the invoice and click Partial Pay on its row. On a sent invoice you can click Mark paid instead, which fills in the whole remaining balance."
      },
      {
        "text": "Check Already paid and Remaining at the top of the box."
      },
      {
        "text": "Type the Payment Amount ($)."
      },
      {
        "text": "Choose the Method and type a Reference if you have one."
      },
      {
        "text": "Click Record Payment."
      },
      {
        "text": "Open the Payments tab to see the payment listed.",
        "route": "/finance?tab=payments"
      }
    ],
    "notes": [
      "\"Payment recorded — invoice paid in full\" — the payments now cover the total, and the server marks the invoice paid.",
      "\"Partial payment recorded\" — the invoice keeps its status until its payments cover the total.",
      "\"Payment recorded\" — shown when you use Record Payment at the top of the page.",
      "Record Payment at the top of the page accepts any amount, even more than is owed, and the server doesn't check either, so an invoice can be overpaid. Use Partial Pay on the invoice's row, which refuses more than the balance.",
      "The Payments tab shows only the 50 most recent payments, and the Invoice list in the Record Payment form only the 50 most recently created invoices."
    ],
    "errors": [
      {
        "message": "Amount exceeds remaining balance of ${amount}",
        "meaning": "The amount is more than what is still owed on the invoice.",
        "fix": "Enter the remaining balance or less."
      },
      {
        "message": "Invalid amount",
        "meaning": "The amount is empty, zero or negative.",
        "fix": "Type an amount above zero."
      },
      {
        "message": "Couldn't confirm what has already been paid on this invoice — try again.",
        "meaning": "The payments already made couldn't be read, so nothing was recorded.",
        "fix": "Close the box and try again."
      },
      {
        "message": "Couldn't load payments already made: {error}",
        "meaning": "The box couldn't read the earlier payments, so Record Payment stays greyed out.",
        "fix": "Close the box and open it again."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/invoicing-and-payments.md#record-a-payment-or-partial-payment",
    "checks": [
      {
        "file": "src/pages/Finance.tsx",
        "text": "Partial Pay"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Invoices"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Mark paid"
      },
      {
        "file": "src/components/finance/PartialPaymentDialog.tsx",
        "text": "Already paid"
      },
      {
        "file": "src/components/finance/PartialPaymentDialog.tsx",
        "text": "Remaining"
      },
      {
        "file": "src/components/finance/PartialPaymentDialog.tsx",
        "text": "Payment Amount ($)"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Method"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Reference"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Record Payment"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Payments"
      },
      {
        "file": "src/components/finance/PartialPaymentDialog.tsx",
        "text": "Payment recorded — invoice paid in full"
      },
      {
        "file": "src/components/finance/PartialPaymentDialog.tsx",
        "text": "Partial payment recorded"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Payment recorded"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Invoice"
      },
      {
        "file": "src/components/finance/PartialPaymentDialog.tsx",
        "text": "Amount exceeds remaining balance of $"
      },
      {
        "file": "src/components/finance/PartialPaymentDialog.tsx",
        "text": "Invalid amount"
      },
      {
        "file": "src/components/finance/PartialPaymentDialog.tsx",
        "text": "Couldn't confirm what has already been paid on this invoice — try again."
      },
      {
        "file": "src/components/finance/PartialPaymentDialog.tsx",
        "text": "Couldn't load payments already made:"
      }
    ]
  },
  {
    "id": "billing-run",
    "version": 1,
    "title": "Create and track a billing run",
    "summary": "Batch everything ready to bill for one funding route and period into a run, and track it from Queued to Sent to Completed.",
    "keywords": [
      "billing run",
      "batch",
      "bulk claim run",
      "queued",
      "run status",
      "billing ops"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "finance"
    ],
    "surface": "desktop",
    "route": "/finance?tab=billing",
    "lead": "A billing run records a batch and its status. Marking it sent doesn't send anything.",
    "when": [
      "The run type's card must show items ready. New run is greyed out when there are none.",
      "The period can't end in the future.",
      "A run records the batch and its status. You still submit claims and send invoices on their own screens."
    ],
    "steps": [
      {
        "text": "Open the Billing runs tab.",
        "route": "/finance?tab=billing"
      },
      {
        "text": "On the card for the run type (NDIA bulk claim, Plan-managed invoices, Self-managed invoices or Aged-care statements), click New run."
      },
      {
        "text": "Check From and To. They start at the last full week, or the last full month for aged-care statements."
      },
      {
        "text": "Click Queue run."
      },
      {
        "text": "Do the work from the card's link: Claims, From Shifts or SaH claims."
      },
      {
        "text": "Under Runs, click Mark sent once the batch has gone out."
      },
      {
        "text": "Click Mark completed when it is settled, or Exceptions if some items came back."
      }
    ],
    "notes": [
      "A message gives the run type, how many items it holds and their value. The run is listed under Runs as Queued.",
      "\"Run marked {status}.\" — the run shows its new status. A queued run can also be cancelled with Cancel.",
      "Completed and cancelled runs are closed and show no buttons.",
      "Mark sent on a run doesn't send or lodge anything. NDIS claims would go to the NDIA through the bulk claim file you upload in myplace, because there is no direct PRODA lodgement, and Support at Home claims are staged and sent nowhere. The bulk claim file can't be exported at the moment."
    ],
    "errors": [
      {
        "message": "Nothing ready to bill for that period.",
        "meaning": "No ready items for that route fall in the period, or they are already in another run.",
        "fix": "Widen the period, or raise the invoices or claims first."
      },
      {
        "message": "The period can't end in the future.",
        "meaning": "To is after today.",
        "fix": "Set To to today or earlier."
      },
      {
        "message": "Check the period dates.",
        "meaning": "A date is missing, or To is before From.",
        "fix": "Correct the dates."
      },
      {
        "message": "Only a queued run can be cancelled.",
        "meaning": "The run has already been marked sent.",
        "fix": "Mark it completed, or exceptions, instead."
      },
      {
        "message": "This run is closed.",
        "meaning": "The run is completed or cancelled.",
        "fix": "Create a new run if you need one."
      },
      {
        "message": "Only managers can run billing.",
        "meaning": "Your login has no manager or admin role.",
        "fix": "Ask a company admin."
      },
      {
        "message": "Only managers can see billing runs.",
        "meaning": "The tab can't show runs to your login.",
        "fix": "Ask a company admin."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/invoicing-and-payments.md#create-and-track-a-billing-run",
    "checks": [
      {
        "file": "src/components/finance/BillingOps.tsx",
        "text": "New run"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Billing runs"
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "NDIA bulk claim"
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "Plan-managed invoices"
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "Self-managed invoices"
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "Aged-care statements"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "From"
      },
      {
        "file": "src/components/finance/WeeklyInvoiceRevisionDialogs.tsx",
        "text": "To"
      },
      {
        "file": "src/components/finance/BillingOps.tsx",
        "text": "Queue run"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Claims"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "From Shifts"
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "SaH claims"
      },
      {
        "file": "src/components/finance/BillingOps.tsx",
        "text": "Runs"
      },
      {
        "file": "src/components/finance/BillingOps.tsx",
        "text": "Mark sent"
      },
      {
        "file": "src/components/finance/BillingOps.tsx",
        "text": "Mark completed"
      },
      {
        "file": "src/components/finance/BillingOps.tsx",
        "text": "Exceptions"
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "Queued"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "Cancel"
      },
      {
        "file": "src/components/finance/BillingOps.tsx",
        "text": "Run marked"
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "Nothing ready to bill for that period."
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "The period can’t end in the future."
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "Check the period dates."
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "Only a queued run can be cancelled."
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "This run is closed."
      },
      {
        "file": "src/lib/billing-runs.ts",
        "text": "Only managers can run billing."
      },
      {
        "file": "src/components/finance/BillingOps.tsx",
        "text": "Only managers can see billing runs."
      }
    ]
  },
  {
    "id": "ndis-funding-periods",
    "version": 1,
    "title": "Generate NDIS funding periods",
    "summary": "Split an NDIS care plan into quarterly or monthly funding periods, so spending is tracked against each tranche and not just the plan total.",
    "keywords": [
      "funding period",
      "funding periods",
      "tranche",
      "tranches",
      "quarterly",
      "monthly",
      "generate periods",
      "ndis funding",
      "cadence"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "funding-periods"
    ],
    "surface": "desktop",
    "route": "/funding-periods",
    "when": [
      "The participant's care plan has a start date and an end date, and no funding periods yet. Only plans like that are listed, and the Generate periods card is hidden when there are none.",
      "The plan's funding is right. Each period's amount is fixed when you generate, as a share of the plan's funding buckets (the categories on Budget Reports, not the Funds Management tracker) or, when it has none, the plan's total budget.",
      "Decide the cadence. Detect cadence often picks quarterly for plans with SIL, SDA or plan-management funding, so choose Monthly yourself for those plans."
    ],
    "steps": [
      {
        "text": "Open NDIS Funding Periods from the sidebar.",
        "route": "/funding-periods"
      },
      {
        "text": "In the Generate periods card, open Choose a plan… and pick the plan. Each plan is shown with the client's name and the plan's start and end dates."
      },
      {
        "text": "Leave the second list on Detect cadence, or choose Quarterly or Monthly."
      },
      {
        "text": "Click Generate."
      }
    ],
    "notes": [
      "\"{n} {cadence} period(s) generated\" — the periods appear under Defined periods, numbered from 1, with their From and To dates and the amount Released in each. The plan leaves the Choose a plan… list.",
      "From now on, each new NDIS claim for this participant is matched to the period its delivery starts in. A claim whose delivery runs past the end of that period is refused, so claim each period's days separately.",
      "There is no way in the app to change a period's dates or released amount, remove a plan's periods, or generate them again, even when the plan's funding or dates change later. The Ops Inbox button Check the plan dates / regenerate periods only opens this page. Check the plan's dates and funding before you click Generate.",
      "Detect cadence only looks at the names and codes of the plan's funding buckets, and the buckets ProtectorCare creates never mention SIL, SDA or plan management, so it picks quarterly for those plans. Choose Monthly yourself when the plan needs it.",
      "Defined periods lists at most 200 periods, and the page uses the same 200 to decide which plans have none. In a larger organisation, a plan whose periods aren't among them is offered under Generate periods, and generating it only says \"This plan already has periods.\""
    ],
    "errors": [
      {
        "message": "the plan needs valid start and end dates before periods can be generated",
        "meaning": "The plan's end date is before its start date. The message starts with a capital letter on screen.",
        "fix": "Correct the dates on the care plan, then generate again."
      },
      {
        "message": "This plan already has periods.",
        "meaning": "The plan has periods already, for example because someone generated them after you opened the page. Nothing was created: a plan's periods are generated once.",
        "fix": "Reload the page and find the plan under Defined periods. If its periods aren't listed, the page has reached its limit of 200 periods."
      },
      {
        "message": "care plan not found",
        "meaning": "The plan was removed after you opened the page. The message starts with a capital letter on screen.",
        "fix": "Reload the page and choose again."
      },
      {
        "message": "Couldn't load funding periods.",
        "meaning": "The page couldn't read the funding periods, so nothing is shown.",
        "fix": "Reload the page. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/ndis-funding-periods.md#generate-ndis-funding-periods",
    "checks": [
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Generate periods"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Detect cadence"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Monthly"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "NDIS Funding Periods"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Choose a plan…"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Quarterly"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Generate"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Defined periods"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "From"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "To"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Released"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "period(s) generated"
      },
      {
        "file": "supabase/migrations/20260911090000_phaseL_ops_actions_act.sql",
        "text": "Check the plan dates / regenerate periods"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "This plan already has periods."
      },
      {
        "file": "supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql",
        "text": "the plan needs valid start and end dates before periods can be generated"
      },
      {
        "file": "supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql",
        "text": "care plan not found"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Couldn't load funding periods."
      }
    ]
  },
  {
    "id": "ndis-period-rollover",
    "version": 1,
    "title": "Roll over what's left at the end of a funding period",
    "summary": "Move the money left in a finished funding period into the next period of the same plan.",
    "keywords": [
      "roll over",
      "rollover",
      "unspent",
      "carried in",
      "carry forward",
      "leftover",
      "tranche",
      "funding period rollover"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "funding-periods"
    ],
    "surface": "desktop",
    "route": "/funding-periods",
    "when": [
      "The period has ended. Roll over appears from the day after its To date. The page counts days in UTC, so in Australia the button appears part-way through that morning rather than at midnight.",
      "The plan has a later period. Money never moves into a different plan, so a plan's last period can't be rolled over.",
      "It is before 1 February 2027. From that date every rollover is refused."
    ],
    "steps": [
      {
        "text": "Open NDIS Funding Periods from the sidebar.",
        "route": "/funding-periods"
      },
      {
        "text": "In Defined periods, find the period by its Client, period number and From and To dates."
      },
      {
        "text": "In the Rollover column, click Roll over. There is no confirmation step: the rollover happens straight away."
      }
    ],
    "notes": [
      "\"${amount} rolled into period #{n}\" — the amount is added to Carried in on the next period, and this period now shows rolled.",
      "\"Nothing remained to roll over.\" — the period had nothing left, or was overspent. It still shows rolled, and can't be rolled over again.",
      "Periods that haven't ended show current instead of a button.",
      "Defined periods lists at most 200 periods, newest start date first. In a larger organisation, older periods that have ended may not be listed, so you can't roll them over from this page."
    ],
    "errors": [
      {
        "message": "no next period in this plan to roll into — rollover never crosses plans",
        "meaning": "This is the plan's last period. Leftover money doesn't move into the participant's next plan. The message starts with a capital letter on screen.",
        "fix": "Nothing to do: the money stays with this period."
      },
      {
        "message": "this period was already rolled over on {date}",
        "meaning": "Someone rolled this period over already. The message starts with a capital letter on screen.",
        "fix": "Reload the page to see the period marked rolled."
      },
      {
        "message": "the next period has already been rolled over itself — rolling into it would strand the money; resolve manually",
        "meaning": "The next period was rolled over before this one, so money added to it now would never move on. The message starts with a capital letter on screen.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "this period has not ended yet (ends {date}) — rollover applies to finished tranches",
        "meaning": "By the database's date, the period hasn't finished. The message starts with a capital letter on screen.",
        "fix": "Try again after the date shown."
      },
      {
        "message": "this period was rolled over concurrently — nothing was double-credited",
        "meaning": "Someone else rolled the period over at the same moment. Nothing was added twice. The message starts with a capital letter on screen.",
        "fix": "Reload the page."
      },
      {
        "message": "Fund rollover ended on 1 Feb 2027 under Act No. 66 of 2026 — unspent tranche funds no longer carry forward.",
        "meaning": "From 1 February 2027 every rollover is refused, although the Roll over button still shows.",
        "fix": "Nothing to do: leftover money stays with its period."
      },
      {
        "message": "Couldn't load funding periods.",
        "meaning": "The page couldn't read the funding periods, so nothing is shown.",
        "fix": "Reload the page. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/ndis-funding-periods.md#roll-over-whats-left-at-the-end-of-a-funding-period",
    "checks": [
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Roll over"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "To"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "NDIS Funding Periods"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Defined periods"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Client"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "From"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Rollover"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Carried in"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "rolled"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "rolled into period #"
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Nothing remained to roll over."
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "current"
      },
      {
        "file": "supabase/migrations/20260910150000_phaseK_verification_hardening.sql",
        "text": "no next period in this plan to roll into — rollover never crosses plans"
      },
      {
        "file": "supabase/migrations/20260910150000_phaseK_verification_hardening.sql",
        "text": "this period was already rolled over on"
      },
      {
        "file": "supabase/migrations/20260910150000_phaseK_verification_hardening.sql",
        "text": "the next period has already been rolled over itself — rolling into it would strand the money; resolve manually"
      },
      {
        "file": "supabase/migrations/20260910150000_phaseK_verification_hardening.sql",
        "text": "this period has not ended yet (ends"
      },
      {
        "file": "supabase/migrations/20260910150000_phaseK_verification_hardening.sql",
        "text": ") — rollover applies to finished tranches"
      },
      {
        "file": "supabase/migrations/20260910150000_phaseK_verification_hardening.sql",
        "text": "this period was rolled over concurrently — nothing was double-credited"
      },
      {
        "file": "supabase/migrations/20260910150000_phaseK_verification_hardening.sql",
        "text": "Fund rollover ended on 1 Feb 2027 under Act No. 66 of 2026 — unspent tranche funds no longer carry forward."
      },
      {
        "file": "src/pages/FundingPeriods.tsx",
        "text": "Couldn't load funding periods."
      }
    ]
  },
  {
    "id": "ndis-bulk-claim",
    "version": 1,
    "title": "Send NDIS claims to myplace with a bulk claim CSV",
    "summary": "Export your draft NDIS claims as an NDIA bulk payment request file and upload it in myplace yourself.",
    "keywords": [
      "claim",
      "ndis claim",
      "bulk claim",
      "myplace",
      "proda",
      "submit claims",
      "bulk payment request",
      "ndia csv",
      "import outcome",
      "claim rejected",
      "registration",
      "registration not declared",
      "can't claim",
      "claim directly",
      "registration number"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/client-management?tab=ndis_claims",
    "lead": "Exporting the bulk claim file doesn't work at the moment: every row fails with RegistrationNumber required, so Export stays greyed out. Contact ProtectorCare support. There is no direct PRODA submission either.",
    "when": [
      "Your organisation's NDIS registration is declared and verified by Protector & Care. Until then Bulk Claim CSV is greyed out.",
      "Export the claims while they are still drafts. Submitted claims are left out of the file, so export before you submit.",
      "Each support item on the claims is in your Price Guide with an Effective From date of today or earlier."
    ],
    "steps": [
      {
        "text": "Open Client Management: company admins use the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose it under Navigation.",
        "route": "/client-management"
      },
      {
        "text": "In the selector at the top right, choose National Disability."
      },
      {
        "text": "In the page's own menu, expand Admin & Billing and click Claims.",
        "route": "/client-management?tab=ndis_claims"
      },
      {
        "text": "Click Bulk Claim CSV."
      },
      {
        "text": "In Bulk Payment Request — review & export, read the Status column. Rows marked valid go in the file; rows with errors are left out."
      },
      {
        "text": "Click the Export button at the bottom. Its label shows how many valid rows go in the file, and the file downloads."
      },
      {
        "text": "Sign in to myplace and upload the downloaded file there."
      },
      {
        "text": "To invoice the exported claims, tick them in the list and click the Submit button that appears above it."
      },
      {
        "text": "When myplace gives you the payment results as a CSV file, click Import Outcome and choose that file."
      }
    ],
    "notes": [
      "In the review, each row with a problem lists its errors as the field name, a colon and the message. Only rows marked valid are exported.",
      "\"Exported {n} claim line(s) to NDIA CSV\" — the file has downloaded. Each exported claim keeps its claim reference, which matches the results later. The claims stay drafts until you submit them or import their results.",
      "\"Reconciled {n} outcome(s)\" — the results are in. Paid claims show paid and rejected claims show rejected.",
      "Exporting the file doesn't work at the moment. The file's registration number isn't taken from your verified registration: it is read from a business profile that this page can't fill in. So every row fails with RegistrationNumber required, Export stays greyed out and nothing can be exported. Contact ProtectorCare support.",
      "Exporting doesn't mark the claims as sent. They stay drafts and are offered again, with the same claim references, the next time you click Bulk Claim CSV. Check myplace before you upload another file so the same claims aren't sent twice.",
      "ProtectorCare can't send claims to the NDIA itself, through PRODA or otherwise. The Claims tab says \"Lodge via Bulk Claim CSV in myplace — direct PRODA submission isn't available yet.\" The bulk claim file is for you to upload in myplace yourself, once it can be exported."
    ],
    "errors": [
      {
        "message": "{field} is required",
        "meaning": "A value the NDIA file needs is empty; the field name comes first. RegistrationNumber is currently missing on every row: the file takes your registration number from a business profile, not from your verified registration, and this page has nowhere to enter it.",
        "fix": "For RegistrationNumber, contact ProtectorCare support. For other fields, create a corrected claim with New Claim."
      },
      {
        "message": "Registration not declared for {program}.",
        "meaning": "The banner at the top of the tab: your organisation hasn't said whether it is a registered NDIS provider or works under an umbrella provider, so Bulk Claim CSV is greyed out.",
        "fix": "A company admin declares it with the Admin → Registration link in the banner. Managers can't open that page, so ask a company admin."
      },
      {
        "message": "Your {program} registration is pending Protector & Care verification.",
        "meaning": "You declared a registration number, but it isn't verified yet. Until it is, you can't claim NDIS directly, and your umbrella provider claims for your services.",
        "fix": "Wait for the verification. If it is taking too long, contact ProtectorCare support."
      },
      {
        "message": "Your organisation isn't {program}-registered — you can't claim {program} directly.",
        "meaning": "Your organisation is declared as working under an umbrella provider, which claims for the NDIS services you deliver.",
        "fix": "Nothing to export here. If your organisation is now registered, a company admin changes the declaration with Admin → Registration."
      },
      {
        "message": "NDISNumber is missing — the participant has no NDIS number on record",
        "meaning": "The client's record has no NDIS number.",
        "fix": "Add the NDIS number to the client's record, then click Bulk Claim CSV again."
      },
      {
        "message": "NDISNumber must be 9 digits starting with 43",
        "meaning": "The NDIS number on the client's record isn't in the NDIA's format.",
        "fix": "Correct it on the client's record, then click Bulk Claim CSV again."
      },
      {
        "message": "SupportNumber {item} not found in the current NDIS price guide",
        "meaning": "The item isn't in your Price Guide with an Effective From date of today or earlier, or its Effective To date has passed. Items loaded from a file have no dates.",
        "fix": "Remove the item on Price Guide and add it again with Add Item, filling in Effective From."
      },
      {
        "message": "UnitPrice {price} exceeds the price cap {cap} for {item}",
        "meaning": "The claim's unit price is higher than the item's National Price ($) in your price guide.",
        "fix": "Check the item's price on Price Guide. Claims can't be edited on this tab, so create a corrected claim with New Claim if the claim is wrong."
      },
      {
        "message": "Couldn't read participants' NDIS numbers: {error}",
        "meaning": "The review couldn't read the clients' NDIS numbers.",
        "fix": "Refresh the page and try again. If it keeps happening, contact ProtectorCare support."
      },
      {
        "message": "Only draft claims can be {action}: {claims}",
        "meaning": "When you submitted, some ticked claims were no longer drafts. Nothing was changed.",
        "fix": "Refresh the page, then tick only draft claims."
      },
      {
        "message": "Outcome file has no data rows",
        "meaning": "The results file you chose is empty apart from its heading row.",
        "fix": "Check that you downloaded the right file from myplace."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/ndis-pricing-and-claims.md#send-ndis-claims-to-myplace-with-a-bulk-claim-csv",
    "checks": [
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Bulk Claim CSV"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Price Guide"
      },
      {
        "file": "src/components/client-management/NDISPriceGuide.tsx",
        "text": "Effective From"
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
        "file": "src/pages/ClientManagement.tsx",
        "text": "National Disability"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Admin & Billing"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Claims"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Bulk Payment Request — review &amp; export"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Status"
      },
      {
        "file": "supabase/functions/fetch-ndis-price-guide/index.ts",
        "text": "valid"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Export"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Submit"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Import Outcome"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Exported"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "claim line(s) to NDIA CSV"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Reconciled"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "outcome(s)"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Lodge via Bulk Claim CSV in myplace — direct PRODA submission isn't available yet."
      },
      {
        "file": "src/lib/ndis-bulk-claim.ts",
        "text": "is required"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "New Claim"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "Registration not declared for"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "Admin → Registration"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "Your"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "registration is pending Protector &amp; Care verification."
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "Your organisation isn't"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "-registered — you can't claim"
      },
      {
        "file": "src/components/registration/ClaimingGate.tsx",
        "text": "directly."
      },
      {
        "file": "src/lib/ndis-bulk-claim.ts",
        "text": "NDISNumber is missing — the participant has no NDIS number on record"
      },
      {
        "file": "src/lib/ndis-bulk-claim.ts",
        "text": "NDISNumber must be 9 digits starting with 43"
      },
      {
        "file": "src/lib/ndis-bulk-claim.ts",
        "text": "SupportNumber"
      },
      {
        "file": "src/lib/ndis-bulk-claim.ts",
        "text": "not found in the current NDIS price guide"
      },
      {
        "file": "src/components/client-management/NDISPriceGuide.tsx",
        "text": "Effective To"
      },
      {
        "file": "src/components/client-management/NDISPriceGuide.tsx",
        "text": "Add Item"
      },
      {
        "file": "src/lib/ndis-bulk-claim.ts",
        "text": "UnitPrice"
      },
      {
        "file": "src/lib/ndis-bulk-claim.ts",
        "text": "exceeds the price cap"
      },
      {
        "file": "src/lib/ndis-bulk-claim.ts",
        "text": "for"
      },
      {
        "file": "src/components/client-management/NDISPriceGuide.tsx",
        "text": "National Price ($)"
      },
      {
        "file": "src/lib/client-pii.ts",
        "text": "Couldn't read participants' NDIS numbers:"
      },
      {
        "file": "supabase/migrations/20260929000100_audit_money_write_security.sql",
        "text": "Only draft claims can be"
      },
      {
        "file": "src/components/client-management/NDISClaimsManager.tsx",
        "text": "Outcome file has no data rows"
      }
    ]
  },
  {
    "id": "hcp-price-upload",
    "version": 1,
    "title": "Upload a Home Care Package price schedule",
    "summary": "Have AI read your Home Care Package price schedule from a file, then approve or reject the rows it found.",
    "keywords": [
      "hcp",
      "home care package",
      "price schedule",
      "hcp prices",
      "upload schedule",
      "extract prices",
      "pending review",
      "approve prices"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/client-management?tab=hcp_upload",
    "when": [
      "Home Care Packages were replaced by Support at Home on 1 November 2025. For current aged-care prices, choose Aged Care at the top right and use Price Guide instead.",
      "Have the schedule as a PDF, DOCX, CSV or TXT file. Only the first 20,000 characters of its text are read, and at most 500 rows are kept.",
      "A scanned PDF with no text in it can't be read."
    ],
    "steps": [
      {
        "text": "Open Client Management from the sidebar.",
        "route": "/client-management"
      },
      {
        "text": "In the page's own menu, expand Admin & Billing and click HCP Price Upload.",
        "route": "/client-management?tab=hcp_upload"
      },
      {
        "text": "Click Upload schedule."
      },
      {
        "text": "Set the Default effective-from date. It is used for rows whose file gives no start date."
      },
      {
        "text": "Choose the file."
      },
      {
        "text": "Click Extract and wait while the AI reads the schedule."
      },
      {
        "text": "In Pending review, tick the rows that are right, or click Select all."
      },
      {
        "text": "Click Approve & activate. To reject the ticked rows instead, type at least 3 characters in the rejection notes box and click Reject."
      }
    ],
    "notes": [
      "\"Extracted {n} price rows\" — the rows are listed under Pending review, waiting for you.",
      "\"Approved {n} prices.\" — the rows leave the queue and are marked active.",
      "\"Rejected {n} prices — feedback saved for next extraction.\" — the rows are dismissed, and your notes are given to the AI next time it reads a schedule for your organisation.",
      "The tab opens for managers, but only company admins and platform admins can extract, approve or reject. A manager's file is still saved to your organisation's files before the refusal.",
      "Approving doesn't decide which HCP prices are used. The card says approved rows apply to claims, but the HCP fallback looks a price up by level without checking whether the row was approved."
    ],
    "errors": [
      {
        "message": "admin_role_required",
        "meaning": "Shown under Upload failed or Approve failed: only company admins and platform admins can extract or approve HCP prices.",
        "fix": "Ask a company admin."
      },
      {
        "message": "Upload a PDF, DOCX, CSV, or TXT file.",
        "meaning": "The file is another type.",
        "fix": "Save the schedule as one of those types and try again."
      },
      {
        "message": "Could not read text from the file.",
        "meaning": "The file has almost no readable text, for example a scanned PDF.",
        "fix": "Use a PDF with selectable text, or a DOCX or CSV copy."
      },
      {
        "message": "no_rows_extracted",
        "meaning": "The AI found no price rows in the file.",
        "fix": "Try a clearer copy of the schedule."
      },
      {
        "message": "Too many attempts — wait a few minutes and try again.",
        "meaning": "Too many AI requests in a short time.",
        "fix": "Wait a few minutes, then click Extract again."
      },
      {
        "message": "ai_credits_exhausted",
        "meaning": "The AI service your organisation uses has run out of credit.",
        "fix": "Contact ProtectorCare support, or top up your own AI connection if you use one."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/ndis-pricing-and-claims.md#upload-a-home-care-package-price-schedule",
    "checks": [
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Aged Care"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Price Guide"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Client Management"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Admin & Billing"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "HCP Price Upload"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Upload schedule"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Default effective-from date"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Extract"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Pending review"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Select all"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Approve & activate"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Reject"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Extracted"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "price rows"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Approved"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "prices."
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Rejected"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "prices — feedback saved for next extraction."
      },
      {
        "file": "supabase/functions/extract-hcp-prices/index.ts",
        "text": "admin_role_required"
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Upload a PDF, DOCX, CSV, or TXT file."
      },
      {
        "file": "src/components/finance/HcpPriceUploader.tsx",
        "text": "Could not read text from the file."
      },
      {
        "file": "supabase/functions/extract-hcp-prices/index.ts",
        "text": "no_rows_extracted"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Too many attempts — wait a few minutes and try again."
      },
      {
        "file": "supabase/functions/extract-hcp-prices/index.ts",
        "text": "ai_credits_exhausted"
      }
    ]
  },
  {
    "id": "build-schedule-report",
    "version": 1,
    "title": "Build, save and schedule a report",
    "summary": "Build a table from one kind of record, save the set-up to run again, and have the result emailed to people daily, weekly or monthly.",
    "keywords": [
      "report",
      "reporting",
      "report builder",
      "build report",
      "schedule report",
      "email report",
      "scheduled report",
      "saved report",
      "export",
      "csv",
      "excel",
      "group by"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "reporting"
    ],
    "surface": "desktop",
    "route": "/reporting",
    "lead": "Reporting has no NDIS or compliance reports. Its builder covers invoices, deals, sales orders, employees, products, expenses, leads and helpdesk tickets.",
    "when": [
      "The Reporting module must be switched on for your organisation. It comes with the Growth plan and above.",
      "Have the email addresses of the people who should receive a scheduled report. They don't need a ProtectorCare login.",
      "If you will schedule the report, pick its columns before you save it. A report saved with no columns picked emails every column of the record."
    ],
    "steps": [
      {
        "text": "In the sidebar, open Platform → Reporting, then click the Report Builder tab.",
        "route": "/reporting"
      },
      {
        "text": "Under Data Source, choose Invoices, Deals, Sales Orders, Employees, Products, Expenses, Leads or Helpdesk Tickets."
      },
      {
        "text": "Under Columns, click each column you want. If you pick none, every column listed is shown."
      },
      {
        "text": "To narrow the rows, click Filter, choose a column and Equals, Not Equal, Greater, Less or Contains, then type the Value."
      },
      {
        "text": "To total by group, choose a column under Group By, choose Sum or Average under Aggregate, then choose the number Column to total."
      },
      {
        "text": "Click Run Report."
      },
      {
        "text": "To download the result, click CSV or Excel."
      },
      {
        "text": "Click Save, type a Name, then click Save in the Save report box."
      },
      {
        "text": "Open the Saved Reports tab and click Schedule on the report's row."
      },
      {
        "text": "Choose the Frequency: Daily, Weekly or Monthly."
      },
      {
        "text": "Under Recipients, type the email addresses, separated by commas."
      },
      {
        "text": "Click Save schedule."
      }
    ],
    "notes": [
      "\"Results — {count} rows\" appears under the builder, or \"Results — {count} groups\" when you totalled by group. The headings are the database's column names.",
      "\"Report saved — reuse it from Saved Reports\" — the report is listed on the Saved Reports tab for every manager and admin in your organisation.",
      "\"Scheduled\" with \"Report will be emailed on the chosen cadence.\" — the row shows the frequency, and its button now reads Edit schedule. The first email goes into the send queue at the next daily run, at 08:00 UTC (6 pm AEST, 7 pm during daylight saving).",
      "The builder reads at most 100 rows, in no set order, and totals by group cover only those rows. The scheduled email reads up to 500, so its totals can differ from the screen. If the result shows 100 rows, assume it is cut short and add filters until it shows fewer.",
      "Count under Aggregate shows the plain rows unless a Column was picked first. To count by group, choose Sum, pick a Column, then switch to Count. Leads and Helpdesk Tickets have no number column to pick.",
      "If you save a report without picking columns, its scheduled email holds every column of that record, not only the ones listed under Columns. For Employees that includes home address, emergency contact, BSB, bank account name and super details. Pick the columns before you save a report you will schedule.",
      "Helpdesk Tickets lists a Ticket # column that the database doesn't have, so a run with no columns picked, or with Ticket # picked, shows \"No results found. Adjust filters and try again.\" Pick the other columns.",
      "PDF doesn't give you a printable report. Use CSV or Excel.",
      "Nothing in the app shows when a schedule last ran or whether its emails went out. A schedule that can't run is skipped every day without a message, for example one for a report saved before scheduled emails were added in July 2026. Ask a recipient to confirm the first email arrives. If it doesn't, Run the saved report, Save it again under a new name and schedule the new one.",
      "\"Scheduled\" appears even when the schedule wasn't saved, because the page doesn't check the database's answer. After you click Save schedule, check the report's row on Saved Reports: if it doesn't show the frequency you chose, the schedule wasn't saved."
    ],
    "errors": [
      {
        "message": "Enter at least one valid recipient email",
        "meaning": "None of the text under Recipients looks like an email address.",
        "fix": "Type full email addresses, separated by commas, then click Save schedule again."
      },
      {
        "message": "Couldn't schedule",
        "meaning": "No valid recipient email was typed: the line under it reads \"Enter at least one valid recipient email\". It doesn't appear when the database refuses the save.",
        "fix": "Type full email addresses, separated by commas, then click Save schedule again."
      },
      {
        "message": "No results found. Adjust filters and try again.",
        "meaning": "Nothing matches your filters, or the database refused the query: for example Contains on a number, date or status column, a status typed differently from how it is stored, or a Helpdesk Tickets report that includes Ticket #.",
        "fix": "Loosen or remove filters. Type values exactly as they appear in the results. For Helpdesk Tickets, pick columns other than Ticket #."
      },
      {
        "message": "{module} is not switched on",
        "meaning": "The Reporting module is off for your organisation.",
        "fix": "A company admin switches it on: for company admins and platform admins, Open Modules on that screen opens the module list. A manager who clicks it goes back to the dashboard, so ask a company admin."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/reporting.md#build-save-and-schedule-a-report",
    "checks": [
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Reporting"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Platform"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Report Builder"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Data Source"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Invoices"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Deals"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Sales Orders"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Employees"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Products"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Expenses"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Leads"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Helpdesk Tickets"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Columns"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Filter"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Equals"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Not Equal"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Greater"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Less"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Contains"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Value"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Group By"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Sum"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Average"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Aggregate"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Column"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Run Report"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "CSV"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Excel"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Save"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Name"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Save report"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Saved Reports"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Schedule"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Frequency"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Daily"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Weekly"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Monthly"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Recipients"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Save schedule"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Results —"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "rows"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "groups"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Report saved — reuse it from Saved Reports"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Edit schedule"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Scheduled"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Report will be emailed on the chosen cadence."
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Count"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "Ticket #"
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "No results found. Adjust filters and try again."
      },
      {
        "file": "src/components/ReportBuilder.tsx",
        "text": "PDF"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Run"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Enter at least one valid recipient email"
      },
      {
        "file": "src/pages/Reporting.tsx",
        "text": "Couldn't schedule"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Open Modules"
      }
    ]
  },
  {
    "id": "authorise-subcontractor-shift",
    "version": 1,
    "title": "Authorise a subcontractor's shift (coordinator sign-off)",
    "summary": "Give your coordinator sign-off on a shift a subcontractor's worker delivered, for the amount and NDIS support item the row shows.",
    "keywords": [
      "subcontractor",
      "authorise",
      "sign off",
      "shift authorisation",
      "amount changed",
      "authorise sc",
      "coordinator sign-off"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin/subcontractor-claims",
    "lead": "Your sign-off is the coordinator one. A PRTCAS operator in the shift's own organisation gives the PRTCAS sign-off, normally in the PRTCAS workspace.",
    "when": [
      "The shift is listed in the Shift authorisations card with an amount and an NDIS support item. If either didn't load, the buttons stay greyed out until you reload the page.",
      "Check the amount and the support item first: your sign-off covers exactly what the row shows.",
      "Visits a subcontractor staged as claims aren't in this card. Sign those in the claims table at the top of the page instead."
    ],
    "steps": [
      {
        "text": "Open Subcontractor Claims.",
        "route": "/admin/subcontractor-claims"
      },
      {
        "text": "Scroll to the Shift authorisations card under the claims table."
      },
      {
        "text": "Check the row: participant and worker, visit date, rostered times, shift status, the amount and how it is worked out, and the NDIS support item."
      },
      {
        "text": "Click Authorise (SC) to give your sign-off, or click Reject if the shift shouldn't be billed."
      },
      {
        "text": "If a warning says the amount or the support item changed, check the refreshed row, then click Authorise (SC) again."
      }
    ],
    "notes": [
      "\"Coordinator sign-off recorded — PRTCAS must sign next.\" — the row now shows SC ✓ and stays in the card until a PRTCAS operator signs.",
      "\"Shift authorised — {amount} added to the week's draft invoice.\" — both sign-offs are in, the shift was completed, and it was billed on the participant's weekly draft invoice. The row leaves the card.",
      "\"Shift authorised. It hasn't been billed yet.\" — both sign-offs are in, but the shift isn't completed yet. It is billed after it is completed.",
      "You can't give the PRTCAS sign-off unless you are a PRTCAS operator who belongs to the shift's organisation: the Authorise (PRTCAS) button appears only for PRTCAS operators, and the server refuses one from another organisation. A coordinator's sign-off alone never bills the shift, so these sign-offs are given in the PRTCAS workspace, where a subcontractor's shifts normally sit."
    ],
    "errors": [
      {
        "message": "The amount changed since the list was loaded, so nothing was recorded.",
        "meaning": "The shift now bills a different amount from the one you were shown, for example because its attendance or price changed. The message gives both amounts.",
        "fix": "Check the refreshed row, then sign or reject again."
      },
      {
        "message": "The support item changed since the list was loaded, so nothing was recorded.",
        "meaning": "The shift now bills on a different NDIS support item.",
        "fix": "Check the new support item, then sign or reject again."
      },
      {
        "message": "Coordinator sign-off recorded, but PRTCAS's earlier sign-off no longer counts.",
        "meaning": "PRTCAS signed for a different amount, unit or support item from the one you signed, so their sign-off was cleared and yours counts as the first.",
        "fix": "A PRTCAS operator must sign again for what the row shows now."
      },
      {
        "message": "Shift authorised, but it wasn't billed.",
        "meaning": "Both sign-offs are in, but billing refused the shift. The second line of the message says why.",
        "fix": "Fix what it names, then bill the shift again from Finance → From Shifts → Add to weekly invoices."
      },
      {
        "message": "This shift was already authorised.",
        "meaning": "Someone gave the last sign-off before you clicked.",
        "fix": "Nothing to do."
      },
      {
        "message": "the same person cannot provide both authorization legs",
        "meaning": "You already gave the other sign-off on this shift.",
        "fix": "Another person must give this one."
      },
      {
        "message": "Auditor logins can't sign off deliveries.",
        "meaning": "You are signed in with an auditor login.",
        "fix": "Sign in with your own manager or admin login."
      },
      {
        "message": "The amount didn't load — reload the page before signing.",
        "meaning": "The row has no amount you could sign, so its buttons are greyed out.",
        "fix": "Reload the page."
      },
      {
        "message": "Nothing was recorded: the amount you were shown wasn't sent with your decision.",
        "meaning": "The page didn't send the amount it showed, so the server refused the sign-off.",
        "fix": "Reload the page, check the amount, then sign or reject again."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/subcontractor-shifts-and-payments.md#authorise-a-subcontractors-shift-coordinator-sign-off",
    "checks": [
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Shift authorisations"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Subcontractor Claims"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Authorise (SC)"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Reject"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "SC ✓"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Coordinator sign-off recorded — PRTCAS must sign next."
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
        "text": "Shift authorised. It hasn't been billed yet."
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Authorise (PRTCAS)"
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
        "text": "Coordinator sign-off recorded, but PRTCAS's earlier sign-off no longer counts."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Shift authorised, but it wasn't billed."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "From Shifts"
      },
      {
        "file": "src/components/finance/ShiftInvoiceGenerator.tsx",
        "text": "Add to weekly invoices"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "This shift was already authorised."
      },
      {
        "file": "supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql",
        "text": "the same person cannot provide both authorization legs"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Auditor logins can't sign off deliveries."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "The amount didn't load — reload the page before signing."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Nothing was recorded: the amount you were shown wasn't sent with your decision."
      }
    ]
  },
  {
    "id": "sign-subcontractor-claim",
    "version": 1,
    "title": "Sign or reject a subcontractor delivery claim",
    "summary": "Give your coordinator sign-off on a delivery claim a subcontractor staged, or reject it so the visit isn't billed.",
    "keywords": [
      "delivery claim",
      "sign as coordinator",
      "reject claim",
      "subcontractor claim",
      "own workspace",
      "fee tier"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin/subcontractor-claims",
    "when": [
      "The claim is in the table at the top of Subcontractor Claims. Only claims waiting for review are listed.",
      "For an Own workspace claim, know the amount to approve: both people must agree the same amount and the same NDIS support item.",
      "The Checks column (ABN, insurance, agreement) is for your information. It doesn't stop a sign-off."
    ],
    "steps": [
      {
        "text": "Open Subcontractor Claims.",
        "route": "/admin/subcontractor-claims"
      },
      {
        "text": "Find the claim in the table and read its Visit, Amount, Sign-offs and Checks columns."
      },
      {
        "text": "Click Sign as coordinator on the row. If the row shows a reason and Reject… instead, you can only reject it."
      },
      {
        "text": "In the dialog, check Delivered in, Date / hours, the support item and Sign-offs."
      },
      {
        "text": "For an Own workspace claim, choose the Fee tier and check or type the NDIS claimable amount (gross)."
      },
      {
        "text": "Click Sign as coordinator to sign, or click Reject to refuse the claim."
      }
    ],
    "notes": [
      "\"Coordinator sign-off recorded — PRTCAS must sign next.\" — the Sign-offs column marks your leg as done, and the claim waits for a PRTCAS operator.",
      "\"Authorised{ at amount} — remittance created{, invoice number}.\" — both sign-offs are in. The visit is billed, and the subcontractor's remittance appears in Billing Ops (and under Awaiting payment, unless it is on hold).",
      "\"Claim rejected — this visit won't be billed.\" — the claim leaves the list. For a PRTCAS space claim, its shift is rejected too."
    ],
    "errors": [
      {
        "message": "You signed the coordinator leg: another person must sign the PRTCAS leg",
        "meaning": "You have already given the coordinator sign-off on this claim.",
        "fix": "Wait for a PRTCAS operator to sign."
      },
      {
        "message": "Only a PRTCAS operator can sign the PRTCAS leg",
        "meaning": "Someone else gave the coordinator sign-off, and only the PRTCAS leg is open.",
        "fix": "A PRTCAS operator signs it. You can still reject the claim with Reject…."
      },
      {
        "message": "Both sign-offs are in: the visit is waiting to be billed",
        "meaning": "A PRTCAS space claim has both sign-offs, but billing hasn't created the remittance yet.",
        "fix": "Check the shift's alerts for the reason billing stopped."
      },
      {
        "message": "No active plan of the participant covers the visit date ({date}), so this claim can't be billed.",
        "meaning": "No active plan covers the visit date, so the claim can't be signed.",
        "fix": "Add or correct the participant's plan for that date, or reject the claim."
      },
      {
        "message": "More than one active plan of the participant covers the visit date ({date}), so it isn't clear which plan to bill.",
        "meaning": "Two or more active plans overlap on the visit date.",
        "fix": "Leave one active plan for that date, or reject the claim."
      },
      {
        "message": "The participant's plan is NDIA-managed, so the claim needs an NDIS support item",
        "meaning": "The visit has no support item that is in the price guide on its date.",
        "fix": "Ask the subcontractor to set the visit's support item, or reject the claim."
      },
      {
        "message": "The visit is now {status}, not completed",
        "meaning": "The visit changed after it was claimed (for example it was cancelled), so the claim can't be authorised.",
        "fix": "Reject the claim, or correct the visit first."
      },
      {
        "message": "Enter an amount above $0.00.",
        "meaning": "The NDIS claimable amount (gross) box is empty or not above zero.",
        "fix": "Type the amount to approve."
      },
      {
        "message": "This claim has already been decided — the list has been refreshed.",
        "meaning": "Someone signed the last leg or rejected the claim while you had it open.",
        "fix": "Check the refreshed list."
      },
      {
        "message": "The visit is already billed on invoice {number}: correct it through the invoice, not the claim.",
        "meaning": "You tried to reject a PRTCAS space claim whose visit is already on an invoice.",
        "fix": "Correct it on the invoice instead."
      },
      {
        "message": "Auditor logins can't sign off deliveries.",
        "meaning": "You are signed in with an auditor login.",
        "fix": "Sign in with your own manager or admin login."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/subcontractor-shifts-and-payments.md#sign-or-reject-a-subcontractor-delivery-claim",
    "checks": [
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Subcontractor Claims"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Own workspace"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Checks"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Visit"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Amount"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Sign-offs"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Sign as coordinator"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Reject…"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Delivered in"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Date / hours"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Fee tier"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "NDIS claimable amount (gross)"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Reject"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Coordinator sign-off recorded — PRTCAS must sign next."
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Billing Ops"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Awaiting payment"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Authorised"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "— remittance created"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "PRTCAS space"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Claim rejected — this visit won't be billed."
      },
      {
        "file": "supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql",
        "text": "You signed the coordinator leg: another person must sign the PRTCAS leg"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Only a PRTCAS operator can sign the PRTCAS leg"
      },
      {
        "file": "supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql",
        "text": "Both sign-offs are in: the visit is waiting to be billed"
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "No active plan of the participant covers the visit date ("
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "), so this claim can't be billed."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "More than one active plan of the participant covers the visit date ("
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "), so it isn't clear which plan to bill."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "The participant's plan is NDIA-managed, so the claim needs an NDIS support item"
      },
      {
        "file": "supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql",
        "text": "The visit is now"
      },
      {
        "file": "supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql",
        "text": ", not completed"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Enter an amount above $0.00."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "This claim has already been decided — the list has been refreshed."
      },
      {
        "file": "supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql",
        "text": "The visit is already billed on invoice"
      },
      {
        "file": "supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql",
        "text": ": correct it through the invoice, not the claim."
      },
      {
        "file": "src/lib/subcontractor-claims.ts",
        "text": "Auditor logins can't sign off deliveries."
      }
    ]
  },
  {
    "id": "pay-subcontractor-remittance",
    "version": 1,
    "title": "Pay or release a subcontractor remittance",
    "summary": "Record that you've paid a subcontractor its share of an authorised visit, or release the compliance holds that stop it being paid.",
    "keywords": [
      "remittance",
      "pay subcontractor",
      "mark paid",
      "mfa",
      "second approver",
      "release holds",
      "on hold"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin/billing-ops",
    "lead": "ProtectorCare doesn't send the money. Transfer it from your bank, then record it here.",
    "when": [
      "Turn on MFA and verify this session with it. Without it, Request payment and Mark paid stay greyed out.",
      "Transfer the subcontractor's share from your bank first. Mark paid only records the transfer.",
      "With Tier 2 dual approval on, you need a second Tier 2 user who also uses MFA. The note above the list says which applies."
    ],
    "steps": [
      {
        "text": "Open Billing Ops and scroll to Subcontractor remittances.",
        "route": "/admin/billing-ops"
      },
      {
        "text": "If a row shows on hold, and the subcontractor's compliance faults have been dealt with, click Release holds, then Yes, release holds."
      },
      {
        "text": "If the note above the list says your second factor is needed, click Verify with MFA and enter your code."
      },
      {
        "text": "With dual approval on, click Request payment on the row, then Yes, request it."
      },
      {
        "text": "The second Tier 2 user transfers the money, then clicks Approve & mark paid and Yes, mark paid."
      },
      {
        "text": "With dual approval off, transfer the money, then click Mark paid and Yes, mark paid."
      }
    ],
    "notes": [
      "\"Payment requested — a second Tier 2 approver with MFA must now pay it.\" — the row says it is awaiting a second approver, and your button reads Waiting for a second approver. Click Withdraw to cancel your request.",
      "\"Remittance marked paid\" — the remittance is recorded as paid and leaves the list.",
      "\"Holds released ({count} compliance fault{s} resolved) — remittances returned to pending\" — every open compliance fault of that subcontractor is marked resolved, and its held remittances can be paid.",
      "By default nothing checks that the funder has paid before you record a remittance as paid, and no screen turns that check on. Confirm the funder's payment yourself first.",
      "Billing Ops names each subcontractor only as Provider and a short code. To see the subcontractor's name, use Awaiting payment on Subcontractor Claims.",
      "The fee percentage written in the Subcontractor Claims page description isn't confirmed. Go by the fee shown on each remittance row.",
      "Release holds asks for no MFA and no second approver, unlike paying, and it makes the held money payable straight away. Check that the subcontractor's compliance faults really are dealt with before you release."
    ],
    "errors": [
      {
        "message": "Verify with MFA first",
        "meaning": "The button is greyed out because this session wasn't verified with MFA.",
        "fix": "Click Verify with MFA in the note above the list, or turn MFA on in Settings."
      },
      {
        "message": "Couldn't mark paid: {reason}",
        "meaning": "The server refused the payment. The reason follows the colon.",
        "fix": "Use the rows below."
      },
      {
        "message": "This needs a session verified with two-factor authentication.",
        "meaning": "Your session isn't verified with MFA.",
        "fix": "Sign in again with your code, then try again."
      },
      {
        "message": "A second Tier 2 approver must approve this — not the person who requested or first approved it.",
        "meaning": "You requested this payment, so you can't also pay it.",
        "fix": "A different Tier 2 user pays it."
      },
      {
        "message": "Request the payment first — a second Tier 2 approver then pays it.",
        "meaning": "Dual approval is on and the payment wasn't requested, or a later adjustment of the shift cleared the request.",
        "fix": "Click Request payment again."
      },
      {
        "message": "This remittance was superseded by a later adjustment of the same shift. Pay the latest re-posted amount instead.",
        "meaning": "The shift's amount was adjusted, and this row was replaced.",
        "fix": "Click Refresh and pay the newer row."
      },
      {
        "message": "This remittance is on hold: {reason}. Resolve the compliance faults first.",
        "meaning": "The subcontractor has unresolved compliance faults.",
        "fix": "Deal with the faults, then click Release holds."
      },
      {
        "message": "You cannot release compliance holds on your own organisation",
        "meaning": "You belong to the subcontractor whose holds you tried to release.",
        "fix": "Someone outside that subcontractor must release them."
      },
      {
        "message": "Couldn't load the payment approval policy, so payments are unavailable: {message}",
        "meaning": "The page couldn't tell whether dual approval is on, so it shows no payment buttons.",
        "fix": "Reload the page."
      },
      {
        "message": "Approval policy unavailable",
        "meaning": "The same problem, shown on Subcontractor Claims under Awaiting payment.",
        "fix": "Reload the page."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/subcontractor-shifts-and-payments.md#pay-or-release-a-subcontractor-remittance",
    "checks": [
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Request payment"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Mark paid"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Billing Ops"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Subcontractor remittances"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "on hold"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Release holds"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Yes, release holds"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Verify with MFA"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Yes, request it"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Approve & mark paid"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Yes, mark paid"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Waiting for a second approver"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Withdraw"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Payment requested — a second Tier 2 approver with MFA must now pay it."
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Remittance marked paid"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Holds released ("
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "compliance fault"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "resolved) — remittances returned to pending"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Provider"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Awaiting payment"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Subcontractor Claims"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Verify with MFA first"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Couldn't mark paid:"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This needs a session verified with two-factor authentication."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "A second Tier 2 approver must approve this — not the person who requested or first approved it."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "Request the payment first — a second Tier 2 approver then pays it."
      },
      {
        "file": "supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql",
        "text": "This remittance was superseded by a later adjustment of the same shift. Pay the latest re-posted amount instead."
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Refresh"
      },
      {
        "file": "supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql",
        "text": "This remittance is on hold:"
      },
      {
        "file": "supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql",
        "text": ". Resolve the compliance faults first."
      },
      {
        "file": "supabase/migrations/20260929000100_audit_money_write_security.sql",
        "text": "You cannot release compliance holds on your own organisation"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Couldn't load the payment approval policy, so payments are unavailable:"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Approval policy unavailable"
      }
    ]
  },
  {
    "id": "approve-coordination-billing",
    "version": 1,
    "title": "Approve coordination time for billing",
    "summary": "Turn draft coordination time into an invoice, priced at the NDIS Coordination of Supports rate.",
    "keywords": [
      "coordination billing",
      "0106",
      "coordinator time",
      "approve and bill",
      "coordination of supports"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin/billing-ops",
    "when": [
      "Draft entries exist. They are created when a manager or admin picks a participant in the Coordinating bar in Client Management: time counts while that participant stays selected, and each call counts from Start call to End call.",
      "Each entry is priced when the time is logged, from the published NDIA price catalogue, not your organisation's Price Guide. An entry with no price shows No rate and can't be billed."
    ],
    "steps": [
      {
        "text": "Open Billing Ops and find Coordination billing.",
        "route": "/admin/billing-ops"
      },
      {
        "text": "Check the entry: participant, minutes, support item and amount."
      },
      {
        "text": "Click Approve & bill."
      },
      {
        "text": "Check the participant, minutes and amount in the confirmation, then click Yes, bill it."
      }
    ],
    "notes": [
      "\"Coordination time billed\" — an invoice with the INV-COORD prefix is created for the amount, due in 14 days. A draft NDIS claim is added, the participant's Coordination budget is debited, and the entry leaves the list.",
      "If the participant has no active Coordination budget, nothing is debited, and you see the same message.",
      "Approve & bill is several separate saves, not one. If the budget debit or the draft NDIS claim fails, the entry is still billed and \"Coordination time billed\" still shows. The invoice it creates doesn't name the participant either.",
      "An entry priced at $0.00 shows No rate for good: no screen can re-price or remove it."
    ],
    "errors": [
      {
        "message": "No rate",
        "meaning": "The entry was priced at $0.00, because the published NDIA price catalogue had no price for support item 07_002_0106_8_3 on the day the time was logged, or the price couldn't be looked up. Your organisation's Price Guide isn't used, so adding the item there changes nothing.",
        "fix": "It can't be re-priced on this screen. Contact ProtectorCare support."
      },
      {
        "message": "Couldn't bill: {reason}",
        "meaning": "Billing was refused. When the reason is not_draft, someone else billed this entry first.",
        "fix": "For not_draft, click Refresh. For any other reason, contact ProtectorCare support."
      },
      {
        "message": "invoice {number} was created but the entry could not be marked billed",
        "meaning": "The invoice was created, but the entry is still listed as a draft.",
        "fix": "Don't click Approve & bill again: that would create a second invoice for the same time. Contact ProtectorCare support."
      },
      {
        "message": "Couldn't load coordination billing: {message}",
        "meaning": "The list couldn't be read.",
        "fix": "Click Refresh."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/subcontractor-shifts-and-payments.md#approve-coordination-time-for-billing",
    "checks": [
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Coordinating"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "Start call"
      },
      {
        "file": "src/pages/ClientManagement.tsx",
        "text": "End call"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "No rate"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Billing Ops"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Coordination billing"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Approve & bill"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Yes, bill it"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Coordination time billed"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Couldn't bill:"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Refresh"
      },
      {
        "file": "src/lib/coordination-billing.ts",
        "text": "invoice"
      },
      {
        "file": "src/lib/coordination-billing.ts",
        "text": "was created but the entry could not be marked billed"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Couldn't load coordination billing:"
      }
    ]
  },
  {
    "id": "restrict-payee",
    "version": 1,
    "title": "Restrict or release a payee",
    "summary": "Hold plan-manager payment runs for a payee's ABN until the restriction is released.",
    "keywords": [
      "restricted payee",
      "hold payments",
      "release",
      "restrict payee",
      "abn",
      "payment restriction"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin/restricted-payments",
    "when": [
      "Have the payee's ABN. Payment runs match payees by ABN, so a restriction without one holds nothing.",
      "To release a payee, verify your session with MFA first.",
      "With dual approval on, a second manager or admin with MFA must approve the release."
    ],
    "steps": [
      {
        "text": "Open Restricted payments.",
        "route": "/admin/restricted-payments"
      },
      {
        "text": "Click + Restrict a payee."
      },
      {
        "text": "Fill in Payee, ABN (11 digits) and Reason."
      },
      {
        "text": "Click Restrict."
      },
      {
        "text": "To release it later, click Release (needs 2nd approver) on the payee's card (Release when dual approval is off)."
      },
      {
        "text": "Type what was resolved, then click Request release (or Release)."
      },
      {
        "text": "A different manager or admin with MFA clicks Approve release on the same card."
      }
    ],
    "notes": [
      "\"Payee restricted — payment runs will hold them. Audit-logged.\" — the payee's card shows Restricted and how much is held. When invoices are held, View held invoices lists them.",
      "\"Release requested — awaiting a second Tier 2 approver with MFA.\" — the card shows Awaiting 2nd approver. Your own button reads Waiting for a second approver.",
      "\"Release approved — payments can go out on the next run. Audit-logged.\" — the card shows Cleared.",
      "A restriction holds only plan-manager payment runs. It doesn't stop a subcontractor remittance to the same business being requested or marked paid in Billing Ops."
    ],
    "errors": [
      {
        "message": "That ABN is already under restriction.",
        "meaning": "A live restriction for this ABN already exists.",
        "fix": "Use the existing card."
      },
      {
        "message": "An ABN has 11 digits.",
        "meaning": "The ABN isn't 11 digits.",
        "fix": "Check the ABN and type it again."
      },
      {
        "message": "This needs a session verified with two-factor authentication.",
        "meaning": "Your session isn't verified with MFA.",
        "fix": "Sign in again with your code, then request or approve the release."
      },
      {
        "message": "A different Tier 2 approver must approve",
        "meaning": "You requested this release, so you can't approve it.",
        "fix": "Ask another manager or admin to approve it."
      },
      {
        "message": "A second Tier 2 approver must approve this — not the person who requested or first approved it.",
        "meaning": "The server refused your approval of your own request.",
        "fix": "Ask another manager or admin to approve it."
      },
      {
        "message": "This payee is no longer restricted.",
        "meaning": "Someone released it already.",
        "fix": "Reload the page."
      },
      {
        "message": "No release has been requested yet.",
        "meaning": "The release request was withdrawn or never made.",
        "fix": "Reload the page and request the release."
      },
      {
        "message": "No ABN recorded — payment runs match payees by ABN",
        "meaning": "The restriction has no ABN, so it holds nothing.",
        "fix": "Restrict the payee again with its ABN."
      }
    ],
    "doc": "docs/platform/staff-admin/finance/subcontractor-shifts-and-payments.md#restrict-or-release-a-payee",
    "checks": [
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Restricted payments"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "+ Restrict a payee"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Payee"
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "ABN"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Reason"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Restrict"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Release (needs 2nd approver)"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Release"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Request release"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Approve release"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Restricted"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "View held invoices"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Payee restricted — payment runs will hold them. Audit-logged."
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Awaiting 2nd approver"
      },
      {
        "file": "src/pages/BillingOps.tsx",
        "text": "Waiting for a second approver"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Release requested — awaiting a second Tier 2 approver with MFA."
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Cleared"
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "Release approved — payments can go out on the next run. Audit-logged."
      },
      {
        "file": "src/pages/SubcontractorClaims.tsx",
        "text": "Billing Ops"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "That ABN is already under restriction."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "An ABN has 11 digits."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This needs a session verified with two-factor authentication."
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "A different Tier 2 approver must approve"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "A second Tier 2 approver must approve this — not the person who requested or first approved it."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "This payee is no longer restricted."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "No release has been requested yet."
      },
      {
        "file": "src/pages/admin/RestrictedPayments.tsx",
        "text": "No ABN recorded — payment runs match payees by ABN"
      }
    ]
  }
];
