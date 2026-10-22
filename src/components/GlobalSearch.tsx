/**
 * Header global search: modules first (synchronous, filtered to what this user may open), then
 * records via the RLS-scoped global_search(_q, _limit) RPC (debounced, stale requests aborted).
 *
 * Keyboard: Up/Down move the highlight, Enter opens the highlighted result (default: first),
 * Escape closes. RPC failure is surfaced as a visible line under the module results (and logged)
 * instead of masquerading as "No results".
 *
 * Phones (below the `sm` breakpoint): the header has no room for a 288px input next to the bell and
 * the account menu (at 412px it pushed both off-screen and made every page scroll sideways), so the
 * header shows a search icon instead. Tapping it opens the same search as a full-width bar over the
 * header; it closes on Escape, the close button, a tap outside, or choosing a result.
 */
import { useState, useRef, useEffect, useMemo } from "react";
import { Search, Loader2, X, Users, UserCircle, ClipboardList, FileText, type LucideIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { useComplianceDocsAccess } from "@/hooks/useComplianceDocsAccess";
import { searchModules } from "@/lib/search/module-search";
import {
  MIN_RECORD_QUERY,
  groupRecordHits,
  isAbortError,
  prepareRecordQuery,
  searchRecords,
  type RecordHit,
} from "@/lib/search/record-search";

const DEBOUNCE_MS = 250;
const MODULE_LIMIT = 6;
const RECORD_LIMIT = 20;

const KIND_ICONS: Record<string, LucideIcon> = {
  client: Users,
  employee: UserCircle,
  care_plan: ClipboardList,
  invoice: FileText,
};

interface SearchItem {
  key: string;
  title: string;
  subtitle: string | null;
  route: string;
  icon: LucideIcon;
}

interface SearchGroup {
  label: string;
  /** Index of this group's first item in the flat, keyboard-navigable list. */
  start: number;
  items: SearchItem[];
}

type RecordStatus = "idle" | "loading" | "ready" | "error";

export function GlobalSearch() {
  const navigate = useNavigate();
  const { tenant, tenantId, roles, isReadOnly } = useAuth();
  const { isModuleEnabled } = useTenantModules();
  // Already fetched (and cached) by the sidebar for the same user, so this costs nothing extra.
  const { eligible: canSeeComplianceDocs } = useComplianceDocsAccess();

  const [query, setQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  /** Phones only: the full-width search bar over the header is showing. */
  const [mobileOpen, setMobileOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [records, setRecords] = useState<RecordHit[]>([]);
  const [recordStatus, setRecordStatus] = useState<RecordStatus>("idle");

  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);

  const trimmed = query.trim();
  const recordQuery = prepareRecordQuery(query);
  const isPlatformTenant = !!tenant?.is_platform;

  // Modules: synchronous, filtered to what this user may actually open (mirrors the sidebar).
  const moduleMatches = useMemo(
    () => searchModules(trimmed, { isModuleEnabled, roles, isReadOnly, isPlatformTenant, canSeeComplianceDocs }, MODULE_LIMIT),
    [trimmed, isModuleEnabled, roles, isReadOnly, isPlatformTenant, canSeeComplianceDocs],
  );

  // Records: debounced RPC; the in-flight request is aborted and its response discarded on change.
  useEffect(() => {
    if (!tenantId || recordQuery.length < MIN_RECORD_QUERY) {
      setRecords([]);
      setRecordStatus("idle");
      return;
    }
    setRecordStatus("loading");
    const seq = ++requestSeq.current;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const hits = await searchRecords(recordQuery, { limit: RECORD_LIMIT, signal: controller.signal });
        if (seq !== requestSeq.current || controller.signal.aborted) return;
        setRecords(hits);
        setRecordStatus("ready");
      } catch (e) {
        if (isAbortError(e) || seq !== requestSeq.current) return;
        console.error("global_search RPC failed:", e);
        setRecords([]);
        setRecordStatus("error");
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [recordQuery, tenantId]);

  // Flat, keyboard-navigable list: modules first, then record groups.
  const groups = useMemo<SearchGroup[]>(() => {
    const out: SearchGroup[] = [];
    let n = 0;
    if (moduleMatches.length) {
      const items = moduleMatches.map(({ module }) => ({
        key: `module:${module.id}`,
        title: module.name,
        subtitle: module.description,
        route: module.route,
        icon: module.icon,
      }));
      out.push({ label: "Modules", start: n, items });
      n += items.length;
    }
    for (const g of groupRecordHits(records)) {
      const items = g.items.map((r) => ({
        key: `${r.kind}:${r.id}`,
        title: r.title,
        subtitle: r.subtitle,
        route: r.route,
        icon: KIND_ICONS[r.kind] ?? FileText,
      }));
      out.push({ label: g.label, start: n, items });
      n += items.length;
    }
    return out;
  }, [moduleMatches, records]);
  const items = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  // Highlight follows the query (reset to the first result) and stays in bounds as results arrive.
  useEffect(() => setActiveIndex(0), [trimmed]);
  useEffect(() => {
    if (activeIndex > items.length - 1) setActiveIndex(Math.max(0, items.length - 1));
  }, [items.length, activeIndex]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, items.length]);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setMobileOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // The phone search bar opens straight into typing.
  useEffect(() => {
    if (mobileOpen) inputRef.current?.focus();
  }, [mobileOpen]);

  const clear = () => {
    setQuery("");
    setRecords([]);
    setRecordStatus("idle");
    setIsOpen(false);
  };

  const closeMobile = () => {
    setIsOpen(false);
    setMobileOpen(false);
  };

  const select = (item: SearchItem) => {
    navigate(item.route);
    clear();
    setMobileOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setIsOpen(true);
        setActiveIndex((i) => Math.min(i + 1, Math.max(0, items.length - 1)));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIndex((i) => Math.max(i - 1, 0));
        break;
      case "Home":
        if (items.length) { e.preventDefault(); setActiveIndex(0); }
        break;
      case "End":
        if (items.length) { e.preventDefault(); setActiveIndex(items.length - 1); }
        break;
      case "Enter": {
        if (!isOpen) { if (trimmed) setIsOpen(true); break; }
        const item = items[activeIndex];
        if (item) { e.preventDefault(); select(item); }
        break;
      }
      case "Escape":
        e.preventDefault();
        setIsOpen(false);
        setMobileOpen(false);
        inputRef.current?.blur();
        break;
    }
  };

  const showPanel = isOpen && trimmed.length > 0;
  const activeId = items[activeIndex] ? `global-search-opt-${activeIndex}` : undefined;
  const nothingFound = items.length === 0 && recordStatus !== "loading" && recordStatus !== "error";

  return (
    <>
      {/* Phones: an icon in the header; the search itself opens as a bar over the header. */}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn("h-8 w-8 sm:hidden", mobileOpen && "hidden")}
        aria-label="Search modules and records"
        title="Search"
        aria-expanded={mobileOpen}
        onClick={() => setMobileOpen(true)}
        data-testid="global-search-open"
      >
        <Search className="h-4 w-4" />
      </Button>
      <div
        ref={containerRef}
        data-testid="global-search"
        data-mobile-open={mobileOpen || undefined}
        className={cn(
          "relative",
          mobileOpen
            ? "fixed inset-x-0 top-0 z-50 flex h-14 items-center gap-2 border-b-2 bg-background px-3 sm:relative sm:inset-auto sm:z-auto sm:block sm:h-auto sm:border-b-0 sm:bg-transparent sm:px-0"
            : "hidden sm:block",
        )}
      >
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            ref={inputRef}
            role="combobox"
            aria-expanded={showPanel}
            aria-controls="global-search-listbox"
            aria-activedescendant={showPanel ? activeId : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder="Search modules, records..."
            className="pl-9 pr-8 w-full sm:w-56 lg:w-72 h-9 bg-muted border-0 focus-visible:ring-1"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIsOpen(true);
            }}
            onFocus={() => trimmed && setIsOpen(true)}
            onKeyDown={handleKeyDown}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={clear}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {mobileOpen && (
          <Button type="button" variant="ghost" size="sm" className="h-9 shrink-0 px-2 sm:hidden" onClick={closeMobile}>
            Close
          </Button>
        )}

        {showPanel && (
          <div
            id="global-search-listbox"
            ref={listRef}
            role="listbox"
            aria-label="Search results"
            className="absolute top-full left-0 mt-1 w-full max-h-[70vh] sm:w-80 sm:max-h-80 bg-popover text-popover-foreground border border-border shadow-md z-50 overflow-auto"
          >
            {groups.map((group) => (
              <div key={group.label} role="group" aria-label={group.label}>
                <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground bg-muted/50">
                  {group.label}
                </div>
                {group.items.map((item, j) => {
                  const i = group.start + j;
                  const active = i === activeIndex;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.key}
                      id={`global-search-opt-${i}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-index={i}
                      // Keep focus in the input so arrow keys keep working after a hover/click.
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(i)}
                      onClick={() => select(item)}
                      className={cn(
                        "flex items-center gap-3 w-full px-3 py-2 text-left transition-colors",
                        active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                      )}
                    >
                      <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium truncate">{item.title}</p>
                        {item.subtitle && <p className="text-xs text-muted-foreground truncate">{item.subtitle}</p>}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}

            {recordStatus === "loading" && (
              <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Searching records...
              </div>
            )}
            {recordStatus === "error" && (
              <p role="status" className="px-3 py-2 text-xs text-destructive border-t border-border">
                Record search unavailable
              </p>
            )}
            {nothingFound && (
              <p className="text-sm text-muted-foreground text-center py-6">{`No matches for '${trimmed}'`}</p>
            )}
          </div>
        )}
      </div>
    </>
  );
}
