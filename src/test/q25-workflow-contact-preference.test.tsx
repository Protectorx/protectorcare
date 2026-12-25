// Q25: a client who asked to be contacted by text message (or phone) was emailed by a workflow's Send Email action,
// and Communications > Compose warned only after Queue email. The workflow runners (Rust: backend/src/workflows.rs,
// pinned by backend/tests/api/workflows.rs; edge: execute-workflow, pinned here) now ask client_contact_withheld
// first, and the compose dialog asks for the address typed before anything is sent.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t-1", tenant: { id: "t-1" } }) }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: vi.fn(), dbUntyped: { from: vi.fn() } }));
vi.mock("@/lib/communication-service", () => ({ sendCommunication: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

import { dbRpc } from "@/integrations/supabase/db";
import { sendCommunication } from "@/lib/communication-service";
import { SendEmailDialog } from "@/components/communications/SendEmailDialog";

// Radix's select measures itself; jsdom has no ResizeObserver.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}

const CLIENT = "casey.client@example.test";
beforeEach(() => {
  vi.mocked(dbRpc).mockReset();
  vi.mocked(sendCommunication).mockReset();
  // the client at CLIENT asked for text messages; any other address may be emailed
  vi.mocked(dbRpc).mockImplementation((async (fn: string, args: Record<string, unknown>) =>
    fn === "client_contact_withheld" && args._address === CLIENT ? { data: "sms", error: null } : { data: null, error: null }) as never);
});

const show = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><SendEmailDialog open onOpenChange={() => {}} /></QueryClientProvider>);
};
const typeTo = (value: string) => fireEvent.change(screen.getByPlaceholderText("recipient@example.com"), { target: { value } });

describe("Communications > Compose", () => {
  it("warns, before sending, when the address is a client's who asked not to be emailed, and does not send", async () => {
    show();
    typeTo("  Casey.Client@Example.test ");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The client at this address asked to be contacted by text message. Don't send");
    expect(vi.mocked(dbRpc)).toHaveBeenCalledWith("client_contact_withheld", { _tenant_id: "t-1", _channel: "email", _address: CLIENT });
    expect(screen.getByRole("button", { name: /Queue email/ })).toBeDisabled();
    expect(sendCommunication).not.toHaveBeenCalled();
  });

  it("says nothing and lets any other address be emailed", async () => {
    show();
    typeTo("someone@example.test");
    await waitFor(() => expect(vi.mocked(dbRpc)).toHaveBeenCalledWith("client_contact_withheld", expect.objectContaining({ _address: "someone@example.test" })));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /Queue email/ })).toBeEnabled();
  });

  it("does not ask for a half-typed address", async () => {
    show();
    typeTo("casey.client@");
    await new Promise((r) => setTimeout(r, 30));
    expect(dbRpc).not.toHaveBeenCalled();
  });
});

describe("the edge workflow runner (execute-workflow)", () => {
  // Deno code is not run here, so this pins the check and its fail-closed branch in the source, before the queue.
  const src = readFileSync(join(process.cwd(), "supabase/functions/execute-workflow/index.ts"), "utf8");
  it("asks client_contact_withheld before queueing a Send Email, and sends nothing when the check fails", () => {
    const at = src.indexOf('supabase.rpc("client_contact_withheld"');
    const enqueue = src.indexOf('supabase.rpc("enqueue_email"');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(enqueue);
    const branch = src.slice(at, enqueue);
    expect(branch).toMatch(/_channel: "email"/);
    expect(branch).toMatch(/else if \(preferenceErr\) \{\s*actionErrors\.push\(`send_email not sent/);
    expect(branch).toMatch(/else if \(withheldBy\) \{[\s\S]*actionErrors\.push\(`send_email not sent \(\$\{to\}\): the recipient is a client who asked to be contacted by/);
    // the queueing is only in the last branch
    expect(branch.lastIndexOf("} else {")).toBeGreaterThan(branch.indexOf("else if (withheldBy)"));
  });
});
