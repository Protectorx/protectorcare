// @vitest-environment node
// The one PII scrubber every help path uses before text reaches a model (supabase/functions/_shared/pii-redact.ts).
// Table-driven: each sample goes through redactPii AND through every help path that wraps it, and they
// must agree — six hand-copied regexes drifting apart is what this replaces.
import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PII_RULES, compilePiiRules, redactPii } from "../../supabase/functions/_shared/pii-redact";
import { redactHelpQuestion, sanitiseHelpHistory, buildHelpAnswerMessages } from "../../supabase/functions/_shared/help-answer-ai";
import { buildHelpAiMessages, redactForAi } from "../../supabase/functions/_shared/help-guide-ai";

const REDACTED: Array<[string, string, string]> = [
  // [what, input, expected]
  ["email", "send it to jane.doe+care@example.com.au please", "send it to [email] please"],
  ["mobile", "call 0412 345 678", "call [number]"],
  ["mobile, international", "call +61 412 345 678 now", "call [number] now"],
  ["landline with area code in brackets", "ring (02) 9123 4567", "ring [number]"],
  ["dotted mobile", "0412.345.678", "[number]"],
  ["13 number", "phone 13 11 14", "phone [number]"],
  ["NDIS number (9 digits)", "NDIS 430123456 plan", "NDIS [number] plan"],
  ["NDIS number spaced", "participant 430 123 456", "participant [number]"],
  ["Medicare number with IRN", "Medicare 2123 45670 1", "Medicare [number]"],
  ["long account number", "account 12345678 missing", "account [number] missing"],
  ["date of birth dd/mm/yyyy", "born 12/03/1980", "born [date]"],
  ["date d/m/yy", "dob 1/2/80", "dob [date]"],
  ["date dd-mm-yyyy (not a [number])", "dob 12-03-1980", "dob [date]"],
  ["date dd.mm.yyyy", "born 12.03.1980", "born [date]"],
  ["ISO date", "born 1980-03-12", "born [date]"],
  ["written date", "born 12 March 1980", "born [date]"],
  ["written date, ordinal 'of'", "born 12th of Mar 1980", "born [date]"],
  ["written date, US order", "born March 12, 1980", "born [date]"],
  ["BSB with a dash", "BSB 062-000", "BSB [bsb]"],
  ["BSB with a space", "bank 062 000 acc", "bank [bsb] acc"],
  ["BSB written without a separator", "bsb 062000", "bsb [account]"],
  ["short account number after the word account", "account number 123456", "account number [account]"],
  ["acct #", "acct # 1234567", "acct # [account]"],
  // RA-6: date-of-birth, account and e-mail spellings the first version missed.
  ["date dd-Mon-yyyy", "DOB 12-Mar-1980", "DOB [date]"],
  ["written date, two-digit year", "DOB 12 Mar 80", "DOB [date]"],
  ["written date, no separators", "DOB 12Mar1980", "DOB [date]"],
  ["written date, ordinal and '80", "born 12th Mar '80", "born [date]"],
  ["bare digits after a date-of-birth word", "dob: 120380", "dob: [date]"],
  ["8 bare digits after 'date of birth' (a date, not a [number])", "date of birth 12031980", "date of birth [date]"],
  ["acc no", "Acc No: 123456", "Acc No: [account]"],
  ["acc.", "acc. 1234567", "acc. [account]"],
  ["accented e-mail", "email zoë@example.com", "email [email]"],
  ["accented e-mail, dotted (not half of it)", "email renée.dupont@gmail.com", "email [email]"],
  ["accented e-mail domain", "write to jane@müller.de", "write to [email]"],
];

const KEPT: Array<[string, string]> = [
  // Names and street addresses are NOT regex-detectable without eating real UI words: the assistant's
  // on-screen warning covers them. Pinned so nobody assumes otherwise.
  ["a name", "how do I add notes for John Smith"],
  ["a street address", "change the address to 12 Smith St Parramatta"],
  ["small numbers", "add 3 shifts for 2 workers at 10:30"],
  ["a support item number", "price for 01_011_0107_1_1"],
  ["a year on its own", "the 2026 price guide"],
  ["a price", "rate is $67.56 an hour"],
  ["a month with no year", "leave in May"],
  // Month names are whole words, and a two-digit "year" that starts a time is a time.
  ["a word that starts like a month", "3 separate 10 minute shifts"],
  ["a day and a time", "roster for 12 May 10:30am"],
  ["a day and an hour", "shift 3 Mar 10am start"],
  ["a word that starts with acc", "accommodation 12345 rooms"],
];

describe("redactPii", () => {
  it.each(REDACTED)("%s", (_what, input, expected) => {
    expect(redactPii(input)).toBe(expected);
  });

  it.each(KEPT)("leaves %s alone", (_what, input) => {
    expect(redactPii(input)).toBe(input);
  });

  it("is idempotent and never throws", () => {
    for (const [, input] of REDACTED) expect(redactPii(redactPii(input))).toBe(redactPii(input));
    expect(redactPii(undefined)).toBe("");
    expect(redactPii(null)).toBe("");
    expect(redactPii(42)).toBe("42");
  });

  it("every help path that sends text to a model gives the same result", () => {
    for (const [, input, expected] of REDACTED) {
      expect(redactHelpQuestion(input)).toBe(expected);
      expect(redactForAi(input)).toBe(expected);
      expect(sanitiseHelpHistory([{ question: input, answer: input }])[0]).toEqual({ question: expected, answer: expected });
    }
  });

  it("nothing personal reaches either help prompt", () => {
    const q = "born 12/03/1980, BSB 062-000, account 123456, NDIS 430123456, ph 0412 345 678, jane@example.com";
    const answerMsgs = JSON.stringify(buildHelpAnswerMessages(q, [{ id: "clients", title: "Clients", route: "/clients", labels: [] }],
      [{ question: q, answer: q }]));
    const guideMsgs = JSON.stringify(buildHelpAiMessages(q, [{ id: "add-prices", title: "Add prices", summary: "", keywords: [] }]));
    for (const s of [answerMsgs, guideMsgs]) {
      expect(s).not.toMatch(/1980|062-000|123456|430123456|0412|jane@/);
    }
  });

  it("rules are written so the SQL twins can run them unchanged (PostgreSQL ARE)", () => {
    for (const r of PII_RULES) {
      // \b is a backspace in PostgreSQL's regex dialect; named groups don't exist there.
      expect(r.source, r.name).not.toMatch(/\\b|\(\?<[A-Za-z]/);
      expect(["g", "gi"]).toContain(r.flags);
      expect(r.replacement).toMatch(/^\[[a-z]+\]$/);
    }
    // Order matters: dates before the generic number rule, BSB after it.
    const names = PII_RULES.map((r) => r.name);
    expect(names.indexOf("date")).toBeLessThan(names.indexOf("number"));
    expect(names.indexOf("number")).toBeLessThan(names.indexOf("bsb"));
  });

  it("browsers without lookbehind (Safari before 16.4) get the compat forms, with the same results", () => {
    const compat = compilePiiRules(true);
    const run = (s: string) => compat.reduce((o, { re, replacement }) => o.replace(re, replacement), s);
    for (const [, input, expected] of REDACTED) expect(run(input), input).toBe(expected);
    for (const [, input] of KEPT) expect(run(input), input).toBe(input);
    for (const r of PII_RULES) {
      if (/\(\?<[!=]/.test(r.source)) expect(r.compat, r.name).toBeDefined();
      if (r.compat) expect(r.compat.source, r.name).not.toMatch(/\(\?<[!=]/);
    }
  });

  it("an engine that can't parse lookbehind still imports the module and redacts (compiled lazily, then compat)", async () => {
    const Real = RegExp;
    class NoLookbehind extends Real {
      constructor(source: string | RegExp, flags?: string) {
        if (String(source).includes("(?<")) throw new SyntaxError("Invalid regular expression: invalid group specifier name");
        super(source, flags);
      }
    }
    vi.resetModules();
    vi.stubGlobal("RegExp", NoLookbehind);
    try {
      const mod = await import("../../supabase/functions/_shared/pii-redact");
      for (const [, input, expected] of REDACTED) expect(mod.redactPii(input), input).toBe(expected);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("the SQL twin (the latest public._help_redact) runs the same rules, in the same order", () => {
    // The newest migration that (re)defines _help_redact is what the database runs.
    const dir = join(process.cwd(), "supabase", "migrations");
    const latest = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
      .filter((f) => /create or replace function public\._help_redact\(/i.test(readFileSync(join(dir, f), "utf8"))).pop();
    expect(latest).toBeDefined();
    const sql = readFileSync(join(dir, latest!), "utf8");
    const at = sql.search(/create or replace function public\._help_redact\(/i);
    const body = sql.slice(at, sql.indexOf("$$;", sql.indexOf("$$", at) + 2) + 3);
    const rules = [...body.matchAll(/regexp_replace\(\s*\w+\s*,\s*'((?:[^']|'')*)'\s*,\s*'([^']*)'\s*,\s*'([a-z]+)'\s*\)/g)]
      .map((m) => ({ source: m[1].replace(/''/g, "'"), replacement: m[2], flags: m[3] }));
    expect(rules, latest).toEqual(PII_RULES.map(({ source, replacement, flags }) => ({ source, replacement, flags })));
  });
});
