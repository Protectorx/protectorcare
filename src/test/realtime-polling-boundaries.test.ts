// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../..", import.meta.url);
const converted = [
  "src/pages/ManagerDashboard.tsx",
  "src/components/ChatterBox.tsx",
  "src/pages/TeamChat.tsx",
  "src/hooks/use-secure-messaging.ts",
];

describe("bounded polling conversion boundaries", () => {
  it.each(converted)("keeps %s off the Supabase Realtime socket", (path) => {
    const source = readFileSync(new URL(path, root), "utf8");
    expect(source).not.toContain(".channel(");
    expect(source).not.toContain("postgres_changes");
    expect(source).toContain("useBoundedPolling");
  });
});
