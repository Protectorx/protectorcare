// The aged care Statement of Rights as staff see it (and print it to hand over). The text is the plain-language
// paraphrase in src/lib/aged-care-rights.ts; the legislation is linked for the full wording.
import { Button } from "@/components/ui/button";
import { Printer, ExternalLink } from "lucide-react";
import { PROVIDER_DUTY_NOTE, RIGHTS, STATEMENT_SOURCE } from "@/lib/aged-care-rights";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** A printable page: the rights, the provider's duty and the source. Returns false if the browser blocked the window. */
export function printStatementOfRights(provider: string | null | undefined): boolean {
  const w = window.open("", "_blank", "noopener=no");
  if (!w) return false;
  const groups = RIGHTS.map((g) => `<h2>${esc(g.heading)}</h2><ul>${g.rights.map((r) => `<li>${esc(r.text)}</li>`).join("")}</ul>`).join("");
  w.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Your rights in aged care</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:32px auto;padding:0 16px;line-height:1.55;color:#111}
h1{font-size:22px}h2{font-size:16px;margin-top:20px}li{margin:6px 0}.note{font-size:13px;color:#333;margin-top:20px}
.src{font-size:12px;color:#555;margin-top:16px}</style></head><body>
<h1>Your rights in aged care</h1>
<p>${esc(provider ? `${provider} gives you this Statement of Rights` : "Your provider gives you this Statement of Rights")} under the Aged Care Act 2024. It is a plain-language summary of the rights in section 23 of the Act.</p>
${groups}
<p class="note">${esc(PROVIDER_DUTY_NOTE)}</p>
<p class="src">Full text: ${esc(STATEMENT_SOURCE.title)}, ${esc(STATEMENT_SOURCE.url)} (${esc(STATEMENT_SOURCE.compilation)}).</p>
</body></html>`);
  w.document.close();
  w.focus();
  w.print();
  return true;
}

export function StatementOfRightsText({ provider, onPrint }: { provider?: string | null; onPrint?: () => void }) {
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">
        A plain-language summary of the rights in section 23 of the Aged Care Act 2024. Give the person a copy and help
        them understand it before, or when, their services start (Aged Care Rules 2025, s 155-15).
      </p>
      {RIGHTS.map((g) => (
        <section key={g.heading} aria-label={g.heading}>
          <h3 className="font-semibold">{g.heading}</h3>
          <ul className="list-disc pl-5 space-y-1 mt-1">
            {g.rights.map((r) => <li key={r.ref}>{r.text} <span className="text-xs text-muted-foreground">(s {r.ref})</span></li>)}
          </ul>
        </section>
      ))}
      <p className="text-xs text-muted-foreground">{PROVIDER_DUTY_NOTE}</p>
      <div className="flex flex-wrap gap-2 items-center">
        {onPrint && (
          <Button type="button" variant="outline" size="sm" onClick={onPrint}>
            <Printer className="h-4 w-4 mr-1" /> Print a copy{provider ? ` from ${provider}` : ""}
          </Button>
        )}
        <a href={STATEMENT_SOURCE.url} target="_blank" rel="noreferrer" className="text-xs underline inline-flex items-center gap-1">
          Full text on the Federal Register of Legislation <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </div>
  );
}
