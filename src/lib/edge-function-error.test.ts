import { describe, it, expect } from "vitest";
import { edgeFunctionMessage, edgeFunctionFailed } from "./edge-function-error";

const GENERIC = "Edge Function returned a non-2xx status code";
const httpError = (body: unknown, json = true) => ({
  name: "FunctionsHttpError",
  message: GENERIC,
  context: new Response(json ? JSON.stringify(body) : String(body), { status: 400 }),
});

describe("edgeFunctionMessage", () => {
  it("prefers the human `detail` from a non-2xx body over the generic supabase-js message", async () => {
    const e = httpError({ error: "invite_failed", detail: "Supabase Auth could not invite a@b.c: rate limit" });
    expect(await edgeFunctionMessage(e, null, "Invite failed")).toBe("Supabase Auth could not invite a@b.c: rate limit");
  });

  it("phrases a bare machine code when that is all the body carries", async () => {
    expect(await edgeFunctionMessage(httpError({ error: "invite_failed" }), null, "x")).toBe("The invite could not be sent.");
    expect(await edgeFunctionMessage(httpError({ error: "something_odd" }), null, "x")).toBe("something_odd");
  });

  it("never shows the generic supabase-js string: a non-JSON body falls back to the caller's sentence", async () => {
    expect(await edgeFunctionMessage(httpError("<html>502</html>", false), null, "Print failed")).toBe("Print failed");
  });

  it("reads a 2xx body that carries `error` (older functions)", async () => {
    expect(await edgeFunctionMessage(null, { error: "not_authenticated" }, "x")).toBe("Your session has expired — sign in again.");
    expect(await edgeFunctionMessage(null, { error: "Client has no email address" }, "x")).toBe("Client has no email address");
  });

  it("explains a transport failure instead of leaking 'Failed to send a request to the Edge Function'", async () => {
    const e = { name: "FunctionsFetchError", message: "Failed to send a request to the Edge Function" };
    const msg = await edgeFunctionMessage(e, null, "Print failed");
    expect(msg).toMatch(/^Print failed — the server could not be reached/);
    expect(msg).not.toMatch(/Edge Function/);
  });

  it("keeps a specific Error message from the caller", async () => {
    expect(await edgeFunctionMessage(new Error("Enter at least one row"), null, "x")).toBe("Enter at least one row");
  });
});

describe("edgeFunctionFailed", () => {
  it("is true for a transport error, a non-2xx, or a 2xx { error } body; false for a clean success", () => {
    expect(edgeFunctionFailed(new Error("x"), null)).toBe(true);
    expect(edgeFunctionFailed(null, { error: "invite_failed" })).toBe(true);
    expect(edgeFunctionFailed(null, { ok: true, id: "1" })).toBe(false);
    expect(edgeFunctionFailed(null, null)).toBe(false);
  });
});
