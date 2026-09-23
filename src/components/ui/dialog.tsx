import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;

const DialogTrigger = DialogPrimitive.Trigger;

const DialogPortal = DialogPrimitive.Portal;

const DialogClose = DialogPrimitive.Close;

// ─── Shared modal helpers (also used by sheet.tsx and alert-dialog.tsx) ─────────────────────────
//
// "The first click after closing a dialog is lost." Radix's DismissableLayer sets
// `body { pointer-events: none }` while a modal layer is open and only restores it when the LAST
// modal layer unmounts. Two consequences:
//   1. Presence keeps the closing content + overlay mounted for the exit animation (~150–200 ms).
//      In that window the body is still pointer-events:none and the overlay — inline
//      pointer-events:auto, fixed over the whole page — is still there, so any click lands on the
//      dying overlay and goes nowhere.
//   2. If the last layer's restore is ever skipped (a nested Select/menu unmounting in the same
//      commit, a layer removed mid-animation) the body stays pointer-events:none and EVERY click is
//      dead until another dialog opens and closes.
// `useModalCloseRelease` re-enables the body the moment the content's data-state flips to "closed"
// (unless another modal layer is still open) and sweeps once more after unmount (case 2);
// `modalClosingClasses` makes the fading overlay/content click-through (case 1). `!important` is
// needed because Radix puts pointer-events inline on both nodes.

const OPEN_MODAL_LAYER_SELECTOR =
  '[data-state="open"]:is([role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"])';

function releaseBodyPointerEvents(closing: Element | null): void {
  if (typeof document === "undefined") return;
  if (document.body.style.pointerEvents !== "none") return;
  const stillOpen = Array.from(document.querySelectorAll(OPEN_MODAL_LAYER_SELECTOR)).some(
    (layer) => layer !== closing,
  );
  if (stillOpen) return;
  document.body.style.pointerEvents = "";
}

/**
 * Returns a callback ref for a Radix modal Content node. Forwards the caller's ref, watches
 * `data-state`, and releases `body { pointer-events }` as soon as the layer starts closing.
 */
function useModalCloseRelease<T extends HTMLElement>(forwardedRef: React.ForwardedRef<T>) {
  const observerRef = React.useRef<MutationObserver | null>(null);
  return React.useCallback(
    (node: T | null) => {
      if (typeof forwardedRef === "function") forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (!node) {
        // Detached. Radix restores the body in this same unmount pass; sweep after it in case
        // that restore was skipped.
        if (typeof window !== "undefined") window.setTimeout(() => releaseBodyPointerEvents(null), 0);
        return;
      }
      if (typeof MutationObserver === "undefined") return;
      const observer = new MutationObserver(() => {
        if (node.getAttribute("data-state") === "closed") releaseBodyPointerEvents(node);
      });
      observer.observe(node, { attributes: true, attributeFilter: ["data-state"] });
      observerRef.current = observer;
    },
    [forwardedRef],
  );
}

const modalClosingClasses = "data-[state=closed]:!pointer-events-none";

// Radix expects every dialog to be described (aria-describedby → a Description element) and logs a
// console warning when the id it wires up points at nothing. Content components track whether a
// <DialogDescription>/<SheetDescription>/<AlertDialogDescription> child is actually rendered, so
// the `aria-describedby` can be dropped (or a hidden description supplied) when there is none.

type DescriptionRegistry = { register: () => () => void };
const DialogDescriptionContext = React.createContext<DescriptionRegistry | null>(null);

function useDescriptionRegistry() {
  const [count, setCount] = React.useState(0);
  const registry = React.useMemo<DescriptionRegistry>(
    () => ({
      register: () => {
        setCount((n) => n + 1);
        return () => setCount((n) => n - 1);
      },
    }),
    [],
  );
  return { registry, hasRegisteredDescription: count > 0 };
}

function useRegisterDescription() {
  const registry = React.useContext(DialogDescriptionContext);
  React.useLayoutEffect(() => registry?.register(), [registry]);
}

/**
 * `aria-describedby` override for a Radix Content: keep the caller's explicit value, let Radix wire
 * its own id when a description exists, otherwise pass `undefined` so Radix omits the attribute.
 */
function describedByProps(explicit: string | undefined, hasDescription: boolean) {
  if (explicit) return { "aria-describedby": explicit };
  return hasDescription ? {} : { "aria-describedby": undefined };
}

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/80 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      modalClosingClasses,
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

type DialogContentProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  /**
   * Screen-reader description for the dialog, rendered visually hidden. Use this when the dialog
   * has no visible <DialogDescription>; don't combine the two.
   */
  description?: React.ReactNode;
};

const DialogContent = React.forwardRef<React.ElementRef<typeof DialogPrimitive.Content>, DialogContentProps>(
  ({ className, children, description, "aria-describedby": ariaDescribedBy, ...props }, ref) => {
    const setRef = useModalCloseRelease(ref);
    const { registry, hasRegisteredDescription } = useDescriptionRegistry();
    const hasDescription = !!description || hasRegisteredDescription;
    return (
      <DialogDescriptionContext.Provider value={registry}>
        <DialogPortal>
          <DialogOverlay />
          <DialogPrimitive.Content
            ref={setRef}
            className={cn(
              "fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-6 shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] sm:rounded-lg",
              modalClosingClasses,
              className,
            )}
            {...props}
            {...describedByProps(ariaDescribedBy, hasDescription)}
          >
            {description ? (
              <DialogPrimitive.Description className="sr-only">{description}</DialogPrimitive.Description>
            ) : null}
            {children}
            <DialogPrimitive.Close className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity data-[state=open]:bg-accent data-[state=open]:text-muted-foreground hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none">
              <X className="h-4 w-4" />
              <span className="sr-only">Close</span>
            </DialogPrimitive.Close>
          </DialogPrimitive.Content>
        </DialogPortal>
      </DialogDescriptionContext.Provider>
    );
  },
);
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col space-y-1.5 text-center sm:text-left", className)} {...props} />
);
DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2", className)} {...props} />
);
DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-lg font-semibold leading-none tracking-tight", className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => {
  useRegisterDescription();
  return (
    <DialogPrimitive.Description ref={ref} className={cn("text-sm text-muted-foreground", className)} {...props} />
  );
});
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  // Shared with sheet.tsx / alert-dialog.tsx (both are Radix dialogs under the hood).
  DialogDescriptionContext,
  useDescriptionRegistry,
  useRegisterDescription,
  useModalCloseRelease,
  describedByProps,
  modalClosingClasses,
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
