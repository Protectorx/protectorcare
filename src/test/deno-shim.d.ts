// Type-only shim so edge-function modules that read Deno.env (the accounting adapters) type-check
// when a vitest suite imports them. Not part of the Deno runtime build; tests stub globalThis.Deno.
declare const Deno: { env: { get(key: string): string | undefined } };
