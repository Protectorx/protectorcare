import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { HelpScreen, ScreenLabel } from "@/lib/help/screens";
import { cn } from "@/lib/utils";

/**
 * A captured screen (scripts/help-capture) with the control an answer step is about boxed in red. The box
 * comes from the position recorded at capture time, in percentages, so it scales with the image. Click to
 * see it full size.
 */
export function AnnotatedScreenshot({ screen, label, className }: { screen: HelpScreen; label?: ScreenLabel; className?: string }) {
  const [open, setOpen] = useState(false);
  const alt = label ? `Screenshot of ${screen.title}, with ${label.text} highlighted` : `Screenshot of ${screen.title}`;
  const picture = (big: boolean) => (
    <div className="relative">
      <img src={screen.image} alt={alt} loading="lazy" className={cn("block w-full rounded border border-border", big ? "" : "bg-muted")} />
      {label && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute rounded-sm border-2 border-red-600 shadow-[0_0_0_2px_rgba(255,255,255,0.7)]"
          style={{ left: `${label.box[0]}%`, top: `${label.box[1]}%`, width: `${label.box[2]}%`, height: `${label.box[3]}%` }}
        />
      )}
    </div>
  );
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={`Enlarge: ${alt}`}
        className={cn("block w-full overflow-hidden rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}>
        {picture(false)}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>{screen.title}</DialogTitle>
            <DialogDescription>{label ? `${label.text} is boxed in red.` : "How this screen looks."}</DialogDescription>
          </DialogHeader>
          {picture(true)}
        </DialogContent>
      </Dialog>
    </>
  );
}
