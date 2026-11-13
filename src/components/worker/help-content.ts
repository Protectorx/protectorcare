/**
 * Worker help centre — static curated content. Authored to match the actual portal features; keep it
 * in step with them when they change. No DB/RLS surface: this is product how-to, identical for every
 * tenant. If operators later need org-specific procedures, back this with a table then.
 *
 * Every on-screen label an article names is written in curly quotes (“Submit week”), and a tab is
 * named by its exact label ("the “Timesheet” tab"). src/test/worker-help-content.test.ts holds each one
 * to src/pages/WorkerPortal.tsx and the components it renders, so a renamed button fails the build
 * instead of leaving the help pointing at nothing (gap GAP-051). The step-by-step task pages are in
 * docs/platform/worker/.
 */

export type HelpBlock =
  | { type: "p"; text: string }
  | { type: "steps"; items: string[] }
  | { type: "tip"; text: string };

export interface HelpArticle {
  id: string;
  category: string;
  title: string;
  summary: string;
  keywords: string[];
  blocks: HelpBlock[];
}

export interface FaqItem { q: string; a: string; }

export const HELP_CATEGORIES: string[] = [
  "Getting started",
  "Shifts & clock-on",
  "Timesheets",
  "Availability & leave",
  "Pay & expenses",
  "Documents & profile",
  "Working offline",
];

export const HELP_ARTICLES: HelpArticle[] = [
  {
    id: "welcome",
    category: "Getting started",
    title: "Finding your way around",
    summary: "What each tab in your portal does.",
    keywords: ["start", "overview", "tabs", "navigation", "home"],
    blocks: [
      { type: "p", text: "Your portal keeps everything for your work in one place. The tabs across the top group it up:" },
      { type: "steps", items: [
        "“Today” and “Upcoming” — your rostered shifts, and the button to check in.",
        "“Offers” — open shifts you've been offered; accept the ones you can work.",
        "“Compliance” — shifts that still need their completion record and sign-off.",
        "“Timesheet” — check your recorded hours each week and submit them.",
        "“Availability” and “Leave” — tell the office when you can't work, and request leave.",
        "“Expenses” and “Payslips” — claim expenses and see your pay.",
        "“Profile” and “Documents” — your details, bank and super, and your own files.",
        "“Messages”, “Support” and “Help” — message your team, ask for help and find guides.",
      ] },
      { type: "tip", text: "Work through the “Before your first shift” checklist first — it shows what your organisation still needs from you before you're rostered." },
    ],
  },
  {
    id: "clock-on-off",
    category: "Shifts & clock-on",
    title: "Checking in and out of a shift",
    summary: "How to check in and out, and the check before you start.",
    keywords: ["clock", "check in", "check out", "attendance", "gps", "location", "shift"],
    blocks: [
      { type: "p", text: "On the “Today” tab, each shift you haven't started shows a “Check In” button. Click it to start, and click “Check Out” when you finish." },
      { type: "steps", items: [
        "Open the “Today” tab and find the shift.",
        "Click “Check In”. The “Pre-Shift Compliance Check” opens — work through it, then click “Proceed to Check-In”.",
        "Check-in works from 2 hours before the shift starts until 2 hours after it ends, and needs your location — allow it when your browser asks.",
        "When you finish, click “Check Out”, then complete the shift record.",
      ] },
      { type: "tip", text: "Check-in needs a connection. If you lose signal during the shift, “Check Out” is saved on your device and sent automatically when you're back online. See “Using the portal without signal”." },
    ],
  },
  {
    id: "shift-offers",
    category: "Shifts & clock-on",
    title: "Accepting a shift offer",
    summary: "How open-shift offers work and why the first to accept wins.",
    keywords: ["offer", "open shift", "accept", "decline", "pick up", "vacant"],
    blocks: [
      { type: "p", text: "When a shift needs covering you may be offered it, along with other workers. Open the “Offers” tab to accept or decline." },
      { type: "steps", items: [
        "Open the “Offers” tab — each card shows the client, date and time.",
        "Click “Accept” to take the shift, or “Decline” to pass.",
        "The first person to accept gets it; if someone beats you to it, you'll be told it's already filled.",
      ] },
      { type: "tip", text: "If a shift clashes with the times you said you can't work, you'll see a warning — you can still accept if you're able to work it. Accepting is blocked if the shift is already filled, the offer has expired, you're on approved leave, you already have a shift at that time, or a required compliance document is missing or expired." },
    ],
  },
  {
    id: "timesheets",
    category: "Timesheets",
    title: "Submitting your weekly timesheet",
    summary: "Check your hours and send them for approval.",
    keywords: ["timesheet", "hours", "submit", "approve", "week", "pay"],
    blocks: [
      { type: "p", text: "Your hours build up from your check-ins, and from manual entries once they're approved. Each week, check them on the “Timesheet” tab and submit them for your manager to approve." },
      { type: "steps", items: [
        "Open the “Timesheet” tab and use the arrows to pick the week.",
        "Check each day's hours and the total.",
        "Click “Submit week”. If your manager rejects it, fix what they asked and click “Resubmit week”.",
      ] },
      { type: "tip", text: "Once a week is approved it's locked. If something's wrong after that, tell your manager or raise a support request." },
    ],
  },
  {
    id: "unavailability",
    category: "Availability & leave",
    title: "Telling us when you can't work",
    summary: "Set recurring or one-off unavailability.",
    keywords: ["unavailable", "availability", "can't work", "recurring", "days off"],
    blocks: [
      { type: "p", text: "Use the “Availability” tab to tell the office when you can't work." },
      { type: "steps", items: [
        "Open the “Availability” tab.",
        "Choose “Recurring” for the same day every week, or “One-off” for particular dates.",
        "Leave “All day” ticked, or untick it to set the times, then click “Add”.",
      ] },
      { type: "tip", text: "Unavailability is a preference, not leave. It keeps you out of rostering suggestions and shows a warning on clashing offers, but you can still accept a shift. For time off, use the “Leave” tab." },
    ],
  },
  {
    id: "leave",
    category: "Availability & leave",
    title: "Requesting leave",
    summary: "Request annual, sick, personal, unpaid or family and domestic violence leave.",
    keywords: ["leave", "annual", "holiday", "sick", "personal", "unpaid", "fdv", "family violence"],
    blocks: [
      { type: "p", text: "The “Leave” tab lets you request time off for your manager to approve." },
      { type: "steps", items: [
        "Open the “Leave” tab.",
        "Under “Request leave”, choose the type and the dates.",
        "Click “Request” — it shows as “Pending” until it's approved or rejected.",
      ] },
      { type: "tip", text: "Family & Domestic Violence leave doesn't need a reason. A request sent here doesn't notify your manager, and you aren't notified of the decision — let your manager know, and check the badge under “My leave”. The balances on this tab aren't reliable yet — check with your manager before you plan around them." },
    ],
  },
  {
    id: "expenses",
    category: "Pay & expenses",
    title: "Claiming an expense",
    summary: "Add a receipt and submit a claim.",
    keywords: ["expense", "claim", "receipt", "reimbursement", "parking", "money back"],
    blocks: [
      { type: "p", text: "On the “Expenses” tab you can claim work costs. Add a photo of the receipt and it's read to fill in the details. A PDF receipt is attached but usually not read." },
      { type: "steps", items: [
        "Open the “Expenses” tab.",
        "Click “Add receipt” and take a photo or choose the file — check the amount, date and category it fills in.",
        "Click “Submit claim”.",
      ] },
      { type: "tip", text: "Kilometres you enter when you complete a shift in the phone app are already claimed for you, so don't claim the same trip here. If your organisation hasn't set up an approval flow for expenses, nobody is notified of a claim — tell your manager." },
    ],
  },
  {
    id: "payslips",
    category: "Pay & expenses",
    title: "Viewing payslips and income",
    summary: "Open payslips and your year-to-date income summary.",
    keywords: ["payslip", "pay", "income", "statement", "financial year", "tax"],
    blocks: [
      { type: "p", text: "The “Payslips” tab lists your pay slips and a financial-year income summary you can print." },
      { type: "steps", items: [
        "Open the “Payslips” tab.",
        "Click the download icon in the “PDF” column to open a pay slip — allow pop-ups if your browser asks.",
        "If a pay looks wrong, click the flag icon on that row and describe the problem.",
      ] },
      { type: "tip", text: "The income summary is for your reference only — your official income statement comes from the ATO through your employer's payroll." },
    ],
  },
  {
    id: "documents",
    category: "Documents & profile",
    title: "Storing your documents",
    summary: "Keep certificates, forms and ID in one place.",
    keywords: ["documents", "upload", "certificate", "file", "id", "form"],
    blocks: [
      { type: "p", text: "Use the “Documents” tab to keep personal documents (certificates, signed forms, ID) in one place." },
      { type: "steps", items: [
        "Open the “Documents” tab and click “Upload document”.",
        "Pick a PDF, image or Word file (up to 15 MB).",
      ] },
      { type: "tip", text: "This is your own store. Files here don't count as qualifications or screening, and no staff screen lists them — give anything your organisation needs to your manager, or upload qualifications in the phone app." },
    ],
  },
  {
    id: "profile-bank",
    category: "Documents & profile",
    title: "Updating your details, bank and super",
    summary: "Edit contact details directly; bank and super changes have a safety window.",
    keywords: ["profile", "details", "bank", "super", "emergency contact", "cooling off", "change", "cancel"],
    blocks: [
      { type: "p", text: "On the “Profile” tab you can edit your contact details and emergency contact directly. Bank and super changes are handled more carefully to protect your pay." },
      { type: "steps", items: [
        "Contact details and emergency contact — click “Edit Contact Details”, change them, then click “Save”. Applied straight away.",
        "Bank or super — click “Request Change”, fill in every box (a box left empty is cleared when the change is applied), then click “Submit Request”. An admin reviews it.",
        "Once approved, a bank or super change waits 24 hours before it takes effect — you or an admin can “Cancel” it during that window.",
      ] },
      { type: "tip", text: "This 24-hour window is a safeguard against fraud. If you see a queued bank or super change you didn't request, cancel it and tell your manager." },
    ],
  },
  {
    id: "offline",
    category: "Working offline",
    title: "Using the portal without signal",
    summary: "What works offline and how syncing happens.",
    keywords: ["offline", "no signal", "sync", "network", "queued", "connection"],
    blocks: [
      { type: "p", text: "If you lose signal, some things keep working." },
      { type: "steps", items: [
        "Your saved schedule stays visible — a banner shows how old it is.",
        "“Check Out” is saved on your device and sent automatically when you're back online. “Check In” needs a connection.",
        "The connection chip in the header shows anything still waiting; click it to open the “Sync Queue” and retry.",
      ] },
      { type: "tip", text: "Tabs that need live data (“Timesheet”, “Leave”, “Expenses”, “Offers” and others) show a “needs a connection” notice while offline. They come back as soon as you reconnect." },
    ],
  },
];

export const HELP_FAQS: FaqItem[] = [
  { q: "I checked out with no signal — did it save?", a: "Yes. A check-out is saved on your device and sent automatically when you're back online. Check-in needs a connection. The chip in the header shows anything still waiting." },
  { q: "Why can't I accept a shift offer?", a: "Accepting is blocked if the shift is already filled, the offer has expired, you're on approved leave that day, you already have a shift at that time, or a required compliance document is missing or expired. A clash with your stated unavailability only warns you — you can still accept." },
  { q: "I changed my bank details — why haven't they updated?", a: "Bank and super changes are reviewed by an admin and then wait 24 hours before taking effect, as a fraud safeguard. You can cancel a queued change during that window from your “Profile” tab." },
  { q: "What's the difference between Unavailability and Leave?", a: "Unavailability is a preference that keeps you out of rostering suggestions and warns you on clashing offers — you can still accept a shift. Leave is time off that a manager approves; once it's approved you can't accept a shift on those dates." },
  { q: "My approved timesheet is wrong — how do I fix it?", a: "Once a week is approved it's locked. Tell your manager or raise a support request and they'll sort it out." },
  { q: "Who can see my documents and receipts?", a: "A receipt is attached to your expense claim. Files on the “Documents” tab are your own store and don't count as compliance records — give anything your organisation needs to see to your manager." },
];
