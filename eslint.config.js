import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

const denoGlobals = { Deno: "readonly", EdgeRuntime: "readonly" };

// supabase-js never throws on a failed query: it resolves { data: null, error }. Keeping only `data`, or
// awaiting a write without looking at its result, turns an outage into "no rows" / "done". These flag both.
// `.from("literal")` keeps Array.from(x) out of the second selector.
const UNCHECKED_SUPABASE_RESULT = [
  {
    selector:
      "VariableDeclarator[init.type='AwaitExpression'] > ObjectPattern.id:has(> Property[key.name='data']):not(:has(> Property[key.name='error']))",
    message: "This query's `error` is ignored, so a failed read looks like no rows. Use orThrow() from @/lib/db-result, or destructure and check `error`.",
  },
  {
    selector:
      "ExpressionStatement > AwaitExpression > CallExpression:has(CallExpression[callee.property.name='from'][arguments.0.type='Literal'])",
    message: "This query's result is discarded, so a failed write looks done. Wrap it in writeOrThrow() from @/lib/db-result, or check `error`.",
  },
];
// Money engines: an unchecked result is an error. Everywhere else in src/lib it is a warning while the
// existing ones are paid down (CI lint fails on errors only).
const MONEY_ENGINES = [
  "src/lib/payroll-engine.ts", "src/lib/schads-engine.ts", "src/lib/worker-allocation-engine.ts",
  "src/lib/km-reimbursement.ts",
];

export default tseslint.config(
  // `gstack/` is gitignored vendored tooling with its own package.json — it never reaches CI
  // (fresh checkout doesn't have it), so linting it locally only produced ~196 phantom errors
  // that masked the handful of real ones. Ignoring it makes a local `npx eslint .` match CI.
  { ignores: ["dist", "gstack", "supabase/functions/**/*.d.ts"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: { ecmaVersion: 2020, globals: globals.browser },
    plugins: { "react-hooks": reactHooks, "react-refresh": reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  { files: ["*.config.{ts,js}", "tailwind.config.ts"], rules: { "@typescript-eslint/no-require-imports": "off" } },
  { files: ["src/lib/**/*.ts"], ignores: ["src/lib/**/*.test.ts"], rules: { "no-restricted-syntax": ["warn", ...UNCHECKED_SUPABASE_RESULT] } },
  { files: MONEY_ENGINES, rules: { "no-restricted-syntax": ["error", ...UNCHECKED_SUPABASE_RESULT] } },
  {
    files: ["supabase/functions/**/*.{ts,tsx}"],
    languageOptions: { ecmaVersion: 2022, globals: { ...globals.es2021, ...denoGlobals } },
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "@typescript-eslint/ban-ts-comment": "off",
    },
  },
);
