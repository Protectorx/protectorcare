import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowRight, BookOpen, CircleHelp, Loader2, Send, Sparkles, ThumbsDown, ThumbsUp } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { MODULE_REGISTRY } from "@/lib/modules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { HELP_LIBRARY_VERSION, type HelpGuide } from "@/lib/help/guides";
import { guidesFor, redactQuestion, searchGuides } from "@/lib/help/search";
import { helpAssistantVisibleOn } from "@/lib/help/surface";
import { cn } from "@/lib/utils";

type TurnBody =
  | { kind: "question"; text: string }
  | { kind: "answer"; question: string; guides: HelpGuide[]; via: "search" | "ai" }
  | { kind: "none"; question: string; note?: string }
  | { kind: "guide"; guide: HelpGuide; question?: string };
type Turn = TurnBody & { id: number };

const STARTERS = ["add-prices", "create-client", "turn-on-mfa", "update-my-details", "invite-team-member", "change-password"];

/** Floating help assistant for signed-in desktop pages. Mounted once, app-wide (App.tsx). */
export function HelpAssistant() {
  const { user, roles, tenant } = useAuth();
  const location = useLocation();
  const staff = roles.some((r) => r === "platform_admin" || r === "company_admin" || r === "manager" || r === "employee" || r === "viewer");
  // No organisation yet (mid-onboarding) or a tenant-less partner / provider account: the guides'
  // pages would redirect them away, so the assistant would only offer dead ends.
  if (!user || !tenant || !staff || !helpAssistantVisibleOn(location.pathname)) return null;
  return <HelpAssistantPanel />;
}

function HelpAssistantPanel() {
  const { roles, isReadOnly } = useAuth();
  const { isModuleEnabled, isLoading: modulesLoading, error: modulesError } = useTenantModules();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [asking, setAsking] = useState(false);
  const nextId = useRef(1);
  const endRef = useRef<HTMLDivElement>(null);

  // Cheap (a few dozen modules / guides), so recomputed per render rather than memoised.
  const enabledModules = modulesLoading || modulesError ? null : MODULE_REGISTRY.map((m) => m.id).filter((id) => isModuleEnabled(id));
  const visible = guidesFor({ roles, enabledModules, surface: "desktop" });
  // AI answers only when the organisation has the AI Assistant module on, and never for read-only auditors.
  const aiAvailable = !isReadOnly && !modulesLoading && isModuleEnabled("ai");
  const starters = STARTERS.map((id) => visible.find((g) => g.id === id)).filter(Boolean) as HelpGuide[];

  useEffect(() => { endRef.current?.scrollIntoView?.({ block: "end" }); }, [turns, asking]);

  const push = (t: TurnBody) => setTurns((prev) => [...prev, { ...t, id: nextId.current++ }]);

  const ask = async (raw: string) => {
    const question = raw.trim();
    if (!question || asking) return;
    setQ("");
    push({ kind: "question", text: question });
    const hits = searchGuides(question, visible, 3);
    if (hits.length > 0) { push({ kind: "answer", question, guides: hits.map((h) => h.guide), via: "search" }); return; }
    if (!aiAvailable) { push({ kind: "none", question }); return; }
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
      if (picked.length) push({ kind: "answer", question, guides: picked, via: "ai" });
      else push({ kind: "none", question });
    } catch {
      push({ kind: "none", question, note: "The AI search couldn't be reached just now, and no guide matched your words. Try different words, or browse the guides below." });
    } finally {
      setAsking(false);
    }
  };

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
            <SheetDescription className="text-xs">
              Step-by-step guides for this app. {aiAvailable ? "If no guide matches your words, AI looks for the closest guide — it never makes up steps." : ""}
            </SheetDescription>
          </SheetHeader>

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
              if (t.kind === "none") {
                return (
                  <Bubble key={t.id} side="left">
                    <p>I don't have a guide for that.</p>
                    <p className="mt-1 text-xs text-muted-foreground">{t.note ?? "Try other words, or browse all guides below. For anything else, ask your manager or administrator."}</p>
                  </Bubble>
                );
              }
              if (t.kind === "guide") return <GuideCard key={t.id} guide={t.guide} question={t.question} onNavigate={() => setOpen(false)} />;
              return (
                <div key={t.id} className="space-y-2">
                  <Bubble side="left">
                    {t.via === "ai"
                      ? <span className="inline-flex items-center gap-1"><Sparkles className="h-3.5 w-3.5" /> AI picked {t.guides.length === 1 ? "this guide" : "these guides"} for your question:</span>
                      : t.guides.length === 1 ? "Here's the guide:" : "These guides match — the best match is first:"}
                  </Bubble>
                  {t.guides.map((g, i) => <GuideCard key={g.id} guide={g} question={t.question} collapsed={i > 0} onNavigate={() => setOpen(false)} />)}
                </div>
              );
            })}
            {asking && <Bubble side="left"><span className="inline-flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Looking for a guide…</span></Bubble>}

            {modulesError && (
              <p role="alert" className="text-xs text-destructive">Couldn't check which modules your organisation has on, so guides for module pages are hidden. Reload to try again.</p>
            )}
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
            <div ref={endRef} />
          </div>

          <form className="flex gap-2 border-t p-3" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
            <label htmlFor="help-assistant-q" className="sr-only">Your question</label>
            <Input id="help-assistant-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="How do I…?" autoComplete="off" maxLength={300} />
            <Button type="submit" size="icon" disabled={!q.trim() || asking} aria-label="Ask"><Send className="h-4 w-4" /></Button>
          </form>
          <p className="px-3 pb-2 text-[11px] text-muted-foreground">Don't type client names or personal details — guides are about how to use the app.</p>
        </SheetContent>
      </Sheet>
    </>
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
