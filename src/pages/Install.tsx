import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Download, Check, Smartphone, Monitor, Wifi, ArrowLeft, Bell, Share, MoreVertical, CheckCircle2, Copy, QrCode } from "lucide-react";
import { Link } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";

type Platform = "ios" | "android" | "desktop";

function detectPlatform(): Platform {
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent || "";
  const iOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && (navigator as any).maxTouchPoints > 1);
  if (iOS) return "ios";
  if (/android/i.test(ua)) return "android";
  return "desktop";
}

function isRunningStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)")?.matches || (navigator as any).standalone === true;
}

// Platform-tailored manual steps (used when the browser can't offer a one-tap install).
const MANUAL_STEPS: Record<Platform, { icon: any; steps: string[]; note?: string }> = {
  ios: {
    icon: Share,
    steps: ["Open this page in Safari", "Tap the Share button", "Choose “Add to Home Screen”", "Tap “Add”"],
    note: "On iPhone/iPad, install is only available in Safari.",
  },
  android: {
    icon: MoreVertical,
    steps: ["Tap the browser menu (⋮)", "Choose “Install app” or “Add to Home screen”", "Confirm to install"],
  },
  desktop: {
    icon: Download,
    steps: ["Click the install icon in the address bar", "Or open the browser menu and choose “Install ProtectorCare”", "Confirm to install"],
    note: "Available in Chrome and Edge.",
  },
};

const BENEFITS = [
  { icon: Smartphone, label: "Home-screen app on mobile & tablet" },
  { icon: Wifi, label: "Offline access to cached data" },
  { icon: Bell, label: "Faster launch & app-like experience" },
  { icon: Monitor, label: "Full-screen, no browser chrome" },
];

export default function InstallPage() {
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [installed, setInstalled] = useState(false);
  const [standalone, setStandalone] = useState(false);
  const [platform] = useState<Platform>(detectPlatform);

  useEffect(() => {
    setStandalone(isRunningStandalone());
    const handler = (e: Event) => { e.preventDefault(); setDeferredPrompt(e); };
    const installedHandler = () => { setInstalled(true); setDeferredPrompt(null); };
    window.addEventListener("beforeinstallprompt", handler);
    window.addEventListener("appinstalled", installedHandler);
    return () => {
      window.removeEventListener("beforeinstallprompt", handler);
      window.removeEventListener("appinstalled", installedHandler);
    };
  }, []);

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") setInstalled(true);
    setDeferredPrompt(null);
  };

  const manual = MANUAL_STEPS[platform];
  const PlatformIcon = manual.icon;
  const installUrl = typeof window !== "undefined" ? `${window.location.origin}/install` : "/install";
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(installUrl); toast.success("Link copied"); }
    catch { toast.error("Couldn't copy — long-press the link to copy"); }
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <Card className="max-w-md w-full">
        <CardHeader className="text-center">
          <div className="h-16 w-16 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto mb-3">
            {standalone || installed ? <CheckCircle2 className="h-8 w-8 text-emerald-600" /> : <Download className="h-8 w-8 text-primary" />}
          </div>
          <CardTitle className="text-xl">
            {standalone ? "You're using the app" : installed ? "Installed!" : "Install ProtectorCare"}
          </CardTitle>
          <CardDescription>
            {standalone
              ? "ProtectorCare is running as an installed app."
              : installed
              ? "Open ProtectorCare from your home screen or app list."
              : "Get the full app experience on your device"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Already installed / just installed — no steps needed */}
          {standalone || installed ? (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm text-center text-muted-foreground">
              You're all set — no further action needed.
            </div>
          ) : (
            <>
              {/* Benefits */}
              <div className="space-y-3">
                {BENEFITS.map(({ icon: Icon, label }) => (
                  <div key={label} className="flex items-center gap-3 text-sm">
                    <div className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center shrink-0">
                      <Icon className="h-4 w-4 text-muted-foreground" />
                    </div>
                    <span>{label}</span>
                  </div>
                ))}
              </div>

              {/* One-tap install when the browser supports it */}
              {deferredPrompt ? (
                <Button className="w-full" size="lg" onClick={handleInstall}>
                  <Download className="h-4 w-4 mr-2" /> Install App
                </Button>
              ) : (
                /* Platform-tailored manual steps */
                <div className="rounded-lg border p-4 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <PlatformIcon className="h-4 w-4 text-primary" />
                    Install on {platform === "ios" ? "iPhone / iPad" : platform === "android" ? "Android" : "desktop"}
                  </div>
                  <ol className="space-y-2">
                    {manual.steps.map((step, i) => (
                      <li key={i} className="flex items-start gap-2.5 text-sm">
                        <span className="mt-0.5 h-5 w-5 shrink-0 rounded-full bg-primary/10 text-primary text-xs font-semibold flex items-center justify-center">{i + 1}</span>
                        <span className="text-muted-foreground">{step}</span>
                      </li>
                    ))}
                  </ol>
                  {manual.note && <p className="text-xs text-muted-foreground border-t pt-2">{manual.note}</p>}
                </div>
              )}
            </>
          )}

          {/* Open on your phone: QR (scan to open /install on mobile) + shareable link */}
          {!standalone && !installed && (
            <div className="rounded-lg border p-4">
              <div className="flex items-center gap-2 text-sm font-medium mb-3">
                <QrCode className="h-4 w-4 text-primary" /> Open on your phone
              </div>
              <div className="flex items-center gap-4">
                <div className="bg-white p-2 rounded-md shrink-0">
                  <QRCodeSVG value={installUrl} size={112} level="M" fgColor="#000000" bgColor="#ffffff" marginSize={2} />
                </div>
                <div className="min-w-0 space-y-2">
                  <p className="text-xs text-muted-foreground">Scan to open the install page on your device, or share the link:</p>
                  <div className="flex items-center gap-1">
                    <code className="text-xs bg-muted rounded px-2 py-1 truncate flex-1">{installUrl}</code>
                    <Button size="icon" variant="outline" className="h-7 w-7 shrink-0" onClick={copyLink} aria-label="Copy link">
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* This page renders outside the sidebar — always give a way back. */}
          <Button variant="ghost" className="w-full" asChild>
            <Link to="/dashboard"><ArrowLeft className="h-4 w-4 mr-2" /> Back to dashboard</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
