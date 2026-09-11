import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/AppSidebar";
import { AlertTriangle, Eye } from "lucide-react";
import { NotificationCenter } from "@/components/NotificationCenter";
import { CommandPalette } from "@/components/CommandPalette";
import MessagingLauncher from "@/components/MessagingLauncher";
import { PresenceIndicator } from "@/components/PresenceIndicator";
import { OfflineIndicator } from "@/components/OfflineIndicator";
import { GlobalSearch } from "@/components/GlobalSearch";
import { GlobalControlWizard } from "@/components/admin/GlobalControlWizard";
import { DeletionRecoveryBanner } from "@/components/admin/DeletionRecoveryBanner";
import { DemoModeBanner } from "@/components/DemoModeBanner";
import { BetaIntegrationsBanner } from "@/components/BetaIntegrationsBanner";
import { WorkerInvitationsBanner } from "@/components/entities/WorkerInvitationsBanner";
import { usePresence } from "@/hooks/use-presence";
import { useAuth } from "@/contexts/AuthContext";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { ActiveSegmentProvider } from "@/contexts/ActiveSegmentContext";

interface AppLayoutProps {
  children: React.ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  usePresence();
  const { profile, isReadOnly } = useAuth();
  const { staleCacheWarning, isOnline } = useNetworkStatus();

  return (
    <ActiveSegmentProvider>
      <SidebarProvider>
        <div className="min-h-screen flex w-full">
          <AppSidebar />
          <div className="flex-1 flex flex-col min-w-0">
            <header className="h-14 flex items-center justify-between border-b bg-card px-3 sm:px-4 shrink-0">
              <div className="flex items-center gap-2">
                {/* Mobile only: opens the sidebar drawer. On desktop the sidebar is
                    permanent (always expanded, no collapse), so the trigger is hidden. */}
                <SidebarTrigger className="md:hidden" />
                <GlobalSearch />
              </div>
              <div className="flex items-center gap-3">
                <GlobalControlWizard />
                <OfflineIndicator />
                <NotificationCenter />
                {profile && (
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      {profile.avatar_url ? (
                        <img src={profile.avatar_url} className="h-7 w-7 rounded-full object-cover" alt="" />
                      ) : (
                        <div className="h-7 w-7 rounded-full bg-primary/10 flex items-center justify-center text-xs font-bold text-primary">
                          {profile.full_name?.charAt(0) || "?"}
                        </div>
                      )}
                      <PresenceIndicator status="online" size="sm" className="absolute -bottom-0.5 -right-0.5" />
                    </div>
                  </div>
                )}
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
            <BetaIntegrationsBanner />
            <WorkerInvitationsBanner />
            {staleCacheWarning && !isOnline && (
              <div className="flex items-center gap-2 px-4 py-2 bg-destructive/15 border-b border-destructive/15 text-xs text-destructive dark:text-destructive">
                <AlertTriangle className="h-3.5 w-3.5" />
                Cached data is over 24 hours old — connect to refresh
              </div>
            )}
            <main className="flex-1 overflow-auto p-4 sm:p-6 bg-background">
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
