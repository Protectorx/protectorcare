// Written answers as the browser shows them (RA-5, round 3). The model writes no text that reaches the
// reader. ai-assistant's help_answer replies with the structure it checked —
//   structured_answer: { screen_id: <a screen id>, steps: [{ label: <one of that screen's labels>, action: <HELP_ANSWER_ACTIONS> }] }
// (null unless verdict is "answer"; supabase/functions/_shared/help-answer-ai.ts) — and this module checks it
// again, strictly, against the browser's own screen library, then writes every sentence itself: the screen
// title and the label text come from the library entry (never from the reply), and the verb from
// HELP_STEP_VERBS below. Anything else in the reply — the server's `answer` text included — is never shown.
//
// A saved written turn (help_conversation_add_turn) keeps the structure and, for the hand-over transcript
// (_help_transcript_lines reads steps[].text), the sentence as shown. Reopened, it is rebuilt from the
// structure against today's library; the saved sentences are never shown again.

import {
  HELP_ANSWER_ACTIONS, HELP_ANSWER_MAX_STEPS, type HelpAnswerAction,
} from "../../../supabase/functions/_shared/help-answer-ai";
import type { HelpScreen, ScreenLabel } from "./screens";

/**
 * The browser's own words for each action a step may name — the only verbs a written answer ever shows.
 * Typed against the edge's HELP_ANSWER_ACTIONS, so an action added there fails the typecheck until it has
 * words here.
 */
export const HELP_STEP_VERBS: Readonly<Record<HelpAnswerAction, string>> = {
  open: "open",
  click: "click",
  select: "select",
  type: "fill in",
  check: "tick",
  uncheck: "untick",
  review: "look over",
};

/** One step as shown: what to do, and the library's own entry for the control. */
export type ShownHelpStep = { action: HelpAnswerAction; label: ScreenLabel };
/** A written answer as shown: the library's own screen and, in order, its steps. */
export type ShownWrittenAnswer = { screen: HelpScreen; steps: ShownHelpStep[] };

/** One sentence, in parts, so the label renders bold without parsing any text. */
export type HelpStepSentence = { lead: string; label: string; end: string };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const hasExactKeys = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
const isAction = (v: unknown): v is HelpAnswerAction =>
  typeof v === "string" && (HELP_ANSWER_ACTIONS as readonly string[]).includes(v) && Object.prototype.hasOwnProperty.call(HELP_STEP_VERBS, v);

const INTERACTIVE = ["button", "tab", "link", "field", "menuitem", "combobox", "switch", "checkbox"];
/** The screen's label with exactly this text (case and spacing included), preferring interactive kinds. */
function exactLabel(screen: HelpScreen, text: string): ScreenLabel | undefined {
  const rank = (l: ScreenLabel) => (INTERACTIVE.includes(l.kind) ? 0 : 1);
  return screen.labels.filter((l) => l.text === text).sort((a, b) => rank(a) - rank(b))[0];
}

/**
 * Steps read against one library screen; null unless every step is exactly {label, action} (`extraKeys`
 * also allows those, for saved turns), every action is one we have words for and every label is one of
 * THAT screen's labels, with 1 to HELP_ANSWER_MAX_STEPS steps.
 */
function readSteps(raw: unknown, screen: HelpScreen, extraKeys: readonly string[] = []): ShownHelpStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > HELP_ANSWER_MAX_STEPS) return null;
  const out: ShownHelpStep[] = [];
  for (const s of raw) {
    if (!isPlainObject(s)) return null;
    const keys = Object.keys(s);
    if (!keys.includes("label") || !keys.includes("action") || keys.some((k) => k !== "label" && k !== "action" && !extraKeys.includes(k))) return null;
    if (!isAction(s.action) || typeof s.label !== "string") return null;
    const label = exactLabel(screen, s.label);
    if (!label) return null;
    out.push({ action: s.action, label });
  }
  return out;
}

/**
 * help_answer's structured_answer, checked again in the browser against the screens offered with the
 * question (from the library). Exactly {screen_id, steps}, nothing else at any level; an unknown screen,
 * label or action, no steps or too many refuses the whole answer (null) — nothing of it is shown.
 */
export function readStructuredAnswer(raw: unknown, offered: readonly HelpScreen[]): ShownWrittenAnswer | null {
  if (!isPlainObject(raw) || !hasExactKeys(raw, ["screen_id", "steps"])) return null;
  const screen = typeof raw.screen_id === "string" ? offered.find((s) => s.id === raw.screen_id) : undefined;
  if (!screen) return null;
  const steps = readSteps(raw.steps, screen);
  return steps ? { screen, steps } : null;
}

/** What the browser does with help_answer's 200 body. */
export type HelpAnswerReply =
  | { kind: "answer"; answer: ShownWrittenAnswer }
  | { kind: "off_topic" }
  /** The server found no answer it could vouch for, or what it sent fails the browser's own check. */
  | { kind: "unverified" }
  /**
   * The body has no structured_answer at all: an ai-assistant older than this page (deployed apart from
   * it). Its free-text answer is never shown; this is a deployment gap, not a missing guide.
   */
  | { kind: "outdated_server" };

export function readHelpAnswerReply(data: unknown, offered: readonly HelpScreen[]): HelpAnswerReply {
  if (!isPlainObject(data)) return { kind: "unverified" };
  if (data.verdict === "off_topic") return { kind: "off_topic" };
  if (!Object.prototype.hasOwnProperty.call(data, "structured_answer")) return { kind: "outdated_server" };
  if (data.verdict !== "answer") return { kind: "unverified" };
  const answer = readStructuredAnswer(data.structured_answer, offered);
  return answer ? { kind: "answer", answer } : { kind: "unverified" };
}

/**
 * The sentence for step `index` of an answer: the first names the screen ("On the Fleet screen, click
 * **Add Vehicle**."), the rest only the control ("Then fill in **Search clients**."). Every word is the
 * library's or this file's.
 */
export function stepSentence(answer: ShownWrittenAnswer, index: number): HelpStepSentence {
  const step = answer.steps[index];
  const verb = HELP_STEP_VERBS[step.action];
  return {
    lead: index === 0 ? `On the ${answer.screen.title} screen, ${verb} ` : `Then ${verb} `,
    label: step.label.text,
    end: ".",
  };
}

/** A step's sentence as text, the label in **bold** (what is saved for the hand-over transcript). */
export function stepText(answer: ShownWrittenAnswer, index: number): string {
  const s = stepSentence(answer, index);
  return `${s.lead}**${s.label}**${s.end}`;
}

/** The whole answer as one plain line — the context a follow-up question is asked in. */
export function answerSummary(answer: ShownWrittenAnswer): string {
  return answer.steps.map((_, i) => stepText(answer, i)).join(" ").replace(/\*\*/g, "");
}

/** How a shown written answer is saved (help_conversation_add_turn's `_answer`). */
export type StoredWrittenAnswer = {
  screen_id: string;
  /** label + action are what a reopened answer is rebuilt from; text is the sentence shown, for the transcript. */
  steps: Array<{ label: string; action: HelpAnswerAction; text: string }>;
};

export function storedWrittenAnswer(answer: ShownWrittenAnswer): StoredWrittenAnswer {
  return {
    screen_id: answer.screen.id,
    steps: answer.steps.map((s, i) => ({ label: s.label.text, action: s.action, text: stepText(answer, i) })),
  };
}

/**
 * A saved written answer, rebuilt against the screens the person can open today. "old_format": saved by an
 * earlier version (free text with no structure), never shown. null: its screen or a label is gone.
 */
export function readStoredWrittenAnswer(stored: unknown, screens: readonly HelpScreen[]): ShownWrittenAnswer | null | "old_format" {
  if (!isPlainObject(stored) || typeof stored.screen_id !== "string" || !Array.isArray(stored.steps)
      || !stored.steps.every((s) => isPlainObject(s) && typeof s.action === "string")) {
    return "old_format";
  }
  const screen = screens.find((s) => s.id === stored.screen_id);
  if (!screen) return null;
  const steps = readSteps(stored.steps, screen, ["text"]);
  return steps ? { screen, steps } : null;
}
