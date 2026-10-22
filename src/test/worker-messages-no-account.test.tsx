// E2E bug #6: a PIN-only worker (no staff login) opening Messages saw the raw code "no_account" in the
// app-wide "Couldn't load some data on this page" toast, next to the friendly "Messages need a staff
// login" note the screen already shows.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { queryErrorToast, shouldToastQueryError } from "@/lib/query-errors";
import { workerMobileError } from "@/lib/worker-mobile";

const toastFns = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastFns }));
vi.mock("@/contexts/WorkerSessionContext", () => ({ useWorkerSession: () => ({ session: { token: "tok-1" } }) }));

let respond: (fn: string) => { data: unknown; error: { message: string } | null };
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: async (fn: string) => respond(fn) },
}));

import Messages from "@/pages/mobile/Messages";

/** The app's QueryClient safety net (src/App.tsx): every failed query toasts unless marked errorInline. */
function appLikeClient() {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (err, query) => {
        if (!shouldToastQueryError(query)) return;
        const t = queryErrorToast(err, query);
        toastFns.error(t.title, { id: t.id, description: t.description });
      },
    }),
    defaultOptions: { queries: { retry: false } },
  });
}

beforeEach(() => {
  toastFns.error.mockClear();
  respond = () => ({ data: [], error: null });
});

describe("worker app Messages without a staff login (bug #6)", () => {
  it("shows the friendly note once and never the raw code", async () => {
    respond = (fn) => (fn === "worker_mobile_get_threads_detail" ? { data: null, error: { message: "no_account" } } : { data: [], error: null });
    render(<QueryClientProvider client={appLikeClient()}><Messages /></QueryClientProvider>);

    expect(await screen.findByText(/Messages need a staff login linked to your worker record/)).toBeInTheDocument();
    // Let the query cache's onError run.
    await new Promise((r) => setTimeout(r, 20));
    expect(toastFns.error).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("no_account");
    // No "Message the office" for an account that can't send.
    expect(screen.queryByRole("button", { name: /Message the office/ })).toBeNull();
  });

  it("any other failure is a retry card on the screen, not an empty inbox", async () => {
    respond = (fn) => (fn === "worker_mobile_get_threads_detail" ? { data: null, error: { message: "boom" } } : { data: [], error: null });
    render(<QueryClientProvider client={appLikeClient()}><Messages /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByText(/your messages/i)).toBeInTheDocument());
    expect(screen.queryByText("No messages yet.")).toBeNull();
    expect(toastFns.error).not.toHaveBeenCalled();
  });

  it("no_account from an action reads as a sentence, not a code", () => {
    expect(workerMobileError(new Error("no_account"))).toBe("This needs a staff login linked to your worker record. Ask your manager to set one up.");
  });
});
