import { useRef } from "react";
import { Printer, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PrintPreviewModalProps {
  open: boolean;
  onClose: () => void;
  /** Raw HTML string returned by the edge function */
  html: string;
  /** Document title shown in the modal header */
  title: string;
  /** Called when the user clicks "Print" inside the modal */
  onPrint: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a self-contained data URI so the iframe renders without a network
 * request and inherits basic print-safe styles.
 */
function buildIframeSrc(html: string): string {
  const fullDocument = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 16px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 13px;
      color: #111;
      background: #fff;
    }
  </style>
</head>
<body>
${html}
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(fullDocument)}`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function PrintPreviewModal({
  open,
  onClose,
  html,
  title,
  onPrint,
}: PrintPreviewModalProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent className="max-w-4xl w-full h-[90vh] flex flex-col gap-0 p-0">
        {/* Header */}
        <DialogHeader className="px-6 pt-5 pb-3 border-b shrink-0">
          <div className="flex items-center justify-between">
            <DialogTitle className="text-base font-semibold truncate pr-4">
              {title}
            </DialogTitle>
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="Close preview"
              className="shrink-0"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </DialogHeader>

        {/* Preview iframe */}
        <div className="flex-1 overflow-hidden bg-gray-100 p-4">
          <div className="h-full rounded-md overflow-hidden shadow-inner border border-gray-200 bg-white">
            {open && html ? (
              <iframe
                ref={iframeRef}
                src={buildIframeSrc(html)}
                title={`Preview: ${title}`}
                className="w-full h-full border-0"
                sandbox="allow-same-origin"
              />
            ) : (
              <div className="flex items-center justify-center h-full text-gray-400 text-sm">
                No preview available.
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <DialogFooter className="px-6 py-4 border-t shrink-0 flex flex-row justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={onPrint} className="gap-2">
            <Printer className="h-4 w-4" />
            Print
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default PrintPreviewModal;
