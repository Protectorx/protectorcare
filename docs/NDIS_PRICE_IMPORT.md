# NDIS price catalogue import

The NDIA does not publish a public API for the Pricing Arrangements & Price Limits (PAPL) catalogue. Providers download the CSV from the NDIS website each financial year and import it.

## Current status (as of 26 June 2026)

- **2026/27 NDIS Pricing Schedule** — published as PDF + xlsx on the NDIS website 25 June 2026. The full PAPL document and a new Support Catalogue have not yet been released.
- **CSV export** — historically released alongside the price schedule; check the [NDIS pricing arrangements page](https://www.ndis.gov.au/providers/pricing-arrangements/pricing-updates) and download "NDIS Support Catalogue YYYY-YY.csv" once it appears.
- Recommended: import the moment the CSV is available — don't wait for the rules document. Pricing is what claims need.

## Procedure (operator)

1. Download `NDIS-Support-Catalogue-2026-27.csv` (or whatever NDIA names it) from the NDIS website.
2. Sign in to the app as a `company_admin`.
3. Open the dev tools console (one-shot) and invoke the existing edge function:
   ```js
   const csv = await (await fetch('/path/to/your/downloaded.csv')).text();
   await window.supabase.functions.invoke('fetch-ndis-price-guide', {
     body: { csv_data: csv }
   });
   ```
   Or use a small UI button — see "UI wiring" below.
4. The function parses the CSV, prefixes any CSV-injection cells (`=+-@`) with `'`, caps at 5 MiB / 50,000 rows, and writes rows into `ndis_price_guide` with `review_status='active'` *and* `source='ndis_official'`. It uses the tenant_id from the caller's profile — never trust the body.
5. Open the existing **Finance → NDIS prices** view to spot-check.

## UI wiring (optional but recommended)

Drop a button into the existing finance settings page:

```tsx
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button, Input } from "@/components/ui";
import { toast } from "sonner";

export function NdisPriceImportButton() {
  const [busy, setBusy] = useState(false);
  return (
    <Input
      type="file"
      accept=".csv"
      disabled={busy}
      onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        setBusy(true);
        try {
          const csv_data = await f.text();
          const { data, error } = await supabase.functions.invoke(
            "fetch-ndis-price-guide",
            { body: { csv_data } },
          );
          if (error) throw error;
          toast.success(`Imported ${data?.imported ?? "?"} NDIS prices.`);
        } catch (err: any) {
          toast.error("Import failed", { description: err.message });
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}
```

(The edge function is already hardened — auth required, tenant from JWT, size/row caps, formula-injection defang, scrubbed error responses.)

## When to import

- **1 July each year**: new PAPL takes effect on the first business day of July. Don't quote or claim against the new prices before this date.
- **Mid-year corrections**: NDIA occasionally republishes the CSV with corrections. Re-import; the table is versioned by `effective_from` / `effective_to` so the engine picks the right row for the service date.

## Verification after import

```sql
SELECT
  effective_from,
  COUNT(*) AS rows
FROM public.ndis_price_guide
WHERE tenant_id = '<your-tenant-id>'
  AND review_status = 'active'
GROUP BY effective_from
ORDER BY effective_from DESC;
```

Expected for FY26-27: ~6,000 rows once the full PAPL ships.
