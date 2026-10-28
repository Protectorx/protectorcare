// Written help answers (ai-assistant, mode "help_answer"), grounded in the captured screen library
// (src/lib/help/screens.json, built by scripts/help-capture). Pure module — no Deno APIs — so the edge
// function and the browser share one validator, and vitest covers it.
//
// The model writes the answer, but it may only point at the screens it was given and the labels recorded
// on them. validateHelpAnswer is the gate: a step on a screen we didn't offer, a label that isn't on that
// screen, or a **bold** UI word that isn't a real label is dropped before anything is shown. If nothing
// survives, the caller shows "I couldn't find a reliable answer" instead — an invented button never renders.
// The question is redacted before it leaves the browser and again here; no tenant records are sent, only
// the screen titles and their UI labels.

export const HELP_ANSWER_MAX_SCREENS = 6;
export const HELP_ANSWER_MAX_LABELS = 80;
export const HELP_ANSWER_MAX_QUESTION = 300;
export const HELP_ANSWER_MAX_STEPS = 8;
export const HELP_ANSWER_MAX_TOKENS = 4000;

const ID_RE = /^[a-z0-9][a-z0-9-]{1,79}$/;

/** What the model is shown for one screen: its title, where it is, and the UI labels on it. */
export type HelpScreenContext = { id: string; title: string; route: string; labels: string[] };

export type RawHelpAnswer = {
  off_topic: boolean;
  intro: string | null;
  steps: Array<{ text: string; screen_id: string; label: string | null }>;
  note: string | null;
};

export type ValidatedHelpAnswer =
  | { kind: "off_topic" }
  | { kind: "unverified" }
  | {
      kind: "answer";
      intro: string | null;
      steps: Array<{ text: string; screenId: string; label: string | null }>;
      note: string | null;
      /** Steps the validator removed (an unknown screen, label or bold UI word). */
      dropped: number;
    };

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Same redaction as the guide picker: e-mail addresses, phone numbers and long ID numbers. */
function redact(text: string): string {
  return String(text ?? "")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\+?\d[\d\s()-]{6,}\d/g, "[number]");
}

export function redactHelpQuestion(text: string): string {
  return redact(text).slice(0, HELP_ANSWER_MAX_QUESTION).trim();
}

/** The screen context a caller sent, capped and shape-checked; null when unusable. */
export function sanitiseScreenContext(raw: unknown): HelpScreenContext[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: HelpScreenContext[] = [];
  const seen = new Set<string>();
  for (const s of raw.slice(0, HELP_ANSWER_MAX_SCREENS)) {
    if (!s || typeof s !== "object") continue;
    const r = s as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id : "";
    if (!ID_RE.test(id) || seen.has(id)) continue;
    const route = clip(r.route, 200);
    if (!route.startsWith("/")) continue;
    const labels = Array.isArray(r.labels)
      ? Array.from(new Set(r.labels.map((l) => clip(l, 80)).filter((l) => l.length >= 2))).slice(0, HELP_ANSWER_MAX_LABELS)
      : [];
    seen.add(id);
    out.push({ id, title: clip(r.title, 80) || id, route, labels });
  }
  return out.length ? out : null;
}

export const HELP_ANSWER_SYSTEM_PROMPT = [
  "You are the in-app help assistant for ProtectorCare, a care-provider platform (NDIS, aged care).",
  "You answer questions about HOW TO USE ProtectorCare, using ONLY the screens provided, each with its id, title, route and the exact UI labels shown on it.",
  "Rules:",
  "- If the question is not about using ProtectorCare, set off_topic true and give no steps.",
  "- Every step must name the screen it happens on (screen_id, copied exactly from the screens provided).",
  "- If a step clicks or fills something, set label to that control's text copied EXACTLY from that screen's labels. Otherwise label is null.",
  "- Put UI words in **bold**, and only words that are labels on that step's screen (or the screen's title).",
  "- Never invent a screen, button, menu, field or setting. If the screens provided don't show how to do it, return no steps and say so in intro.",
  "- Keep it short: an intro of one sentence, at most 8 steps, each one sentence. Plain Australian English.",
  "- Never include or ask for personal details.",
  'Reply with JSON only: {"off_topic": boolean, "intro": string, "steps": [{"text": string, "screen_id": string, "label": string | null}], "note": string | null}',
].join("\n");

export const HELP_ANSWER_MAX_HISTORY = 2;
export const HELP_ANSWER_MAX_HINT = 800;

/** Earlier turns of the same conversation, so a follow-up ("and how do I assign a worker to it?") has context. */
export type HelpHistoryTurn = { question: string; answer: string };

export function sanitiseHelpHistory(raw: unknown): HelpHistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  // Clean first, then keep the most recent: malformed trailing entries must not crowd out real turns.
  return raw.slice(-20).flatMap((t) => {
    if (!t || typeof t !== "object") return [];
    const r = t as Record<string, unknown>;
    const question = redactHelpQuestion(typeof r.question === "string" ? r.question : "");
    const answer = redact(clip(r.answer, 400));
    return question.length >= 2 ? [{ question, answer }] : [];
  }).slice(-HELP_ANSWER_MAX_HISTORY);
}

/** Lessons from answers people said didn't help (src/lib/ai-learning.ts buildCorrectionHint), capped. */
export function sanitiseHelpHint(raw: unknown): string {
  return typeof raw === "string" ? redact(raw.replace(/\s+/g, " ")).slice(0, HELP_ANSWER_MAX_HINT).trim() : "";
}

export function buildHelpAnswerMessages(question: string, screens: HelpScreenContext[], history: HelpHistoryTurn[] = [], hint = "") {
  const system = hint
    ? `${HELP_ANSWER_SYSTEM_PROMPT}\n\nPeople said these earlier answers didn't help — answer differently:\n${hint}`
    : HELP_ANSWER_SYSTEM_PROMPT;
  const user: Record<string, unknown> = { question: redactHelpQuestion(question), screens };
  if (history.length) user.earlier_in_this_conversation = history;
  return [
    { role: "system", content: system },
    { role: "user", content: JSON.stringify(user) },
  ];
}

/** Shape-check the model's reply. Null when it isn't the JSON asked for. */
export function parseHelpAnswerReply(reply: unknown): RawHelpAnswer | null {
  let obj: unknown = reply;
  if (typeof reply === "string") {
    const text = reply.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try { obj = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  }
  if (!obj || typeof obj !== "object") return null;
  const r = obj as Record<string, unknown>;
  const steps = Array.isArray(r.steps)
    ? r.steps.slice(0, HELP_ANSWER_MAX_STEPS).flatMap((s) => {
        if (!s || typeof s !== "object") return [];
        const st = s as Record<string, unknown>;
        const text = clip(st.text, 280);
        const screenId = typeof st.screen_id === "string" ? st.screen_id.trim() : "";
        if (!text || !screenId) return [];
        const label = clip(st.label, 80);
        return [{ text, screen_id: screenId, label: label || null }];
      })
    : [];
  return {
    off_topic: r.off_topic === true,
    intro: clip(r.intro, 400) || null,
    steps,
    note: clip(r.note, 400) || null,
  };
}

const boldTerms = (text: string) => Array.from(text.matchAll(/\*\*([^*]+)\*\*/g)).map((m) => m[1].trim().toLowerCase());

/**
 * The gate between the model and the screen. Keeps only steps whose screen was offered, whose label is on
 * that screen, and whose **bold** words are that screen's labels (or its title). Intro / note keep their
 * text only if their bold words are real labels on a screen the answer uses.
 */
export function validateHelpAnswer(
  raw: RawHelpAnswer | null,
  screens: Array<{ id: string; title: string; labels: string[] }>,
): ValidatedHelpAnswer {
  if (!raw) return { kind: "unverified" };
  if (raw.off_topic) return { kind: "off_topic" };
  const byId = new Map(screens.map((s) => [s.id, s]));
  const known = (s: { title: string; labels: string[] }) =>
    new Set([s.title.toLowerCase(), ...s.labels.map((l) => l.toLowerCase())]);

  const steps: Array<{ text: string; screenId: string; label: string | null }> = [];
  let dropped = 0;
  for (const step of raw.steps) {
    const screen = byId.get(step.screen_id);
    if (!screen) { dropped++; continue; }
    const words = known(screen);
    let label: string | null = null;
    if (step.label) {
      label = screen.labels.find((l) => l.toLowerCase() === step.label!.toLowerCase()) ?? null;
      if (!label) { dropped++; continue; }
    }
    if (boldTerms(step.text).some((t) => !words.has(t))) { dropped++; continue; }
    steps.push({ text: step.text, screenId: screen.id, label });
  }
  if (steps.length === 0) return { kind: "unverified" };

  const used = new Set<string>();
  for (const s of steps) for (const w of known(byId.get(s.screenId)!)) used.add(w);
  const keep = (t: string | null) => (t && boldTerms(t).every((w) => used.has(w)) ? t : null);
  return { kind: "answer", intro: keep(raw.intro), steps, note: keep(raw.note), dropped };
}
