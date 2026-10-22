import { useState } from "react";
import { Settings2, Building2, Users, FileText, Database, LogOut, ArrowRight, ArrowLeft, Package, Shield, Download, Upload, Archive, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { useAuth } from "@/contexts/AuthContext";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";

const SECTIONS = [
  {
    id: "setup",
    title: "Setup",
    icon: Building2,
    items: [
      { label: "Create Organisation", route: "/settings", description: "Set up your workspace" },
      // Client creation lives in ClientsTab's "New Client" dialog (local state, no deep link yet).
      // The query params are inert today; they become live once ClientManagement reads ?tab= and
      // ClientsTab reads ?create= — until then the hint tells the user the one click that's left.
      {
        label: "Add Clients",
        route: "/client-management?tab=clients&create=1",
        description: "Register participants — Clients tab, then New Client",
        hint: "Open the Clients tab and click New Client to register a participant.",
      },
      { label: "Add Workers", route: "/hr", description: "Register support workers" },
      { label: "Configure Billing", route: "/finance", description: "Set up invoicing & pricing" },
    ],
  },
  {
    id: "manage",
    title: "Manage",
    icon: Settings2,
    items: [
      // App Store is PRTCAS-umbrella-tenant only (platformOnly) — Professional-plan tenants don't get it.
      { label: "App Store", route: "/app-store", description: "Install & manage modules", platformOnly: true },
      { label: "Users & Permissions", route: "/settings", description: "Manage team access" },
      { label: "Settings", route: "/settings", description: "System configuration" },
      { label: "Workflows", route: "/workflows", description: "Automation rules" },
    ],
  },
  {
    id: "data",
    title: "Data",
    icon: Database,
    items: [
      { label: "AI Import Assistant", route: "/data-exchange", description: "Import CSV/Excel with AI mapping" },
      { label: "Export Data", route: "/data-exchange", description: "Export datasets as CSV/JSON" },
      { label: "Data Migration", route: "/data-migration", description: "Migrate between systems" },
      { label: "Archive Overview", route: "/data-recycle", description: "View archived & deleted data" },
    ],
  },
  {
    id: "exit",
    title: "Exit",
    icon: LogOut,
    items: [
      { label: "Unsubscribe", route: "/unsubscribe", description: "Cancel your subscription" },
      { label: "Delete Organisation", route: "/settings", description: "Admin-only, strict verification", adminOnly: true },
    ],
  },
];

export function GlobalControlWizard() {
  const { hasRole, tenant } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [activeSection, setActiveSection] = useState("setup");
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");
  const isPlatformTenant = !!tenant?.is_platform;

  const section = SECTIONS.find((s) => s.id === activeSection)!;
  const SectionIcon = section.icon;

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" title="Control Wizard" aria-label="Open Control Wizard">
          <Settings2 className="h-4 w-4" />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="right"
        className="w-[400px] max-w-full sm:w-[440px] p-0 flex flex-col"
        description="Shortcuts for setting up, managing, importing and exporting your workspace."
      >
        <SheetHeader className="p-6 pb-4">
          <SheetTitle className="flex items-center gap-2">
            <Settings2 className="h-5 w-5 text-primary" />
            Control Wizard
          </SheetTitle>
        </SheetHeader>

        {/* Section Tabs */}
        <div className="flex gap-1 px-6 pb-4">
          {SECTIONS.map((s) => {
            const Icon = s.icon;
            return (
              <Button
                key={s.id}
                variant={activeSection === s.id ? "default" : "ghost"}
                size="sm"
                className="flex-1 text-xs gap-1"
                onClick={() => setActiveSection(s.id)}
              >
                <Icon className="h-3.5 w-3.5" />
                {s.title}
              </Button>
            );
          })}
        </div>

        <Separator />

        {/* Section Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-3">
          <div className="flex items-center gap-2 mb-4">
            <SectionIcon className="h-5 w-5 text-primary" />
            <h3 className="font-semibold">{section.title}</h3>
          </div>

          {section.items
            .filter((item) => !("adminOnly" in item && item.adminOnly) || isAdmin)
            .filter((item) => !("platformOnly" in item && item.platformOnly) || isPlatformTenant)
            .map((item, i) => (
              <Card
                key={i}
                className="cursor-pointer hover:bg-accent/50 transition-colors"
                onClick={() => {
                  navigate(item.route);
                  setOpen(false);
                  if ("hint" in item && item.hint) toast(item.label, { description: item.hint });
                }}
              >
                <CardContent className="p-4 flex items-center justify-between">
                  <div>
                    <p className="font-medium text-sm">{item.label}</p>
                    <p className="text-xs text-muted-foreground">{item.description}</p>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground" />
                </CardContent>
              </Card>
            ))}

          {activeSection === "exit" && (
            <div className="mt-4 p-3 rounded-lg bg-destructive/5 border border-destructive/20">
              <p className="text-xs text-muted-foreground">
                <strong>Data Retention:</strong> All deleted organisations are retained for 5 years.
                AI cannot trigger destructive actions. Only admins can delete an organisation through a multi-step verification process.
              </p>
            </div>
          )}

          {activeSection === "data" && (
            <div className="mt-4 p-3 rounded-lg bg-primary/5 border border-primary/20">
              <p className="text-xs text-muted-foreground">
                <strong>AI Safety:</strong> AI assistants can only perform non-destructive operations — import, map, clean, and export.
                AI cannot delete, archive, or modify critical data.
              </p>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
