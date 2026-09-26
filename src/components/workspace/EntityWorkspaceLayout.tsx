import type { ReactNode } from "react";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NotificationCenter } from "@/components/NotificationCenter";
import { cn } from "@/lib/utils";
import type { EntitySection, EntitySectionId } from "@/lib/entity-sections";
import { GROUP_LABEL_CLASS, NAV_ACTIVE_CLASS, NAV_ITEM_CLASS } from "./nav-styles";
import { Tag } from "./primitives";

interface Props {
  brandName: string;
  roleTitle: string;
  userName: string;
  userOrg: string;
  sections: EntitySection[];
  active: EntitySectionId;
  onSelect: (id: EntitySectionId) => void;
  onSignOut: () => void;
  /** Design nav badges (accent tag, right-aligned) — counts of work waiting in a section. */
  badges?: Partial<Record<EntitySectionId, string>>;
  children: ReactNode;
}

/**
 * Desktop-design workspace frame for partner members WITHOUT their own tenant (support coordinators
 * and plan managers working in PRTCAS's umbrella). Same geometry as AppSidebar: 232px rail on the
 * page colour, brand kicker + role title, flat grouped nav, user + sign out in the footer. On phones
 * the rail becomes a section picker above the content. The first group runs unlabelled straight under
 * the role title (design); later groups get their label.
 */
export function EntityWorkspaceLayout({ brandName, roleTitle, userName, userOrg, sections, active, onSelect, onSignOut, badges, children }: Props) {
  const groups = sections.reduce<Array<{ group: string; items: EntitySection[] }>>((acc, s) => {
    const last = acc[acc.length - 1];
    if (last && last.group === s.group) last.items.push(s); else acc.push({ group: s.group, items: [s] });
    return acc;
  }, []);

  return (
    <div className="min-h-screen md:flex bg-background">
      <aside className="hidden md:flex print:!hidden w-[232px] shrink-0 flex-col border-r-2 border-sidebar-border bg-sidebar md:sticky md:top-0 md:h-screen">
        <div className="border-b-2 border-sidebar-border px-[18px] pt-[18px] pb-3.5">
          <div className="truncate text-xs font-semibold uppercase tracking-[0.14em] text-sidebar-primary">{brandName}</div>
          <div className="mt-1 truncate text-base font-bold leading-tight">{roleTitle}</div>
        </div>
        <nav className="flex-1 overflow-auto py-2" aria-label="Workspace sections">
          {groups.map((g, gi) => (
            <div key={g.group}>
              {gi > 0 && <div className={GROUP_LABEL_CLASS}>{g.group}</div>}
              {g.items.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-current={s.id === active ? "page" : undefined}
                  onClick={() => onSelect(s.id)}
                  className={cn("flex w-full items-center gap-2 text-left", NAV_ITEM_CLASS, s.id === active && NAV_ACTIVE_CLASS)}
                >
                  {s.label}
                  {badges?.[s.id] && <Tag tone="accent" className="ml-auto">{badges[s.id]}</Tag>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="border-t-2 border-sidebar-border px-[18px] py-3.5">
          <div className="truncate text-xs font-semibold">{userName}</div>
          <div className="mt-0.5 truncate text-[11px] text-sidebar-muted">{userOrg}</div>
          <div className="mt-2.5 flex items-center gap-2">
            <Button variant="ghost" size="sm" className="h-9 gap-2 px-2.5 text-xs" onClick={onSignOut}>
              <LogOut className="h-3.5 w-3.5" /> Sign out
            </Button>
            <NotificationCenter />
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phone: brand, section picker and sign-out in one strip. */}
        <div className="flex items-center gap-2 border-b-2 px-4 py-3 md:hidden print:hidden">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[11px] font-semibold uppercase tracking-[0.14em] text-sidebar-primary">{brandName}</div>
            <select
              aria-label="Section"
              className="mt-1 w-full border-2 border-border bg-background px-2 py-1.5 text-sm font-semibold"
              value={active}
              onChange={(e) => onSelect(e.target.value as EntitySectionId)}
            >
              {sections.map((s) => <option key={s.id} value={s.id}>{s.label}{badges?.[s.id] ? ` (${badges[s.id]})` : ""}</option>)}
            </select>
          </div>
          <NotificationCenter />
          <Button variant="ghost" size="icon" aria-label="Sign out" onClick={onSignOut}><LogOut className="h-4 w-4" /></Button>
        </div>
        <main className="flex-1 overflow-auto p-4 sm:px-7 sm:py-[22px]">{children}</main>
      </div>
    </div>
  );
}
