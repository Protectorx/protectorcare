// Print a self-contained HTML page (a statement, say) through the browser's print sheet — where
// "Save as PDF" lives on phones and desktops — without opening a pop-up window, which phones and
// pop-up blockers often refuse. The page is loaded into a hidden frame and printed from there.
export function printHtml(html: string, doc: Document = document): Promise<void> {
  return new Promise((resolve, reject) => {
    const frame = doc.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.setAttribute("title", "Print preview");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    let settled = false;
    const cleanup = () => { setTimeout(() => frame.remove(), 60_000); };
    frame.onload = () => {
      if (settled) return;
      settled = true;
      const w = frame.contentWindow;
      if (!w) { frame.remove(); reject(new Error("print_unavailable")); return; }
      try { w.focus(); w.print(); resolve(); } catch { frame.remove(); reject(new Error("print_unavailable")); return; }
      cleanup();
    };
    frame.srcdoc = html;
    doc.body.appendChild(frame);
  });
}
