// Business compliance documents (20261114120000_entity_document_verification_guard): the server now refuses a
// member's row whose new file is not an uploaded object in subcontractor-docs/<entity>/. DocRow uploads every new
// file there, so it must also name that bucket on the row: the e-signed agreement row names 'files', and replacing
// it with an upload used to leave the bucket 'files' with a subcontractor-docs path (PRTCAS could not open it; the
// server now refuses it). A save without a new file keeps the row's bucket and path.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { upload, writes } = vi.hoisted(() => ({
  upload: vi.fn((..._a: unknown[]) => Promise.resolve({ error: null })),
  writes: [] as { table: string; op: "insert" | "update"; row: Record<string, unknown>; id?: string }[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: { from: (bucket: string) => ({ upload: (...a: unknown[]) => upload(bucket, ...a) }) },
    functions: { invoke: vi.fn() },
  },
}));
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: vi.fn(),
  dbUntyped: {
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => { writes.push({ table, op: "insert", row }); return Promise.resolve({ error: null }); },
      update: (row: Record<string, unknown>) => ({
        eq: (_c: string, id: string) => { writes.push({ table, op: "update", row, id }); return Promise.resolve({ error: null }); },
      }),
    }),
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { DocRow } from "@/components/entities/OnboardingForm";

const ENTITY = "11111111-1111-1111-1111-111111111111";
const AGREEMENT = { doc_type: "subcontractor_agreement", label: "Subcontractor agreement", is_required: true, has_expiry: false, sort_order: 1 };
const ESIGNED = {
  id: "doc-1", doc_type: "subcontractor_agreement", file_path: "tenant-1/usign/signed.pdf", reference_no: "E-signed via usign",
  issued_at: "2026-11-01", expires_at: null, status: "verified",
};

function pickFile(container: HTMLElement) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(["%PDF"], "copy.pdf", { type: "application/pdf" })] } });
}

beforeEach(() => { upload.mockClear(); writes.length = 0; });

describe("DocRow names the subcontractor-docs bucket with a new file", () => {
  it("replacing the e-signed agreement with an upload writes the new path and the subcontractor-docs bucket", async () => {
    const { container } = render(<DocRow entityId={ENTITY} req={AGREEMENT} doc={ESIGNED} readOnly={false} onDone={() => {}} />);
    pickFile(container);
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(writes).toHaveLength(1));
    const [bucket, path, , opts] = upload.mock.calls[0] as [string, string, File, { upsert: boolean }];
    expect(bucket).toBe("subcontractor-docs");
    expect(path.startsWith(`${ENTITY}/subcontractor_agreement-`)).toBe(true);
    expect(opts).toEqual({ upsert: false });
    expect(writes[0]).toMatchObject({ table: "business_entity_documents", op: "update", id: "doc-1" });
    expect(writes[0].row).toMatchObject({ file_path: path, storage_bucket: "subcontractor-docs", status: "pending" });
  });

  it("saving the e-signed agreement without a new file keeps its bucket and path", async () => {
    render(<DocRow entityId={ENTITY} req={AGREEMENT} doc={ESIGNED} readOnly={false} onDone={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(upload).not.toHaveBeenCalled();
    expect(writes[0].row.file_path).toBe("tenant-1/usign/signed.pdf");
    expect("storage_bucket" in writes[0].row).toBe(false);
  });

  it("a new document's upload is filed with the subcontractor-docs bucket", async () => {
    const { container } = render(<DocRow entityId={ENTITY} req={{ ...AGREEMENT, doc_type: "public_liability_insurance", label: "PLI", has_expiry: true }} readOnly={false} onDone={() => {}} />);
    pickFile(container);
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(writes).toHaveLength(1));
    const path = (upload.mock.calls[0] as unknown[])[1] as string;
    expect(writes[0]).toMatchObject({ op: "insert" });
    expect(writes[0].row).toMatchObject({
      entity_id: ENTITY, doc_type: "public_liability_insurance", file_path: path, storage_bucket: "subcontractor-docs", status: "pending",
    });
  });
});
