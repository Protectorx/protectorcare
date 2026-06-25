/**
 * Event Bus Integration Tests
 * Tests the event bus client-side logic — depth guards, trace IDs, and payload enrichment.
 * DB trigger and agent execution are tested via smoke test, not unit tests.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock Supabase and dependencies
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: vi.fn().mockReturnValue({
      insert: vi.fn().mockResolvedValue({ error: null }),
    }),
  },
}));

vi.mock("@/lib/user-context", () => ({
  getUserContext: vi.fn().mockResolvedValue({
    tenantId: "tenant-001",
    userId: "user-001",
  }),
}));

vi.mock("@/lib/workflow-trigger", () => ({
  triggerWorkflow: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/automation-registry", () => ({
  runAutomations: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/automation-registrations", () => ({}));

describe("Event bus depth guard", () => {
  it("blocks event chains deeper than 3 levels", async () => {
    const { emitEvent } = await import("@/lib/event-bus");
    const { supabase } = await import("@/integrations/supabase/client");

    // Reset mock call count
    vi.clearAllMocks();

    // depth = 4 should be blocked
    await emitEvent("test.event", { _depth: 4 }, "test-module");

    // Should not insert into system_events when depth exceeded
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("allows events at depth 3 and below", async () => {
    const { emitEvent } = await import("@/lib/event-bus");
    const { supabase } = await import("@/integrations/supabase/client");

    vi.clearAllMocks();

    await emitEvent("test.event", { _depth: 2 }, "test-module");

    // Should insert (depth 2 < 3 limit)
    expect(supabase.from).toHaveBeenCalledWith("system_events");
  });
});

describe("Event bus payload enrichment", () => {
  it("adds execution_trace_id to every event", async () => {
    const { emitEvent } = await import("@/lib/event-bus");
    const { supabase } = await import("@/integrations/supabase/client");

    vi.clearAllMocks();

    const insertMock = vi.fn().mockResolvedValue({ error: null });
    (supabase.from as ReturnType<typeof vi.fn>).mockReturnValue({ insert: insertMock });

    await emitEvent("shift.completed", { shift_id: "shift-001" }, "worker-portal");

    expect(insertMock).toHaveBeenCalled();
    const insertedPayload = insertMock.mock.calls[0][0];
    expect(insertedPayload).toHaveProperty("execution_trace_id");
    expect(typeof insertedPayload.execution_trace_id).toBe("string");
    expect(insertedPayload.execution_trace_id.length).toBeGreaterThan(0);
  });

  it("propagates existing trace_id through event chain", async () => {
    const { emitEvent } = await import("@/lib/event-bus");
    const { supabase } = await import("@/integrations/supabase/client");

    vi.clearAllMocks();

    const insertMock = vi.fn().mockResolvedValue({ error: null });
    (supabase.from as ReturnType<typeof vi.fn>).mockReturnValue({ insert: insertMock });

    const parentTraceId = "trace-parent-001";
    await emitEvent("invoice.created", {
      invoice_id: "inv-001",
      _execution_trace_id: parentTraceId,
      _depth: 1,
    }, "billing");

    const insertedPayload = insertMock.mock.calls[0][0];
    expect(insertedPayload.execution_trace_id).toBe(parentTraceId);
  });

  it("increments _depth on each emission", async () => {
    const { emitEvent } = await import("@/lib/event-bus");
    const { supabase } = await import("@/integrations/supabase/client");

    vi.clearAllMocks();

    const insertMock = vi.fn().mockResolvedValue({ error: null });
    (supabase.from as ReturnType<typeof vi.fn>).mockReturnValue({ insert: insertMock });

    await emitEvent("test.event", { _depth: 1 }, "module");

    const insertedPayload = insertMock.mock.calls[0][0];
    // payload should have _depth incremented to 2
    expect(insertedPayload.payload._depth).toBe(2);
  });
});

describe("Event bus module context", () => {
  it("records source_module in event record", async () => {
    const { emitEvent } = await import("@/lib/event-bus");
    const { supabase } = await import("@/integrations/supabase/client");

    vi.clearAllMocks();

    const insertMock = vi.fn().mockResolvedValue({ error: null });
    (supabase.from as ReturnType<typeof vi.fn>).mockReturnValue({ insert: insertMock });

    await emitEvent("client.created", { client_id: "c-001" }, "client-management");

    const insertedRecord = insertMock.mock.calls[0][0];
    expect(insertedRecord.source_module).toBe("client-management");
  });

  it("handles missing user context gracefully (no crash)", async () => {
    const { getUserContext } = await import("@/lib/user-context");
    (getUserContext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

    const { emitEvent } = await import("@/lib/event-bus");

    // Should not throw even when user context is null
    await expect(emitEvent("test.event", {})).resolves.not.toThrow();
  });
});
