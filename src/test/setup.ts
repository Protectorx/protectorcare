import "@testing-library/jest-dom";

// setupFiles runs for EVERY suite, including the ones that opt into
// `@vitest-environment node` (the Supabase integration suites, which are pure
// network tests and must not run under jsdom). There is no `window` there, so
// guard the DOM shim instead of assuming a browser environment.
if (typeof window !== "undefined") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
    }),
  });
}

// Q10: the app reads "today" in the organisation's timezone (lib/org-date), set from the tenant when it loads. Suites
// written against the UTC date keep that as their organisation's timezone; suites about the organisation's calendar
// set their own (setOrgTimeZone).
import { setOrgTimeZone } from "@/lib/org-date";
setOrgTimeZone("UTC");
