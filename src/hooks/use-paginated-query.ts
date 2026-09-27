import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

interface PaginationOptions {
  pageSize?: number;
  orderBy?: string;
  ascending?: boolean;
  softDelete?: boolean;
  select?: string;
}

export function usePaginatedQuery<T = any>(
  queryKey: string,
  tableName: string,
  options: PaginationOptions = {}
) {
  const { pageSize = 25, orderBy = "created_at", ascending = false, softDelete = true, select = "*" } = options;
  const { tenant } = useAuth();
  const [page, setPage] = useState(0);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: [queryKey, page, pageSize],
    queryFn: async () => {
      let query = supabase
        .from(tableName as any)
        .select(select, { count: "exact" })
        .order(orderBy, { ascending })
        .range(page * pageSize, (page + 1) * pageSize - 1);

      if (softDelete) {
        query = query.is("deleted_at", null);
      }

      const { data, error, count } = await query;
      if (error) throw error;
      return { rows: (data || []) as T[], totalCount: count || 0 };
    },
    enabled: !!tenant,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });

  const totalPages = Math.ceil((data?.totalCount || 0) / pageSize);

  return {
    data: data?.rows || [],
    totalCount: data?.totalCount || 0,
    page,
    totalPages,
    pageSize,
    isLoading,
    isFetching,
    setPage,
    nextPage: () => setPage((p) => Math.min(p + 1, totalPages - 1)),
    prevPage: () => setPage((p) => Math.max(p - 1, 0)),
    hasNextPage: page < totalPages - 1,
    hasPrevPage: page > 0,
  };
}
