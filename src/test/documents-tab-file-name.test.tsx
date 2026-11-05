// Task #12 round 6 (FIXES6 K1): DocumentsTab was the one client-docs writer that put the user's raw file name into the
// storage key. storage-js puts the key into the request URL as it is, and the URL parser ends the path at a "#" or "?",
// so "Invoice #12.pdf" was uploaded as ".../1712-Invoice " while the row recorded ".../1712-Invoice #12.pdf" (the
// download then opened nothing, or another object; the timestamp prefix kept the cut inside the client's folder, so it
// never climbed out of it, unlike a path written straight into the row: see storage-path-encoding.test.ts). The key
// now carries the name made safe, as ServiceAgreementsRegister and CoordCase make it; the row keeps the
// name as chosen, for display. This renders the tab, uploads files with such names, and checks the key that is uploaded
// and recorded: inside the client's folder, the storage judges accept it, and the URL opens exactly that key.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { filesPathInTenant, objectPathSegments, openedKeyText } from "../../supabase/functions/_shared/storage-path";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CLIENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type Res = { data: unknown; error: { message: string } | null };
const tables: Record<string, Res> = {
  clients: { data: [{ id: CLIENT, name: "Ann Client" }], error: null },
  client_documents: { data: [], error: null },
};
function chain(table: string) {
  const c: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "eq"]) c[m] = () => c;
  c.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(tables[table] ?? { data: [], error: null }).then(ok, bad);
  return c;
}
const upload = vi.fn(async (_path: string, _file: File) => ({ data: { path: _path }, error: null }));
const storageFrom = vi.fn((_bucket: string) => ({ upload, download: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (t: string) => chain(t), storage: { from: (b: string) => storageFrom(b) } },
}));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: vi.fn() }));
const insertMutation = vi.fn(async (_table: string, _row: Record<string, unknown>, _ctx: unknown) => ({ data: null, error: null }));
vi.mock("@/lib/migrate-mutation", () => ({
  insertMutation: (table: string, row: Record<string, unknown>, ctx: unknown) => insertMutation(table, row, ctx),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: TENANT, user: { id: "u1" } }) }));
vi.mock("@/hooks/use-print-document", () => ({ usePrintDocument: () => ({ print: vi.fn(), isPrinting: false }) }));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
// Radix Select does not open in jsdom: a native <select> with the same value / onValueChange contract.
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="">-</option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import DocumentsTab from "@/components/client-management/DocumentsTab";

// What the storage service opens for a key: storage-js builds `${url}/object/files/${key}`, the URL parser (fetch)
// cuts and normalises it, the storage API decodes the object name once.
function opened(key: string): string {
  const u = new URL(`https://project.supabase.co/storage/v1/object/files/${key}`);
  return decodeURIComponent(u.pathname.replace(/^\/storage\/v1\/object\/files\//, ""));
}

async function uploadNamed(name: string): Promise<{ key: string; row: Record<string, unknown> }> {
  upload.mockClear();
  insertMutation.mockClear();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container, unmount } = render(
    <QueryClientProvider client={qc}>
      <DocumentsTab />
    </QueryClientProvider>,
  );
  await screen.findByRole("option", { name: "Ann Client" });
  fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: CLIENT } });
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.change(input, { target: { files: [new File(["%PDF-1.4"], name, { type: "application/pdf" })] } });
  await waitFor(() => expect(insertMutation).toHaveBeenCalledTimes(1));
  unmount();
  expect(storageFrom).toHaveBeenCalledWith("files");
  expect(upload).toHaveBeenCalledTimes(1);
  return { key: upload.mock.calls[0][0], row: insertMutation.mock.calls[0][1] };
}

describe("DocumentsTab stores a safe key for any file name (round 6, J1-CUT)", () => {
  beforeEach(() => {
    storageFrom.mockClear();
  });

  it.each([
    ["Invoice #12.pdf", "Invoice_12.pdf"],
    ["what?.pdf", "what_.pdf"],
    ["..?.pdf", ".._.pdf"],
    ["..#", ".._"],
    ["50% off.pdf", "50_off.pdf"],
    ["My%20Report.pdf", "My_20Report.pdf"],
    ["résumé – 日本.pdf", "r_sum_.pdf"],
    ["My file (1).pdf", "My_file_1_.pdf"],
    ["plain-name_v2.PDF", "plain-name_v2.PDF"],
  ])("%s", async (name, safe) => {
    const { key, row } = await uploadNamed(name);
    // the key uploaded is the key recorded, in the client's folder, with the name made safe
    expect(row.file_path).toBe(key);
    expect(key).toMatch(new RegExp(`^client-docs/${TENANT}/${CLIENT}/\\d+-${safe.replace(/[.()]/g, "\\$&")}$`));
    expect(key.split("/").pop()).toMatch(/^\d+-[\w.-]+$/);
    // the row keeps the name as the user chose it (display), and the rest of DocumentsTab's row
    expect(row).toMatchObject({ tenant_id: TENANT, client_id: CLIENT, file_name: name, status: "uploaded", uploaded_by: "u1" });
    // the storage judges accept it, and the URL opens exactly this key (nothing is cut or normalised away)
    expect(filesPathInTenant(key, TENANT)).toBe(true);
    expect(openedKeyText(key)).toBe(key);
    expect(objectPathSegments(key)).toEqual(key.split("/"));
    expect(opened(key)).toBe(key);
  });

  it("the raw name would have opened another key (why it is sanitised)", () => {
    const raw = `client-docs/${TENANT}/${CLIENT}/1712-Invoice #12.pdf`;
    expect(opened(raw)).toBe(`client-docs/${TENANT}/${CLIENT}/1712-Invoice `);
    // the timestamp prefix kept a raw "..?" inside the client's folder; the same cut written straight into a row
    // climbs out of it, which the path judges refuse
    expect(opened(`client-docs/${TENANT}/${CLIENT}/1712-..?.pdf`)).toBe(`client-docs/${TENANT}/${CLIENT}/1712-..`);
    expect(opened(`client-docs/${TENANT}/${CLIENT}/..?.pdf`)).toBe(`client-docs/${TENANT}/`);
    expect(filesPathInTenant(`client-docs/${TENANT}/${CLIENT}/..?.pdf`, TENANT)).toBe(false);
  });
});
