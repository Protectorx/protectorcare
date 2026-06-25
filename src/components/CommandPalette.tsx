import { useEffect, useState, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { getInstalledModules } from "@/lib/modules";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Search, ArrowRight, Users, Package, UserCheck, FolderKanban, Handshake, Contact, FileText, BookOpen } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { dbUntyped } from "@/integrations/supabase/db";

const entityIcons: Record<string, React.ElementType> = {
  Partner: Users,
  Product: Package,
  Employee: UserCheck,
  Project: FolderKanban,
  Deal: Handshake,
  Contact: Contact,
  Invoice: FileText,
  Knowledge: BookOpen,
};

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const { tenant, tenantId } = useAuth();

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

  const modules = useMemo(() => getInstalledModules(), []);

  // Global search via RPC
  const debouncedQuery = useDebounce(query, 300);

  const { data: searchResults = [] } = useQuery({
    queryKey: ["global_search", tenantId, debouncedQuery],
    queryFn: async () => {
      if (!tenantId || !debouncedQuery || debouncedQuery.length < 2) return [];
      const { data, error } = await dbUntyped.rpc("global_search", {
        _tenant_id: tenantId,
        _query: debouncedQuery,
        _limit: 20,
      });
      if (error) { console.error("Global search error:", error); return []; }
      return (data || []) as { entity_type: string; entity_id: string; title: string; subtitle: string | null; route: string }[];
    },
    enabled: !!tenantId && open && debouncedQuery.length >= 2,
    staleTime: 10000,
  });

  // Group results by entity_type
  const grouped = useMemo(() => {
    const map: Record<string, typeof searchResults> = {};
    for (const r of searchResults) {
      if (!map[r.entity_type]) map[r.entity_type] = [];
      map[r.entity_type].push(r);
    }
    return map;
  }, [searchResults]);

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

        {/* Search results */}
        {Object.entries(grouped).map(([type, items]) => {
          const Icon = entityIcons[type] || ArrowRight;
          return (
            <CommandGroup key={type} heading={type + "s"}>
              {items.map((item) => (
                <CommandItem key={`${type}-${item.entity_id}`} onSelect={() => goTo(item.route)} className="flex items-center gap-2">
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
