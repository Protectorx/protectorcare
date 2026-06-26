import { useState, useRef, useEffect, useCallback } from "react";
import { Search, Loader2, Users, Package, Briefcase, FileText, BookOpen, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useNavigate } from "react-router-dom";

interface SearchResult {
  entity_type: string;
  entity_id: string;
  title: string;
  subtitle: string | null;
  route: string;
}

const ENTITY_ICONS: Record<string, React.ElementType> = {
  Partner: Users,
  Product: Package,
  Employee: Users,
  Project: Briefcase,
  Deal: Briefcase,
  Contact: Users,
  Invoice: FileText,
  Knowledge: BookOpen,
};

export function GlobalSearch() {
  const { tenant } = useAuth();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();

  const search = useCallback(
    async (q: string) => {
      if (!q.trim() || !tenant?.id) {
        setResults([]);
        return;
      }
      setIsLoading(true);
      setError(null);
      try {
        const { data, error: rpcError } = await supabase.rpc("global_search", {
          _tenant_id: tenant.id,
          _query: q.trim(),
          _limit: 10,
        });
        if (rpcError) {
          // RPC error - most likely the function isn't deployed or the
          // signature changed. Surface to the user so they don't see
          // "No results" forever and assume search works.
          console.error("global_search RPC failed:", rpcError);
          setError("Search is temporarily unavailable.");
          setResults([]);
        } else {
          setResults((data as SearchResult[]) || []);
        }
      } catch (e) {
        console.error("global_search threw:", e);
        setError("Search is temporarily unavailable.");
        setResults([]);
      } finally {
        setIsLoading(false);
      }
    },
    [tenant?.id]
  );

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!query.trim()) {
      setResults([]);
      return;
    }
    debounceRef.current = setTimeout(() => search(query), 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, search]);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleSelect = (result: SearchResult) => {
    navigate(result.route);
    setIsOpen(false);
    setQuery("");
    setResults([]);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setIsOpen(false);
      inputRef.current?.blur();
    }
  };

  const grouped = results.reduce<Record<string, SearchResult[]>>((acc, r) => {
    (acc[r.entity_type] = acc[r.entity_type] || []).push(r);
    return acc;
  }, {});

  return (
    <div ref={containerRef} className="relative">
      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
      <Input
        ref={inputRef}
        placeholder="Search modules, records..."
        className="pl-9 w-72 h-9 bg-muted border-0 focus-visible:ring-1"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIsOpen(true);
        }}
        onFocus={() => query.trim() && setIsOpen(true)}
        onKeyDown={handleKeyDown}
      />
      {query && (
        <button
          onClick={() => { setQuery(""); setResults([]); setIsOpen(false); }}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}

      {isOpen && (query.trim().length > 0) && (
        <div className="absolute top-full left-0 mt-1 w-80 bg-popover border border-border rounded-lg shadow-lg z-50 max-h-80 overflow-auto">
          {isLoading ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          ) : error ? (
            <p className="text-sm text-destructive text-center py-6">{error}</p>
          ) : results.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No results found</p>
          ) : (
            Object.entries(grouped).map(([type, items]) => {
              const Icon = ENTITY_ICONS[type] || FileText;
              return (
                <div key={type}>
                  <div className="px-3 py-1.5 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider bg-muted/50">
                    {type}s
                  </div>
                  {items.map((item) => (
                    <button
                      key={item.entity_id}
                      onClick={() => handleSelect(item)}
                      className="flex items-center gap-3 w-full px-3 py-2 text-left hover:bg-muted transition-colors"
                    >
                      <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium truncate">{item.title}</p>
                        {item.subtitle && (
                          <p className="text-xs text-muted-foreground truncate">{item.subtitle}</p>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
