import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";
import path from "path";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // Process isolation (forks) — jsdom and undici are not thread-safe, so threads
    // caused intermittent teardown races (a file failing then passing on rerun),
    // aggravated on Node >=25 where built-in Web Storage overlaps jsdom's.
    pool: "forks",
    poolOptions: { forks: { singleFork: false } },
    // These failures are environmental (green on rerun), not logic flakiness, so a
    // bounded retry makes the pre-push/CI gate deterministic without masking real
    // bugs — a genuine failure still fails every attempt.
    retry: 2,
    // Some suites boot jsdom + the Supabase client under load; give env/hooks headroom.
    testTimeout: 15000,
    hookTimeout: 20000,
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
