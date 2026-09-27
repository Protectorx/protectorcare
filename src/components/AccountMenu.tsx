import { ClipboardCheck, CreditCard, Download, LogOut, Settings } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { StoredImage } from "@/components/StoredImage";
import { isDevBypass } from "@/components/ProtectedRoute";
import { Badge } from "@/components/ui/badge";
import { PresenceIndicator } from "@/components/PresenceIndicator";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const ROLE_LABELS: Record<string, string> = {
  platform_admin: "Platform Admin",
  company_admin: "Admin",
  manager: "Manager",
  employee: "Employee",
  viewer: "Viewer",
  auditor: "Auditor",
  family: "Family",
  client: "Client",
  partner: "Partner",
  provider: "Provider",
};

function initialsFor(name: string | null | undefined, email: string | null | undefined): string {
  const source = name?.trim() || email?.trim() || "";
  if (!source) return "?";
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return source.charAt(0).toUpperCase();
}

/**
 * Header account menu (the avatar chip). Shows who is signed in — name, email, role badges and
 * tenant — and links to the self-service surfaces that exist as routes: /settings (profile tab),
 * /settings/subscription and /install (both admin-gated routes), /worker for staff with the
 * employee role, plus sign out. Routes carry `?dev_bypass=true` in the local preview mode, matching
 * the sidebar links.
 */
export function AccountMenu() {
  const { user, profile, tenant, roles, signOut, hasRole, isReadOnly } = useAuth();
  const navigate = useNavigate();

  if (!user && !profile) return null;

  const devBypass = isDevBypass();
  const isAdmin = devBypass || hasRole("company_admin") || hasRole("platform_admin");
  const isEmployee = hasRole("employee");
  const name = devBypass ? "Demo User" : profile?.full_name?.trim() || user?.email || "Account";
  const email = user?.email ?? null;
  const tenantName = devBypass ? "ProtectorCare Demo" : tenant?.name ?? null;
  const roleLabels = devBypass && roles.length === 0 ? ["Demo User"] : roles.map((r) => ROLE_LABELS[r] ?? r);
  if (isReadOnly && !roleLabels.includes("Auditor")) roleLabels.push("Read-only");

  const withBypass = (route: string) => (devBypass ? `${route}?dev_bypass=true` : route);

  const handleSignOut = async () => {
    await signOut();
    navigate("/login");
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Account menu"
          title="Account"
          className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-offset-background transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <StoredImage
            value={profile?.avatar_url}
            className="h-7 w-7 rounded-full object-cover"
            fallback={
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
                {initialsFor(name, email)}
              </span>
            }
          />
          <PresenceIndicator status="online" size="sm" className="absolute bottom-0 right-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="font-normal">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-sm font-medium text-foreground">{name}</span>
            {email && <span className="truncate text-xs text-muted-foreground">{email}</span>}
            {tenantName && <span className="truncate text-xs text-muted-foreground">{tenantName}</span>}
            {roleLabels.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1.5">
                {roleLabels.map((label) => (
                  <Badge key={label} variant="outline" className="px-1.5 py-0 text-[10px] font-medium">
                    {label}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => navigate(withBypass("/settings"))}>
            <Settings className="mr-2 h-4 w-4" />
            Profile &amp; settings
          </DropdownMenuItem>
          {isEmployee && (
            <DropdownMenuItem onSelect={() => navigate(withBypass("/worker"))}>
              <ClipboardCheck className="mr-2 h-4 w-4" />
              Worker portal
            </DropdownMenuItem>
          )}
          {isAdmin && (
            <DropdownMenuItem onSelect={() => navigate(withBypass("/settings/subscription"))}>
              <CreditCard className="mr-2 h-4 w-4" />
              Subscription
            </DropdownMenuItem>
          )}
          {isAdmin && (
            <DropdownMenuItem onSelect={() => navigate(withBypass("/install"))}>
              <Download className="mr-2 h-4 w-4" />
              Install app
            </DropdownMenuItem>
          )}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={handleSignOut} className="text-destructive focus:text-destructive">
          <LogOut className="mr-2 h-4 w-4" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
