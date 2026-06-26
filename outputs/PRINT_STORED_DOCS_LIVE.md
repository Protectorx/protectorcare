# Print extended to compliance & client documents — live

Your push: *"we need to include all the compliance documents if user chose to print they can"* — done. Printing now covers all stored PDFs, not just the five server-rendered document types.

## What ships

Two new branches on `print-document` edge function:

| Type | Source table | Storage bucket | UI surface |
|---|---|---|---|
| `client_document` | `client_documents` | `files` | Client Management → Documents tab, Print icon next to Download on each uploaded row |
| `document_compliance` | `document_compliance` | `compliance-docs` | Client Management → Worker Docs, new Print column on each row that has a file |

Live in prod — `print-document` version **2** (id `61eb2d0b-348d-4c1d-8251-a161a028e653`, sha `0f88184a4edac664e018af5912292f932fd724c10163d110210be96345bf1a1a`), confirmed ACTIVE in `vdvjthiuabourrnhmgjr`.

## How the new branch works (vs. the rendered branches)

Rendered branches (`invoice`, `care_plan`, `incident_report`, `shift_report`, `client_profile`) pull rows from Postgres and emit A4 HTML. The hook wraps it in a Blob URL, opens a new tab, fires `window.print()`.

Stored branches (`client_document`, `document_compliance`) cannot re-render — the file is already a PDF in storage. So the edge function:

1. Loads the row scoped by `tenant_id` (defence layer 1).
2. Asserts the `file_path` starts with the tenant prefix or contains `/{tenantId}/` (defence layer 2 — catches a tampered row).
3. `storage.createSignedUrl(path, 600)` → 10-minute URL.
4. Writes a `print_jobs` audit row (same contract as rendered branches).
5. Returns `{ url, title }`.

Response shape is now a union: `{ html, title } | { url, title }`. Hook branches on which key is present — opens the URL in a new tab (browser's native PDF viewer handles print) or fires the Blob flow.

## Tenant isolation — three layers

Critical for stored docs because we're handing back a publicly-fetchable signed URL. Anyone who got the URL could read the file until it expires. So:

1. **Row filter** — `.eq("tenant_id", tenantId).maybeSingle()`. Wrong tenant → no row → `document_not_found_or_denied`.
2. **Path prefix check** — even if a row was tampered to point at another tenant's file, the path-prefix guard rejects it.
3. **Short TTL** — 10 minutes. A leaked log line goes stale before it's useful.

The audit row is written **before** the URL is returned. If audit fails, we still serve the URL but log the failure — the print isn't blocked, but it's surfaced.

## Files changed this round

- `supabase/functions/print-document/index.ts` — added `STORED_TABLES` map, `storedDocumentUrl()` function, two new switch cases, response union type. Deployed live.
- `src/hooks/use-print-document.ts` — extended `PrintableDocumentType` union, branched on `{url}` vs `{html}` response.
- `src/components/client-management/DocumentsTab.tsx` — Print icon next to Download on each uploaded row.
- `src/components/DocumentComplianceManager.tsx` — new Print column with icon on rows that have a `file_path`.

## Verify after refresh

Open Client Management:

1. **Documents tab** → upload a PDF if there isn't one → click the Print icon → new tab opens with the PDF → use the PDF viewer's Print button.
2. **Worker Docs** → find a compliance doc with a file (e.g. Police Check, First Aid cert) → click Print icon → same flow.
3. Check audit trail:
   ```sql
   SELECT created_at, document_type, document_title, user_id
   FROM print_jobs
   WHERE document_type IN ('client_document', 'document_compliance')
   ORDER BY created_at DESC
   LIMIT 10;
   ```
   Should see fresh rows.

## Print coverage — final

All 7 document types now have a working UI Print entry point:

- `invoice` — Finance → Invoices
- `care_plan` — Client Management → Care Plans
- `incident_report` — Client Management → Incidents
- `shift_report` — Client Management → Shifts (completed only)
- `client_profile` — Client Management → Clients
- `client_document` — Client Management → Documents (**new**)
- `document_compliance` — Client Management → Worker Docs (**new**)

That covers every document a tenant user would have practical reason to print. Payslips remain on the separate `generate-payslip` function with its own signature/audit contract — wiring them through this hook would require harmonising those audit requirements, which is its own piece of work.
