import { useState, useCallback } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { PrintDocumentType } from "@/components/print/PrintButton";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PrintPreviewState {
  open: boolean;
  html: string;
  title: string;
  type: PrintDocumentType | null;
  id: string | null;
}

interface UsePrintReturn {
  /** Print directly without preview */
  print: (type: PrintDocumentType, id: string) => Promise<void>;
  /** Fetch HTML then surface it via previewState so the caller can show PrintPreviewModal */
  printWithPreview: (type: PrintDocumentType, id: string) => Promise<void>;
  /** True while the edge function is being called */
  loading: boolean;
  /** State to pass to <PrintPreviewModal> when using printWithPreview */
  previewState: PrintPreviewState;
  /** Call this from PrintPreviewModal's onPrint prop */
  confirmPrint: () => void;
  /** Call this from PrintPreviewModal's onClose prop */
  closePreview: () => void;
}

// ---------------------------------------------------------------------------
// Internal helpers (duplicated here so the hook is self-contained)
// ---------------------------------------------------------------------------

async function fetchPrintHTML(
  type: PrintDocumentType,
  id: string
): Promise<{ html: string; title: string }> {
  if (type === "payslip") {
    const { data, error } = await supabase.functions.invoke("generate-payslip", {
      body: { payroll_entry_id: id },
    });
    if (error) throw new Error(error.message ?? "generate-payslip failed");
    return { html: data.html as string, title: "Payslip" };
  }

  const { data, error } = await supabase.functions.invoke("print-document", {
    body: { type, id },
  });
  if (error) throw new Error(error.message ?? "print-document failed");
  return { html: data.html as string, title: data.title as string };
}

async function logPrintJob(
  type: PrintDocumentType,
  documentId: string,
  title: string
): Promise<void> {
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    await supabase.from("print_jobs").insert({
      document_type: type,
      document_id: documentId,
      document_title: title,
      printed_by: user?.id ?? null,
      printed_at: new Date().toISOString(),
    });
  } catch {
    // Non-blocking
  }
}

function openPrintWindow(html: string, title: string): boolean {
  const printWindow = window.open("", "_blank", "width=900,height=700");
  if (!printWindow) return false;

  printWindow.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 14px;
      color: #111;
    }
    @media print { @page { margin: 15mm; } }
  </style>
</head>
<body>
${html}
<script>
  window.onload = function () { window.focus(); window.print(); };
<\/script>
</body>
</html>`);
  printWindow.document.close();
  return true;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

const INITIAL_PREVIEW: PrintPreviewState = {
  open: false,
  html: "",
  title: "",
  type: null,
  id: null,
};

export function usePrint(): UsePrintReturn {
  const [loading, setLoading] = useState(false);
  const [previewState, setPreviewState] = useState<PrintPreviewState>(INITIAL_PREVIEW);

  // ── Direct print ──────────────────────────────────────────────────────────

  const print = useCallback(async (type: PrintDocumentType, id: string) => {
    setLoading(true);
    try {
      const { html, title } = await fetchPrintHTML(type, id);
      const opened = openPrintWindow(html, title);

      if (!opened) {
        toast.error("Popup blocked", {
          description:
            "Allow popups for this site in your browser settings, then try again.",
          duration: 7000,
        });
        return;
      }

      void logPrintJob(type, id, title);
    } catch (err) {
      toast.error("Print failed", {
        description: err instanceof Error ? err.message : "Unexpected error",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Print with preview ────────────────────────────────────────────────────

  const printWithPreview = useCallback(async (type: PrintDocumentType, id: string) => {
    setLoading(true);
    try {
      const { html, title } = await fetchPrintHTML(type, id);
      setPreviewState({ open: true, html, title, type, id });
    } catch (err) {
      toast.error("Failed to load preview", {
        description: err instanceof Error ? err.message : "Unexpected error",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Confirm print from preview modal ──────────────────────────────────────

  const confirmPrint = useCallback(() => {
    if (!previewState.html || !previewState.title) return;

    const opened = openPrintWindow(previewState.html, previewState.title);

    if (!opened) {
      toast.error("Popup blocked", {
        description:
          "Allow popups for this site in your browser settings, then try again.",
        duration: 7000,
      });
      return;
    }

    if (previewState.type && previewState.id) {
      void logPrintJob(previewState.type, previewState.id, previewState.title);
    }

    setPreviewState(INITIAL_PREVIEW);
  }, [previewState]);

  const closePreview = useCallback(() => {
    setPreviewState(INITIAL_PREVIEW);
  }, []);

  return { print, printWithPreview, loading, previewState, confirmPrint, closePreview };
}

export default usePrint;
