// What the help assistant can honestly offer the person in front of it, and how it says so — in one place,
// so the panel's words follow what it can actually do. src/test/help-library-honesty.test.tsx holds the
// panel and the screen library to this: written answers are only ever advertised to a persona that has
// captured screens, and a persona with no guides and no screens (until the guide library and the screen
// library cover it) is told plainly that the assistant can't answer on its pages yet and is offered a
// person first — never "try asking another way", which no wording could ever make work. A portal persona
// with guides (workers, plan managers, support coordinators, providers) gets keyword search over them,
// like the phone app's Help page; the AI guide picker stays staff-only (owner decision D4).

import type { HelpPersona } from "./screens";

export type HelpOffer = {
  /** Curated guides the person can open (src/lib/help/search.ts guidesFor, for their persona). */
  guides: number;
  /** Written answers from captured screens of the person's own persona. */
  writtenAnswers: boolean;
  /**
   * The AI guide picker could be offered (staff whose organisation has the AI Assistant module on), so it is
   * worth asking ai-assistant's help_status whether it would run.
   */
  guidePickerPossible: boolean;
  /** The AI guide picker is offered and called: help_status said it would run (UX-R6). */
  guidePicker: boolean;
  /** Anything at all the assistant can answer from. */
  canAnswer: boolean;
  /**
   * Why nothing can be answered here (null when something can): nothing has been written for these pages,
   * written answers failed this session in a way asking again can't fix, or the person's firm isn't active
   * (its members get no AI answers — the pages have screens, but not for them), or the lookup that decides
   * which guides are the person's failed (provider workspace) — then it is not known that nothing is written.
   */
  cantAnswer: "nothing_written" | "answers_down" | "firm_not_active" | "lookup_failed" | null;
  /** What the person was told when written answers went down for this session (null while they work). */
  answersDown: string | null;
};

/**
 * What help_status said about the guide picker: "available" (guide_picker_available), "unavailable" (it said
 * no, or a picker call failed in a way asking again can't fix this session), or "unknown" (not asked yet,
 * still asking, or the check failed).
 */
export type GuidePickerState = "available" | "unavailable" | "unknown";

export function helpOffer(o: {
  guides: number; screens: number; staff: boolean; readOnly: boolean; aiModuleOn: boolean; picker: GuidePickerState;
  /**
   * The sentence a help_answer failure gave that asking again can't fix (not set up, refused, no screens…):
   * written answers are then neither offered nor asked for again this session.
   */
  answersDown?: string | null;
  /** Screens the person would have if their firm were active (helpAnswerPersonasFor left those personas out). */
  withheldScreens?: number;
  /** The lookup deciding which guides are the person's failed (provider workspace, get_my_subcontractor_context). */
  lookupFailed?: boolean;
}): HelpOffer {
  const answersDown = o.answersDown || null;
  const writtenAnswers = !o.readOnly && o.screens > 0 && !answersDown;
  const guidePickerPossible = o.staff && !o.readOnly && o.aiModuleOn && o.guides > 0 && o.picker !== "unavailable";
  const guidePicker = guidePickerPossible && o.picker === "available";
  const canAnswer = o.guides > 0 || writtenAnswers;
  const cantAnswer = canAnswer ? null
    : !o.readOnly && o.screens > 0 && answersDown ? "answers_down"
    : !o.readOnly && (o.withheldScreens ?? 0) > 0 ? "firm_not_active"
    : o.lookupFailed ? "lookup_failed"
    : "nothing_written";
  return { guides: o.guides, writtenAnswers, guidePickerPossible, guidePicker, canAnswer, cantAnswer, answersDown };
}

/** The panel's one-line description under its title. */
export function helpDescription(offer: HelpOffer): string {
  if (!offer.canAnswer) {
    if (offer.cantAnswer === "answers_down") {
      return "AI answers aren't available on these pages at the moment, so the assistant can't answer questions here. It can pass your question to a person.";
    }
    if (offer.cantAnswer === "firm_not_active") {
      return "Your organisation isn't active on ProtectorCare, so the assistant can't answer questions here. It can pass your question to a person.";
    }
    if (offer.cantAnswer === "lookup_failed") {
      return "The assistant couldn't check which guides are yours, so it can't answer questions here right now. It can pass your question to a person.";
    }
    return "Nothing has been written for these pages yet, so the assistant can't answer questions here. It can pass your question to a person.";
  }
  if (offer.writtenAnswers) {
    return "Ask how to do something. Answers come from screenshots of this app and point at the exact button — they never describe one that isn't there.";
  }
  return `Step-by-step guides for this app.${offer.guidePicker ? " If no guide matches your words, AI looks for the closest guide — it never makes up steps." : ""}`;
}

/**
 * What an unanswered question gets when nothing can be answered here — the same words for a question asked
 * now and for one reopened from Your questions (UX-R1), and never "try asking another way".
 */
export function helpNoAnswer(offer: HelpOffer): { title: string; note: string } {
  if (offer.cantAnswer === "answers_down" && offer.answersDown) {
    return { title: "I can't answer questions on this page at the moment.", note: `${offer.answersDown} A person can answer instead.` };
  }
  if (offer.cantAnswer === "firm_not_active") {
    return { title: "I can't answer questions on this page.", note: "Your organisation isn't active on ProtectorCare. A person can answer instead." };
  }
  if (offer.cantAnswer === "lookup_failed") {
    return { title: "I can't answer questions on this page right now.", note: "I couldn't check which guides are yours, so I won't guess. A person can answer instead." };
  }
  return { title: "I can't answer questions on this page yet.", note: "Nothing has been written for these pages yet, so I won't guess. A person can answer instead." };
}

/**
 * Starter chips: the guides each persona most often needs, best first (docs-programme design §3.3). Only
 * guides the person can open are shown (helpStarters), so an id the library doesn't have yet is skipped.
 */
export const HELP_STARTERS: Readonly<Record<HelpPersona, readonly string[]>> = {
  staff_admin: ["find-page-not-in-sidebar", "create-shift", "approve-timesheets", "change-user-role", "subscription-change-plan", "turn-on-mfa"],
  staff_employee: ["request-time-off", "confirm-knowledge-article", "turn-on-mfa", "change-password"],
  worker: ["worker-check-in-web", "worker-submit-timesheet", "worker-request-leave-web", "worker-payslip-download"],
  plan_manager: ["pm-enter-invoice", "pm-approve-invoice", "pm-export-bulk-claim", "pm-pay-providers"],
  support_coordinator: ["sc-accept-request", "sc-case-note-billable", "sc-release-shift", "sc-recommend-providers"],
  provider: ["provider-book-visit", "provider-submit-invoice", "provider-add-worker", "provider-upload-renewal"],
};

/** At most this many starter chips. */
export const HELP_MAX_STARTERS = 6;

/** The starter guide ids for these personas (in persona order, no repeats) that the person can open. */
export function helpStarters(personas: readonly HelpPersona[], visibleGuideIds: readonly string[]): string[] {
  const visible = new Set(visibleGuideIds);
  const out: string[] = [];
  for (const p of personas) {
    for (const id of HELP_STARTERS[p] ?? []) if (visible.has(id) && !out.includes(id)) out.push(id);
  }
  return out.slice(0, HELP_MAX_STARTERS);
}

/**
 * Example questions per persona, each answered by the guide it names (src/test/help-capabilities.test.ts
 * holds every example to that) — only offered when that guide is the person's.
 */
export const HELP_EXAMPLES: Readonly<Record<HelpPersona, ReadonlyArray<readonly [guideId: string, example: string]>>> = {
  staff_admin: [
    ["add-prices", "“how do I add prices?”"],
    ["turn-on-mfa", "“turn on MFA”"],
    ["create-client", "“how do I create a client?”"],
    ["create-shift", "“create a shift”"],
    ["update-my-details", "“update my details”"],
    ["change-password", "“change my password”"],
  ],
  staff_employee: [
    ["turn-on-mfa", "“turn on MFA”"],
    ["update-my-details", "“update my details”"],
    ["change-password", "“change my password”"],
  ],
  worker: [
    ["worker-submit-timesheet", "“submit my timesheet”"],
    ["worker-request-leave-web", "“request leave”"],
    ["change-password", "“change my password”"],
    ["update-my-details", "“update my details”"],
  ],
  plan_manager: [
    ["pm-enter-invoice", "“enter an invoice”"],
    ["pm-export-bulk-claim", "“export a bulk claim”"],
  ],
  support_coordinator: [
    ["sc-accept-request", "“accept a request for service”"],
    ["sc-case-note-billable", "“write a billable case note”"],
  ],
  provider: [
    ["provider-book-visit", "“book a visit”"],
    ["provider-submit-invoice", "“submit an invoice”"],
  ],
};

/**
 * The assistant's opening line: examples from the person's own guides (their personas' examples, in
 * persona order), or a plain "can't answer here yet". `personas` defaults to organisation staff.
 */
export function helpIntro(
  offer: HelpOffer, visibleGuideIds: readonly string[], personas: readonly HelpPersona[] = ["staff_admin", "staff_employee"],
): string {
  if (!offer.canAnswer) {
    if (offer.cantAnswer === "answers_down") {
      return "I can't answer questions on this page at the moment — AI answers aren't available here, so I won't guess. A person can help instead.";
    }
    if (offer.cantAnswer === "firm_not_active") {
      return "I can't answer questions on this page: your organisation isn't active on ProtectorCare. A person can help instead.";
    }
    if (offer.cantAnswer === "lookup_failed") {
      return "I can't answer questions on this page right now — I couldn't check which guides are yours, so I won't guess. A person can help instead.";
    }
    return "I can't answer questions on this page yet — nothing has been written for it, so I won't guess. A person can help instead.";
  }
  const ex: string[] = [];
  const used = new Set<string>();
  for (const [id, example] of personas.flatMap((p) => HELP_EXAMPLES[p] ?? [])) {
    if (ex.length === 2) break;
    if (used.has(id) || !visibleGuideIds.includes(id)) continue;
    used.add(id);
    ex.push(example);
  }
  if (ex.length === 2) return `Ask how to do something — for example ${ex[0]} or ${ex[1]}.`;
  if (ex.length === 1) return `Ask how to do something — for example ${ex[0]}.`;
  return offer.writtenAnswers ? "Ask how to do something on your pages, in your own words." : "Ask how to do something in this app.";
}

/**
 * Whether a reply to a hand-over also reaches this person as a notification they can see. The bell
 * (NotificationCenter) is only on AppLayout pages (organisation staff, and providers with an
 * organisation) and the /entity workspace (plan managers, support coordinators). The worker portal and
 * a provider portal without an organisation have none: there the reply only shows in the assistant.
 */
export function replyNotifies(persona: HelpPersona | string, hasTenant: boolean | null): boolean {
  if (persona === "staff_admin" || persona === "staff_employee" || persona === "plan_manager" || persona === "support_coordinator") return true;
  if (persona === "provider") return hasTenant === true;
  return false;
}
