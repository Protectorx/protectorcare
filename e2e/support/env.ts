// E2E environment. Everything points at a LOCAL Supabase stack — never production.
// Defaults match the isolated stack the suite was developed against (project_id e2eportals, ports 556xx);
// override with E2E_* variables for a different local stack.
import { execFileSync } from "node:child_process";

export const APP_URL = process.env.E2E_APP_URL || "http://localhost:5199";
export const API_URL = process.env.E2E_SUPABASE_URL || "http://127.0.0.1:55621";
export const DB_URL = process.env.E2E_DB_URL || "postgresql://postgres:postgres@127.0.0.1:55622/postgres";
export const MAILPIT_URL = process.env.E2E_MAILPIT_URL || "http://127.0.0.1:55624";
// Standard local-dev demo keys printed by `supabase status` (not secrets; they only open a local stack).
export const ANON_KEY = process.env.E2E_ANON_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
export const SERVICE_KEY = process.env.E2E_SERVICE_ROLE_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

/** Shared password for every E2E fixture login (meets the 10-char lower/upper/digit policy). */
export const E2E_PASSWORD = process.env.E2E_PASSWORD || "E2eFixture!Pass2026";

export const PLATFORM_TENANT_ID = "3db2f3f3-58b7-444b-a559-8bce95368eec";

/** Refuse to touch anything that is not a loopback stack. */
export function assertLocal() {
  for (const u of [APP_URL, API_URL, DB_URL, MAILPIT_URL]) {
    const host = new URL(u.replace(/^postgresql:/, "http:")).hostname;
    if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
      throw new Error(`E2E refuses to run against a non-local target: ${u}`);
    }
  }
}

/** Run SQL against the local DB with psql (prerequisite seeding only). Returns trimmed stdout. */
export function sql(query: string): string {
  assertLocal();
  return execFileSync("psql", [DB_URL, "-v", "ON_ERROR_STOP=1", "-Atq", "-c", query], { encoding: "utf8" }).trim();
}

export function sqlJson<T = Record<string, unknown>>(query: string): T[] {
  const out = sql(`select coalesce(json_agg(t), '[]'::json) from (${query}) t`);
  return JSON.parse(out || "[]") as T[];
}

/** Call a PostgREST RPC as a fixture user (password grant) — for staff steps a spec needs as setup. */
export async function apiRpc<T = unknown>(email: string, fn: string, args: Record<string, unknown> = {}, password = E2E_PASSWORD): Promise<T> {
  assertLocal();
  const tok = await fetch(`${API_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { "Content-Type": "application/json", apikey: ANON_KEY }, body: JSON.stringify({ email, password }),
  });
  const { access_token } = (await tok.json()) as { access_token?: string };
  if (!access_token) throw new Error(`apiRpc: could not sign in ${email}`);
  const res = await fetch(`${API_URL}/rest/v1/rpc/${fn}`, {
    method: "POST", headers: { "Content-Type": "application/json", apikey: ANON_KEY, Authorization: `Bearer ${access_token}` }, body: JSON.stringify(args),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`apiRpc ${fn}: ${res.status} ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}
