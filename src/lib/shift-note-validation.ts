// Progress-note quality validation for shift documentation.
//
// The previous check lived inline in ShiftCompletionWizard as an UNANCHORED regex:
//
//   /\b(all good|fine|ok|okay|nothing|no issues|good|…)\b/i
//
// which matched those words ANYWHERE in the note. A fully compliant 60-word note was
// rejected for containing "good" ("client was in good spirits"), "fine" ("fine motor
// skills"), "none" ("none of the tasks were refused") or "ok". Workers then deleted the
// accurate wording until the validator stopped complaining — the opposite of the intent.
//
// A note is "too vague" only when it says nothing: it is too short, it is EXACTLY a stock
// phrase, or it recycles a handful of words. Nothing about the presence of an ordinary
// English word inside a real sentence makes a note vague.

/** Minimum trimmed length before a note can carry any real detail. */
export const MIN_NOTE_CHARS = 40;

/** Minimum number of DISTINCT words (case-insensitive) a substantive note carries. */
export const MIN_DISTINCT_WORDS = 6;

/**
 * Stock phrases that, when they are the ENTIRE note, say nothing. Matched anchored —
 * these same words inside a real sentence are perfectly legitimate care language.
 */
const STOCK_PHRASES = [
  "all good",
  "all fine",
  "all ok",
  "all okay",
  "all well",
  "as usual",
  "fine",
  "good",
  "n/a",
  "na",
  "nil",
  "no change",
  "no changes",
  "no issues",
  "no problems",
  "none",
  "normal",
  "nothing",
  "nothing happened",
  "nothing to report",
  "ntr",
  "ok",
  "okay",
  "uneventful",
  "went well",
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Anchored: the whole note (after trimming, ignoring a single trailing . or !) must BE a
 * stock phrase. Two stacked stock phrases ("All good. Nothing to report.") are caught by
 * the length and distinct-word rules instead.
 */
const STOCK_PHRASE_RE = new RegExp(`^(?:${STOCK_PHRASES.map(escapeRe).join("|")})\\s*[.!]?$`, "i");

export interface NoteVaguenessResult {
  vague: boolean;
  /** Human-readable explanation — safe to show to the worker. Present only when vague. */
  reason?: string;
}

/** Distinct, case-insensitive word tokens in `text`. */
export function distinctWordCount(text: string): number {
  const words = text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  return new Set(words).size;
}

/**
 * Is this progress note too vague to stand as a care record?
 *
 * Vague when — and only when — the trimmed note is shorter than {@link MIN_NOTE_CHARS},
 * consists entirely of a stock phrase, or uses fewer than {@link MIN_DISTINCT_WORDS}
 * distinct words.
 */
export function isNoteTooVague(note: string | null | undefined): NoteVaguenessResult {
  const trimmed = (note ?? "").trim();

  if (trimmed.length === 0) {
    return { vague: true, reason: "A progress note is required." };
  }

  if (trimmed.length < MIN_NOTE_CHARS) {
    return {
      vague: true,
      reason: `Note is too short (${trimmed.length}/${MIN_NOTE_CHARS} characters) — describe what actually happened.`,
    };
  }

  if (STOCK_PHRASE_RE.test(trimmed)) {
    return {
      vague: true,
      reason: "Note is a stock phrase — describe the support provided, the client's response and any observations.",
    };
  }

  const distinct = distinctWordCount(trimmed);
  if (distinct < MIN_DISTINCT_WORDS) {
    return {
      vague: true,
      reason: `Note uses only ${distinct} distinct word${distinct === 1 ? "" : "s"} — add specific, objective detail.`,
    };
  }

  return { vague: false };
}
