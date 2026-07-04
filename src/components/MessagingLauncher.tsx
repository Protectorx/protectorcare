import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { MessageCircle } from "lucide-react";
import MessagingCenter from "@/components/MessagingCenter";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Floating in-app messaging launcher for authenticated users (staff across the
 * app, plus the worker and client portals). Opens the secure MessagingCenter in
 * a side sheet so messaging is reachable from anywhere without navigating away.
 * (Customer support chat in the family portal is a separate widget —
 * FamilyChatWidget — backed by the live-chat inbox.)
 */
export default function MessagingLauncher() {
  const [open, setOpen] = useState(false);
  const { isReadOnly } = useAuth();
  // Read-only auditors view compliance data but don't operate the business —
  // don't surface an outbound messaging control to them.
  if (isReadOnly) return null;
  return (
    <>
      <Button
        onClick={() => setOpen(true)}
        className="fixed bottom-4 right-4 z-40 rounded-full h-12 w-12 shadow-lg p-0"
        aria-label="Open messages"
        title="Messages"
      >
        <MessageCircle className="h-5 w-5" />
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full sm:max-w-2xl p-0 flex flex-col">
          <SheetHeader className="px-4 py-3 border-b">
            <SheetTitle className="text-base flex items-center gap-2">
              <MessageCircle className="h-4 w-4" /> Messages
            </SheetTitle>
          </SheetHeader>
          <div className="flex-1 overflow-hidden p-3">
            <MessagingCenter portalMode />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
