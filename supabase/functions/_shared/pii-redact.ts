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
// Before any rule runs, the text is put in one canonical form (normalisePii): Unicode NFKC, which turns
// fullwidth and other compatibility forms into plain ones (ｊａｎｅ＠ｅｘ．ｃｏｍ → jane@ex.com, ０４１２ → 0412,
// superscript and mathematical digits → 0-9), then every Unicode decimal digit (General_Category Nd — Arabic-
// Indic ٠١٢, Extended Arabic-Indic ۰۱۲, Devanagari ०१२ and the other sets in PII_DIGIT_ZEROS) written as its
// ASCII digit. The rules then only ever see 0-9. This is what makes the two engines agree: JavaScript's \d
// is ASCII only, PostgreSQL's \d matches every decimal digit it knows, so the same rule text used to redact
// "call ０４１２ ３４５ ６７８" in SQL and not here. The returned text is the normalised one (it may show
// ASCII digits and letters where the input had other forms); a pure-ASCII text is returned unchanged.
// NFKC itself follows each engine's Unicode version, so a character newer than both is left alone by
// both; the digit table is ours (Unicode 17.0), so digits never depend on it.
//
// What it can NOT catch, by design: people's names and street addresses. No regex tells "Jane Smith"
// or "12 Smith St" from ordinary words in a how-to question without also eating real UI words, so the
// assistant relies on its on-screen warning ("Don't type client names or personal details") for those.
// Short bare numbers (a 6-7 digit account number with no keyword) are also left alone.
//
// The SQL redactor (public._help_redact) must give the same result on every input. The patterns are
// written so they run unchanged in PostgreSQL's ARE regex engine — no \b (it means backspace there),
// lookbehind/lookahead only for the digit boundaries, no named groups — so the SQL twin normalises the same
// way (normalize(_t, NFKC), then public._help_ascii_digits over the same PII_DIGIT_ZEROS list) and then, for
// each rule in order:
//   _t := regexp_replace(_t, '<rule.source>', '<rule.replacement>', '<rule.flags>');
// (SQL also trims the ends, and swaps out the few characters its \s and JavaScript's disagree on.)
// src/test/help-pii-redact.test.ts pins the TypeScript side and checks the SQL rule text, and
// src/test/fixtures/pii-cases.json is ONE list of cases both engines must pass: the vitest test reads it,
// supabase/tests/helpdesk_chatbot_fixes_regression.sql has the same cases inline, and the vitest test fails
// if the two lists differ.
//
// Browsers: this module is also in the web bundle (help-answer-ai.ts is imported by HelpAssistant). Safari
// only understands lookbehind from 16.4, and a RegExp it can't parse throws — so the rules are compiled
// lazily (on the first redactPii call, never at import), and an engine without lookbehind gets each
// rule's `compat` form: the same match with the left boundary captured and put back. Same results
// (pinned), and never used in SQL.

/**
 * Every Unicode decimal digit set except ASCII 0-9 (General_Category Nd, Unicode 17.0), by the code point of
 * its zero: each set is ten code points in a row, zero to nine (a Unicode stability guarantee). The test
 * fails when the running engine knows a decimal digit that isn't here (a newer Unicode): add the set here
 * and to public._help_ascii_digits' list (the shared cases have one row per set, so both engines are pinned).
 */
export const PII_DIGIT_ZEROS: readonly number[] = [
  0x0660, 0x06F0, 0x07C0, 0x0966, 0x09E6, 0x0A66, 0x0AE6, 0x0B66, 0x0BE6, 0x0C66, 0x0CE6, 0x0D66, 0x0DE6,
  0x0E50, 0x0ED0, 0x0F20, 0x1040, 0x1090, 0x17E0, 0x1810, 0x1946, 0x19D0, 0x1A80, 0x1A90, 0x1B50, 0x1BB0,
  0x1C40, 0x1C50, 0xA620, 0xA8D0, 0xA900, 0xA9D0, 0xA9F0, 0xAA50, 0xABF0, 0xFF10, 0x104A0, 0x10D30, 0x10D40,
  0x11066, 0x110F0, 0x11136, 0x111D0, 0x112F0, 0x11450, 0x114D0, 0x11650, 0x116C0, 0x116D0, 0x116DA, 0x11730,
  0x118E0, 0x11950, 0x11BF0, 0x11C50, 0x11D50, 0x11DA0, 0x11DE0, 0x11F50, 0x16130, 0x16A60, 0x16AC0, 0x16B50, 0x16D70,
  0x1CCF0, 0x1D7CE, 0x1D7D8, 0x1D7E2, 0x1D7EC, 0x1D7F6, 0x1E140, 0x1E2F0, 0x1E4F0, 0x1E5F1, 0x1E950, 0x1FBF0,
];

let digitMap: Map<string, string> | null = null;

function digits(): Map<string, string> {
  if (digitMap) return digitMap;
  digitMap = new Map();
  for (const zero of PII_DIGIT_ZEROS) for (let d = 0; d < 10; d++) digitMap.set(String.fromCodePoint(zero + d), String(d));
  return digitMap;
}

/** What the rules see: NFKC, then every decimal digit as ASCII 0-9 (see the header). Pure ASCII is returned as is. */
export function normalisePii(text: string): string {
  // eslint-disable-next-line no-control-regex -- the ASCII range, U+0000 included, written as hex escapes
  if (!/[^\x00-\x7F]/.test(text)) return text; // ASCII is already NFKC and has only 0-9
  const map = digits();
  let out = "";
  for (const ch of text.normalize("NFKC")) out += map.get(ch) ?? ch;
  return out;
}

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
  let out = normalisePii(typeof text === "string" ? text : String(text ?? ""));
  for (const { re, replacement } of rules()) out = out.replace(re, replacement);
  return out;
}
