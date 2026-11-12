// Back-office top bar on a phone (E2E #20, reviewer follow-up): the sync-status chip in the header is
// the one item that may shorten. With failed sync items it read "12 need attention [Retry]", which at
// 360px pushed the page to 380px wide and at 390–412px slid over the menu button and search icon.
// On phones it now reads "12 issues" (the queue it opens has Retry per item and Sync All), the full
// status is in the tooltip, and manual-review items alone no longer give an empty red chip.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const status = {
  isOnline: true, isReconnecting: false, pendingCount: 0, failedCount: 0, conflictCount: 0, manualCount: 0,
  lastSyncAt: null as string | null, staleCacheWarning: false,
};
vi.mock("@/hooks/use-network-status", () => ({ useNetworkStatus: () => status }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1" }, user: { id: "u1" } }) }));
vi.mock("@/lib/offline/sync-engine", () => ({ processSyncQueue: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/offline/cache", () => ({ refreshAllCaches: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/offline/sync-queue", () => ({ retryFailedItem: vi.fn() }));
// The queue the chip opens is the signed-in user's own (task #12 H2; own-data.ts, tested in offline-shared-device-reads).
vi.mock("@/lib/offline/own-data", () => ({
  ownQueuedWrites: vi.fn(async (uid: string | null) => (uid === "u1" ? [
    { temp_id: "a", table: "client_notes", action: "insert", payload: { id: "11111111-x" }, created_at: new Date().toISOString(), status: "failed", retries: 3, max_retries: 3 },
  ] : [])),
}));

import { OfflineIndicator } from "@/components/OfflineIndicator";

const set = (s: Partial<typeof status>) => Object.assign(status, {
  isOnline: true, isReconnecting: false, pendingCount: 0, failedCount: 0, conflictCount: 0, manualCount: 0, lastSyncAt: null, staleCacheWarning: false,
}, s);
const chip = () => screen.getAllByRole("button")[0];

describe("sync-status chip in the header", () => {
  beforeEach(() => set({}));

  it("renders nothing when online with nothing queued", () => {
    const { container } = render(<OfflineIndicator />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is the one header item allowed to shorten", () => {
    set({ failedCount: 12 });
    render(<OfflineIndicator />);
    expect(chip().className).toMatch(/\bmin-w-0\b/);
    expect(chip().className).toMatch(/\boverflow-hidden\b/);
    expect(chip().className).not.toMatch(/\bshrink-0\b/);
  });

  it("failed items: a short label and no inline Retry on phones; the full status in the tooltip", () => {
    set({ failedCount: 10, conflictCount: 2 });
    render(<OfflineIndicator />);
    const phone = screen.getByText("12 issues");
    expect(phone.className).toMatch(/\bsm:hidden\b/);
    const wide = screen.getByText("12 need attention");
    expect(wide.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(wide.className).toMatch(/\bsm:inline\b/);
    const retry = screen.getByText("Retry").closest("button")!;
    expect(retry.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(retry.className).toMatch(/\bsm:inline-flex\b/);
    expect(chip()).toHaveAttribute("title", "12 queued changes need attention — tap to review");
  });

  it("manual-review items alone are named (they used to give an empty red chip)", () => {
    set({ manualCount: 3 });
    render(<OfflineIndicator />);
    expect(screen.getByText("3 issues")).toBeInTheDocument();
    expect(screen.getByText("3 need attention")).toBeInTheDocument();
    expect(chip().className).toMatch(/text-destructive/);
    expect(chip().textContent?.trim()).not.toBe("");
  });

  it("a tap on phones opens the queue, which has Retry and Sync All", async () => {
    set({ failedCount: 1 });
    render(<OfflineIndicator />);
    expect(screen.getByText("1 issue")).toBeInTheDocument();
    fireEvent.click(chip());
    expect(await screen.findByRole("button", { name: /Sync All/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/client notes \(1\)/i)).toBeInTheDocument());
  });

  it("offline with queued changes: the count stays, the word 'queued' is for wider screens", () => {
    set({ isOnline: false, pendingCount: 12, lastSyncAt: new Date().toISOString() });
    render(<OfflineIndicator />);
    expect(screen.getByText("Offline")).toBeInTheDocument();
    const queued = screen.getByText(/queued/);
    expect(queued.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(queued.className).toMatch(/\bsm:inline\b/);
    expect(queued.parentElement?.textContent).toMatch(/^12/);
    expect(screen.getByText(/Last sync:/).className).toMatch(/\bsm:inline\b/);
    expect(chip()).toHaveAttribute("title", "Offline — 12 changes queued");
  });
});
