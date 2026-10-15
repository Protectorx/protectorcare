import { useState, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { edgeFunctionMessage } from "@/lib/edge-function-error";
import { whenImagesReady } from "@/lib/print-images";

export type PrintableDocumentType =
  // Server-rendered HTML branches (DB rows → A4 HTML)
  | "invoice"
  | "care_plan"
  | "incident_report"
  | "shift_report"
  | "client_profile"
  // Stored-PDF branches (already in storage, returns a signed URL)
  | "client_document"
  | "document_compliance";

interface PrintResponse {
  // HTML flows return a rendered document.
  html?: string;
  // Stored-PDF flows return a short-lived signed URL.
  url?: string;
  title: string;
}

/**
 * Print any of the supported document types.
 *
 * Two response shapes from the edge function:
 *   - HTML render (invoice, care_plan, incident_report, shift_report,
 *     client_profile): { html, title }. The hook wraps it in a Blob URL
 *     so the new window sees a sandboxed origin, then triggers print.
 *   - Stored PDF (client_document, document_compliance): { url, title }.
 *     The hook opens the signed URL in a new tab; the browser's native
 *     PDF viewer handles the print preview. URL expires in 10 minutes
 *     so a stale tab can't be re-shared.
 *
 * Either way, the edge function writes a print_jobs audit row before
 * responding, so every print attempt is logged with tenant/user/type/id.
 */
export function usePrintDocument() {
  const [isPrinting, setIsPrinting] = useState(false);

  const print = useCallback(
    async (type: PrintableDocumentType, id: string) => {
      if (!id) {
        toast.error("Cannot print: no record selected");
        return;
      }
      setIsPrinting(true);
      try {
        const { data, error } = await supabase.functions.invoke<PrintResponse>(
          "print-document",
          { body: { type, id } },
        );
        // Read the function's own error body rather than surfacing supabase-js's
        // "Failed to send a request to the Edge Function" (QA 2026-09-24).
        if (error) throw new Error(await edgeFunctionMessage(error, data, "Could not render the document"));
        if (!data) throw new Error("The print service returned an empty response");

        // Branch on response shape.
        if (typeof data.url === "string" && data.url) {
          // Stored PDF: open the signed URL in a new tab. The browser's PDF
          // viewer presents a Print button in its toolbar. NOTE: no
          // "noopener" — passing it makes window.open() return null, which we
          // would misread as a blocked pop-up.
          const w = window.open(data.url, "_blank");
          if (!w) {
            toast.error("Pop-up blocked — allow pop-ups for this site to view & print.");
          }
          return;
        }

        if (typeof data.html === "string" && data.html) {
          // HTML render: open a blank tab, write the document in, and fire
          // print once it has laid out. Matches the working pattern already
          // used in Payroll.tsx and the childcare portal. We avoid "noopener"
          // (it nulls the handle so print() can't fire) and a Blob URL (so
          // there is nothing to revoke out from under the tab before it paints).
          const w = window.open("", "_blank");
          if (!w) {
            toast.error("Pop-up blocked — allow pop-ups for this site to print.");
            return;
          }
          w.document.open();
          w.document.write(data.html);
          w.document.close();
          w.focus();
          // Wait for the white-label logo (if any) so it is on the printed page.
          void whenImagesReady(w.document).then(() => setTimeout(() => {
            try { w.print(); } catch { /* user may have closed the tab */ }
          }, 250));
          return;
        }

        throw new Error("Unexpected response shape");
      } catch (e: any) {
        toast.error("Print failed", {
          description: e?.message ?? "Could not render document",
        });
      } finally {
        setIsPrinting(false);
      }
    },
    [],
  );

  return { print, isPrinting };
}
