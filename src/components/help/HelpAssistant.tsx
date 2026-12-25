import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, BookOpen, CircleHelp, Headset, Loader2, MessageSquarePlus, Send, Sparkles, ThumbsDown, ThumbsUp } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { MODULE_REGISTRY } from "@/lib/modules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HELP_LIBRARY_VERSION } from "@/lib/help/library";
import type { HelpGuide, HelpGuideError } from "@/lib/help/guide-types";
import {
  errorMessageParts, guideErrorLead, guidesFor, pickerCatalogue, redactQuestion, searchGuides, searchScreens, type HelpErrorLead,
} from "@/lib/help/search";
import { helpAssistantVisibleOn } from "@/lib/help/surface";
import { helpAnswerPersonasFor, helpPersonasFor } from "@/lib/help/personas";
import { helpEntityCaps, helpEntitySectionIds, type HelpCapsMembership } from "@/lib/help/help-caps";
import { usePrtcasOperator } from "@/hooks/use-prtcas-operator";
import { screensFor, type HelpPersona, type HelpScreen } from "@/lib/help/screens";
import {
  answerSummary, readHelpAnswerReply, readStoredWrittenAnswer, stepSentence, storedWrittenAnswer, type ShownWrittenAnswer,
} from "@/lib/help/written-answer";
import {
  addTurn, getConversation, myConversations, setVerdict, startConversation,
  type ConversationSummary, type HelpTurnKind, type HistoryError, type StoredConversation,
} from "@/lib/help/history";
import {
  handOver, handoverAudience, handoverNobodyText, handoverRefusal, handoverRoute, replyToPerson, type Handover, type HandoverRoute,
} from "@/lib/help/handover";
import {
  helpDescription, helpIntro, helpNoAnswer, helpOffer, helpStarters, replyNotifies, type GuidePickerState,
} from "@/lib/help/capabilities";
import {
  HELP_AI_CLIENT_TIMEOUT_MS, helpAiFailureText, helpAiMissReason, readHelpAiFailure, type HelpAiFailure, type HelpAiLeg,
} from "@/lib/help/ai-errors";
import { HelpStatusError, fetchHelpStatus } from "@/lib/help/ai-model";
import { recordAiFeedback } from "@/lib/ai-learning";
import {
  HELP_ANSWER_MAX_HISTORY, HELP_ANSWER_MAX_SCREENS, type HelpHistoryTurn,
} from "../../../supabase/functions/_shared/help-answer-ai";
import { AnnotatedScreenshot } from "./AnnotatedScreenshot";
import { cn } from "@/lib/utils";

/** A written answer: the library's own screen and labels, sentences written here (written-answer.ts). */
type WrittenAnswer = ShownWrittenAnswer;
type TurnBody =
  | { kind: "question"; text: string }
  | { kind: "answer"; question: string; guides: HelpGuide[]; via: "search" | "ai"; verdict?: boolean | null }
  | { kind: "written"; question: string; answer: WrittenAnswer; screens: HelpScreen[]; verdict?: boolean | null }
  /**
   * No answer. `aiFailed`: the AI was asked and failed (the note says why, by the server's error code).
   * `noAnswers`: nothing could be answered on these pages when the question was asked — with the words it got
   * then (helpNoAnswer), kept with the turn so a later change (a retry that worked) never rewrites it.
   */
  | { kind: "none"; question: string; note?: string; closest?: HelpScreen; aiFailed?: boolean; noAnswers?: { title: string; note: string }; title?: string }
  | { kind: "off_topic"; question: string }
  | { kind: "guide"; guide: HelpGuide; question?: string }
  /** "Can I talk to a person?" — answered by opening the hand-over, never sent to the AI. */
  | { kind: "person" };
type Turn = TurnBody & { id: number };
/** help_status's answer on the guide picker, or why it couldn't be had. */
type PickerCheck = { ok: true; available: boolean } | { ok: false; reason: string };
type AnsweredTurn = Extract<Turn, { kind: "answer" | "written" }>;

/** Shorter questions are never sent to the AI: help.ts refuses them (invalid_help_request). */
const HELP_MIN_QUESTION = 2;

/**
 * AI failures that say nothing about whether the AI can run here, so they never switch it off for the rest of
 * the session: an unreadable gateway reply ("unknown"), and a request the server couldn't read.
 */
const PASSING_FAILURES: ReadonlySet<string> = new Set(["unknown", "invalid_help_request"]);

/** Organisation admins and managers: the only people whose verdicts the AI learns from (record_ai_extraction_feedback). */
const LEARNING_WRITERS = ["platform_admin", "company_admin", "manager"];

const WANTS_PERSON = /\b(talk|speak|chat)\s+(to|with)\s+(a\s+|an\s+)?(real\s+)?(person|human|someone|somebody|support|agent|staff)\b|\b(real|actual)\s+(person|human)\b|\bcontact\s+support\b/i;

/**
 * Floating help assistant, mounted once app-wide (App.tsx). It appears for every persona on their own
 * pages — organisation staff, plan managers and support coordinators (/entity), providers and
 * subcontractors (/provider-portal) and workers (/worker) — and answers only from that persona's
 * screens. When it can't help, "Talk to a person" hands the conversation to a real person (see
 * src/lib/help/handover.ts). The /m phone app keeps its own Help page.
 */
export function HelpAssistant() {
  const { user, roles, tenant } = useAuth();
  // Lookups follow the person, not the auth object: AuthContext hands over a new user object for the same
  // person (tab refocus, token refresh), and that must never re-run a lookup or reset the open panel.
  const uid = user?.id ?? null;
  const location = useLocation();
  const onEntity = location.pathname === "/entity" || location.pathname.startsWith("/entity/");
  const onProviderPortal = location.pathname === "/provider-portal" || location.pathname.startsWith("/provider-portal/");
  const [entities, setEntities] = useState<HelpCapsMembership[]>([]);
  const [entityError, setEntityError] = useState<string | null>(null);
  const [entityAttempt, setEntityAttempt] = useState(0);
  const [entityChecking, setEntityChecking] = useState(false);
  // get_my_subcontractor_context: a row only for the people who run a provider's workspace — owners and
  // admins of a PRTCAS space, or of a legacy workspace with its own tenant (help-caps.ts). Kept with the id of
  // the login it was asked for; null = not answered yet.
  const [space, setSpace] = useState<{ uid: string; owner: boolean } | { uid: string; error: string } | null>(null);
  const [spaceAttempt, setSpaceAttempt] = useState(0);
  const [spaceChecking, setSpaceChecking] = useState(false);
  // Presses of "Try again" since the lookup last worked — what "Tried again once" counts (never the session's).
  const [entityRetries, setEntityRetries] = useState(0);
  const [spaceRetries, setSpaceRetries] = useState(0);
  // The person pressed "Try again" on /entity and is still waiting with the sheet open: when that check works,
  // the panel opens straight away. One-shot — cleared when the check fails, when the sheet is closed, when they
  // leave /entity, and as soon as the panel has opened.
  const [openAfterRetry, setOpenAfterRetry] = useState(false);

  useEffect(() => { if (!onEntity) { setOpenAfterRetry(false); setEntityRetries(0); } }, [onEntity]);
  useEffect(() => { if (!onProviderPortal) setSpaceRetries(0); }, [onProviderPortal]);

  // Which firms (plan management / support coordination) the person belongs to decides their /entity screens,
  // and whether each firm is active decides whether AI answers are offered for it (RA-1). Their role in each
  // firm (member_role) decides which owner/admin guides they get, as it decides the workspace's sections.
  useEffect(() => {
    if (!uid || !onEntity) return;
    let live = true;
    setEntityChecking(true);
    void Promise.resolve(dbRpc<HelpCapsMembership[]>("get_my_entities")).then(
      (res) => {
        if (!live || !res) return;
        setEntityChecking(false);
        if (res.error) { setOpenAfterRetry(false); setEntityError(res.error.message || "unknown error"); return; }
        setEntityError(null);
        setEntityRetries(0);
        setEntities((res.data ?? []).map((e) => ({ entity_type: e.entity_type, status: e.status ?? null, member_role: e.member_role ?? null })));
      },
      (e: unknown) => { if (live) { setEntityChecking(false); setOpenAfterRetry(false); setEntityError(e instanceof Error ? e.message : "unknown error"); } },
    );
    return () => { live = false; };
  }, [uid, onEntity, entityAttempt]);

  useEffect(() => {
    if (!uid || !onProviderPortal) return;
    let live = true;
    setSpaceChecking(true);
    void Promise.resolve(dbRpc<unknown>("get_my_subcontractor_context")).then(
      (res) => {
        if (!live || !res) return;
        setSpaceChecking(false);
        setSpace(res.error ? { uid, error: res.error.message || "unknown error" } : { uid, owner: res.data != null });
        if (!res.error) setSpaceRetries(0);
      },
      (e: unknown) => { if (live) { setSpaceChecking(false); setSpace({ uid, error: e instanceof Error ? e.message : "unknown error" }); } },
    );
    return () => { live = false; };
  }, [uid, onProviderPortal, spaceAttempt]);

  if (!user || !helpAssistantVisibleOn(location.pathname)) return null;
  // A failed lookup is an error, never "no assistant here" (TC-07): keep the button and say what went wrong.
  // The error stays up while "Try again" checks again, so the sheet stays open and says so.
  if (onEntity && entityError) {
    return (
      <HelpAssistantUnavailable reason={`Couldn't check which organisations you belong to (${entityError}), so the help assistant can't tell which pages are yours.`}
        checking={entityChecking} attempts={entityRetries}
        onRetry={() => { setOpenAfterRetry(true); setEntityRetries((n) => n + 1); setEntityAttempt((n) => n + 1); }}
        onDismiss={() => setOpenAfterRetry(false)} />
    );
  }
  // The provider workspace lookup decides which guides are this person's. Until its first answer for this login
  // there is no panel (as on /entity). After that the panel stays; a failure is said inside it, with a retry,
  // and "Talk to a person" stays on offer — never "nothing has been written".
  const spaceForMe = space && space.uid === uid ? space : null;
  if (onProviderPortal && !spaceForMe) return null;
  const spaceError = onProviderPortal && spaceForMe && "error" in spaceForMe ? spaceForMe.error : null;
  // A rejected or exited firm gives its members nothing to ask as (the server answers persona_required and
  // {to: null}), so it counts for neither the panel nor "Talk to a person" (N2).
  const personas = helpPersonasFor({ pathname: location.pathname, roles, hasTenant: !!tenant, entityTypes: [], entities });
  // No persona yet (mid-onboarding, or a page this account has no screens for): offering nothing beats dead ends.
  if (personas.length === 0) return null;
  // Members of a firm that isn't active keep the panel and "Talk to a person", but get no AI answers (RA-1).
  const answerPersonas = helpAnswerPersonasFor({ pathname: location.pathname, roles, hasTenant: !!tenant, entities });
  return (
    <HelpAssistantPanel personas={personas} answerPersonas={answerPersonas}
      entities={onEntity ? entities : []}
      spaceOwner={onProviderPortal && !!spaceForMe && "owner" in spaceForMe && spaceForMe.owner}
      lookup={spaceError ? { error: spaceError, checking: spaceChecking, retries: spaceRetries,
        onRetry: () => { setSpaceRetries((n) => n + 1); setSpaceAttempt((n) => n + 1); } } : null}
      initiallyOpen={openAfterRetry} onInitiallyOpened={() => setOpenAfterRetry(false)} />
  );
}

/**
 * The help button when the assistant can't start: opening it says why, with a way to try again. While it
 * checks again the sheet stays open and says so; a second failure is said again (attempt count), not silently.
 */
function HelpAssistantUnavailable({ reason, onRetry, onDismiss, checking = false, attempts = 0 }: {
  reason: string; onRetry: () => void; onDismiss?: () => void; checking?: boolean; attempts?: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}
        className="fixed bottom-20 right-4 z-40 h-11 w-11 rounded-full border border-border p-0 shadow-lg"
        aria-label="Open the help assistant" aria-haspopup="dialog" aria-expanded={open} title="Help — how do I…?">
        <CircleHelp className="h-5 w-5" />
      </Button>
      <Sheet open={open} onOpenChange={(o) => { setOpen(o); if (!o) onDismiss?.(); }}>
        <SheetContent side="right" className="flex w-full flex-col gap-3 p-4 sm:max-w-md">
          <SheetHeader className="text-left">
            <SheetTitle className="flex items-center gap-2 text-base"><CircleHelp className="h-4 w-4" /> Help assistant</SheetTitle>
            <SheetDescription className="text-xs">The help assistant couldn't start on this page.</SheetDescription>
          </SheetHeader>
          <p role="alert" className="text-sm text-destructive">
            {reason}{attempts > 0 && !checking ? ` Tried again ${attempts === 1 ? "once" : `${attempts} times`} — it still didn't work.` : ""}
          </p>
          {/* Always mounted, so "Checking again…" is announced when it appears. */}
          <p role="status" className="text-xs text-muted-foreground empty:hidden">{checking ? "Checking again…" : ""}</p>
          {/* aria-disabled, not disabled: the button keeps keyboard focus while it checks. */}
          <div>
            <Button type="button" size="sm" variant="outline" aria-disabled={checking} onClick={() => { if (!checking) onRetry(); }}>Try again</Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

/**
 * Why the conversation isn't being saved, from the history RPC's refusal code. A refusal says what it is
 * (it lasts); anything else is a passing failure.
 */
function notSavedBecause(code: string): string {
  if (code === "persona_required") return `This conversation isn't being saved under Your questions. ${handoverRefusal(code) ?? ""}`.trim();
  if (code === "too_many_requests") {
    return "You've started a lot of help conversations today, so this one isn't being saved under Your questions. Carry on in one you already have there.";
  }
  return "Your questions aren't being saved right now, so this conversation won't appear under Your questions.";
}

/** One line on what an earlier answer said — the context a follow-up question is asked in. */
function summarise(t: AnsweredTurn): string {
  if (t.kind === "written") return answerSummary(t.answer).slice(0, 400);
  return `Guides shown: ${t.guides.map((g) => g.title).join("; ")}`.slice(0, 400);
}

/**
 * A saved conversation back into turns, re-validated against today's screens and guides. `noAnswer`: what an
 * unanswered question gets when the assistant can answer nothing on these pages today (helpNoAnswer), or null
 * when it can: then every unanswered turn reads that way — never "try asking another way" (UX-R1), which no
 * wording could make work. `written`: whether written answers are offered now — only then does a stale
 * written answer say to ask again.
 */
function turnsFromStored(
  conv: StoredConversation, visible: HelpGuide[], screens: HelpScreen[], noAnswer: { title: string; note: string } | null, written: boolean,
): Array<{ body: TurnBody; serverId: string }> {
  const out: Array<{ body: TurnBody; serverId: string }> = [];
  let question = "";
  for (const st of conv.turns) {
    let body: TurnBody;
    if (st.kind === "question") {
      question = st.text ?? "";
      body = { kind: "question", text: question };
    } else if (st.kind === "guides") {
      const guides = st.guide_ids.map((id) => visible.find((g) => g.id === id)).filter(Boolean) as HelpGuide[];
      body = guides.length
        ? { kind: "answer", question, guides, via: "search", verdict: st.verdict }
        : { kind: "none", question, note: "Those guides aren't available to you any more. Ask again for an up-to-date answer." };
    } else if (st.kind === "written") {
      // Rebuilt from its structure against today's screens; the sentences saved with it are never shown.
      const a = readStoredWrittenAnswer(st.answer, screens);
      body = a === "old_format"
        ? { kind: "none", question, note: written
          ? "This answer was saved by an earlier version of the help assistant, so it isn't shown. Ask again for an up-to-date answer."
          : "This answer was saved by an earlier version of the help assistant, so it isn't shown, and written answers aren't available here now." }
        : a
        ? { kind: "written", question, answer: a, screens: [a.screen], verdict: st.verdict }
        : { kind: "none", question, note: written
          ? "This answer used screens that have changed since. Ask again for an up-to-date answer."
          : "This answer used screens that have changed since, and written answers aren't available here now." };
    } else if (st.kind === "off_topic") {
      body = { kind: "off_topic", question };
    } else {
      // The closest screen it was saved with, when the person can still open it (W10).
      const closest = st.screen_ids.length ? screens.find((s) => s.id === st.screen_ids[0]) : undefined;
      body = { kind: "none", question, note: st.text ?? undefined, ...(closest ? { closest } : {}) };
    }
    if (body.kind === "none" && noAnswer) body = { kind: "none", question, noAnswers: noAnswer };
    out.push({ body, serverId: st.id });
  }
  return out;
}

/**
 * `personas`: who the panel is for (a hand-over is saved under the first). `answerPersonas`: whose guides
 * and screens it answers from — the same, less any firm that isn't active (helpAnswerPersonasFor).
 * `entities`: the person's firm memberships on /entity; `spaceOwner`: get_my_subcontractor_context answered
 * with a row on /provider-portal. Together they decide the owner/admin guides (help-caps.ts). `lookup`: that
 * provider lookup failed (said in the panel, with a retry; `retries`: presses since it last worked).
 * `initiallyOpen`: open as soon as it appears; `onInitiallyOpened` is then told, once, so it isn't reopened.
 */
function HelpAssistantPanel({ personas, answerPersonas = personas, entities = [], spaceOwner = false, lookup = null, initiallyOpen = false, onInitiallyOpened }: {
  personas: HelpPersona[]; answerPersonas?: HelpPersona[];
  entities?: HelpCapsMembership[]; spaceOwner?: boolean;
  lookup?: { error: string; checking: boolean; retries?: number; onRetry: () => void } | null;
  initiallyOpen?: boolean; onInitiallyOpened?: () => void;
}) {
  const { roles, isReadOnly, tenant } = useAuth();
  const isPrtcasOperator = usePrtcasOperator();
  const location = useLocation();
  const navigate = useNavigate();
  const { isModuleEnabled, isLoading: modulesLoading, error: modulesError } = useTenantModules();
  const [open, setOpen] = useState(initiallyOpen);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (initiallyOpen) onInitiallyOpened?.(); }, []);
  const [tab, setTab] = useState<"ask" | "history">("ask");
  const [q, setQ] = useState("");
  const [turns, setTurnsState] = useState<Turn[]>([]);
  const [asking, setAsking] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);
  const [composing, setComposing] = useState(false);
  const nextId = useRef(1);
  const endRef = useRef<HTMLDivElement>(null);
  const conversation = useRef<string | null>(null);
  const serverTurn = useRef(new Map<number, string>());
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  // The turns as they are now, for code that runs after a render (sending to a person re-saves them).
  const turnsRef = useRef<Turn[]>([]);
  // A question or answer of this conversation failed to save, so what the server holds is incomplete.
  const saveFailed = useRef(false);
  // The AI guide picker is offered and called only when ai-assistant's help_status says it would run
  // (UX-R6), asked when the panel opens; after a picker failure asking again can't fix, it is dropped for
  // the rest of this session, description included.
  const [pickerCheck, setPickerCheck] = useState<PickerCheck | null>(null);
  const pickerRequest = useRef<Promise<PickerCheck> | null>(null);
  const [pickerDown, setPickerDown] = useState(false);
  // Written answers likewise: after a help_answer failure asking again can't fix (not set up, refused, no
  // screens, …), help_answer isn't called again this session and the panel stops offering written answers.
  const [answersDown, setAnswersDown] = useState<{ text: string; miss: "no_answer" | "ai_unavailable" } | null>(null);

  const staff = personas.includes("staff_admin") || personas.includes("staff_employee");
  // Cheap (a few dozen modules / guides / screens), so recomputed per render rather than memoised.
  const enabledModules = modulesLoading || modulesError ? null : MODULE_REGISTRY.map((m) => m.id).filter((id) => isModuleEnabled(id));
  // The guides this person can follow here: their personas' guides (staff guides by role and module), less
  // /entity sections they can't open, owner/admin actions they don't hold, and PRTCAS-only guides unless
  // they are a PRTCAS operator.
  const caps = helpEntityCaps(entities, { spaceOwner });
  const filter = {
    personas: answerPersonas, roles, enabledModules, surface: "desktop" as const,
    entitySections: helpEntitySectionIds(entities, caps), isPrtcasOperator,
  };
  const visible = guidesFor({ ...filter, entityCaps: caps });
  const visibleIds = visible.map((g) => g.id);
  // With the provider lookup failed: how many guides it would have opened. Only then does the panel say guides
  // are hidden — never about guides that don't exist.
  const hiddenGuides = lookup ? guidesFor({ ...filter, entityCaps: { ...caps, owner: true } }).filter((g) => !visibleIds.includes(g.id)) : [];
  const hiddenByLookup = hiddenGuides.length;
  const screens = answerPersonas.flatMap((p) => screensFor({ persona: p, roles, enabledModules }));
  // Screens the person would have if their firm were active: what tells "not for you yet" from "nothing written".
  const withheldScreens = personas.filter((p) => !answerPersonas.includes(p))
    .reduce((n, p) => n + screensFor({ persona: p, roles, enabledModules }).length, 0);
  // Written answers: every organisation (owner decision), from the captured screens; never for read-only auditors.
  // The older guide picker: staff whose organisation has the AI Assistant module on.
  const picker: GuidePickerState = pickerDown || (pickerCheck?.ok && !pickerCheck.available) ? "unavailable"
    : pickerCheck?.ok ? "available" : "unknown";
  const offer = helpOffer({
    guides: visible.length, screens: screens.length, staff, readOnly: isReadOnly, aiModuleOn: !modulesLoading && isModuleEnabled("ai"), picker,
    // The failed lookup is the reason only when it hides a guide; when it decides nothing, the panel says what is true.
    answersDown: answersDown?.text ?? null, withheldScreens, lookupFailed: hiddenByLookup > 0,
  });
  const writtenAi = offer.writtenAnswers;
  const starters = helpStarters(answerPersonas, visibleIds).map((id) => visible.find((g) => g.id === id)).filter(Boolean) as HelpGuide[];
  // Where a person's reply will show: only some portals have the notification bell (W4).
  const notifies = personas.some((p) => replyNotifies(p, !!tenant));

  useEffect(() => { endRef.current?.scrollIntoView?.({ block: "end" }); }, [turns, asking]);

  /** help_status's answer on the guide picker — one request at a time; a failed check is asked again next time. */
  const checkPicker = (): Promise<PickerCheck> => {
    if (!pickerRequest.current) {
      const run = fetchHelpStatus().then(
        (st): PickerCheck => ({ ok: true, available: st.guide_picker_available }),
        (e: unknown): PickerCheck => {
          // help_status refusing this account is an answer: help_guide refuses the same accounts.
          if (e instanceof HelpStatusError && e.failure.code === "forbidden") return { ok: true, available: false };
          pickerRequest.current = null;
          return { ok: false, reason: e instanceof Error ? e.message : "something went wrong" };
        },
      );
      pickerRequest.current = run;
      void run.then(setPickerCheck);
    }
    return pickerRequest.current;
  };
  useEffect(() => {
    if (open && offer.guidePickerPossible && !pickerCheck?.ok) void checkPicker();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, offer.guidePickerPossible]);

  const setTurns = (next: Turn[]) => { turnsRef.current = next; setTurnsState(next); };
  const push = (t: TurnBody): number => {
    const id = nextId.current++;
    setTurns([...turnsRef.current, { ...t, id }]);
    return id;
  };

  // History is saved in order (a question before its answer) and never holds the conversation up; if
  // saving fails the person is told once, rather than finding an empty "Your questions" later.
  const save = (step: () => Promise<unknown>, partOfConversation = true) => {
    if (isReadOnly) return;
    saving.current = saving.current.then(step).catch((e: unknown) => {
      console.warn("help assistant: history not saved", e);
      if (partOfConversation) saveFailed.current = true;
      setHistoryError(notSavedBecause((e as Partial<HistoryError> | null)?.code ?? ""));
    });
  };
  const saveQuestion = (question: string) => save(async () => {
    if (!conversation.current) conversation.current = await startConversation(personas[0], redactQuestion(question));
    await addTurn(conversation.current, { kind: "question", text: redactQuestion(question) });
  });
  /** How an answer-side turn is stored. */
  const storedFor = (t: TurnBody): { kind: HelpTurnKind; text?: string | null; guideIds?: string[]; screenIds?: string[]; answer?: unknown } | null =>
    t.kind === "written" ? { kind: "written", screenIds: [t.answer.screen.id], answer: storedWrittenAnswer(t.answer) }
    : t.kind === "answer" ? { kind: "guides", guideIds: t.guides.map((g) => g.id) }
    : t.kind === "off_topic" ? { kind: "off_topic" }
    : t.kind === "none" ? { kind: "none", text: t.note ?? null, screenIds: t.closest ? [t.closest.id] : [] }
    : null;
  /** Push an answer-side turn and save it. */
  const reply = (t: TurnBody) => {
    const id = push(t);
    const stored = storedFor(t);
    if (stored) {
      save(async () => {
        if (!conversation.current) return;
        const saved = await addTurn(conversation.current, stored);
        serverTurn.current.set(id, saved.id);
      });
    }
  };

  // Questions nobody could answer go to the PRTCAS-only summary, so the next guides follow real demand.
  const logMiss = (reason: "no_answer" | "not_answered" | "ai_unavailable", question: string, ids: string[]) => {
    if (isReadOnly) return;
    void Promise.resolve(dbRpc("submit_help_guide_miss", {
      _reason: reason, _query: redactQuestion(question).slice(0, 200), _guide_ids: ids.slice(0, 5),
      _library_version: HELP_LIBRARY_VERSION, _surface: "desktop",
    })).then((res) => { if (res?.error) console.warn("help assistant: couldn't record an unanswered question", res.error.message); });
  };

  const onVerdict = (t: AnsweredTurn, yes: boolean) => {
    save(async () => { const sid = serverTurn.current.get(t.id); if (sid) await setVerdict(sid, yes); }, false);
    const ids = t.kind === "written" ? [t.answer.screen.id] : t.guides.map((g) => g.id);
    if (!yes) logMiss("not_answered", t.question, ids);
    // The learning loop: verdicts on written answers become the server's "didn't help" signal. Only
    // organisation admins and managers may write it (record_ai_extraction_feedback refuses everyone else).
    if (t.kind === "written" && tenant && roles.some((r) => LEARNING_WRITERS.includes(r))) {
      // Only the screen ids: they are all the server keeps and learns from (the question is everyone's to read there).
      void recordAiFeedback("help_answer", yes ? "approved" : "rejected", { notes: `→ ${ids.join(", ")}` });
    }
  };

  type AiFailureNote = { code: HelpAiFailure["code"]; text: string; retryable: boolean; miss: "no_answer" | "ai_unavailable" };
  /** Why a failed AI call failed, from the server's error code — never a blanket "try again". */
  const aiFailure = async (error: unknown, leg: HelpAiLeg): Promise<AiFailureNote> => {
    const f: HelpAiFailure = await readHelpAiFailure(error);
    return { code: f.code, ...helpAiFailureText(f, leg), miss: helpAiMissReason(f) };
  };

  const pickGuides = async (question: string) => {
    setAsking(true);
    try {
      let failure: AiFailureNote | null = null;
      let ids: string[] = [];
      try {
        const { data, error } = await supabase.functions.invoke("ai-assistant", {
          body: {
            mode: "help_guide",
            question: redactQuestion(question),
            // The closest HELP_PICKER_CATALOGUE_MAX guides by words, never the whole visible library.
            catalogue: pickerCatalogue(question, visible).map((g) => ({ id: g.id, title: g.title, summary: g.summary, keywords: g.keywords })),
          },
          timeout: HELP_AI_CLIENT_TIMEOUT_MS,
        });
        if (error) failure = await aiFailure(error, "guide");
        else ids = Array.isArray(data?.guide_ids) ? data.guide_ids : [];
      } catch (e) {
        failure = await aiFailure(e, "guide");
      }
      if (failure) {
        // Other words can still find a guide by keyword — that is not "ask the AI again".
        reply({ kind: "none", question, aiFailed: true, note: `${failure.text} No guide matched your words — try other words, or browse the guides below.` });
        // When AI isn't on offer (not set up, switched off, allowance used up) the question went unanswered
        // just like without AI; an outage is counted apart ('ai_unavailable'), so it doesn't read as a missing guide.
        logMiss(failure.miss, question, []);
        // Asking again can't fix it: stop offering and calling the picker for this session. An unknown failure
        // (a gateway page) is worded without a retry promise but isn't known to last, so it doesn't count here.
        if (!failure.retryable && !PASSING_FAILURES.has(failure.code)) setPickerDown(true);
        return;
      }
      const picked = ids.map((id) => visible.find((g) => g.id === id)).filter(Boolean) as HelpGuide[];
      if (picked.length) reply({ kind: "answer", question, guides: picked, via: "ai" });
      else { reply({ kind: "none", question }); logMiss("no_answer", question, []); }
    } finally {
      setAsking(false);
    }
  };

  const writeAnswer = async (question: string, offered: HelpScreen[], history: HelpHistoryTurn[]) => {
    const context = offered.map((s) => ({ id: s.id, title: s.title, route: s.route, labels: s.labels.map((l) => l.text) }));
    setAsking(true);
    try {
      let failure: AiFailureNote | null = null;
      let data: unknown = null;
      try {
        // No hint goes with the question: the server builds the learning signal itself (SEC-3).
        const res = await supabase.functions.invoke("ai-assistant", {
          body: { mode: "help_answer", question: redactQuestion(question), screens: context, history },
          timeout: HELP_AI_CLIENT_TIMEOUT_MS,
        });
        if (res.error) failure = await aiFailure(res.error, "answer");
        else data = res.data;
      } catch (e) {
        failure = await aiFailure(e, "answer");
      }
      if (failure) {
        reply({ kind: "none", question, closest: offered[0], aiFailed: true, note: failure.text });
        logMiss(failure.miss, question, offered.map((s) => s.id));
        // Asking again can't fix it: no more help_answer calls this session, and no more "answers come from
        // screenshots". An unknown failure (a gateway page) is worded without a retry promise but isn't known
        // to last, so — as for the guide picker — it doesn't count here.
        if (!failure.retryable && !PASSING_FAILURES.has(failure.code)) setAnswersDown({ text: failure.text, miss: failure.miss });
        return;
      }
      // Only the structure the server checked is read, and checked again against the browser's own library:
      // the screen, the labels and the words of every step are the library's and written-answer.ts's — no
      // text from the reply (the server's `answer` included) is ever shown.
      const read = readHelpAnswerReply(data, offered);
      if (read.kind === "answer") reply({ kind: "written", question, answer: read.answer, screens: offered });
      else if (read.kind === "off_topic") { reply({ kind: "off_topic", question }); logMiss("no_answer", question, []); }
      else if (read.kind === "outdated_server") {
        // An ai-assistant older than this page: nothing it sent is shown. Not a missing guide, and not known to
        // last (the two are deployed apart), so it is counted as an outage and written answers stay on.
        reply({ kind: "none", question, closest: offered[0], aiFailed: true,
          note: "The help assistant's server answered in an older form that this page doesn't show, so no answer is shown." });
        logMiss("ai_unavailable", question, offered.map((s) => s.id));
      } else {
        reply({ kind: "none", question, closest: offered[0], note: "I couldn't put together a reliable answer from this app's screens. This is the closest screen — or try asking another way." });
        logMiss("no_answer", question, offered.map((s) => s.id));
      }
    } finally {
      setAsking(false);
    }
  };

  // "Talk to a person": never for read-only access, once per conversation; once something was asked —
  // or straight away where the assistant can't answer anything (then the question goes in the hand-over).
  const canHandOver = !isReadOnly && (turns.some((t) => t.kind === "question") || !offer.canAnswer);
  const startHandover = () => { if (canHandOver && !handover) setComposing(true); };

  /**
   * The conversation as the server holds it, complete. When saving it failed earlier (the conversation was
   * never created, or a question or answer of it wasn't stored), the whole conversation is saved again now,
   * so sending it is worth trying again (W7) and the person gets everything they asked.
   */
  const ensureSaved = async (): Promise<string> => {
    await saving.current;
    if (conversation.current && !saveFailed.current) return conversation.current;
    const local = turnsRef.current;
    const first = local.find((t): t is Extract<Turn, { kind: "question" }> => t.kind === "question");
    if (!first) throw new Error("Ask your question first, then send it to a person.");
    const run = (async () => {
      const id = await startConversation(personas[0], redactQuestion(first.text));
      for (const t of local) {
        const stored = t.kind === "question" ? { kind: "question" as const, text: redactQuestion(t.text) } : storedFor(t);
        if (!stored) continue;
        const saved = await addTurn(id, stored);
        if (t.kind !== "question") serverTurn.current.set(t.id, saved.id);
      }
      conversation.current = id;
      saveFailed.current = false;
      setHistoryError(null);
      return id;
    })();
    saving.current = run.catch(() => undefined);
    try {
      return await run;
    } catch (e) {
      // A refusal (who is asking, or too many conversations today) isn't fixed by pressing Send again.
      const code = (e as Partial<HistoryError> | null)?.code ?? "";
      if (code === "persona_required") throw new Error(handoverRefusal(code) ?? "");
      if (code === "too_many_requests") {
        throw new Error("You've started a lot of help conversations today, so this one can't be saved or sent. Carry on in one you already have under Your questions.");
      }
      throw new Error("This conversation couldn't be saved, so it can't be sent to a person yet. Check your connection and press Send again — it will try to save it again.");
    }
  };

  // The conversation is saved before it can be handed over (the server builds what is sent from it).
  const sendToPerson = async (message: string) => {
    let note = message;
    if (!turnsRef.current.some((t) => t.kind === "question")) {
      // Nothing asked yet (the assistant can't answer on these pages): the message is the question.
      const question = message.trim();
      if (question.length < 2) throw new Error("Type your question first.");
      push({ kind: "question", text: question });
      saveQuestion(question);
      note = "";
    } else {
      // Sending again after a failed send: that question is already in the conversation, so it isn't repeated.
      const last = [...turnsRef.current].reverse().find((t): t is Extract<Turn, { kind: "question" }> => t.kind === "question");
      if (last && note.trim() === last.text) note = "";
    }
    const id = await ensureSaved();
    const sent = await handOver(id, note);
    setHandover({ to: sent.to, desk: sent.desk, ref: sent.ref, status: "open", sent_at: new Date().toISOString(), replied: false, messages: [] });
    setComposing(false);
  };

  /** Sends a reply. Resolves with a notice when it went through but the conversation couldn't be refreshed. */
  const replyPerson = async (body: string): Promise<string | null> => {
    const id = conversation.current;
    if (!id) throw new Error("This conversation isn't open any more. Reopen it from Your questions to reply.");
    await replyToPerson(id, body);
    try {
      const conv = await getConversation(id); // shows the reply, and anything new from them
      setHandover(conv.handover ?? null);
      return null;
    } catch {
      // The reply was accepted: show it, and say only the refresh failed — never invite a second send (W7).
      setHandover((h) => (h ? { ...h, messages: [...(h.messages ?? []), { from: "you", body, at: new Date().toISOString() }] } : h));
      return "Your reply was sent. Couldn't refresh the conversation, so anything newer won't show until you reopen it from Your questions.";
    }
  };

  const ask = async (raw: string) => {
    const question = raw.trim();
    if (!question || asking) return;
    setQ("");
    const before = turnsRef.current; // the conversation so far — the context a follow-up is asked in
    push({ kind: "question", text: question });
    saveQuestion(question);
    // 0. Asking for a person gets the hand-over, not an AI answer.
    if (!isReadOnly && WANTS_PERSON.test(question)) {
      push({ kind: "person" });
      if (!handover) setComposing(true);
      return;
    }
    // Too short to search or to send ("?", "a"): the AI would refuse it (help.ts: under 2 characters is an
    // invalid request). It is never counted as a missing guide and never opens the hand-over on its own; where
    // something can be answered the person is asked for a few words, elsewhere they get the same honest answer.
    if (redactQuestion(question).length < HELP_MIN_QUESTION) {
      reply(offer.canAnswer
        ? { kind: "none", question, note: "Type a few words about what you're trying to do — for example the name of the page or the button." }
        : { kind: "none", question, noAnswers: helpNoAnswer(offer) });
      return;
    }
    // Nothing to answer from on these pages: say so and offer the person straight away.
    if (!offer.canAnswer) {
      reply({ kind: "none", question, noAnswers: helpNoAnswer(offer) });
      // Written answers that went down this session are counted as that failure was (an outage stays an outage).
      // A failed provider lookup is not demand for a guide, so it isn't counted at all.
      if (offer.cantAnswer !== "lookup_failed") {
        logMiss(offer.cantAnswer === "answers_down" && answersDown ? answersDown.miss : "no_answer", question, []);
      }
      if (!isReadOnly && !handover) setComposing(true);
      return;
    }
    // 1. A curated guide (verified steps) wins when one matches the words.
    const hits = searchGuides(question, visible, 3);
    if (hits.length > 0) { reply({ kind: "answer", question, guides: hits.map((h) => h.guide), via: "search" }); return; }
    // 2. Otherwise a written answer from the screens this person can open: the screens the question names,
    //    then (for a follow-up) the screens the last written answer used.
    const answered = before.filter((t): t is AnsweredTurn => t.kind === "answer" || t.kind === "written");
    const lastWritten = [...answered].reverse().find((t): t is Extract<AnsweredTurn, { kind: "written" }> => t.kind === "written");
    const offered: HelpScreen[] = [];
    if (writtenAi) {
      for (const s of [...searchScreens(question, screens, HELP_ANSWER_MAX_SCREENS).map((m) => m.screen), ...(lastWritten?.screens ?? [])]) {
        if (offered.length < HELP_ANSWER_MAX_SCREENS && !offered.some((o) => o.id === s.id) && screens.some((x) => x.id === s.id)) offered.push(s);
      }
    }
    if (offered.length > 0) {
      const history = answered.slice(-HELP_ANSWER_MAX_HISTORY).map((t) => ({ question: redactQuestion(t.question), answer: summarise(t) }));
      await writeAnswer(question, offered, history);
      return;
    }
    // 3. Staff without a screen match: the AI guide picker, when help_status says it would run (UX-R6).
    if (offer.guidePickerPossible) {
      setAsking(true);
      const check = await checkPicker(); // never rejects
      setAsking(false);
      if (check.ok && check.available) { await pickGuides(question); return; }
      if (check.ok === false) {
        // Not knowing is not "no": say the AI wasn't asked and why, rather than a plain "no guide".
        reply({ kind: "none", question, aiFailed: true,
          note: `Couldn't check whether AI search is available (${check.reason}), so the AI wasn't asked. No guide matched your words — try other words, or browse the guides below.` });
        logMiss("ai_unavailable", question, []);
        return;
      }
    }
    // A guide hidden only because the provider lookup failed would answer it: say so, and count no missing guide.
    if (hiddenGuides.length > 0 && searchGuides(question, hiddenGuides, 1).length > 0) {
      reply({ kind: "none", question, title: "There's a guide for this, but it's hidden right now.",
        note: "It shows once the check at the top works. Press Try again there, or talk to a person." });
      return;
    }
    reply({ kind: "none", question });
    logMiss("no_answer", question, []);
  };

  const newConversation = () => {
    setTurns([]);
    conversation.current = null;
    serverTurn.current.clear();
    saveFailed.current = false;
    setHistoryError(null);
    setHandover(null);
    setComposing(false);
    setTab("ask");
  };

  const openConversation = async (id: string) => {
    const conv = await getConversation(id);
    const restored = turnsFromStored(conv, visible, screens, offer.canAnswer ? null : helpNoAnswer(offer), offer.writtenAnswers);
    conversation.current = conv.id;
    serverTurn.current.clear();
    saveFailed.current = false;
    const next: Turn[] = restored.map(({ body, serverId }) => {
      const localId = nextId.current++;
      serverTurn.current.set(localId, serverId);
      return { ...body, id: localId };
    });
    setTurns(next);
    setHandover(conv.handover ?? null);
    setComposing(false);
    setHistoryError(null);
    setTab("ask");
  };

  // A reply notification links to the person's page with ?help=<conversation id>: open the assistant on it.
  const helpParam = new URLSearchParams(location.search).get("help");
  useEffect(() => {
    if (!helpParam || isReadOnly) return;
    const params = new URLSearchParams(location.search);
    params.delete("help");
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "" }, { replace: true });
    setOpen(true);
    openConversation(helpParam).catch(() => setHistoryError("Couldn't open that conversation. You'll find it under Your questions."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [helpParam]);

  const description = helpDescription(offer);
  const intro = helpIntro(offer, visibleIds, answerPersonas);

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        onClick={() => setOpen(true)}
        className="fixed bottom-20 right-4 z-40 h-11 w-11 rounded-full border border-border p-0 shadow-lg"
        aria-label="Open the help assistant"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Help — how do I…?"
      >
        <CircleHelp className="h-5 w-5" />
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="border-b px-4 py-3 text-left">
            <SheetTitle className="flex items-center gap-2 text-base"><CircleHelp className="h-4 w-4" /> Help assistant</SheetTitle>
            <SheetDescription className="text-xs">{description}</SheetDescription>
          </SheetHeader>

          <Tabs value={tab} onValueChange={(v) => setTab(v as "ask" | "history")} className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
              <TabsList className="h-8">
                <TabsTrigger value="ask" className="h-7 text-xs">Ask</TabsTrigger>
                {!isReadOnly && <TabsTrigger value="history" className="h-7 text-xs">Your questions</TabsTrigger>}
              </TabsList>
              {turns.length > 0 && (
                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={newConversation}>
                  <MessageSquarePlus className="mr-1 h-3.5 w-3.5" /> New question
                </Button>
              )}
            </div>

            <TabsContent value="ask" className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
              {lookup && (
                <div className="space-y-1.5 border-b bg-destructive/5 px-4 py-2">
                  <p role="alert" className="text-xs text-destructive">
                    Couldn't check whether you run this provider's workspace ({lookup.error}).
                    {hiddenByLookup > 0 ? ` ${hiddenByLookup === 1 ? "One guide" : `${hiddenByLookup} guides`} for the people who run it ${hiddenByLookup === 1 ? "is" : "are"} hidden until that check works.` : ""}
                    {(lookup.retries ?? 0) > 0 && !lookup.checking ? ` Tried again ${lookup.retries === 1 ? "once" : `${lookup.retries} times`} — it still didn't work.` : ""}
                  </p>
                  <div className="flex items-center gap-2">
                    {/* aria-disabled, not disabled: the button keeps keyboard focus while it checks (as on /entity). */}
                    <Button type="button" size="sm" variant="outline" className="h-7 bg-background text-xs" aria-disabled={lookup.checking}
                      onClick={() => { if (!lookup.checking) lookup.onRetry(); }}>Try again</Button>
                    <p role="status" className="text-xs text-muted-foreground">{lookup.checking ? "Checking again…" : ""}</p>
                  </div>
                </div>
              )}
              <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3" aria-live="polite">
                <Bubble side="left">
                  <p>{intro}</p>
                  {/* Nothing to answer from here: the person comes first, before any question. */}
                  {!offer.canAnswer && canHandOver && !handover && !composing && (
                    <Button type="button" size="sm" className="mt-2 h-7 text-xs" onClick={startHandover}>
                      <Headset className="mr-1 h-3.5 w-3.5" /> Talk to a person
                    </Button>
                  )}
                  {starters.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {starters.map((g) => (
                        <button key={g.id} type="button" onClick={() => push({ kind: "guide", guide: g })}
                          className="rounded-full border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          {g.title}
                        </button>
                      ))}
                    </div>
                  )}
                </Bubble>

                {turns.map((t) => {
                  if (t.kind === "question") return <Bubble key={t.id} side="right">{t.text}</Bubble>;
                  if (t.kind === "off_topic") {
                    return (
                      <Bubble key={t.id} side="left">
                        <p>I can only help with using this app.{offer.canAnswer ? " Try asking how to do something in it." : ""}</p>
                        {/* Like every other unanswered turn, a person stays on offer (UX-R7). */}
                        {canHandOver && !handover && !composing && (
                          <Button type="button" size="sm" variant="outline" className="mt-2 h-7 bg-background text-xs" onClick={startHandover}>
                            <Headset className="mr-1 h-3.5 w-3.5" /> Talk to a person
                          </Button>
                        )}
                      </Bubble>
                    );
                  }
                  if (t.kind === "person") {
                    return (
                      <Bubble key={t.id} side="left">
                        {handover ? "This conversation is already with a person — reply to them below." : "Sure — I'll pass this conversation to a person. Add anything that helps below."}
                      </Bubble>
                    );
                  }
                  if (t.kind === "none") {
                    return (
                      <div key={t.id} className="space-y-2">
                        <Bubble side="left">
                          <p>{t.title ?? (t.noAnswers ? t.noAnswers.title
                            : t.aiFailed ? "I couldn't get an answer from the AI."
                            : t.closest ? "I couldn't find a sure answer." : "I don't have a guide for that.")}</p>
                          <p className="mt-1 text-xs text-muted-foreground">{t.note ?? (t.noAnswers
                            ? t.noAnswers.note
                            : visible.length > 0
                              ? "Try other words, or browse all guides below."
                              : "Try asking another way, with the words you see on screen.")}</p>
                          {t.aiFailed && t.closest && <p className="mt-1 text-xs text-muted-foreground">This is the closest screen to your question.</p>}
                          {canHandOver && !handover && !composing && (
                            <Button type="button" size="sm" variant="outline" className="mt-2 h-7 bg-background text-xs" onClick={startHandover}>
                              <Headset className="mr-1 h-3.5 w-3.5" /> Talk to a person
                            </Button>
                          )}
                        </Bubble>
                        {t.closest && (
                          <div className="space-y-1.5 rounded-lg border border-border bg-card p-2">
                            <AnnotatedScreenshot screen={t.closest} />
                            <Button asChild size="sm" variant="outline"><Link to={t.closest.route} onClick={() => setOpen(false)}>Open {t.closest.title} <ArrowRight className="ml-1 h-3.5 w-3.5" /></Link></Button>
                          </div>
                        )}
                      </div>
                    );
                  }
                  if (t.kind === "guide") return <GuideCard key={t.id} guide={t.guide} question={t.question} onNavigate={() => setOpen(false)} />;
                  if (t.kind === "written") {
                    return (
                      <div key={t.id} className="space-y-2">
                        <WrittenAnswerCard answer={t.answer} onNavigate={() => setOpen(false)} />
                        <DidItAnswer initial={t.verdict ?? null} onAnswer={(yes) => onVerdict(t, yes)} onPerson={canHandOver && !handover ? startHandover : undefined} />
                      </div>
                    );
                  }
                  return (
                    <div key={t.id} className="space-y-2">
                      <Bubble side="left">
                        {t.via === "ai"
                          ? <span className="inline-flex items-center gap-1"><Sparkles className="h-3.5 w-3.5" /> AI picked {t.guides.length === 1 ? "this guide" : "these guides"} for your question:</span>
                          : t.guides.length === 1 ? "Here's the guide:" : "These guides match — the best match is first:"}
                      </Bubble>
                      {t.guides.map((g, i) => <GuideCard key={g.id} guide={g} question={t.question} collapsed={i > 0} onNavigate={() => setOpen(false)} />)}
                      <DidItAnswer initial={t.verdict ?? null} onAnswer={(yes) => onVerdict(t, yes)} onPerson={canHandOver && !handover ? startHandover : undefined} />
                    </div>
                  );
                })}
                {asking && <Bubble side="left"><span className="inline-flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Looking for an answer…</span></Bubble>}
                {handover && <HandoverThread handover={handover} onReply={replyPerson} notifies={notifies} />}
                {composing && !handover && (
                  <HandoverComposer onSend={sendToPerson} onCancel={() => setComposing(false)}
                    needsQuestion={!turns.some((t) => t.kind === "question")} />
                )}

                {historyError && <p className="text-xs text-muted-foreground">{historyError}</p>}
                {staff && modulesError && (
                  <p role="alert" className="text-xs text-destructive">Couldn't check which modules your organisation has on, so guides for module pages are hidden. Reload to try again.</p>
                )}
                {visible.length > 0 && (
                  <details className="rounded-md border border-border">
                    <summary className="cursor-pointer px-3 py-2 text-sm font-medium"><BookOpen className="mr-1.5 inline h-4 w-4" />All guides ({visible.length})</summary>
                    <ul className="space-y-0.5 px-2 pb-2">
                      {visible.map((g) => (
                        <li key={g.id}>
                          <button type="button" onClick={() => push({ kind: "guide", guide: g })}
                            className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            {g.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <div ref={endRef} />
              </div>

              <form className="flex gap-2 border-t p-3" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
                <label htmlFor="help-assistant-q" className="sr-only">Your question</label>
                <Input id="help-assistant-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="How do I…?" autoComplete="off" maxLength={300} />
                <Button type="submit" size="icon" disabled={!q.trim() || asking} aria-label="Ask"><Send className="h-4 w-4" /></Button>
              </form>
              <p className="px-3 pb-2 text-[11px] text-muted-foreground">Don't type client names or personal details — the assistant is about how to use the app.</p>
            </TabsContent>

            {!isReadOnly && (
              <TabsContent value="history" className="mt-0 min-h-0 flex-1 overflow-y-auto px-3 py-3 data-[state=inactive]:hidden">
                {tab === "history" && <QuestionHistory onOpen={openConversation} />}
              </TabsContent>
            )}
          </Tabs>
        </SheetContent>
      </Sheet>
    </>
  );
}

const STATUS_LABEL: Record<ConversationSummary["status"], string> = {
  answered: "Answered",
  unanswered: "Not answered yet",
  open: "Asked",
};

/** A conversation sent to a person reads by where that stands, not by the assistant's answer. */
function statusLabel(c: ConversationSummary): string {
  if (!c.handover) return STATUS_LABEL[c.status];
  if (c.handover.replied) return "A person replied";
  return c.handover.status === "resolved" || c.handover.status === "closed" ? "Resolved by a person" : "With a person";
}

const HANDOVER_STATUS: Record<Handover["status"], string> = {
  open: "waiting for a reply",
  in_progress: "being looked at",
  waiting: "waiting on you",
  resolved: "resolved — reply if it isn't sorted",
  closed: "closed",
};

function QuestionHistory({ onOpen }: { onOpen: (id: string) => Promise<void> }) {
  const [items, setItems] = useState<ConversationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    myConversations(30)
      .then((rows) => { if (live) setItems(rows); })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : "Couldn't load your questions."); });
    return () => { live = false; };
  }, []);

  const open = async (id: string) => {
    setOpening(id); setError(null);
    try { await onOpen(id); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't open that conversation."); } finally { setOpening(null); }
  };

  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>;
  if (!items) return <p className="inline-flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading your questions…</p>;
  if (items.length === 0) return <p className="text-sm text-muted-foreground">You haven't asked anything yet. Questions you ask are kept here for 180 days.</p>;
  return (
    <ul className="space-y-1.5" aria-label="Your questions">
      {items.map((c) => (
        <li key={c.id}>
          <button type="button" onClick={() => void open(c.id)} disabled={opening !== null}
            className="w-full rounded-md border border-border bg-card px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="block truncate text-sm font-medium">{c.title}</span>
            <span className={cn("block text-xs", c.handover?.replied ? "font-medium text-primary" : "text-muted-foreground")}>
              {statusLabel(c)} · {new Date(c.updated_at).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}
              {opening === c.id && " · opening…"}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Bubble({ side, children }: { side: "left" | "right"; children: React.ReactNode }) {
  return (
    <div className={cn("flex", side === "right" ? "justify-end" : "justify-start")}>
      <div className={cn("max-w-[90%] rounded-lg px-3 py-2 text-sm",
        side === "right" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}>{children}</div>
    </div>
  );
}

/**
 * A written answer. Every word is the screen library's (the screen title, each control's label) or
 * written-answer.ts's (the verbs): the AI only chose the screen, the controls and what to do with each, so
 * no text it wrote is ever shown (RA-5). Plain text throughout — the label renders bold as a React node,
 * never by parsing markup.
 */
function WrittenAnswerCard({ answer, onNavigate }: { answer: WrittenAnswer; onNavigate: () => void }) {
  const { screen } = answer;
  return (
    <section aria-label="Answer" className="space-y-2 rounded-lg border border-border bg-card px-3 py-2">
      <p className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Sparkles className="h-3.5 w-3.5" /> Steps chosen by AI from this app's screens</p>
      <ol className="list-decimal space-y-3 pl-5 text-sm">
        {answer.steps.map((step, i) => {
          const s = stepSentence(answer, i);
          return (
            <li key={i} className="space-y-1.5">
              <span>{s.lead}<strong>{s.label}</strong>{s.end}</span>
              <AnnotatedScreenshot screen={screen} label={step.label} />
            </li>
          );
        })}
      </ol>
      <p className="text-xs text-muted-foreground">
        Based on:{" "}
        <Link to={screen.route} onClick={onNavigate} className="font-medium text-primary underline-offset-2 hover:underline">{screen.title}</Link>
      </p>
    </section>
  );
}

function DidItAnswer({ initial = null, onAnswer, onPerson }: {
  initial?: boolean | null; onAnswer: (yes: boolean) => void; onPerson?: () => void;
}) {
  const [answered, setAnswered] = useState<null | boolean>(initial);
  if (answered !== null) {
    if (answered) return <p role="status" className="text-xs text-muted-foreground">Glad that helped.</p>;
    return (
      <div className="space-y-1.5">
        <p role="status" className="text-xs text-muted-foreground">
          Sorry about that — try asking another way, with the words you see on screen{onPerson ? ", or talk to a person." : "."}
        </p>
        {onPerson && (
          <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={onPerson}>
            <Headset className="mr-1 h-3.5 w-3.5" /> Talk to a person
          </Button>
        )}
      </div>
    );
  }
  const choose = (yes: boolean) => { setAnswered(yes); onAnswer(yes); };
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      Did that answer your question?
      <Button type="button" size="sm" variant="outline" className="h-7 px-2" onClick={() => choose(true)}>Yes</Button>
      <Button type="button" size="sm" variant="outline" className="h-7 px-2" onClick={() => choose(false)}>No</Button>
    </div>
  );
}

/**
 * "Talk to a person": says who it goes to (the server decides), takes an optional message, sends. With
 * `needsQuestion` (nothing asked yet, on pages the assistant can't answer for) the message is the question
 * and is required.
 */
function HandoverComposer({ onSend, onCancel, needsQuestion = false }: {
  onSend: (message: string) => Promise<void>; onCancel: () => void; needsQuestion?: boolean;
}) {
  const [route, setRoute] = useState<HandoverRoute | null>(null);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    handoverRoute()
      .then((r) => { if (live) setRoute(r); })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : "Couldn't check who can answer."); });
    return () => { live = false; };
  }, []);

  const send = async () => {
    setSending(true); setError(null);
    try { await onSend(message); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't send your question."); } finally { setSending(false); }
  };

  return (
    <section aria-label="Talk to a person" className="space-y-2 rounded-lg border border-border bg-card px-3 py-2">
      <p className="inline-flex items-center gap-1.5 text-sm font-medium"><Headset className="h-4 w-4" /> Talk to a person</p>
      {!route && !error && <p className="inline-flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking who can answer…</p>}
      {/* Nobody to send it to, and why (help_handover_route's reason): this login can't ask here (N2), or
          nobody can take questions right now (O2). Neither says "try again later". */}
      {route?.to === null && <p className="text-xs text-muted-foreground">{handoverNobodyText(route)}</p>}
      {route?.to && (
        <>
          <p className="text-xs text-muted-foreground">
            {needsQuestion
              ? <>Your question goes to {handoverAudience(route)}. They'll see what you type below — nothing else.</>
              : <>This conversation goes to {handoverAudience(route)}. They'll see your questions and what I showed you, and your message below — nothing else. A long conversation is shortened from its oldest part.</>}
            {" "}Their reply appears here and under Your questions.
          </p>
          <label htmlFor="help-handover-message" className="sr-only">{needsQuestion ? "Your question for the person" : "Message for the person (optional)"}</label>
          <Textarea id="help-handover-message" rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)}
            placeholder={needsQuestion ? "What do you need help with?" : "Anything to add? What you're trying to do, or where you got stuck (optional)"} />
          <p className="text-[11px] text-muted-foreground">Don't include client names or personal details.</p>
        </>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="flex gap-2">
        {route?.to && (
          <Button type="button" size="sm" disabled={sending || (needsQuestion && message.trim().length < 2)} onClick={() => void send()}>
            {sending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1 h-3.5 w-3.5" />} Send to a person
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={sending} onClick={onCancel}>Cancel</Button>
      </div>
    </section>
  );
}

/**
 * The person-to-person part of a conversation: where it went, their replies, and a reply box. `notifies`:
 * whether this person's pages have the notification bell a reply also lands in (W4).
 */
function HandoverThread({ handover, onReply, notifies }: {
  handover: Handover; onReply: (body: string) => Promise<string | null>; notifies: boolean;
}) {
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const messages = handover.messages ?? [];
  const who = handover.to === "protectorcare" ? "ProtectorCare support" : "Your organisation";

  const send = async () => {
    if (!body.trim()) return;
    setSending(true); setError(null); setNotice(null);
    try {
      // Once the reply is accepted the box is cleared, even if refreshing the conversation then failed.
      setNotice(await onReply(body.trim()));
      setBody("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send your reply.");
    } finally {
      setSending(false);
    }
  };

  return (
    <section aria-label="Conversation with a person" className="space-y-2 rounded-lg border border-border bg-card px-3 py-2">
      <p className="inline-flex items-center gap-1.5 text-sm font-medium"><Headset className="h-4 w-4" /> Sent to {handoverAudience(handover)}</p>
      <p className="text-xs text-muted-foreground">
        Reference {handover.ref} · {HANDOVER_STATUS[handover.status] ?? handover.status}.
        {!messages.some((m) => m.from === "person") && (notifies
          ? " A person will reply here, and you'll get a notification."
          : " A person will reply here and under Your questions — open the help assistant to check.")}
      </p>
      {messages.map((m, i) => m.from === "system"
        ? <p key={i} className="text-center text-[11px] text-muted-foreground">{m.body}</p>
        : (
          <Bubble key={i} side={m.from === "you" ? "right" : "left"}>
            {m.from === "person" && <span className="block text-[11px] font-medium opacity-70">{m.name ? `${m.name} · ${who}` : who}</span>}
            <span className="whitespace-pre-wrap break-words">{m.body}</span>
          </Bubble>
        ))}
      {handover.status === "closed" ? (
        <p className="text-xs text-muted-foreground">This request is closed. Ask a new question to start again.</p>
      ) : (
        <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <label htmlFor="help-handover-reply" className="sr-only">Reply to the person</label>
          <Textarea id="help-handover-reply" rows={2} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Reply…" />
          <Button type="submit" size="sm" variant="outline" disabled={!body.trim() || sending}>
            {sending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1 h-3.5 w-3.5" />} Send reply
          </Button>
        </form>
      )}
      {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  );
}

/**
 * A message the app shows when the task goes wrong, what it means and what to do — the guide's own words.
 * The parts of the message that change (a name, a date) show as "…". A screen reader hears "(a detail)" set
 * off from the message's own words, and that hint is not selectable, so copying the message gives "…" only.
 */
function GuideError({ error, label }: { error: HelpGuideError; label: string }) {
  return (
    <>
      <p>
        <span className="font-medium">{label}:</span>{" "}“
        {errorMessageParts(error.message).map((p, i) => ("text" in p
          ? <span key={i}>{p.text}</span>
          : <span key={i}><span aria-hidden="true">…</span><span className="sr-only select-none"> (a detail) </span></span>))}”
      </p>
      <p><span className="font-medium">It means:</span> {error.meaning}</p>
      <p><span className="font-medium">What to do:</span> {error.fix}</p>
    </>
  );
}

/** "The message you saw" only when the question is the message word for word; otherwise it is only likely. */
const leadLabel = (lead: HelpErrorLead) => (lead.verbatim ? "The message you saw" : "If you saw this message");

export function GuideCard({ guide, question, collapsed = false, onNavigate }: {
  guide: HelpGuide; question?: string; collapsed?: boolean; onNavigate?: () => void;
}) {
  const [expanded, setExpanded] = useState(!collapsed);
  const [vote, setVote] = useState<null | boolean>(null);
  const [saving, setSaving] = useState(false);
  const [voteError, setVoteError] = useState<string | null>(null);
  // Unique per card: the same guide can be shown twice in one conversation.
  const headingId = `help-guide-${guide.id}-${useId().replace(/:/g, "")}`;
  // The question quotes one of this guide's error messages (all of it, or a piece): lead with what it means
  // and what to do (search.ts guideErrorLead).
  const lead = question ? guideErrorLead(question, guide) : null;
  const otherErrors = (guide.errors ?? []).filter((e) => e !== lead?.error);

  const send = async (helpful: boolean) => {
    setSaving(true); setVoteError(null);
    const { error } = await dbRpc("submit_help_guide_feedback", {
      _guide_id: guide.id, _guide_version: guide.version, _library_version: HELP_LIBRARY_VERSION,
      _helpful: helpful, _surface: "desktop", _query: question ? redactQuestion(question).slice(0, 200) : null,
    });
    setSaving(false);
    if (error) { setVoteError(/auditor_read_only/.test(error.message) ? "Read-only access can't leave feedback." : "Couldn't save your feedback — try again."); return; }
    setVote(helpful);
  };

  return (
    <section aria-labelledby={headingId} className="rounded-lg border border-border bg-card">
      <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
        className="flex w-full items-start justify-between gap-2 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span>
          <span id={headingId} className="block text-sm font-semibold">{guide.title}</span>
          <span className="block text-xs text-muted-foreground">{guide.summary}</span>
        </span>
      </button>
      {expanded && (
        <div className="space-y-3 border-t px-3 py-2">
          {lead && (
            <div role="note" aria-label={leadLabel(lead)} className="space-y-0.5 rounded border border-border bg-muted/50 px-2 py-1.5 text-sm">
              <GuideError error={lead.error} label={leadLabel(lead)} />
            </div>
          )}
          {guide.lead && <p className="rounded bg-muted px-2 py-1.5 text-sm">{guide.lead}</p>}
          {guide.when && guide.when.length > 0 && (
            <div role="group" aria-labelledby={`${headingId}-when`} className="text-sm">
              <p id={`${headingId}-when`} className="font-medium">Before you start</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">{guide.when.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </div>
          )}
          {guide.kind === "explainer" ? (
            // An explainer's paragraphs, shown as written — not steps to follow.
            <div className="space-y-2 text-sm">
              {guide.steps.map((s, i) => (
                <p key={i}>
                  {s.text}
                  {s.route && (
                    <> <Link to={s.route} onClick={onNavigate} className="whitespace-nowrap text-xs font-medium text-primary underline-offset-2 hover:underline">Take me there</Link></>
                  )}
                </p>
              ))}
            </div>
          ) : (
            <ol className="list-decimal space-y-1.5 pl-5 text-sm">
              {guide.steps.map((s, i) => (
                <li key={i}>
                  {s.text}
                  {s.route && (
                    <> <Link to={s.route} onClick={onNavigate} className="whitespace-nowrap text-xs font-medium text-primary underline-offset-2 hover:underline">Take me there</Link></>
                  )}
                </li>
              ))}
            </ol>
          )}
          {guide.notes && guide.notes.length > 0 && (
            <ul className="space-y-1 text-xs text-muted-foreground">{guide.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          )}
          {otherErrors.length > 0 && (
            <div role="group" aria-labelledby={`${headingId}-errors`} className="space-y-1.5">
              <p id={`${headingId}-errors`} className="text-xs font-medium">If something goes wrong</p>
              {/* role="list": Safari drops list semantics from a list without list-style. */}
              <ul role="list" className="space-y-1.5">
                {otherErrors.map((e, i) => (
                  <li key={i} className="space-y-0.5 rounded border border-border bg-muted/50 px-2 py-1.5 text-sm">
                    <GuideError error={e} label="You see" />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button asChild size="sm" variant="outline"><Link to={guide.route} onClick={onNavigate}>Take me there <ArrowRight className="ml-1 h-3.5 w-3.5" /></Link></Button>
            {vote === null ? (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                Was this helpful?
                <Button type="button" size="icon" variant="ghost" className="h-7 w-7" disabled={saving} onClick={() => void send(true)} aria-label={`Helpful: ${guide.title}`}><ThumbsUp className="h-3.5 w-3.5" /></Button>
                <Button type="button" size="icon" variant="ghost" className="h-7 w-7" disabled={saving} onClick={() => void send(false)} aria-label={`Not helpful: ${guide.title}`}><ThumbsDown className="h-3.5 w-3.5" /></Button>
              </span>
            ) : (
              <span className="text-xs text-muted-foreground" role="status">Thanks — {vote ? "glad it helped." : "we'll use that to improve this guide."}</span>
            )}
          </div>
          {voteError && <p role="alert" className="text-xs text-destructive">{voteError}</p>}
        </div>
      )}
    </section>
  );
}
