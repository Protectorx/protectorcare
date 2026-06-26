# Printer Integration Guide — ProtectorCare

## Overview

Four files are included in `src/`:

| File | Purpose |
|---|---|
| `src/components/print/PrintButton.tsx` | Drop-in print button for any view |
| `src/components/print/PrintPreviewModal.tsx` | Optional preview-before-print modal |
| `src/hooks/usePrint.ts` | Hook encapsulating print + preview logic |
| `src/components/print/PrinterSettingsPanel.tsx` | Settings page panel for managing printer records |

---

## Prerequisites

### 1. Supabase `print_jobs` table

Run this migration once in your Supabase SQL editor or via the CLI:

```sql
create table if not exists public.print_jobs (
  id            uuid primary key default gen_random_uuid(),
  document_type text        not null,
  document_id   text        not null,
  document_title text,
  printed_by    uuid        references auth.users(id),
  printed_at    timestamptz not null default now(),
  created_at    timestamptz not null default now()
);

alter table public.print_jobs enable row level security;

-- Only authenticated users can insert / read their own jobs
create policy "Users can insert print jobs"
  on public.print_jobs for insert
  to authenticated
  with check (printed_by = auth.uid());

create policy "Users can view their own print jobs"
  on public.print_jobs for select
  to authenticated
  using (printed_by = auth.uid());
```

### 2. Supabase `tenant_printer_settings` table

```sql
create table if not exists public.tenant_printer_settings (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid references auth.users(id),
  display_name text        not null,
  location     text,
  paper_size   text        not null default 'A4',
  is_default   boolean     not null default false,
  created_at   timestamptz not null default now()
);

alter table public.tenant_printer_settings enable row level security;

create policy "Tenant members can manage printer settings"
  on public.tenant_printer_settings for all
  to authenticated
  using (true)
  with check (true);
```

> Adjust the RLS policies to match your existing tenant/organisation model.

---

## Standard import

All components use:

```tsx
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
```

These match the standard Lovable project layout. If your Supabase client lives at a different path, do a find-replace on `@/integrations/supabase/client`.

---

## Usage: PrintButton

### Basic import

```tsx
import { PrintButton } from "@/components/print/PrintButton";
```

### Invoices

Find your invoice detail/list component (e.g. `src/pages/Invoices.tsx` or similar) and add:

```tsx
// Inside the invoice row or detail card:
<PrintButton
  documentType="invoice"
  documentId={invoice.id}
  label="Print Invoice"
/>

// Icon-only variant (good for table rows):
<PrintButton
  documentType="invoice"
  documentId={invoice.id}
  iconOnly
  size="icon"
  variant="ghost"
/>
```

### Care Plans

```tsx
<PrintButton
  documentType="care_plan"
  documentId={plan.id}
  label="Print Care Plan"
/>
```

### Incident Reports

```tsx
<PrintButton
  documentType="incident_report"
  documentId={incident.id}
  label="Print Report"
/>
```

### Shift Reports

```tsx
<PrintButton
  documentType="shift_report"
  documentId={shift.id}
  label="Print Shift Report"
/>
```

### Client Profile

```tsx
<PrintButton
  documentType="client_profile"
  documentId={client.id}
  label="Print Profile"
/>
```

### Payslips

Payslips call the existing `generate-payslip` function automatically — just use `documentType="payslip"`:

```tsx
<PrintButton
  documentType="payslip"
  documentId={entry.id}
  label="Print Payslip"
/>
```

---

## Usage: Print with Preview (usePrint hook)

When you want the user to see the document before the print dialog opens:

```tsx
import { usePrint } from "@/hooks/usePrint";
import { PrintPreviewModal } from "@/components/print/PrintPreviewModal";

export function InvoiceDetail({ invoice }) {
  const { printWithPreview, loading, previewState, confirmPrint, closePreview } = usePrint();

  return (
    <>
      <Button
        onClick={() => printWithPreview("invoice", invoice.id)}
        disabled={loading}
      >
        {loading ? "Loading…" : "Preview & Print"}
      </Button>

      <PrintPreviewModal
        open={previewState.open}
        html={previewState.html}
        title={previewState.title}
        onPrint={confirmPrint}
        onClose={closePreview}
      />
    </>
  );
}
```

---

## Usage: PrinterSettingsPanel (Settings page)

Find your Settings page (e.g. `src/pages/Settings.tsx`) and add the panel inside the relevant tab or section:

```tsx
import { PrinterSettingsPanel } from "@/components/print/PrinterSettingsPanel";

// Inside your Settings component:
<PrinterSettingsPanel />
```

If your Settings page uses tabs (e.g. shadcn `<Tabs>`):

```tsx
<TabsContent value="printers">
  <PrinterSettingsPanel />
</TabsContent>
```

And add the corresponding trigger:

```tsx
<TabsTrigger value="printers">Printers</TabsTrigger>
```

---

## PrintButton props reference

| Prop | Type | Default | Description |
|---|---|---|---|
| `documentType` | `PrintDocumentType` | required | Type of document to print |
| `documentId` | `string` | required | Database ID of the document |
| `variant` | shadcn Button variant | `"outline"` | Visual style of the button |
| `size` | shadcn Button size | `"sm"` | Size of the button |
| `label` | `string` | `"Print"` | Button text |
| `className` | `string` | — | Extra Tailwind classes |
| `iconOnly` | `boolean` | `false` | Show only the printer icon |
| `onBeforePrint` | `() => void` | — | Callback fired before popup opens |

---

## How printing works

1. User clicks **Print** → edge function is invoked → returns `{ html, title }`.
2. A new browser popup is opened via `window.open()`.
3. The HTML is written into the popup and `window.print()` is called automatically.
4. The browser's native print dialog appears — the user selects their printer and prints.
5. A record is written to `print_jobs` in the background (non-blocking).

**Popup blocked?** If the browser blocks the popup, a toast explains how to allow popups for the site. There is no silent failure.

---

## Troubleshooting

| Issue | Fix |
|---|---|
| "print-document failed" error | Check the edge function is deployed: `supabase functions list` |
| Popup opens but is blank | Ensure the edge function returns valid HTML in `data.html` |
| `print_jobs` insert fails silently | Check RLS policies — the logged-in user must be in `auth.users` |
| toast not showing | Confirm `<Toaster />` from `sonner` is mounted in `App.tsx` |
