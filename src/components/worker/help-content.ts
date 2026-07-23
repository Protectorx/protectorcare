/**
 * Worker help centre — static curated content. Authored to match the actual portal features; keep it
 * in step with them when they change. No DB/RLS surface: this is product how-to, identical for every
 * tenant. If operators later need org-specific procedures, back this with a table then.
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
        "Today / Upcoming — your rostered shifts and the button to clock on.",
        "Offers — open shifts you've been offered; accept the ones you can work.",
        "Timesheets — review and submit your worked hours each week.",
        "Unavailability & Leave — tell us when you can't work, and request leave.",
        "Expenses & Payslips — claim expenses and view your pay.",
        "Documents & Profile — your details and personal files.",
      ] },
      { type: "tip", text: "Finish the onboarding banner (bank, super, emergency contact) first — you'll be paid correctly and can be rostered without hold-ups." },
    ],
  },
  {
    id: "clock-on-off",
    category: "Shifts & clock-on",
    title: "Clocking on and off a shift",
    summary: "How to check in and out, and what the location capture is for.",
    keywords: ["clock", "check in", "check out", "attendance", "gps", "location", "shift"],
    blocks: [
      { type: "p", text: "On the Today tab, your current shift shows a Check In button. Tap it to start; tap Check Out when you finish." },
      { type: "steps", items: [
        "Open the Today tab and find the shift.",
        "Tap “Check In” — this records the time and, if allowed, your location to confirm you were on site.",
        "Complete any pre-shift checklist that appears.",
        "When you're done, tap “Check Out”.",
      ] },
      { type: "tip", text: "No signal? You can still clock on and off — it's saved on your device and syncs automatically when you're back online. See “Working offline”." },
    ],
  },
  {
    id: "shift-offers",
    category: "Shifts & clock-on",
    title: "Accepting a shift offer",
    summary: "How open-shift offers work and why the first to accept wins.",
    keywords: ["offer", "open shift", "accept", "decline", "pick up", "vacant"],
    blocks: [
      { type: "p", text: "When a shift needs covering you may be offered it, along with other workers. Open the Offers tab to accept or decline." },
      { type: "steps", items: [
        "Open the Offers tab — each card shows the client, date and time.",
        "Tap Accept to take the shift, or Decline to pass.",
        "The first person to accept gets it; if someone beats you to it, you'll be told it's already filled.",
      ] },
      { type: "tip", text: "If a shift clashes with your stated unavailability you'll see an amber note — you can still accept if you're able to work it. Accepting is blocked only if you're on approved leave, already booked at that time, or a required compliance document is missing or expired." },
    ],
  },
  {
    id: "timesheets",
    category: "Timesheets",
    title: "Submitting your weekly timesheet",
    summary: "Check your hours and send them for approval.",
    keywords: ["timesheet", "hours", "submit", "approve", "week", "pay"],
    blocks: [
      { type: "p", text: "Your worked hours build up from your attendance. Each week, check them on the Timesheets tab and submit for your manager to approve." },
      { type: "steps", items: [
        "Open the Timesheets tab and pick the week.",
        "Check the shifts and hours look right.",
        "Tap Submit — your manager reviews and approves (or sends it back with a note).",
      ] },
      { type: "tip", text: "Once a week is approved it's locked. If something's wrong after that, raise it with your coordinator or a support ticket." },
    ],
  },
  {
    id: "unavailability",
    category: "Availability & leave",
    title: "Telling us when you can't work",
    summary: "Set recurring or one-off unavailability.",
    keywords: ["unavailable", "availability", "can't work", "recurring", "days off"],
    blocks: [
      { type: "p", text: "Use the Unavailability tab so you're not rostered or offered shifts when you can't work." },
      { type: "steps", items: [
        "Open the Unavailability tab.",
        "Add a recurring pattern (e.g. every Monday) or a one-off date range.",
        "Optionally set the times — leave them blank for the whole day.",
      ] },
      { type: "tip", text: "Unavailability is a preference, not leave. It steers rostering and warns you on clashing offers, but you can still choose to accept a shift. For time off that affects your balances, use Leave." },
    ],
  },
  {
    id: "leave",
    category: "Availability & leave",
    title: "Requesting leave",
    summary: "Request annual, personal, and other leave, and check balances.",
    keywords: ["leave", "annual", "holiday", "sick", "personal", "balance", "fdv", "family violence"],
    blocks: [
      { type: "p", text: "The Leave tab shows your balances and lets you request time off for approval." },
      { type: "steps", items: [
        "Open the Leave tab and check your balances.",
        "Choose the leave type and the dates.",
        "Submit — your manager approves or declines it.",
      ] },
      { type: "tip", text: "Family & Domestic Violence leave is always available as a flat entitlement and doesn't accrue. Approved leave blocks you from accidentally accepting a shift on those dates." },
    ],
  },
  {
    id: "expenses",
    category: "Pay & expenses",
    title: "Claiming an expense",
    summary: "Snap a receipt and submit a claim.",
    keywords: ["expense", "claim", "receipt", "reimbursement", "mileage", "travel"],
    blocks: [
      { type: "p", text: "On the Expenses tab you can claim work costs. Add a receipt photo and it's scanned to pre-fill the details." },
      { type: "steps", items: [
        "Open the Expenses tab and choose a category.",
        "Add a receipt photo — check the amount and date it pre-fills.",
        "Tap Submit — it goes to a manager for approval.",
      ] },
      { type: "tip", text: "Your receipt is stored privately and only you and your administrators can see it." },
    ],
  },
  {
    id: "payslips",
    category: "Pay & expenses",
    title: "Viewing payslips and income",
    summary: "Open payslips and your year-to-date income statement.",
    keywords: ["payslip", "pay", "income", "statement", "financial year", "tax"],
    blocks: [
      { type: "p", text: "The Payslips tab lists your payslips and a financial-year income summary you can open or print." },
      { type: "tip", text: "The income summary is for your reference only — your official income statement for tax comes from the ATO via your employer's payroll." },
    ],
  },
  {
    id: "documents",
    category: "Documents & profile",
    title: "Uploading your documents",
    summary: "Store certificates, forms and ID privately.",
    keywords: ["documents", "upload", "certificate", "file", "id", "form"],
    blocks: [
      { type: "p", text: "Use the Documents tab to keep personal documents (certificates, signed forms, ID) in one place." },
      { type: "steps", items: [
        "Open the Documents tab and tap Upload document.",
        "Pick a PDF, image or Word file (up to 15 MB).",
        "It's stored privately — only you and your administrators can see it.",
      ] },
    ],
  },
  {
    id: "profile-bank",
    category: "Documents & profile",
    title: "Updating your details, bank and super",
    summary: "Edit contact details directly; bank and super changes have a safety window.",
    keywords: ["profile", "details", "bank", "super", "emergency contact", "cooling off", "change", "cancel"],
    blocks: [
      { type: "p", text: "On the Profile tab you can edit your contact details and emergency contact directly. Bank and super changes are handled more carefully to protect your pay." },
      { type: "steps", items: [
        "Contact details & emergency contact — tap Edit, change them, Save. Applied straight away.",
        "Bank or super — tap Request Change and submit. A manager reviews it.",
        "Once approved, a bank/super change waits 24 hours before taking effect — you or an admin can cancel it during that window.",
      ] },
      { type: "tip", text: "This 24-hour window is a safeguard against fraud. If you didn't request a bank/super change you see queued, cancel it and tell your coordinator." },
    ],
  },
  {
    id: "offline",
    category: "Working offline",
    title: "Using the portal without signal",
    summary: "What works offline and how syncing happens.",
    keywords: ["offline", "no signal", "sync", "network", "queued", "connection"],
    blocks: [
      { type: "p", text: "The portal is built for the field. If you lose signal, the important things keep working." },
      { type: "steps", items: [
        "Your saved schedule stays visible — a banner shows how recent it is.",
        "Clock-on and clock-off are saved on your device and sync automatically when you're back online.",
        "The offline indicator in the header shows anything still waiting to sync; tap it to see or retry items.",
      ] },
      { type: "tip", text: "Tabs that need live data (timesheets, leave, expenses, offers) show a “needs a connection” notice while offline. They come back as soon as you reconnect." },
    ],
  },
];

export const HELP_FAQS: FaqItem[] = [
  { q: "I clocked on with no signal — did it save?", a: "Yes. Clock-ons and clock-offs are saved on your device and sync automatically when you're back online. Check the offline indicator in the header to see anything still waiting." },
  { q: "Why can't I accept a shift offer?", a: "Accepting is blocked if the shift is already filled, you're on approved leave that day, you already have a shift at that time, or a required compliance document is missing or expired. A clash with your stated unavailability only warns you — you can still accept." },
  { q: "I changed my bank details — why haven't they updated?", a: "Bank and super changes are reviewed by a manager and then wait 24 hours before taking effect, as a fraud safeguard. You can cancel a queued change during that window from your Profile tab." },
  { q: "What's the difference between Unavailability and Leave?", a: "Unavailability is a preference that steers rostering and warns you on clashing offers — you can still accept a shift. Leave is time off that's approved and affects your balances, and it blocks shift offers on those dates." },
  { q: "My approved timesheet is wrong — how do I fix it?", a: "Once a week is approved it's locked. Contact your coordinator or raise a support ticket and they'll sort it out." },
  { q: "Who can see my documents and receipts?", a: "Only you and your administrators. Personal documents and expense receipts are stored privately and scoped to you." },
];
