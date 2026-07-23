import { useNetworkStatus } from "@/hooks/use-network-status";
import { Card, CardContent } from "@/components/ui/card";
import { WifiOff } from "lucide-react";

/** Wraps worker tabs that need a live connection (timesheets, leave, expenses, etc.). Offline, it shows
 *  a calm "unavailable offline" notice instead of letting the underlying query fail. Your shifts and
 *  clock-on/off keep working offline — those are cached and queued elsewhere. */
export function RequiresOnline({ label, children }: { label: string; children: React.ReactNode }) {
  const { isOnline } = useNetworkStatus();
  if (isOnline) return <>{children}</>;
  return (
    <Card>
      <CardContent className="py-10 flex flex-col items-center text-center gap-2">
        <WifiOff className="h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium">{label} needs a connection</p>
        <p className="text-xs text-muted-foreground max-w-xs">You're offline. This will be available again once you're back online — your shifts and clock-ons keep working in the meantime.</p>
      </CardContent>
    </Card>
  );
}
