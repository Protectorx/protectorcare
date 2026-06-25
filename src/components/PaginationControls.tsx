import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight } from "lucide-react";

interface PaginationControlsProps {
  page: number;
  totalPages: number;
  totalCount: number;
  pageSize: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
  nextPage: () => void;
  prevPage: () => void;
  isFetching?: boolean;
}

export function PaginationControls({
  page, totalPages, totalCount, pageSize,
  hasNextPage, hasPrevPage, nextPage, prevPage, isFetching,
}: PaginationControlsProps) {
  if (totalPages <= 1) return null;

  const from = page * pageSize + 1;
  const to = Math.min((page + 1) * pageSize, totalCount);

  return (
    <div className="flex items-center justify-between pt-4">
      <span className="text-sm text-muted-foreground">
        {from}–{to} of {totalCount}
      </span>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={prevPage} disabled={!hasPrevPage || isFetching}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="text-sm text-muted-foreground">
          Page {page + 1} of {totalPages}
        </span>
        <Button variant="outline" size="sm" onClick={nextPage} disabled={!hasNextPage || isFetching}>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
