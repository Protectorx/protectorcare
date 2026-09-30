// Worker portal → Help: the team's chat and knowledge base. /worker has no app sidebar, so without
// these links a worker could only reach them from a notification. Shown only for modules the
// organisation has switched on.
import { Link } from "react-router-dom";
import { BookOpen, MessageCircle } from "lucide-react";
import { useTenantModules } from "@/hooks/use-tenant-modules";

export function WorkerTeamLinks() {
  const { isModuleEnabled, isLoading, error } = useTenantModules();
  if (isLoading || error) return null;
  const links = [
    isModuleEnabled("discuss") && { to: "/discuss", icon: MessageCircle, title: "Team Chat", sub: "Channels and direct messages with your team" },
    isModuleEnabled("knowledge") && { to: "/knowledge-base", icon: BookOpen, title: "Knowledge Base", sub: "Procedures and policies — some ask you to confirm you’ve read them" },
  ].filter(Boolean) as Array<{ to: string; icon: typeof BookOpen; title: string; sub: string }>;
  if (links.length === 0) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {links.map((l) => (
        <Link key={l.to} to={l.to} className="flex items-start gap-3 border-2 border-border bg-card p-4 hover:bg-sidebar-active">
          <l.icon className="mt-0.5 h-5 w-5 text-primary" aria-hidden="true" />
          <span><span className="block text-sm font-bold">{l.title}</span><span className="text-xs text-muted-foreground">{l.sub}</span></span>
        </Link>
      ))}
    </div>
  );
}
