import { useState } from "react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PrintDocumentType =
  | "invoice"
  | "care_plan"
  | "incident_report"
  | "shift_report"
  | "client_profile"
  | "payslip";

interface PrintButtonProps {
  documentType: PrintDocumentType;
  documentId: string;
  /** shadcn Button variant – defaults to "outline" */
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  /** shadcn Button size – defaults to "sm" */
  size?: "default" | "sm" | "lg" | "icon";
  /** Override button label – defaults to "Print" */
  label?: string;
  className?: string;
  /** When true the button shows only the icon (pair with size="icon") */
  iconOnly?: boolean;
  /** Called just before the print window opens – useful for analytics */
  onBeforePrint?: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Fetch HTML from the appropriate Supabase edge function.
 * Returns { html, title }.
 */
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

/**
 * Log a print job to the print_jobs table (fire-and-forget – never throws).
 */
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
    // Non-blocking – silently ignore logging failures
  }
}

/**
 * Open a popup window, write the HTML into it, and trigger window.print().
 * Returns false if the browser blocked the popup.
 */
function openPrintWindow(html: string, title: string): boolean {
  const printWindow = window.open("", "_blank", "width=900,height=700");
  if (!printWindow) return false;

  printWindow.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 14px;
      color: #111;
    }
    @media print {
      body { margin: 0; }
      @page { margin: 15mm; }
    }
  </style>
</head>
<body>
${html}
<script>
  window.onload = function () {
    window.focus();
    window.print();
  };
<\/script>
</body>
</html>`);
  printWindow.document.close();
  return true;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function PrintButton({
  documentType,
  documentId,
  variant = "outline",
  size = "sm",
  label = "Print",
  className,
  iconOnly = false,
  onBeforePrint,
}: PrintButtonProps) {
  const [loading, setLoading] = useState(false);

  const handlePrint = async () => {
    if (loading) return;
    setLoading(true);

    try {
      const { html, title } = await fetchPrintHTML(documentType, documentId);

      onBeforePrint?.();

      const opened = openPrintWindow(html, title);

      if (!opened) {
        toast.error("Popup blocked", {
          description:
            "Your browser blocked the print popup. Please allow popups for this site in your browser settings, then try again.",
          duration: 7000,
        });
        return;
      }

      // Log in background – don't await so it never delays the UI
      void logPrintJob(documentType, documentId, title);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "An unexpected error occurred.";
      toast.error("Print failed", { description: message });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      variant={variant}
      size={iconOnly ? "icon" : size}
      className={className}
      onClick={handlePrint}
      disabled={loading}
      aria-label={label}
    >
      <Printer className={iconOnly ? "h-4 w-4" : "mr-2 h-4 w-4"} />
      {!iconOnly && (loading ? "Generating…" : label)}
    </Button>
  );
}

export default PrintButton;
