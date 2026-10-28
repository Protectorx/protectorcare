import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowRight, BookOpen, CircleHelp, Loader2, MessageSquarePlus, Send, Sparkles, ThumbsDown, ThumbsUp } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { MODULE_REGISTRY } from "@/lib/modules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HELP_LIBRARY_VERSION, type HelpGuide } from "@/lib/help/guides";
import { guidesFor, redactQuestion, searchGuides, searchScreens } from "@/lib/help/search";
import { helpAssistantVisibleOn } from "@/lib/help/surface";
import { helpPersonasFor } from "@/lib/help/personas";
import { findLabel, screensFor, type HelpPersona, type HelpScreen } from "@/lib/help/screens";
import {
  addTurn, getConversation, myConversations, setVerdict, startConversation,
  type ConversationSummary, type HelpTurnKind, type StoredConversation,
} from "@/lib/help/history";
import { buildCorrectionHint, getAiStats, recordAiFeedback } from "@/lib/ai-learning";
import {
  HELP_ANSWER_MAX_HISTORY, HELP_ANSWER_MAX_SCREENS, validateHelpAnswer,
  type HelpHistoryTurn, type RawHelpAnswer, type ValidatedHelpAnswer,
} from "../../../supabase/functions/_shared/help-answer-ai";
import { AnnotatedScreenshot } from "./AnnotatedScreenshot";
import { cn } from "@/lib/utils";

type WrittenAnswer = Extract<ValidatedHelpAnswer, { kind: "answer" }>;
type TurnBody =
  | { kind: "question"; text: string }
  | { kind: "answer"; question: string; guides: HelpGuide[]; via: "search" | "ai"; verdict?: boolean | null }
  | { kind: "written"; question: string; answer: WrittenAnswer; screens: HelpScreen[]; verdict?: boolean | null }
  | { kind: "none"; question: string; note?: string; closest?: HelpScreen }
  | { kind: "off_topic"; question: string }
  | { kind: "guide"; guide: HelpGuide; question?: string };
type Turn = TurnBody & { id: number };
type AnsweredTurn = Extract<Turn, { kind: "answer" | "written" }>;

const STARTERS = ["add-prices", "create-client", "turn-on-mfa", "update-my-details", "invite-team-member", "change-password"];

/**
 * Floating help assistant, mounted once app-wide (App.tsx). It appears for every persona on their own
 * pages — organisation staff, plan managers and support coordinators (/entity), providers and
 * subcontractors (/provider-portal) and workers (/worker-portal) — and answers only from that persona's
 * screens. The /m phone app keeps its own Help page.
 */
export function HelpAssistant() {
  const { user, roles, tenant } = useAuth();
  const location = useLocation();
  const onEntity = location.pathname === "/entity" || location.pathname.startsWith("/entity/");
  const [entityTypes, setEntityTypes] = useState<string[]>([]);

  // Which firms (plan management / support coordination) the person belongs to decides their /entity screens.
  useEffect(() => {
    if (!user || !onEntity) return;
    let live = true;
    void Promise.resolve(dbRpc<Array<{ entity_type: string }>>("get_my_entities")).then((res) => {
      if (!live || !res) return;
      if (res.error) { console.warn("help assistant: couldn't read your organisations", res.error.message); return; }
      setEntityTypes((res.data ?? []).map((e) => e.entity_type));
    });
    return () => { live = false; };
  }, [user, onEntity]);

  if (!user || !helpAssistantVisibleOn(location.pathname)) return null;
  const personas = helpPersonasFor({ pathname: location.pathname, roles, hasTenant: !!tenant, entityTypes });
  // No persona yet (mid-onboarding, or a page this account has no screens for): offering nothing beats dead ends.
  if (personas.length === 0) return null;
  return <HelpAssistantPanel personas={personas} />;
}

/** One line on what an earlier answer said — the context a follow-up question is asked in. */
function summarise(t: AnsweredTurn): string {
  if (t.kind === "written") return (t.answer.intro ?? t.answer.steps.map((s) => s.text).join(" ")).replace(/\*\*/g, "").slice(0, 400);
  return `Guides shown: ${t.guides.map((g) => g.title).join("; ")}`.slice(0, 400);
}

/** A saved conversation back into turns, re-validated against today's screens and guides. */
function turnsFromStored(conv: StoredConversation, visible: HelpGuide[], screens: HelpScreen[]): Array<{ body: TurnBody; serverId: string }> {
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
      const used = st.screen_ids.map((id) => screens.find((s) => s.id === id)).filter(Boolean) as HelpScreen[];
      const a = st.answer as { intro?: string | null; steps?: Array<{ text: string; screenId: string; label: string | null }>; note?: string | null } | null;
      const v = validateHelpAnswer(
        a ? { off_topic: false, intro: a.intro ?? null, note: a.note ?? null, steps: (a.steps ?? []).map((s) => ({ text: s.text, screen_id: s.screenId, label: s.label })) } : null,
        used.map((s) => ({ id: s.id, title: s.title, labels: s.labels.map((l) => l.text) })),
      );
      body = v.kind === "answer"
        ? { kind: "written", question, answer: v, screens: used, verdict: st.verdict }
        : { kind: "none", question, note: "This answer used screens that have changed since. Ask again for an up-to-date answer." };
    } else if (st.kind === "off_topic") {
      body = { kind: "off_topic", question };
    } else {
      body = { kind: "none", question, note: st.text ?? undefined };
    }
    out.push({ body, serverId: st.id });
  }
  return out;
}

function HelpAssistantPanel({ personas }: { personas: HelpPersona[] }) {
  const { roles, isReadOnly } = useAuth();
  const { isModuleEnabled, isLoading: modulesLoading, error: modulesError } = useTenantModules();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"ask" | "history">("ask");
  const [q, setQ] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [asking, setAsking] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const nextId = useRef(1);
  const endRef = useRef<HTMLDivElement>(null);
  const conversation = useRef<string | null>(null);
  const serverTurn = useRef(new Map<number, string>());
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const hint = useRef<string | null>(null);

  const staff = personas.includes("staff_admin") || personas.includes("staff_employee");
  // Cheap (a few dozen modules / guides / screens), so recomputed per render rather than memoised.
  const enabledModules = modulesLoading || modulesError ? null : MODULE_REGISTRY.map((m) => m.id).filter((id) => isModuleEnabled(id));
  const visible = staff ? guidesFor({ roles, enabledModules, surface: "desktop" }) : [];
  const screens = personas.flatMap((p) => screensFor({ persona: p, roles, enabledModules }));
  // Written answers: every organisation (owner decision), from the captured screens; never for read-only auditors.
  const writtenAi = !isReadOnly && screens.length > 0;
  // The older guide picker: staff whose organisation has the AI Assistant module on.
  const guideAi = staff && !isReadOnly && !modulesLoading && isModuleEnabled("ai");
  const starters = STARTERS.map((id) => visible.find((g) => g.id === id)).filter(Boolean) as HelpGuide[];

  useEffect(() => { endRef.current?.scrollIntoView?.({ block: "end" }); }, [turns, asking]);

  const push = (t: TurnBody): number => {
    const id = nextId.current++;
    setTurns((prev) => [...prev, { ...t, id }]);
    return id;
  };

  // History is saved in order (a question before its answer) and never holds the conversation up; if
  // saving fails the person is told once, rather than finding an empty "Your questions" later.
  const save = (step: () => Promise<unknown>) => {
    if (isReadOnly) return;
    saving.current = saving.current.then(step).catch((e: unknown) => {
      console.warn("help assistant: history not saved", e);
      setHistoryError("Your questions aren't being saved right now, so this conversation won't appear under Your questions.");
    });
  };
  const saveQuestion = (question: string) => save(async () => {
    if (!conversation.current) conversation.current = await startConversation(personas[0], redactQuestion(question));
    await addTurn(conversation.current, { kind: "question", text: redactQuestion(question) });
  });
  /** Push an answer-side turn and save it. */
  const reply = (t: TurnBody) => {
    const id = push(t);
    const stored: { kind: HelpTurnKind; text?: string | null; guideIds?: string[]; screenIds?: string[]; answer?: unknown } | null =
      t.kind === "written" ? { kind: "written", screenIds: t.answer.steps.map((s) => s.screenId), answer: { intro: t.answer.intro, steps: t.answer.steps, note: t.answer.note } }
      : t.kind === "answer" ? { kind: "guides", guideIds: t.guides.map((g) => g.id) }
      : t.kind === "off_topic" ? { kind: "off_topic" }
      : t.kind === "none" ? { kind: "none", text: t.note ?? null, screenIds: t.closest ? [t.closest.id] : [] }
      : null;
    if (stored) {
      save(async () => {
        if (!conversation.current) return;
        const saved = await addTurn(conversation.current, stored);
        serverTurn.current.set(id, saved.id);
      });
    }
  };

  // Questions nobody could answer go to the PRTCAS-only summary, so the next guides follow real demand.
  const logMiss = (reason: "no_answer" | "not_answered", question: string, ids: string[]) => {
    if (isReadOnly) return;
    void Promise.resolve(dbRpc("submit_help_guide_miss", {
      _reason: reason, _query: redactQuestion(question).slice(0, 200), _guide_ids: ids.slice(0, 5),
      _library_version: HELP_LIBRARY_VERSION, _surface: "desktop",
    })).then((res) => { if (res?.error) console.warn("help assistant: couldn't record an unanswered question", res.error.message); });
  };

  const onVerdict = (t: AnsweredTurn, yes: boolean) => {
    save(async () => { const sid = serverTurn.current.get(t.id); if (sid) await setVerdict(sid, yes); });
    const ids = t.kind === "written" ? Array.from(new Set(t.answer.steps.map((s) => s.screenId))) : t.guides.map((g) => g.id);
    if (!yes) logMiss("not_answered", t.question, ids);
    // The learning loop: verdicts on written answers feed the "didn't help" hint sent with the next questions.
    if (t.kind === "written") {
      void recordAiFeedback("help_answer", yes ? "approved" : "rejected", { notes: `${redactQuestion(t.question).slice(0, 200)} → ${ids.join(", ")}` });
    }
  };

  const pickGuides = async (question: string) => {
    setAsking(true);
    try {
      const { data, error } = await supabase.functions.invoke("ai-assistant", {
        body: {
          mode: "help_guide",
          question: redactQuestion(question),
          catalogue: visible.map((g) => ({ id: g.id, title: g.title, summary: g.summary, keywords: g.keywords })),
        },
      });
      if (error) throw error;
      const ids: string[] = Array.isArray(data?.guide_ids) ? data.guide_ids : [];
      const picked = ids.map((id) => visible.find((g) => g.id === id)).filter(Boolean) as HelpGuide[];
      if (picked.length) reply({ kind: "answer", question, guides: picked, via: "ai" });
      else { reply({ kind: "none", question }); logMiss("no_answer", question, []); }
    } catch {
      reply({ kind: "none", question, note: "The AI search couldn't be reached just now, and no guide matched your words. Try different words, or browse the guides below." });
    } finally {
      setAsking(false);
    }
  };

  const writeAnswer = async (question: string, offered: HelpScreen[], history: HelpHistoryTurn[]) => {
    const context = offered.map((s) => ({ id: s.id, title: s.title, route: s.route, labels: s.labels.map((l) => l.text) }));
    setAsking(true);
    try {
      if (hint.current === null) hint.current = buildCorrectionHint(await getAiStats("help_answer"), "past help answers people said didn't help");
      const { data, error } = await supabase.functions.invoke("ai-assistant", {
        body: { mode: "help_answer", question: redactQuestion(question), screens: context, history, ...(hint.current ? { hint: hint.current } : {}) },
      });
      if (error) throw error;
      // The server validated already; the browser checks again against its own library — this is the gate.
      const verdict = validateHelpAnswer((data?.answer ?? null) as RawHelpAnswer | null, context);
      if (verdict.kind === "answer") reply({ kind: "written", question, answer: verdict, screens: offered });
      else if (verdict.kind === "off_topic") { reply({ kind: "off_topic", question }); logMiss("no_answer", question, []); }
      else {
        reply({ kind: "none", question, closest: offered[0], note: "I couldn't put together a reliable answer from this app's screens. This is the closest screen — or try asking another way." });
        logMiss("no_answer", question, offered.map((s) => s.id));
      }
    } catch {
      reply({ kind: "none", question, closest: offered[0], note: "The AI couldn't be reached just now. This is the closest screen — or try again in a minute." });
    } finally {
      setAsking(false);
    }
  };

  const ask = async (raw: string) => {
    const question = raw.trim();
    if (!question || asking) return;
    setQ("");
    const before = turns; // the conversation so far — the context a follow-up is asked in
    push({ kind: "question", text: question });
    saveQuestion(question);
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
    // 3. Staff without a screen match: the AI guide picker, when their organisation has AI on.
    if (guideAi) { await pickGuides(question); return; }
    reply({ kind: "none", question });
    logMiss("no_answer", question, []);
  };

  const newConversation = () => {
    setTurns([]);
    conversation.current = null;
    serverTurn.current.clear();
    setHistoryError(null);
    setTab("ask");
  };

  const openConversation = async (id: string) => {
    const conv = await getConversation(id);
    const restored = turnsFromStored(conv, visible, screens);
    conversation.current = conv.id;
    serverTurn.current.clear();
    const next: Turn[] = restored.map(({ body, serverId }) => {
      const localId = nextId.current++;
      serverTurn.current.set(localId, serverId);
      return { ...body, id: localId };
    });
    setTurns(next);
    setHistoryError(null);
    setTab("ask");
  };

  const description = writtenAi
    ? "Ask how to do something. Answers come from screenshots of this app and point at the exact button — they never describe one that isn't there."
    : `Step-by-step guides for this app. ${guideAi ? "If no guide matches your words, AI looks for the closest guide — it never makes up steps." : ""}`;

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
              <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3" aria-live="polite">
                <Bubble side="left">
                  <p>Ask how to do something — for example “how do I add prices?” or “turn on MFA”.</p>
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
                    return <Bubble key={t.id} side="left"><p>I can only help with using this app. Try asking how to do something in it.</p></Bubble>;
                  }
                  if (t.kind === "none") {
                    return (
                      <div key={t.id} className="space-y-2">
                        <Bubble side="left">
                          <p>{t.closest ? "I couldn't find a sure answer." : "I don't have a guide for that."}</p>
                          <p className="mt-1 text-xs text-muted-foreground">{t.note ?? (staff
                            ? "Try other words, or browse all guides below. For anything else, ask your manager or administrator."
                            : "Try asking another way.")}</p>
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
                        <WrittenAnswerCard answer={t.answer} screens={t.screens} onNavigate={() => setOpen(false)} />
                        <DidItAnswer initial={t.verdict ?? null} onAnswer={(yes) => onVerdict(t, yes)} />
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
                      <DidItAnswer initial={t.verdict ?? null} onAnswer={(yes) => onVerdict(t, yes)} />
                    </div>
                  );
                })}
                {asking && <Bubble side="left"><span className="inline-flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Looking for an answer…</span></Bubble>}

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
            <span className="block text-xs text-muted-foreground">
              {STATUS_LABEL[c.status]} · {new Date(c.updated_at).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}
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

/** **UI words** in a validated answer render bold; everything else is plain text (never HTML). */
function withBold(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : <span key={i}>{part}</span>);
}

function WrittenAnswerCard({ answer, screens, onNavigate }: { answer: WrittenAnswer; screens: HelpScreen[]; onNavigate: () => void }) {
  const byId = new Map(screens.map((s) => [s.id, s]));
  const used = Array.from(new Set(answer.steps.map((s) => s.screenId))).map((id) => byId.get(id)).filter(Boolean) as HelpScreen[];
  let previous: string | null = null;
  return (
    <section aria-label="Answer" className="space-y-2 rounded-lg border border-border bg-card px-3 py-2">
      <p className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Sparkles className="h-3.5 w-3.5" /> Written by AI from this app's screens</p>
      {answer.intro && <p className="text-sm">{withBold(answer.intro)}</p>}
      <ol className="list-decimal space-y-3 pl-5 text-sm">
        {answer.steps.map((step, i) => {
          const screen = byId.get(step.screenId)!;
          const label = step.label ? findLabel(screen, step.label) : undefined;
          // A screenshot when the step points at a control, or when the answer moves to another screen.
          const showShot = !!label || screen.id !== previous;
          previous = screen.id;
          return (
            <li key={i} className="space-y-1.5">
              <span>{withBold(step.text)}</span>
              {showShot && <AnnotatedScreenshot screen={screen} label={label} />}
            </li>
          );
        })}
      </ol>
      {answer.note && <p className="text-xs text-muted-foreground">{withBold(answer.note)}</p>}
      <p className="text-xs text-muted-foreground">
        Based on:{" "}
        {used.map((s, i) => (
          <span key={s.id}>{i > 0 ? ", " : ""}<Link to={s.route} onClick={onNavigate} className="font-medium text-primary underline-offset-2 hover:underline">{s.title}</Link></span>
        ))}
      </p>
    </section>
  );
}

function DidItAnswer({ initial = null, onAnswer }: { initial?: boolean | null; onAnswer: (yes: boolean) => void }) {
  const [answered, setAnswered] = useState<null | boolean>(initial);
  if (answered !== null) {
    return <p role="status" className="text-xs text-muted-foreground">{answered ? "Glad that helped." : "Sorry about that — try asking another way, with the words you see on screen."}</p>;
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

export function GuideCard({ guide, question, collapsed = false, onNavigate }: {
  guide: HelpGuide; question?: string; collapsed?: boolean; onNavigate?: () => void;
}) {
  const [expanded, setExpanded] = useState(!collapsed);
  const [vote, setVote] = useState<null | boolean>(null);
  const [saving, setSaving] = useState(false);
  const [voteError, setVoteError] = useState<string | null>(null);
  const headingId = `help-guide-${guide.id}`;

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
          {guide.lead && <p className="rounded bg-muted px-2 py-1.5 text-sm">{guide.lead}</p>}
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
          {guide.notes && guide.notes.length > 0 && (
            <ul className="space-y-1 text-xs text-muted-foreground">{guide.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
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
