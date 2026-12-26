import { useEffect, useState, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { getInstalledModules } from "@/lib/modules";
import { moduleOpensFor } from "@/lib/module-visibility";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { useComplianceDocsAccess } from "@/hooks/useComplianceDocsAccess";
import { isDevBypass } from "@/components/ProtectedRoute";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Search, ArrowRight, Users, UserCheck, FileText, ClipboardList } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { groupRecordHits, searchRecords, type RecordHit } from "@/lib/search/record-search";

// Record kinds returned by public.global_search(_q, _limit) — the SECURITY INVOKER search that
// replaced the old DEFINER overload (which took a client-supplied tenant id and never searched
// clients or care plans). See supabase/migrations/20260923120000_global_search.sql.
const entityIcons: Record<string, React.ElementType> = {
  client: Users,
  employee: UserCheck,
  care_plan: ClipboardList,
  invoice: FileText,
};

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const { tenant, tenantId, roles, isReadOnly } = useAuth();
  const { isModuleEnabled } = useTenantModules();
  const { eligible: canSeeComplianceDocs } = useComplianceDocsAccess();

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, []);

  // Only modules whose page opens for this login, by the sidebar's rule (Q62): listing every installed module offered a
  // viewer Payroll, Monitoring and the rest, and choosing one bounced them to the dashboard. PRTCAS-only modules are
  // for PRTCAS operators (a platform_admin, or an admin of the platform organisation).
  const devBypass = isDevBypass();
  const prtcasView = devBypass || roles.includes("platform_admin")
    || (!!tenant?.is_platform && roles.includes("company_admin"));
  const modules = useMemo(
    () => getInstalledModules().filter((m) =>
      moduleOpensFor(m, { roles, isReadOnly, devBypass, isModuleEnabled, prtcasView, canSeeComplianceDocs: !!canSeeComplianceDocs })),
    [roles, isReadOnly, devBypass, isModuleEnabled, prtcasView, canSeeComplianceDocs],
  );

  // Global search via RPC
  const debouncedQuery = useDebounce(query, 300);

  const { data: searchResults = [], isError: searchFailed } = useQuery<RecordHit[]>({
    queryKey: ["global_search", tenantId, debouncedQuery],
    queryFn: async ({ signal }) => {
      if (!tenantId || !debouncedQuery || debouncedQuery.length < 2) return [];
      try {
        return await searchRecords(debouncedQuery, { limit: 20, signal });
      } catch (e) {
        console.error("Global search error:", e);
        throw e;
      }
    },
    enabled: !!tenantId && open && debouncedQuery.length >= 2,
    staleTime: 10000,
    retry: false,
  });

  // Group results by kind in a stable display order (clients, staff, care plans, invoices).
  const grouped = useMemo(() => groupRecordHits(searchResults), [searchResults]);

  const goTo = (path: string) => {
    setOpen(false);
    setQuery("");
    navigate(path);
  };

  return (
    <CommandDialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setQuery(""); }}>
      <CommandInput
        placeholder="Search anything… modules, customers, invoices (⌘K)"
        value={query}
        onValueChange={setQuery}
      />
      <CommandList>
        <CommandEmpty>No results found.</CommandEmpty>

        {searchFailed && (
          <div className="px-3 py-2 text-xs text-destructive" role="status">Record search unavailable — modules still work.</div>
        )}

        {/* Search results */}
        {grouped.map(({ kind: type, label, items }) => {
          const Icon = entityIcons[type] || ArrowRight;
          return (
            <CommandGroup key={type} heading={label}>
              {items.map((item) => (
                <CommandItem key={`${type}-${item.id}`} onSelect={() => goTo(item.route)} className="flex items-center gap-2">
                  <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
                  <span className="truncate">{item.title}</span>
                  {item.subtitle && (
                    <span className="text-xs text-muted-foreground ml-auto truncate max-w-[140px]">{item.subtitle}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          );
        })}

        {/* Module navigation (shown when no search query or as fallback) */}
        {debouncedQuery.length < 2 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Navigation">
              {modules.map((m) => (
                <CommandItem key={m.id} onSelect={() => goTo(m.route)} className="flex items-center gap-2">
                  <m.icon className="h-4 w-4 text-muted-foreground" />
                  <span>{m.name}</span>
                  <span className="text-xs text-muted-foreground ml-auto">{m.description}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}

function useDebounce(value: string, delay: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}
