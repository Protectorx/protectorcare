import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Download, Check, Smartphone, Monitor, Wifi, ArrowLeft } from "lucide-react";
import { Link } from "react-router-dom";

export default function InstallPage() {
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener("beforeinstallprompt", handler);
    window.addEventListener("appinstalled", () => setInstalled(true));
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") setInstalled(true);
    setDeferredPrompt(null);
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <Card className="max-w-md w-full">
        <CardHeader className="text-center">
          <div className="h-16 w-16 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto mb-3">
            <Download className="h-8 w-8 text-primary" />
          </div>
          <CardTitle className="text-xl">Install ProtectorCare</CardTitle>
          <CardDescription>Get the full app experience on your device</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-3">
            {[
              { icon: Smartphone, label: "Works on mobile & tablet" },
              { icon: Wifi, label: "Offline access to cached data" },
              { icon: Monitor, label: "Native app-like experience" },
            ].map(({ icon: Icon, label }) => (
              <div key={label} className="flex items-center gap-3 text-sm">
                <div className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center shrink-0">
                  <Icon className="h-4 w-4 text-muted-foreground" />
                </div>
                <span>{label}</span>
              </div>
            ))}
          </div>

          {installed ? (
            <Button className="w-full" disabled>
              <Check className="h-4 w-4 mr-2" /> Installed
            </Button>
          ) : deferredPrompt ? (
            <Button className="w-full" onClick={handleInstall}>
              <Download className="h-4 w-4 mr-2" /> Install App
            </Button>
          ) : (
            <div className="text-center text-sm text-muted-foreground">
              <p className="mb-2">To install on your device:</p>
              <p><strong>iOS:</strong> Tap Share → Add to Home Screen</p>
              <p><strong>Android:</strong> Tap Menu → Install app</p>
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
