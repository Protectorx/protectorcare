import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { LifeBuoy, Search, MessageSquareText, Lightbulb } from "lucide-react";
import { HELP_ARTICLES, HELP_CATEGORIES, HELP_FAQS, type HelpArticle, type HelpBlock } from "./help-content";

function BlockView({ block }: { block: HelpBlock }) {
  if (block.type === "p") return <p className="text-sm text-muted-foreground">{block.text}</p>;
  if (block.type === "steps") return (
    <ol className="list-decimal pl-5 space-y-1 text-sm text-muted-foreground">
      {block.items.map((s, i) => <li key={i}>{s}</li>)}
    </ol>
  );
  return (
    <div className="flex items-start gap-2 rounded-md bg-primary/5 border border-primary/20 p-2.5">
      <Lightbulb className="h-4 w-4 text-primary shrink-0 mt-0.5" />
      <p className="text-xs text-foreground/80">{block.text}</p>
    </div>
  );
}

function ArticleView({ a }: { a: HelpArticle }) {
  return (
    <div className="space-y-3 pt-1">
      {a.blocks.map((b, i) => <BlockView key={i} block={b} />)}
    </div>
  );
}

/** Worker self-help centre: searchable categorised guides + FAQ, with a hand-off to raise a support
 *  ticket. Static curated content (see help-content.ts) — product how-to, no per-tenant data. */
export default function WorkerHelpTab({ onContactSupport }: { onContactSupport?: () => void }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const matches = useMemo<HelpArticle[]>(() => {
    if (!q) return [];
    return HELP_ARTICLES.filter((a) =>
      a.title.toLowerCase().includes(q) || a.summary.toLowerCase().includes(q) ||
      a.category.toLowerCase().includes(q) || a.keywords.some((k) => k.includes(q)) ||
      a.blocks.some((b) => (b.type === "steps" ? b.items.join(" ") : b.text).toLowerCase().includes(q))
    );
  }, [q]);

  const byCategory = (cat: string) => HELP_ARTICLES.filter((a) => a.category === cat);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2"><LifeBuoy className="h-4 w-4" /> Help centre</CardTitle>
          <CardDescription>Guides for using your portal. Can't find an answer? Raise a support ticket.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search help — e.g. clock on, leave, bank details" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        </CardContent>
      </Card>

      {q ? (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">{matches.length} result{matches.length === 1 ? "" : "s"} for “{query}”</CardTitle></CardHeader>
          <CardContent>
            {matches.length === 0 ? (
              <div className="py-6 text-center space-y-3">
                <p className="text-sm text-muted-foreground">No guides matched. A support ticket is the fastest way to get help.</p>
                {onContactSupport && <Button size="sm" onClick={onContactSupport}><MessageSquareText className="h-4 w-4 mr-1" /> Contact support</Button>}
              </div>
            ) : (
              <Accordion type="single" collapsible className="w-full">
                {matches.map((a) => (
                  <AccordionItem key={a.id} value={a.id}>
                    <AccordionTrigger className="text-sm text-left">
                      <span className="flex items-center gap-2"><Badge variant="outline" className="text-[10px] font-normal">{a.category}</Badge>{a.title}</span>
                    </AccordionTrigger>
                    <AccordionContent><ArticleView a={a} /></AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          {HELP_CATEGORIES.map((cat) => {
            const arts = byCategory(cat);
            if (!arts.length) return null;
            return (
              <Card key={cat}>
                <CardHeader className="pb-1"><CardTitle className="text-sm">{cat}</CardTitle></CardHeader>
                <CardContent className="pt-0">
                  <Accordion type="single" collapsible className="w-full">
                    {arts.map((a) => (
                      <AccordionItem key={a.id} value={a.id}>
                        <AccordionTrigger className="text-sm text-left">{a.title}</AccordionTrigger>
                        <AccordionContent><ArticleView a={a} /></AccordionContent>
                      </AccordionItem>
                    ))}
                  </Accordion>
                </CardContent>
              </Card>
            );
          })}

          <Card>
            <CardHeader className="pb-1"><CardTitle className="text-sm">Frequently asked</CardTitle></CardHeader>
            <CardContent className="pt-0">
              <Accordion type="single" collapsible className="w-full">
                {HELP_FAQS.map((f, i) => (
                  <AccordionItem key={i} value={`faq-${i}`}>
                    <AccordionTrigger className="text-sm text-left">{f.q}</AccordionTrigger>
                    <AccordionContent><p className="text-sm text-muted-foreground">{f.a}</p></AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
            </CardContent>
          </Card>
        </>
      )}

      <Card className="border-primary/30 bg-primary/5">
        <CardContent className="py-4 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-2">
            <MessageSquareText className="h-5 w-5 text-primary shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium">Still need a hand?</p>
              <p className="text-xs text-muted-foreground">Raise a support ticket and your coordinator will help.</p>
            </div>
          </div>
          {onContactSupport && <Button size="sm" onClick={onContactSupport}>Contact support</Button>}
        </CardContent>
      </Card>
    </div>
  );
}
