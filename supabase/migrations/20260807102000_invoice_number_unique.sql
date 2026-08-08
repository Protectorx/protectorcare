-- Audit fix #4 (backstop half): invoice numbers must be unique per tenant.
--
-- Three TS billing files generated numbers from count(*) with a destructuring bug that pinned
-- every invoice at -0001, and nothing objected because invoice_number had only a plain index.
-- The generators are fixed (they now draw from the invoice_counters sequence shared with
-- server-side billing), and this constraint makes any future regression fail loudly at insert
-- instead of silently corrupting NDIS claim reconciliation and accounting exports.
--
-- Soft-deleted invoices are excluded: a voided invoice's number may be reissued by an import,
-- and history should not block current numbering. The invoices table has no duplicate live
-- numbers at the time of this migration (verified: the table is empty in production).
create unique index if not exists invoices_tenant_number_live_uq
  on public.invoices (tenant_id, invoice_number)
  where deleted_at is null;
