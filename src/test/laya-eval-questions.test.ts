// laya-server/eval measures the questions the platform actually asks. Its questions.json is written from
// supabase/functions/_shared/laya.ts by this test, so an eval can never run a stale copy:
//   after changing a question or a default threshold:  npx vitest run src/test/laya-eval-questions.test.ts -u
// then re-run the eval (laya-server/eval/README.md) and put the before/after numbers in the PR.
import { describe, expect, it } from "vitest";
import { LAYA_PROBE_QUESTIONS, LAYA_PROBE_STATE, LAYA_SCHEMAS, LAYA_THRESHOLD_DEFAULTS } from "../../supabase/functions/_shared/laya";

describe("laya-server/eval asks the platform's own questions", () => {
  it("questions.json equals LAYA_SCHEMAS, the settings probe and the default thresholds", async () => {
    const probe = { state: LAYA_PROBE_STATE, questions: LAYA_PROBE_QUESTIONS };
    const json = JSON.stringify({ schemas: LAYA_SCHEMAS, probe, thresholds: LAYA_THRESHOLD_DEFAULTS }, null, 2) + "\n";
    await expect(json).toMatchFileSnapshot("../../laya-server/eval/questions.json");
  });
});
