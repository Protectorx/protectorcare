import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

const denoGlobals = { Deno: "readonly", EdgeRuntime: "readonly" };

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
