// Pure helpers for the public-site / sales gaps (G1 sales enquiries, G3 payment step, G12 Knowledge
// Hub metrics). Free of React and Supabase so the rules are unit-tested.

// ── G1: sales enquiries ──────────────────────────────────────────────────────────────────────────
export type EnquiryStatus = "new" | "contacted" | "qualified" | "converted" | "lost";

export const ENQUIRY_STATUS_LABEL: Record<EnquiryStatus, string> = {
  new: "New", contacted: "Contacted", qualified: "Qualified", converted: "Converted", lost: "Lost",
};

/** The moves offered for an enquiry in each status (the server accepts any valid status). */
export function enquiryActions(status: string): { label: string; status: EnquiryStatus; variant?: "default" | "outline" | "destructive" }[] {
  switch (status) {
    case "new": return [{ label: "Mark contacted", status: "contacted" }, { label: "Lost", status: "lost", variant: "outline" }];
    case "contacted": return [{ label: "Qualified", status: "qualified" }, { label: "Lost", status: "lost", variant: "outline" }];
    case "qualified": return [{ label: "Converted", status: "converted" }, { label: "Lost", status: "lost", variant: "outline" }];
    default: return [{ label: "Reopen", status: "contacted", variant: "outline" }];
  }
}

export function enquirySourceLabel(source: string | null | undefined, plan: string | null | undefined): string {
  const base = source === "website_contact_sales" ? "Contact sales" : source === "website_demo" ? "Demo request" : (source ?? "Website");
  return plan ? `${base} · ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : base;
}

// ── G3: payment step ─────────────────────────────────────────────────────────────────────────────
/** "$1,234.50" / "1234.5" → 123450 cents; null when it isn't a positive amount with ≤ 2 decimals. */
export function parseAmountToCents(input: string): number | null {
  const s = input.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  return cents > 0 && cents <= 100_000_000 ? cents : null;
}

export interface PaymentDraft { amount: string; paidOn: string; reference: string }

/** Client-side check before calling form_submission_mark_paid (the server repeats every rule). */
export function validatePayment(d: PaymentDraft, today: string, submittedOn?: string | null): string | null {
  if (parseAmountToCents(d.amount) == null) return "Enter the amount paid, e.g. 265.68.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.paidOn)) return "Enter the payment date.";
  if (d.paidOn > today) return "The payment date can't be in the future.";
  if (submittedOn && d.paidOn < submittedOn) return "The payment date is before the submission was received.";
  const ref = d.reference.trim();
  if (ref.length < 1) return "Enter the payment reference (e.g. the bank transfer reference).";
  if (ref.length > 120) return "The reference is too long (120 characters max).";
  return null;
}

const PAY_ERRORS: Record<string, string> = {
  finance_only: "Only a company admin (finance) can record a payment.",
  not_queued: "Approve it and queue it for payment first.",
  already_paid: "This has already been marked paid.",
  not_payable: "Only reimbursements and provider invoices are paid.",
  invalid_amount: "Enter a valid amount.",
  invalid_paid_on: "The payment date can't be in the future.",
  paid_before_submitted: "The payment date is before the submission was received.",
  reference_required: "Enter the payment reference.",
  note_too_long: "The note is too long.",
  use_mark_paid: "Record the payment (amount, date, reference) to mark it paid.",
  forbidden: "You don't have permission to do that.",
  "not found": "Not found — it may have been changed by someone else.",
};
export function paymentErrorMessage(msg?: string | null): string {
  const m = (msg ?? "").trim();
  return PAY_ERRORS[m] ?? "Couldn't record the payment. Nothing was changed — try again.";
}

/** What the screen says after a payment is recorded — exactly which notifications went. */
export function paidToast(r: { notify_email?: string | null; notify_in_app?: boolean | null; email_to?: string | null }): { tone: "success" | "warning"; text: string } {
  const inApp = r.notify_in_app ? " They were also notified in the app." : "";
  if (r.notify_email === "queued") return { tone: "success", text: `Payment recorded. Confirmation email queued to ${r.email_to ?? "the submitter"}.${inApp}` };
  if (r.notify_email === "failed") return { tone: "warning", text: `Payment recorded, but the confirmation email couldn't be queued — let the submitter know.${inApp}` };
  return { tone: r.notify_in_app ? "success" : "warning", text: r.notify_in_app ? `Payment recorded.${inApp}` : "Payment recorded. The submitter left no email address, so they weren't notified." };
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // mirrors submit-form / the intake-uploads bucket
const FILE_RE = /\.(pdf|docx?|jpe?g|png|webp)$/i;
/** Client-side check of a document attached to a public form (the server re-checks type, magic bytes and size). */
export function checkAttachment(f: { name: string; size: number } | null): string | null {
  if (!f) return null;
  if (!FILE_RE.test(f.name)) return "Attach a PDF, Word document or image (JPG/PNG/WebP).";
  if (f.size > MAX_UPLOAD_BYTES) return "That file is over 10MB — please attach a smaller copy.";
  return null;
}

// ── G12: Knowledge Hub ───────────────────────────────────────────────────────────────────────────
export interface SeoInput {
  title: string;
  seo_title?: string | null;
  meta_description?: string | null;
  content_html?: string | null;
  focus_keyword?: string | null;
  word_count?: number | null;
}
export interface SeoResult { score: number; hints: string[] }

function stripHtml(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ");
}

/**
 * Heuristic on-page SEO score 0–100 with fix hints: title length (30–60), meta description length
 * (120–160), heading structure (≥ 2 H2s, no H1 in the body — the page renders the title as H1), word
 * count (≥ 600), and the focus keyword appearing in the title and the opening copy. Not a ranking
 * prediction — a checklist the editor can act on.
 */
export function seoScore(a: SeoInput): SeoResult {
  const hints: string[] = [];
  let score = 0;
  const title = (a.seo_title || a.title || "").trim();
  const tl = title.length;
  if (tl >= 30 && tl <= 60) score += 20;
  else if (tl >= 20 && tl <= 70) { score += 10; hints.push(`Title is ${tl} characters — aim for 30–60.`); }
  else hints.push(tl === 0 ? "Add an SEO title." : `Title is ${tl} characters — aim for 30–60.`);

  const meta = (a.meta_description || "").trim();
  const ml = meta.length;
  if (ml >= 120 && ml <= 160) score += 20;
  else if (ml >= 70 && ml <= 200) { score += 10; hints.push(`Meta description is ${ml} characters — aim for 120–160.`); }
  else hints.push(ml === 0 ? "Add a meta description (120–160 characters)." : `Meta description is ${ml} characters — aim for 120–160.`);

  const html = a.content_html || "";
  const h2 = (html.match(/<h2[\s>]/gi) || []).length;
  const h1 = (html.match(/<h1[\s>]/gi) || []).length;
  let hs = 0;
  if (h2 >= 2) hs += 15; else if (h2 === 1) { hs += 7; hints.push("Add more H2 sections — at least 2."); } else hints.push("Break the article into sections with H2 headings.");
  if (h1 === 0) hs += 5; else hints.push("Remove the H1 from the body — the page title is the H1.");
  score += hs;

  const words = a.word_count && a.word_count > 0 ? a.word_count : stripHtml(html).split(/\s+/).filter(Boolean).length;
  if (words >= 600) score += 25;
  else if (words >= 300) { score += 12; hints.push(`${words} words — expand to 600+ for a guide.`); }
  else hints.push(`${words} words — too thin; expand to 600+.`);

  const kw = (a.focus_keyword || "").trim().toLowerCase();
  if (!kw) hints.push("Set a focus keyword.");
  else {
    const opening = stripHtml(html).slice(0, 600).toLowerCase();
    if (title.toLowerCase().includes(kw)) score += 8; else hints.push("Use the focus keyword in the title.");
    if (opening.includes(kw)) score += 7; else hints.push("Use the focus keyword in the first paragraph.");
  }
  return { score: Math.max(0, Math.min(100, score)), hints };
}

const SEARCH_HOSTS = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.com|yahoo\.com|ecosia\.org|baidu\.com|yandex\.[a-z]+|search\.brave\.com|startpage\.com)$/i;
/** True when the visitor arrived from a search engine (document.referrer). */
export function isOrganicReferrer(referrer: string | null | undefined): boolean {
  if (!referrer) return false;
  try { return SEARCH_HOSTS.test(new URL(referrer).hostname); } catch { return false; }
}

export const ARTICLE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,159}$/;
const ATTR_KEY = "protectorcare:kh_article";
const ATTR_TTL_MS = 30 * 24 * 3600 * 1000;

type StorageLike = Pick<Storage, "getItem" | "setItem">;
function store(): StorageLike | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

/** Remember the last Knowledge Hub article read (30-day attribution window). Never throws. */
export function rememberArticle(slug: string, now = Date.now(), s: StorageLike | null = store()): void {
  if (!ARTICLE_SLUG_RE.test(slug) || !s) return;
  try { s.setItem(ATTR_KEY, JSON.stringify({ slug, at: now })); } catch { /* storage blocked */ }
}

/** The article to credit for a referral/intake submission, or null. Never throws. */
export function attributedArticle(now = Date.now(), s: StorageLike | null = store()): string | null {
  if (!s) return null;
  try {
    const raw = s.getItem(ATTR_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { slug?: unknown; at?: unknown };
    if (typeof v.slug !== "string" || !ARTICLE_SLUG_RE.test(v.slug) || typeof v.at !== "number") return null;
    return now - v.at <= ATTR_TTL_MS ? v.slug : null;
  } catch { return null; }
}
