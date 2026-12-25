// Types for scripts/app-url.mjs (board task CFG1), so vite.config.ts and the tests type-check against it.
export declare const MARKETING_HOSTS: string[];
export declare function checkedBuild(build: { mode: string; command: string }): boolean;
export declare function resolveAppUrl(
  vars: { VITE_APP_URL?: string; VERCEL_PROJECT_PRODUCTION_URL?: string },
  build: { mode: string; command: string },
): string | undefined;
