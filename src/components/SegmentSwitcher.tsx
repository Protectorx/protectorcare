import { Layers } from "lucide-react";
import { useActiveSegment } from "@/contexts/ActiveSegmentContext";
import { SEGMENT_LABELS, type CareSegment } from "@/hooks/use-tenant-capabilities";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";

export function SegmentSwitcher() {
  const { activeSegment, setActiveSegment, availableSegments, hasMultiple } = useActiveSegment();
  if (!hasMultiple || !activeSegment) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 text-xs font-medium text-foreground hover:bg-muted transition-colors"
          aria-label="Switch active care segment"
        >
          <Layers className="h-3 w-3" />
          {SEGMENT_LABELS[activeSegment]}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuLabel>Active care segment</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {availableSegments.map((seg: CareSegment) => (
          <DropdownMenuItem
            key={seg}
            onClick={() => setActiveSegment(seg)}
            className="flex items-center justify-between"
          >
            {SEGMENT_LABELS[seg]}
            {seg === activeSegment && (
              <Badge variant="secondary" className="text-[10px]">
                Active
              </Badge>
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
