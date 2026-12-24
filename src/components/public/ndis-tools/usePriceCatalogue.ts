import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { buildFamilies, fetchPriceCatalogue, type CatalogueItem } from "@/lib/ndis-price-catalogue";

/** The current NDIS price list, from the API's public endpoint. Kept for ten minutes, as the API keeps it, so a new
 *  price list (1 July, or a mid-year change) shows within minutes. */
export function usePriceCatalogue() {
  const query = useQuery({
    queryKey: ["ndis-price-catalogue"],
    queryFn: () => fetchPriceCatalogue(),
    staleTime: 10 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const catalogue = query.data;
  const derived = useMemo(() => {
    if (!catalogue) return null;
    const byNumber = new Map<string, CatalogueItem>(catalogue.items.map((i) => [i.itemNumber, i]));
    return { byNumber, families: buildFamilies(catalogue.items) };
  }, [catalogue]);
  return { ...query, catalogue, byNumber: derived?.byNumber, families: derived?.families };
}
