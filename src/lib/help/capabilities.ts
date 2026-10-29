// What the help assistant can honestly offer the person in front of it, and how it says so — in one place,
// so the panel's words follow what it can actually do. src/test/help-library-honesty.test.tsx holds the
// panel and the screen library to this: written answers are only ever advertised to a persona that has
// captured screens, and a persona with no guides and no screens (workers, providers, plan managers and
// support coordinators until the screen library is captured) is told plainly that the assistant can't
// answer on its pages yet and is offered a person first — never "try asking another way", which no
// wording could ever make work.

import type { HelpPersona } from "./screens";

export type HelpOffer = {
  /** Curated guides the person can open (organisation staff only). */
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
   * (its members get no AI answers — the pages have screens, but not for them).
   */
  cantAnswer: "nothing_written" | "answers_down" | "firm_not_active" | null;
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
}): HelpOffer {
  const answersDown = o.answersDown || null;
  const writtenAnswers = !o.readOnly && o.screens > 0 && !answersDown;
  const guidePickerPossible = o.staff && !o.readOnly && o.aiModuleOn && o.guides > 0 && o.picker !== "unavailable";
  const guidePicker = guidePickerPossible && o.picker === "available";
  const canAnswer = o.guides > 0 || writtenAnswers;
  const cantAnswer = canAnswer ? null
    : !o.readOnly && o.screens > 0 && answersDown ? "answers_down"
    : !o.readOnly && (o.withheldScreens ?? 0) > 0 ? "firm_not_active"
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
  return { title: "I can't answer questions on this page yet.", note: "Nothing has been written for these pages yet, so I won't guess. A person can answer instead." };
}

/** Example questions, each answered by the guide it names — only offered when that guide is the person's. */
const EXAMPLES: Array<[guideId: string, example: string]> = [
  ["add-prices", "“how do I add prices?”"],
  ["turn-on-mfa", "“turn on MFA”"],
  ["create-client", "“how do I create a client?”"],
  ["invite-team-member", "“invite a team member”"],
  ["update-my-details", "“update my details”"],
  ["change-password", "“change my password”"],
];

/** The assistant's opening line: examples from the person's own guides, or a plain "can't answer here yet". */
export function helpIntro(offer: HelpOffer, visibleGuideIds: readonly string[]): string {
  if (!offer.canAnswer) {
    if (offer.cantAnswer === "answers_down") {
      return "I can't answer questions on this page at the moment — AI answers aren't available here, so I won't guess. A person can help instead.";
    }
    if (offer.cantAnswer === "firm_not_active") {
      return "I can't answer questions on this page: your organisation isn't active on ProtectorCare. A person can help instead.";
    }
    return "I can't answer questions on this page yet — nothing has been written for it, so I won't guess. A person can help instead.";
  }
  const ex = EXAMPLES.filter(([id]) => visibleGuideIds.includes(id)).slice(0, 2).map(([, e]) => e);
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
