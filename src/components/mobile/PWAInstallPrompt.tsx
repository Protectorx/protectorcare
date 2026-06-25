import { useEffect, useState } from "react";
import { X, Plus, Share } from "lucide-react";
import { Button } from "@/components/ui/button";

const DISMISSED_KEY = "pc_pwa_dismissed";
const SHOWN_KEY = "pc_pwa_shown_once";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as unknown as { MSStream?: unknown }).MSStream;
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
}

export function PWAInstallPrompt() {
  const [show, setShow] = useState(false);
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [iosDevice, setIosDevice] = useState(false);

  useEffect(() => {
    if (isStandalone()) return;
    if (localStorage.getItem(DISMISSED_KEY)) return;
    if (!localStorage.getItem(SHOWN_KEY)) {
      const t = setTimeout(() => {
        localStorage.setItem(SHOWN_KEY, "1");
        setShow(true);
      }, 10_000);
      return () => clearTimeout(t);
    } else {
      setShow(true);
    }
  }, []);

  useEffect(() => {
    setIosDevice(isIOS());
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const dismiss = () => {
    localStorage.setItem(DISMISSED_KEY, "1");
    setShow(false);
  };

  const install = async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    const result = await installEvent.userChoice;
    if (result.outcome === "accepted") setShow(false);
  };

  if (!show) return null;

  return (
    <div className="fixed bottom-20 left-4 right-4 z-40 bg-card border border-border shadow-lg rounded-2xl p-4">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <h3 className="font-semibold text-sm mb-1">Add ProtectorCare to your home screen</h3>
          {iosDevice ? (
            <p className="text-xs text-muted-foreground flex items-center gap-1 flex-wrap">
              Tap <Share className="inline h-3.5 w-3.5" /> Share, then "Add to Home Screen"
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Quick access without opening the browser every time.
            </p>
          )}
        </div>
        <button onClick={dismiss} aria-label="Dismiss" className="text-muted-foreground hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>
      {!iosDevice && installEvent && (
        <Button onClick={install} className="mt-3 w-full" size="sm">
          <Plus className="h-4 w-4 mr-2" /> Add to Home Screen
        </Button>
      )}
    </div>
  );
}
