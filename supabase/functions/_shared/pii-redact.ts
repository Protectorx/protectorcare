// The one personal-data scrubber for the help assistant. Every help path that sends text to a model
// uses it: the written-answer question and history (help-answer-ai.ts), the guide picker's question
// (help-guide-ai.ts), and — by import — the browser's redactQuestion. Pure module, no Deno APIs.
//
// What it catches (in this order — the order matters, a date must not be eaten as a number):
//   email      e-mail addresses, including accented and non-Latin letters (zoë@example.com,
//              renée.dupont@gmail.com, jane@müller.de)             → [email]
//   date       numeric dates with a year: 12/03/1980, 1-2-80, 12.03.1980, 1980-03-12
//              and written ones: 12 March 1980, 12th of Mar 1980, 12-Mar-1980, 12Mar1980,
//              12 Mar 80, 12th Mar '80, March 12, 1980             → [date]
//              and 6-8 bare digits after a date-of-birth word: "dob: 120380", "born 12031980"
//   number     any run of 8+ digits/spaces/brackets/dots/dashes that starts and ends with a digit:
//              phone numbers (0412 345 678, (02) 9123 4567, +61 412 345 678, 13 11 14),
//              NDIS numbers (9 digits), Medicare numbers (10-11 digits), TFNs, ABNs, card and
//              long account numbers                                → [number]
//   bsb        a BSB written 062-000 or 062 000                    → [bsb]
//   account    digits after "account", "acct", "acc", "a/c" or "BSB" (with an optional "no." /
//              "number" / "#"), e.g. "account 123456", "Acc No: 123456", "BSB 062000" → [account]
//
// "Letters" in an e-mail address are A-Z plus the Unicode blocks U+00C0-U+1FFF (Latin-1 letters through
// Greek Extended: accented Latin, Vietnamese, Greek, Cyrillic, Hebrew, Arabic, Indic, Thai …),
// U+3040-U+9FFF (kana, CJK) and U+AC00-U+D7AF (Hangul), written as \uXXXX ranges: the one spelling both
// JavaScript (without the u flag) and PostgreSQL's ARE read the same way. \p{L} and [[:alpha:]] would
// need two different sources. Letters outside the Basic Multilingual Plane are not covered.
// Month names must be whole words (jan, january, sept …), so "3 separate 10 minute shifts" is not a date.
//
// What it can NOT catch, by design: people's names and street addresses. No regex tells "Jane Smith"
// or "12 Smith St" from ordinary words in a how-to question without also eating real UI words, so the
// assistant relies on its on-screen warning ("Don't type client names or personal details") for those.
// Short bare numbers (a 6-7 digit account number with no keyword) are also left alone.
//
// The SQL redactors (public._help_redact and the inline copies in submit_help_guide_miss /
// submit_help_guide_feedback) must give the same result. The patterns are written so they run
// unchanged in PostgreSQL's ARE regex engine — no \b (it means backspace there), lookbehind/lookahead
// only for the digit boundaries, no named groups — so the SQL twin is, for each rule in order:
//   _t := regexp_replace(_t, '<rule.source>', '<rule.replacement>', '<rule.flags>');
// src/test/help-pii-redact.test.ts pins the TypeScript side.
//
// Browsers: this module is also in the web bundle (help-answer-ai.ts is imported by HelpAssistant). Safari
// only understands lookbehind from 16.4, and a RegExp it can't parse throws — so the rules are compiled
// lazily (on the first redactPii call, never at import), and an engine without lookbehind gets each
// rule's `compat` form: the same match with the left boundary captured and put back. Same results
// (pinned), and never used in SQL.

export type PiiRule = {
  name: string; source: string; flags: "g" | "gi"; replacement: string;
  compat?: { source: string; replacement: string };
};

/** Letters beyond A-Z for e-mail addresses (see the header): one spelling for JavaScript and PostgreSQL. */
const INTL_LETTERS = "\\u00C0-\\u1FFF\\u3040-\\u9FFF\\uAC00-\\uD7AF";
const EMAIL = `[A-Za-z0-9._%+${INTL_LETTERS}-]+@[A-Za-z0-9.${INTL_LETTERS}-]+\\.[A-Za-z${INTL_LETTERS}]{2,}`;
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?(?![A-Za-z])";
const NUMERIC_DATE = "(?:\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2})|\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2})";
/** A written date's year: four digits, or two ('80, 80) that aren't the start of a time (10:30, 10am, 10.30). */
const WORDS_YEAR = "(?:\\d{4}(?![0-9])|'?\\d{2}(?![0-9:A-Za-z]|\\.[0-9]))";
const WORDS_DATE = `\\d{1,2}(?:st|nd|rd|th)?(?:\\s+of)?[\\s/.-]*${MONTH}[\\s,/.-]*${WORDS_YEAR}`;
const WORDS_DATE_US = `${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}(?![0-9])`;
const DOB_KEYWORD = "(?:d\\.?o\\.?b\\.?|date\\s+of\\s+birth|birth\\s*date|birthday|born(?:\\s+on)?)[\\s:#.-]*";
const DOB_DIGITS = "\\d{6,8}(?![0-9])";
const BSB = "\\d{3}[ -]\\d{3}";
const ACCOUNT_KEYWORD = "(?:account|acct|acc|a/c|bsb)(?:\\s*(?:no\\.?|number|num|#))?[\\s:#.-]*";
const ACCOUNT_DIGITS = "\\d[\\d -]{3,}\\d";

export const PII_RULES: readonly PiiRule[] = [
  { name: "email", source: EMAIL, flags: "g", replacement: "[email]" },
  {
    name: "date",
    source: `(?<![0-9])${NUMERIC_DATE}(?![0-9])`,
    flags: "g",
    replacement: "[date]",
    compat: { source: `(^|[^0-9])${NUMERIC_DATE}(?![0-9])`, replacement: "$1[date]" },
  },
  {
    name: "date_words",
    source: `(?<![0-9])${WORDS_DATE}`,
    flags: "gi",
    replacement: "[date]",
    compat: { source: `(^|[^0-9])${WORDS_DATE}`, replacement: "$1[date]" },
  },
  {
    name: "date_words_us",
    source: `(?<![A-Za-z])${WORDS_DATE_US}`,
    flags: "gi",
    replacement: "[date]",
    compat: { source: `(^|[^A-Za-z])${WORDS_DATE_US}`, replacement: "$1[date]" },
  },
  {
    // 6-8 bare digits after a date-of-birth word ("dob: 120380"); separated ones are a date or a [number].
    name: "date_dob",
    source: `(?<=${DOB_KEYWORD})${DOB_DIGITS}`,
    flags: "gi",
    replacement: "[date]",
    compat: { source: `(${DOB_KEYWORD})${DOB_DIGITS}`, replacement: "$1[date]" },
  },
  { name: "number", source: "\\+?\\(?\\d[\\d\\s().-]{6,}\\d", flags: "g", replacement: "[number]" },
  {
    name: "bsb",
    source: `(?<![0-9])${BSB}(?![0-9])`,
    flags: "g",
    replacement: "[bsb]",
    compat: { source: `(^|[^0-9])${BSB}(?![0-9])`, replacement: "$1[bsb]" },
  },
  {
    name: "account",
    source: `(?<=${ACCOUNT_KEYWORD})${ACCOUNT_DIGITS}`,
    flags: "gi",
    replacement: "[account]",
    compat: { source: `(${ACCOUNT_KEYWORD})${ACCOUNT_DIGITS}`, replacement: "$1[account]" },
  },
];

type Compiled = Array<{ re: RegExp; replacement: string }>;

/** The rules as RegExps; `compat` = use the lookbehind-free forms (exported for the test). */
export function compilePiiRules(compat: boolean): Compiled {
  return PII_RULES.map((r) => (compat && r.compat
    ? { re: new RegExp(r.compat.source, r.flags), replacement: r.compat.replacement }
    : { re: new RegExp(r.source, r.flags), replacement: r.replacement }));
}

let compiled: Compiled | null = null;

function rules(): Compiled {
  if (compiled) return compiled;
  try {
    compiled = compilePiiRules(false);
  } catch {
    compiled = compilePiiRules(true); // no lookbehind in this engine (Safari before 16.4)
  }
  return compiled;
}

/** Replace the personal data this module can recognise with placeholders. Never throws. */
export function redactPii(text: unknown): string {
  let out = typeof text === "string" ? text : String(text ?? "");
  for (const { re, replacement } of rules()) out = out.replace(re, replacement);
  return out;
}

/**
 * The names of the rules redactPii would apply to this text, in rule order — the same pass, so an ISO date
 * is a "date", never also a "number". Used by the written-answer gate (help-answer-ai.ts) to refuse model
 * text that carries contact or ID details. Never throws.
 */
export function piiFound(text: unknown): string[] {
  let out = typeof text === "string" ? text : String(text ?? "");
  const found: string[] = [];
  rules().forEach(({ re, replacement }, i) => {
    const next = out.replace(re, replacement);
    if (next !== out) { found.push(PII_RULES[i].name); out = next; }
  });
  return found;
}
