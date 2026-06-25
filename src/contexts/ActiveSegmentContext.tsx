import { createContext, useContext, useEffect, useMemo, useState, ReactNode } from "react";
import { useTenantCapabilities, type CareSegment } from "@/hooks/use-tenant-capabilities";

const STORAGE_KEY = "protectorcare.activeSegment";

interface ActiveSegmentContextType {
  activeSegment: CareSegment | null;
  setActiveSegment: (segment: CareSegment) => void;
  availableSegments: CareSegment[];
  hasMultiple: boolean;
}

const ActiveSegmentContext = createContext<ActiveSegmentContextType | undefined>(undefined);

export function ActiveSegmentProvider({ children }: { children: ReactNode }) {
  const { availableSegments, hasMultiple, isLoading } = useTenantCapabilities();
  const [activeSegment, setActiveSegmentState] = useState<CareSegment | null>(() => {
    if (typeof window === "undefined") return null;
    const stored = window.localStorage.getItem(STORAGE_KEY) as CareSegment | null;
    return stored;
  });

  // Reconcile stored segment with the tenant's currently-enabled segments.
  useEffect(() => {
    if (isLoading) return;
    if (availableSegments.length === 0) {
      setActiveSegmentState(null);
      return;
    }
    if (!activeSegment || !availableSegments.includes(activeSegment)) {
      const fallback = availableSegments[0];
      setActiveSegmentState(fallback);
      try {
        window.localStorage.setItem(STORAGE_KEY, fallback);
      } catch {
        /* ignore */
      }
    }
  }, [availableSegments, activeSegment, isLoading]);

  const setActiveSegment = (segment: CareSegment) => {
    setActiveSegmentState(segment);
    try {
      window.localStorage.setItem(STORAGE_KEY, segment);
    } catch {
      /* ignore */
    }
  };

  const value = useMemo(
    () => ({ activeSegment, setActiveSegment, availableSegments, hasMultiple }),
    [activeSegment, availableSegments, hasMultiple]
  );

  return <ActiveSegmentContext.Provider value={value}>{children}</ActiveSegmentContext.Provider>;
}

export function useActiveSegment(): ActiveSegmentContextType {
  const ctx = useContext(ActiveSegmentContext);
  if (!ctx) {
    // Safe fallback: if a component renders outside the provider, behave as a single-segment NDIS tenant.
    return {
      activeSegment: "ndis",
      setActiveSegment: () => {},
      availableSegments: ["ndis"],
      hasMultiple: false,
    };
  }
  return ctx;
}
