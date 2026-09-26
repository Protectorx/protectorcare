import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const rpc = vi.fn();
const toastError = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...args: unknown[]) => rpc(...args) }));
vi.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }));

import {
  installAuditorDownloadGuard, uninstallAuditorDownloadGuard, withWatermarkedExport,
} from "@/lib/auditor-download-guard";

const STAMP = {
  export_ref: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
  auditor_name: "Jane Auditor",
  auditor_email: "jane@auditfirm.example",
  tenant_name: "Harbour Care",
  exported_at: "2026-09-26T01:30:00.000Z",
};

const flush = () => new Promise((r) => setTimeout(r, 5));

describe("auditor download guard", () => {
  let nativeClick: ReturnType<typeof vi.fn>;
  const blobs = new Map<string, Blob>();
  let seq = 0;
  const realClick = HTMLAnchorElement.prototype.click;

  beforeEach(() => {
    rpc.mockReset(); toastError.mockReset(); blobs.clear();
    nativeClick = vi.fn();
    HTMLAnchorElement.prototype.click = nativeClick as unknown as () => void;
    URL.createObjectURL = vi.fn((b: Blob) => { const u = `blob:test/${seq++}`; blobs.set(u, b); return u; });
    URL.revokeObjectURL = vi.fn();
    globalThis.fetch = vi.fn(async (u: string) => ({ blob: async () => blobs.get(u)! })) as unknown as typeof fetch;
    installAuditorDownloadGuard();
  });

  afterEach(() => {
    uninstallAuditorDownloadGuard();
    HTMLAnchorElement.prototype.click = realClick;
  });

  function download(content: string, type: string, name: string) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name;
    a.click();
  }

  it("re-issues a CSV download with the server watermark and logs it", async () => {
    rpc.mockResolvedValue({ data: [STAMP], error: null });
    download("Date,Client\r\n2026-09-01,Sarah", "text/csv", "invoices.csv");
    expect(nativeClick).not.toHaveBeenCalled();
    await flush(); await flush(); await flush();
    expect(rpc).toHaveBeenCalledWith("auditor_record_export", { _export_kind: "app_download", _row_count: 1, _file_name: "invoices.csv" });
    expect(nativeClick).toHaveBeenCalledTimes(1);
    const out = nativeClick.mock.contexts[0] as HTMLAnchorElement;
    expect(out.download).toMatch(/^auditor-invoices-harbour-care-2026-09-26-0f1e2d3c\.csv$/);
    const text = await new Promise<string>((resolve) => {
      const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(blobs.get(out.getAttribute("href")!)!);
    });
    expect(text).toContain("Jane Auditor <jane@auditfirm.example>");
    expect(text).toContain("Date,Client\r\n2026-09-01,Sarah");
  });

  it("refuses a download that cannot carry the watermark", async () => {
    download("PK\u0003\u0004", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "roster.xlsx");
    await flush(); await flush();
    expect(rpc).not.toHaveBeenCalled();
    expect(nativeClick).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalled();
  });

  it("does not download when the export cannot be logged", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "auditor_portal_not_enabled" } });
    download("a,b\n1,2", "text/csv", "x.csv");
    await flush(); await flush(); await flush();
    expect(nativeClick).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith("auditor_portal_not_enabled");
  });

  it("lets already-watermarked portal exports and ordinary links through", () => {
    const a = document.createElement("a");
    a.href = "blob:test/x"; a.download = "auditor-shifts.csv";
    withWatermarkedExport(() => a.click());
    const link = document.createElement("a");
    link.href = "https://example.test/help";
    link.click();
    expect(nativeClick).toHaveBeenCalledTimes(2);
    expect(rpc).not.toHaveBeenCalled();
  });
});
