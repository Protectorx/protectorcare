// Downloadable SIL / restrictive-practice forms. Generates a printable HTML document and opens the
// browser print dialog (save as PDF or print) — no external deps, works under the strict CSP.
// Two forms: a Restrictive Practice Authorisation (for the BSP → clinical → guardian sign-off) and
// a blank Restrictive Practice Use Record (the daily log workers complete on a SIL shift).

const esc = (v: unknown) => String(v ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));

const PRACTICE_LABELS: Record<string, string> = {
  seclusion: "Seclusion",
  chemical: "Chemical restraint",
  mechanical: "Mechanical restraint",
  physical: "Physical restraint",
  environmental: "Environmental restraint",
  psychosocial: "Psychosocial restraint",
};
export const practiceLabel = (t: string) => PRACTICE_LABELS[t] ?? t;

const BASE_STYLE = `
  <style>
    body{font-family:system-ui,Arial,sans-serif;margin:22mm 16mm;color:#111;font-size:12px;line-height:1.45}
    h1{font-size:17px;margin:0 0 2px} h2{font-size:13px;margin:16px 0 6px;border-bottom:1px solid #ccc;padding-bottom:3px}
    .meta{color:#555;font-size:11px;margin-bottom:12px}
    table{border-collapse:collapse;width:100%;margin:6px 0}
    th,td{border:1px solid #bbb;padding:6px 8px;text-align:left;vertical-align:top}
    th{background:#f3f4f6;font-weight:600;width:34%}
    .fill{min-height:16px}
    .sig{margin-top:8px} .sig td{height:44px}
    .note{font-size:10px;color:#666;margin-top:6px}
    @media print{@page{margin:16mm} body{margin:0}}
  </style>`;

function openPrint(title: string, bodyHtml: string) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>${BASE_STYLE}</head>
    <body>${bodyHtml}<script>window.onload=function(){window.print();}</script></body></html>`;
  const w = window.open("", "_blank", "noopener,noreferrer");
  if (!w) return;
  w.document.write(html);
  w.document.close();
}

const org = (tenantName?: string) => tenantName || "ProtectorCare";
const line = (label: string, value?: string) => `<tr><th>${esc(label)}</th><td class="fill">${esc(value ?? "")}</td></tr>`;

export interface RpAuthorisationData {
  clientName?: string;
  ndisNumber?: string;
  practiceType: string;
  description: string;
  bspReference?: string;
  riskLevel?: string;
  frequency?: string;
  authoriser?: string;
  reviewDate?: string;
  tenantName?: string;
}

/** Restrictive Practice Authorisation form — the BSP → clinical → guardian → filed sign-off sheet. */
export function printRpAuthorisationForm(d: RpAuthorisationData) {
  const body = `
    <h1>Restrictive Practice Authorisation</h1>
    <div class="meta">${esc(org(d.tenantName))} · NDIS Supported Independent Living · generated ${new Date().toLocaleDateString("en-AU")}</div>

    <h2>Participant</h2>
    <table>${line("Participant name", d.clientName)}${line("NDIS number", d.ndisNumber)}</table>

    <h2>Restrictive practice</h2>
    <table>
      ${line("Practice type", practiceLabel(d.practiceType))}
      ${line("Behaviour Support Plan reference", d.bspReference)}
      ${line("Risk level", d.riskLevel)}
      ${line("Expected frequency", d.frequency)}
      <tr><th>Description of the practice, when it is used, and the least-restrictive alternatives considered</th><td class="fill" style="min-height:70px">${esc(d.description)}</td></tr>
    </table>

    <h2>Authorisation &amp; sign-off (BSP → clinical → guardian → filed)</h2>
    <table class="sig">
      <tr><th>Behaviour support practitioner</th><td>Name / signature / date</td></tr>
      <tr><th>Clinical / registered nurse review</th><td>Name / signature / date</td></tr>
      <tr><th>Guardian / authorising person${d.authoriser ? ` — ${esc(d.authoriser)}` : ""}</th><td>Name / signature / date</td></tr>
      <tr><th>Filed by (coordinator)</th><td>Name / signature / date</td></tr>
    </table>
    ${line("Next review date", d.reviewDate)}
    <p class="note">Restrictive practices must be authorised per the NDIS (Restrictive Practices and Behaviour Support) Rules and reported to the NDIS Commission. This form is a record-keeping aid — confirm your obligations with the current NDIS Practice Standards.</p>`;
  openPrint(`RP Authorisation — ${d.clientName || "participant"}`, body);
}

/** Blank Restrictive Practice Use Record — the daily log a worker completes on a SIL shift. */
export function printRpUseRecord(clientName?: string, tenantName?: string) {
  const rows = Array.from({ length: 12 }, () =>
    `<tr><td class="fill"></td><td class="fill"></td><td class="fill"></td><td class="fill"></td><td class="fill"></td><td class="fill"></td></tr>`).join("");
  const body = `
    <h1>Restrictive Practice Use Record</h1>
    <div class="meta">${esc(org(tenantName))} · SIL daily log${clientName ? ` · Participant: ${esc(clientName)}` : ""} · complete each time an authorised restrictive practice is used</div>
    <table>
      <thead><tr>
        <th style="width:14%">Date / time</th><th style="width:16%">Practice used</th><th style="width:18%">Antecedent / trigger</th>
        <th style="width:14%">Duration</th><th style="width:20%">Outcome / debrief</th><th style="width:18%">Staff (name)</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="note">Record every use of an authorised restrictive practice and report reportable incidents to the NDIS Commission within the required timeframe. Unauthorised use is a reportable incident.</p>`;
  openPrint(`RP Use Record${clientName ? ` — ${clientName}` : ""}`, body);
}
