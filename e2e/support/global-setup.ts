import { existsSync } from "node:fs";
import { seed, FIXTURES_FILE } from "../seed/seed";
import { assertLocal } from "./env";

export default async function globalSetup() {
  assertLocal();
  if (process.env.E2E_SKIP_SEED === "1" && existsSync(FIXTURES_FILE)) {
    console.log(`[e2e] E2E_SKIP_SEED=1 — reusing ${FIXTURES_FILE}`);
    return;
  }
  await seed();
}
