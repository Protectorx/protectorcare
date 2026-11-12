// @vitest-environment node
// The help assistant's screen library (scripts/help-capture → src/lib/help/screens.json + public/help/screens).
// Answers may only point at screens and labels recorded here, so the library must stay true to the app:
//   * the manifest names real routes / sections and only ever clicks openers;
//   * every captured screen is still in the manifest, with its image on disk and a sane size;
//   * every recorded label still appears in src/ — rename a button and this fails until the library is
//     re-captured (`node --env-file=.env scripts/help-capture/capture.mjs`), so a screenshot can't point
//     at a button that no longer exists.
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { PERSONAS, READ_RPCS, SCREENS, classifyRequest } from "../../scripts/help-capture/manifest.mjs";
import { SCREEN_LIBRARY, findLabel, screensFor, type HelpScreen } from "@/lib/help/screens";

const ROOT = resolve(__dirname, "../..");
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");

const appPaths = new Set(
  Array.from(read("src/App.tsx").matchAll(/<Route path="([^"]+)"/g)).map((m) => (m[1].startsWith("/") ? m[1] : `/m/${m[1]}`)),
);
const entitySections = new Set(Array.from(read("src/lib/entity-sections.ts").matchAll(/\{ id: "([a-z-]+)", label:/g)).map((m) => m[1]));

function corpus(): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx?|json)$/.test(name) && !/\.test\./.test(name) && !p.endsWith("screens.json")) out.push(readFileSync(p, "utf8"));
    }
  };
  walk(join(ROOT, "src"));
  return out.join("\n");
}

describe("help capture manifest", () => {
  it("has unique, file-safe ids and known personas", () => {
    const ids = new Set<string>();
    for (const s of SCREENS) {
      expect(s.id, s.id).toMatch(/^[a-z0-9][a-z0-9-]{1,79}$/);
      expect(ids.has(s.id), `duplicate ${s.id}`).toBe(false);
      ids.add(s.id);
      expect(Object.keys(PERSONAS), s.id).toContain(s.persona);
    }
  });

  it("points at real routes and /entity sections", () => {
    for (const s of SCREENS) {
      const path = s.route.split("?")[0];
      expect(appPaths.has(path), `${s.id}: ${path} is not a route in src/App.tsx`).toBe(true);
      if (path === "/entity") {
        // EntityPortal reads ?s= (params.get("s")); the old ?section= is ignored by the app.
        const params = new URLSearchParams(s.route.split("?")[1]);
        expect(params.has("section"), `${s.id}: /entity takes ?s=, not ?section=`).toBe(false);
        const section = params.get("s");
        expect(entitySections.has(section ?? ""), `${s.id}: unknown section ${section}`).toBe(true);
        if (s.section) expect(s.section, `${s.id}: section field must match the route`).toBe(section);
      }
    }
  });

  it("only ever clicks openers", () => {
    for (const s of SCREENS) {
      for (const step of s.open ?? []) {
        if (step.role === "tab") continue;
        expect(step.role, s.id).toBe("button");
        expect(step.name, `${s.id}: "${step.name}" must be an Add/New/Open/View/Show button`).toMatch(/^(add|new|open|view|show)\b/i);
      }
    }
  });
});

describe("help capture write safety", () => {
  const API = "abc.supabase.co";
  const call = (method: string, path: string, host = API) => classifyRequest(method, `https://${host}${path}`, API);

  it("lets reads and other hosts through", () => {
    expect(call("GET", "/rest/v1/clients?select=id")).toBe("allow");
    expect(call("POST", "/anything", "protectorcare.vercel.app")).toBe("allow");
  });

  it("allows sign-in and listed read RPCs only", () => {
    expect(call("POST", "/auth/v1/token?grant_type=password")).toBe("allow");
    expect(READ_RPCS.size).toBeGreaterThan(0);
    for (const name of READ_RPCS) expect(call("POST", `/rest/v1/rpc/${name}`), name).toBe("allow");
  });

  it("fails closed on RPCs that are not listed, and on every other write", () => {
    expect(call("POST", "/rest/v1/rpc/grant_user_role")).toBe("block-unknown-rpc");
    expect(call("POST", "/rest/v1/rpc/some_new_rpc/")).toBe("block-unknown-rpc");
    expect(call("PUT", `/rest/v1/rpc/${[...READ_RPCS][0]}`)).toBe("block-unknown-rpc");
    expect(call("POST", "/rest/v1/clients")).toBe("block");
    expect(call("PATCH", "/rest/v1/clients?id=eq.1")).toBe("block");
    expect(call("DELETE", "/rest/v1/clients?id=eq.1")).toBe("block");
    expect(call("POST", "/storage/v1/object/files/x")).toBe("block");
    expect(call("POST", "/functions/v1/ai-assistant")).toBe("block");
    expect(call("POST", "/auth/v1/logout")).toBe("block");
    expect(call("POST", "/unknown/path")).toBe("block");
  });

  it("lists only well-formed names that src/ actually calls", () => {
    const code = corpus();
    for (const name of READ_RPCS) {
      expect(name, name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(code.includes(`"${name}"`), `${name} is not called anywhere in src/`).toBe(true);
    }
  });
});

describe("help screen library", () => {
  const manifest = new Map(SCREENS.map((s) => [s.id, s]));
  const text = SCREEN_LIBRARY.screens.length ? corpus() : "";

  it("records when and from what it was captured", () => {
    if (SCREEN_LIBRARY.screens.length === 0) return; // not captured yet
    expect(SCREEN_LIBRARY.capturedAt).toBeTruthy();
    expect(SCREEN_LIBRARY.viewport).toEqual({ width: 1280, height: 800 });
  });

  it.each(SCREEN_LIBRARY.screens.map((s) => [s.id, s] as const))("%s matches the manifest and has its image", (_id, s) => {
    const m = manifest.get(s.id);
    expect(m, `${s.id} is captured but no longer in the manifest — re-capture or remove it`).toBeTruthy();
    expect(s.persona).toBe(m!.persona);
    expect(s.route).toBe(m!.route);
    const file = join(ROOT, "public", s.image);
    expect(existsSync(file), `${s.image} missing`).toBe(true);
    expect(statSync(file).size, `${s.image} is over 200 KB`).toBeLessThanOrEqual(200 * 1024);
    for (const l of s.labels) {
      expect(l.text.length).toBeGreaterThanOrEqual(2);
      for (const v of l.box) expect(v >= 0 && v <= 100, `${s.id} "${l.text}" box out of range`).toBe(true);
    }
  });

  it.each(SCREEN_LIBRARY.screens.map((s) => [s.id, s] as const))("%s: every recorded label still exists in src/", (_id, s) => {
    const gone = s.labels.filter((l) => !text.includes(l.text) && !text.includes(l.text.replace(/&/g, "&amp;")));
    expect(gone.map((l) => l.text), "renamed or removed — re-capture the screen library").toEqual([]);
  });
});

describe("screensFor / findLabel", () => {
  const scr = (over: Partial<HelpScreen>): HelpScreen => ({
    id: "x", persona: "staff_admin", route: "/x", title: "X", roles: null, modules: [], image: "/help/screens/x.jpg", labels: [], ...over,
  });
  const lib = [
    scr({ id: "a", roles: ["company_admin", "manager"], modules: ["hr"] }),
    scr({ id: "b", modules: [] }),
    scr({ id: "c", persona: "plan_manager" }),
    scr({ id: "d", roles: ["company_admin"] }),
  ];

  it("keeps a persona to its own screens", () => {
    expect(screensFor({ persona: "plan_manager", roles: [], enabledModules: [], screens: lib }).map((s) => s.id)).toEqual(["c"]);
  });

  it("applies role gates and enabled modules for staff", () => {
    const ids = (roles: string[], mods: string[] | null) =>
      screensFor({ persona: "staff_admin", roles, enabledModules: mods, screens: lib }).map((s) => s.id);
    expect(ids(["manager"], ["hr"])).toEqual(["a", "b"]);
    expect(ids(["manager"], [])).toEqual(["b"]);
    expect(ids(["manager"], null)).toEqual(["b"]);
    expect(ids(["company_admin"], ["hr"])).toEqual(["a", "b", "d"]);
    expect(ids(["platform_admin"], null)).toEqual(["a", "b", "d"]);
  });

  it("finds a label case-insensitively, preferring the control over a heading", () => {
    const s = scr({ labels: [
      { text: "New Client", kind: "heading", box: [0, 0, 10, 5] },
      { text: "New Client", kind: "button", box: [80, 10, 10, 5] },
    ] });
    expect(findLabel(s, "new client")?.kind).toBe("button");
    expect(findLabel(s, "Delete")).toBeUndefined();
  });
});
