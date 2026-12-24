// Q10: "today" is the organisation's date, not the UTC date. At 00:54 on 24 Dec in Sydney the UTC date is still 23 Dec,
// so screens defaulted to yesterday and the Dashboard counted no shifts today. lib/org-date is the browser's copy of
// tenant_tz(): these pin its rules, and a scan pins that no screen goes back to the UTC date for "today".
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_ORG_TIME_ZONE, addDaysYmd, getOrgTimeZone, localYmd, orgDateOf, orgDaysFromToday, orgToday,
  setOrgTimeZone,
} from "@/lib/org-date";

// 00:54 on 24 Dec 2026 in Sydney (AEDT, UTC+11) is 13:54 on 23 Dec in UTC
const NIGHT = new Date("2026-12-23T13:54:00Z");

afterEach(() => setOrgTimeZone("UTC"));

describe("today where the organisation is", () => {
  it("is the organisation's date, not the UTC date", () => {
    expect(orgToday(NIGHT, "Australia/Sydney")).toBe("2026-12-24");
    expect(orgToday(NIGHT, "Australia/Perth")).toBe("2026-12-23"); // 21:54 in Perth
    expect(orgToday(NIGHT, "UTC")).toBe("2026-12-23");
    expect(orgToday(new Date("2026-12-23T23:55:00Z"), "Australia/Sydney")).toBe("2026-12-24"); // 10:55 am
  });

  it("follows the timezone the organisation is set to, and falls back to Sydney as tenant_tz() does", () => {
    setOrgTimeZone("Australia/Perth");
    expect(getOrgTimeZone()).toBe("Australia/Perth");
    expect(orgToday(NIGHT)).toBe("2026-12-23");
    setOrgTimeZone("Australia/Sydney");
    expect(orgToday(NIGHT)).toBe("2026-12-24");
    setOrgTimeZone("Not/AZone");
    expect(getOrgTimeZone()).toBe(DEFAULT_ORG_TIME_ZONE);
    setOrgTimeZone(null);
    expect(getOrgTimeZone()).toBe("Australia/Sydney");
  });

  it("reads a timestamp's date where the organisation is (a check-in at 8 am in Sydney is stored as the day before in UTC)", () => {
    expect(orgDateOf("2026-12-24T21:00:00+00:00", "Australia/Sydney")).toBe("2026-12-25");
    expect("2026-12-24T21:00:00+00:00".slice(0, 10)).toBe("2026-12-24"); // what the Attendances card used to compare
    expect(orgDateOf("not a date", "Australia/Sydney")).toBe("");
  });

  it("counts days from the organisation's today", () => {
    setOrgTimeZone("Australia/Sydney");
    expect(orgDaysFromToday(7, NIGHT)).toBe("2026-12-31");
    expect(orgDaysFromToday(8, NIGHT)).toBe("2027-01-01");
    expect(orgDaysFromToday(-1, NIGHT)).toBe("2026-12-23");
    expect(orgDateOf(NIGHT.getTime() + 30 * 86400000)).toBe("2027-01-23");
  });

  it("does calendar arithmetic without a timezone", () => {
    expect(addDaysYmd("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysYmd("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysYmd("2026-03-01", -1)).toBe("2026-02-28");
    expect(localYmd(new Date(2026, 9, 1))).toBe("2026-10-01"); // a local-midnight Date keeps its own date
  });

});

describe("no screen reads today as the UTC date", () => {
  const root = path.resolve(__dirname, "..");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "test") walk(p); }
      else if (/\.(ts|tsx)$/.test(e.name) && !p.endsWith(path.join("lib", "org-date.ts"))) files.push(p);
    }
  };
  walk(root);

  it("never slices the UTC date off now, or off now plus an offset", () => {
    const utcToday = /new Date\((?:Date\.now\(\)[^)]*)?\)\.toISOString\(\)\.(?:slice\(0, ?10\)|split\("T"\)\[0\]|substring\(0, ?10\))/;
    const offenders = files.filter((f) => utcToday.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(root, f));
    expect(offenders).toEqual([]);
  });

  it("the auth context sets the organisation's timezone from its tenant", () => {
    const src = fs.readFileSync(path.join(root, "contexts", "AuthContext.tsx"), "utf8");
    expect(src).toContain("setOrgTimeZone((tenantData as Tenant | null)?.timezone);");
    expect(src).toContain("setOrgTimeZone(null);");
  });
});
