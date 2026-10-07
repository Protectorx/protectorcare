// Web worker portal → Profile: the worker's tax file number declaration.
import { useState } from "react";
import { Landmark, Loader2 } from "lucide-react";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { TaxDeclarationForm } from "@/components/worker/TaxDeclarationForm";
import { useMyTaxDeclaration, useSubmitMyTax } from "@/hooks/use-worker-readiness";
import { taxSummary } from "@/lib/worker-readiness";

export function WorkerTaxCard({ defaultName }: { defaultName?: string | null }) {
  const { data, isLoading, isError, refetch, isFetching } = useMyTaxDeclaration();
  const save = useSubmitMyTax();
  const [open, setOpen] = useState(false);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2"><Landmark className="h-4 w-4" /> Tax declaration</CardTitle>
        <p className="text-xs text-muted-foreground">Decides how much tax comes out of your pay. A new declaration replaces the old one from your next pay run.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? <Loader2 className="h-4 w-4 animate-spin" />
          : isError ? (
            <div className="flex items-center justify-between gap-3 text-sm">
              <span>Couldn’t load your tax declaration.</span>
              <Button size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>Try again</Button>
            </div>
          ) : data ? (
            <p className="text-sm"><span className="font-medium">{taxSummary(data)}</span>
              <span className="block text-xs text-muted-foreground">Signed by {data.signed_name} on {format(parseISO(data.declared_at), "d MMM yyyy")}</span></p>
          ) : (
            <p className="text-sm text-warning-emphasis">No tax file number declaration yet — complete it before your first pay.</p>
          )}
        {!isLoading && !isError && (open || !data ? (
          <div className="max-w-md"><TaxDeclarationForm defaultName={defaultName} pending={save.isPending} onSubmit={(f) => save.mutate(f, { onSuccess: () => setOpen(false) })} /></div>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Make a new declaration</Button>
        ))}
      </CardContent>
    </Card>
  );
}
