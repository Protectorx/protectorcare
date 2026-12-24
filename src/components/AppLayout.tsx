import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/AppSidebar";
import { AlertTriangle, Eye } from "lucide-react";
import { NotificationCenter } from "@/components/NotificationCenter";
import { CommandPalette } from "@/components/CommandPalette";
import MessagingLauncher from "@/components/MessagingLauncher";
import { AccountMenu } from "@/components/AccountMenu";
import { OfflineIndicator } from "@/components/OfflineIndicator";
import { GlobalSearch } from "@/components/GlobalSearch";
import { GlobalControlWizard } from "@/components/admin/GlobalControlWizard";
import { DeletionRecoveryBanner } from "@/components/admin/DeletionRecoveryBanner";
import { DemoModeBanner } from "@/components/DemoModeBanner";
import { BetaIntegrationsBanner } from "@/components/BetaIntegrationsBanner";
import { TermsUpdateNotice } from "@/components/TermsUpdateNotice";
import { WorkerInvitationsBanner } from "@/components/entities/WorkerInvitationsBanner";
import { usePresence } from "@/hooks/use-presence";
import { useAuth } from "@/contexts/AuthContext";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { ActiveSegmentProvider } from "@/contexts/ActiveSegmentContext";

interface AppLayoutProps {
  children: React.ReactNode;
}

// The shadcn sidebar WRITES its expanded/collapsed state to this cookie on every toggle but leaves
// reading it to the host layout (Next.js reads it server-side). Without this the sidebar always
// mounted expanded and the persisted choice was silently ignored.
const SIDEBAR_COOKIE_NAME = "sidebar:state";
function readSidebarOpen(): boolean {
  if (typeof document === "undefined") return true;
  const entry = document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${SIDEBAR_COOKIE_NAME}=`));
  return entry ? entry.slice(SIDEBAR_COOKIE_NAME.length + 1) !== "false" : true;
}

export function AppLayout({ children }: AppLayoutProps) {
  usePresence();
  const { isReadOnly } = useAuth();
  const { staleCacheWarning, isOnline } = useNetworkStatus();

  return (
    <ActiveSegmentProvider>
      <SidebarProvider defaultOpen={readSidebarOpen()}>
        <div className="min-h-screen flex w-full">
          <AppSidebar />
          <div className="flex-1 flex flex-col min-w-0">
            {/* Fits a 360px phone: the search collapses to an icon below `sm` (GlobalSearch). The menu
                button and search never shrink or get covered; on the right only the sync-status chip
                (OfflineIndicator) may shorten, so the bell and account menu never leave the screen. */}
            <header className="h-14 flex items-center justify-between gap-2 border-b-2 bg-background px-3 sm:px-7 shrink-0">
              <div className="flex shrink-0 items-center gap-2">
                {/* Desktop: collapses the sidebar to its icon rail / expands it (also Ctrl/Cmd+B).
                    Mobile: opens the sidebar drawer. */}
                <SidebarTrigger aria-label="Toggle sidebar" title="Toggle sidebar (Ctrl+B)" />
                <GlobalSearch />
              </div>
              <div className="flex min-w-0 items-center justify-end gap-1 sm:gap-3">
                <GlobalControlWizard />
                <OfflineIndicator />
                <NotificationCenter />
                <AccountMenu />
              </div>
            </header>
            {isReadOnly && (
              <div className="flex items-center gap-2 px-4 py-2 bg-info/10 border-b border-info/20 text-xs text-info font-medium">
                <Eye className="h-3.5 w-3.5" />
                Read-only access (auditor) — you can view everything, but changes are disabled.
              </div>
            )}
            <DeletionRecoveryBanner />
            <DemoModeBanner />
            <TermsUpdateNotice />
            <BetaIntegrationsBanner />
            <WorkerInvitationsBanner />
            {staleCacheWarning && !isOnline && (
              <div className="flex items-center gap-2 px-4 py-2 bg-warning/15 border-b border-warning/15 text-xs text-warning-emphasis">
                <AlertTriangle className="h-3.5 w-3.5" />
                Cached data is over 24 hours old — connect to refresh
              </div>
            )}
            {/* data-scroll-reset: ScrollToTop resets this too, should a layout ever constrain it.
                pb-36: room to scroll the last row of a page clear of the floating Help and Messages buttons. */}
            <main data-scroll-reset className="flex-1 overflow-auto p-4 pb-36 sm:px-7 sm:pt-[22px] sm:pb-36 bg-background">
              {children}
            </main>
          </div>
        </div>
        <CommandPalette />
        <MessagingLauncher />
      </SidebarProvider>
    </ActiveSegmentProvider>
  );
}
