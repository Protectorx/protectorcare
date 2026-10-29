// @vitest-environment node
// The one PII scrubber every help path uses before text reaches a model (supabase/functions/_shared/pii-redact.ts).
// Table-driven: each sample goes through redactPii AND through every help path that wraps it, and they
// must agree — six hand-copied regexes drifting apart is what this replaces.
import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PII_DIGIT_ZEROS, PII_RULES, compilePiiRules, normalisePii, redactPii,
} from "../../supabase/functions/_shared/pii-redact";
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

// N4: the same rule text gave different results in the two engines — JavaScript's \d is ASCII only, PostgreSQL's
// matches every decimal digit — so "call ０４１２ ３４５ ６７８" reached the model while the stored copy said [number].
// Both now normalise first (NFKC, then every decimal digit as ASCII). ONE list of cases pins both: this file
// reads src/test/fixtures/pii-cases.json, the SQL suite has the same rows inline, and the test below fails if
// the two lists differ.
type PiiCase = { id: string; input: string; expected: string };
const FIXTURE = JSON.parse(readFileSync(join(process.cwd(), "src", "test", "fixtures", "pii-cases.json"), "utf8")) as { cases: PiiCase[] };
const CASES = FIXTURE.cases;
const runCompat = (s: string) => compilePiiRules(true).reduce((o, { re, replacement }) => o.replace(re, replacement), normalisePii(s));

describe("the shared cases (src/test/fixtures/pii-cases.json), which the SQL suite runs too", () => {
  it("cover fullwidth, Arabic-Indic, Extended Arabic-Indic and Devanagari digits for every kind, fullwidth e-mail, and every digit set", () => {
    const ids = new Set(CASES.map((c) => c.id));
    expect(ids.size).toBe(CASES.length);
    for (const family of ["fullwidth", "arabic-indic", "extended-arabic-indic", "devanagari"]) {
      for (const kind of ["phone", "dob", "bsb", "account", "medicare", "ndis"]) expect(ids, `${kind}/${family}`).toContain(`${kind}/${family}`);
    }
    expect(ids).toContain("email/fullwidth");
    for (const zero of PII_DIGIT_ZEROS) expect(ids).toContain(`digit-set/U+${zero.toString(16).toUpperCase().padStart(4, "0")}`);
    // _help_redact trims the ends and redactPii does not: no case depends on that difference.
    for (const c of CASES) expect(c.input, c.id).toBe(c.input.trim());
  });

  it.each(CASES.map((c) => [c.id, c.input, c.expected]))("%s", (_id, input, expected) => {
    expect(redactPii(input)).toBe(expected);
    expect(runCompat(input)).toBe(expected);
    expect(redactHelpQuestion(input)).toBe(expected);
    expect(redactForAi(input)).toBe(expected);
  });

  it("the SQL suite runs exactly these cases (the same list, inline)", () => {
    const sql = readFileSync(join(process.cwd(), "supabase", "tests", "helpdesk_chatbot_fixes_regression.sql"), "utf8");
    const begin = sql.indexOf("-- pii-cases: begin");
    const end = sql.indexOf("-- pii-cases: end");
    expect(begin, "helpdesk_chatbot_fixes_regression.sql has no '-- pii-cases: begin' block").toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(begin);
    expect(sql.lastIndexOf("-- pii-cases: begin")).toBe(begin);
    // Only rows that run: comments (-- … and /* … */) are dropped first, string literals kept whole.
    const code = sql.slice(begin, end).replace(/('(?:[^']|'')*')|--[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str?: string) => str ?? " ");
    const lit = "'((?:[^']|'')*)'";
    const un = (v: string) => v.replace(/''/g, "'");
    const rows = [...code.matchAll(new RegExp(`\\(\\s*${lit}\\s*,\\s*${lit}\\s*,\\s*${lit}\\s*\\)`, "g"))]
      .map((m) => ({ id: un(m[1]), input: un(m[2]), expected: un(m[3]) }));
    expect(rows).toEqual(CASES);
  });
});

describe("normalisation before the rules (N4)", () => {
  it("every decimal digit this engine knows is in the table, with the right value", () => {
    const table = new Map<number, number>();
    for (const zero of PII_DIGIT_ZEROS) for (let d = 0; d < 10; d++) table.set(zero + d, d);
    expect(table.size, "digit sets overlap").toBe(PII_DIGIT_ZEROS.length * 10);
    expect([...PII_DIGIT_ZEROS]).toEqual([...PII_DIGIT_ZEROS].sort((a, b) => a - b));
    const isNd = (cp: number) => /\p{Nd}/u.test(String.fromCodePoint(cp));
    let runStart = -1;
    for (let cp = 0x80; cp <= 0x10FFFF; cp++) {
      if (cp >= 0xD800 && cp <= 0xDFFF) continue;
      if (!isNd(cp)) { runStart = -1; continue; }
      if (runStart < 0 || !isNd(cp - 1)) runStart = cp;
      // A newer Unicode added a digit set: add it to PII_DIGIT_ZEROS and public._help_ascii_digits (and a digit-set case).
      expect(table.get(cp), `U+${cp.toString(16)} is a decimal digit the table lacks`).toBe((cp - runStart) % 10);
    }
    // Sets the engine doesn't know yet are allowed (the table may be newer); every set it knows is whole.
    for (const zero of PII_DIGIT_ZEROS) {
      const known = Array.from({ length: 10 }, (_, d) => isNd(zero + d));
      expect(known.every((k) => k === known[0]), `U+${zero.toString(16)}`).toBe(true);
    }
    expect(PII_DIGIT_ZEROS).toEqual(expect.arrayContaining([0xFF10, 0x0660, 0x06F0, 0x0966]));
  });

  it("every digit in the table becomes its ASCII digit", () => {
    let all = "";
    for (const zero of PII_DIGIT_ZEROS) for (let d = 0; d < 10; d++) all += String.fromCodePoint(zero + d);
    expect(normalisePii(all)).toBe("0123456789".repeat(PII_DIGIT_ZEROS.length));
    expect(normalisePii("x" + all.slice(0, 10) + "y")).toBe("x0123456789y");
  });

  it("NFKC first, then the digits; ASCII text comes back as it was", () => {
    expect(normalisePii("ｊａｎｅ＠ｅｘ．ｃｏｍ")).toBe("jane@ex.com");
    expect(normalisePii("०४१२ ٣٤٥ ۶۷۸")).toBe("0412 345 678");
    expect(normalisePii("⁰⁴¹²\u00A0①")).toBe("0412 1");
    const ascii = "add 3 shifts at 10:30 - ascii only, (02) [x] ~";
    expect(normalisePii(ascii)).toBe(ascii);
    expect(normalisePii("Café 名前 — ok")).toBe("Café 名前 — ok");
    expect(normalisePii("Cafe\u0301")).toBe("Café");
    // Latin-1 counts as non-ASCII too: superscript one, two, three and NBSP are below U+0100.
    expect(normalisePii("x\u00B9\u00B2\u00B3\u00A0y")).toBe("x123 y");
    expect(redactPii("call \u00B9\u00B3\u00A0\u00B9\u00B9\u00A0\u00B9\u00B2")).toBe("call [number]");
  });
});

// A seeded fuzz over the same rules: each case is built from parts whose placeholder is known (a phone, ID,
// date, BSB, account or e-mail written in random digit scripts, with fullwidth letters and odd spaces) and
// parts that must stay, joined by ordinary words, so the expected text is known exactly.
type FuzzPart = { text: string; expected: string };
const FUZZ_PII: Array<[string, string]> = [
  ["0412 345 678", "[number]"], ["0412345678", "[number]"], ["(02) 9123 4567", "[number]"], ["+61 412 345 678", "[number]"],
  ["13 11 14", "[number]"], ["1300 123 456", "[number]"], ["430123456", "[number]"], ["430 123 456", "[number]"],
  ["2123 45670 1", "[number]"], ["12/03/1980", "[date]"], ["1/2/80", "[date]"], ["12-03-1980", "[date]"],
  ["12.03.1980", "[date]"], ["1980-03-12", "[date]"], ["12 March 1980", "[date]"], ["12th of Mar 1980", "[date]"],
  ["March 12, 1980", "[date]"], ["12-Mar-1980", "[date]"], ["dob 120380", "dob [date]"],
  ["date of birth 12031980", "date of birth [date]"], ["062-000", "[bsb]"], ["062 000", "[bsb]"],
  ["account 123456", "account [account]"], ["acct # 1234567", "acct # [account]"], ["Acc No: 123456", "Acc No: [account]"],
  ["jane.doe@example.com", "[email]"], ["jane12@ex.com.au", "[email]"], ["zoë@müller.de", "[email]"],
];
const FUZZ_KEPT = ["3 shifts", "10:30", "$67.56", "the 2026 price guide", "2 workers", "shift 4", "café", "名前"];
const FUZZ_WORDS = ["then", "and", "please", "also", "next", "ok", "for", "with"];
/** Digits a person might type: ASCII, any digit set in the table, or a form NFKC turns into 0-9. */
const NFKC_DIGITS = ["⁰¹²³⁴⁵⁶⁷⁸⁹", "⓪①②③④⑤⑥⑦⑧⑨"].map((s) => Array.from(s));
const ODD_SPACES = [" ", "\u00A0", "\u3000", "\u2002", "\u202F"]; // NFKC → " "

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function piiFuzzCases(seed: number, n: number): PiiCase[] {
  const rnd = mulberry32(seed);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
  const digitIn = (d: number, how: number): string => {
    if (how === 0) return String(d);
    if (how <= PII_DIGIT_ZEROS.length) return String.fromCodePoint(PII_DIGIT_ZEROS[how - 1] + d);
    return NFKC_DIGITS[how - PII_DIGIT_ZEROS.length - 1][d];
  };
  const scripts = 1 + PII_DIGIT_ZEROS.length + NFKC_DIGITS.length;
  const render = (ascii: string): string => {
    const one = rnd() < 0.7 ? Math.floor(rnd() * scripts) : -1; // one script for the part, or a new one per digit
    const wide = rnd() < 0.25; // letters and punctuation in fullwidth
    return Array.from(ascii, (c) => {
      if (c >= "0" && c <= "9") return digitIn(Number(c), one >= 0 ? one : Math.floor(rnd() * scripts));
      if (c === " ") return pick(ODD_SPACES);
      if (wide && c > " " && c <= "~") return String.fromCodePoint(c.charCodeAt(0) + 0xFEE0);
      return c;
    }).join("");
  };
  const out: PiiCase[] = [];
  for (let i = 0; i < n; i++) {
    const parts: FuzzPart[] = [];
    const count = 1 + Math.floor(rnd() * 5);
    for (let j = 0; j < count; j++) {
      if (rnd() < 0.7) {
        const [ascii, expected] = pick(FUZZ_PII);
        parts.push({ text: render(ascii), expected });
      } else {
        const kept = pick(FUZZ_KEPT);
        parts.push({ text: render(kept), expected: kept });
      }
    }
    let input = rnd() < 0.5 ? render(pick(FUZZ_WORDS)) + " " : "";
    let expected = input ? normalisePii(input) : "";
    parts.forEach((p, j) => {
      if (j > 0) {
        const w = pick(FUZZ_WORDS);
        const sep = rnd() < 0.3 ? `, ${w} ` : ` ${w} `;
        input += sep;
        expected += sep;
      }
      input += p.text;
      expected += p.expected;
    });
    out.push({ id: `fuzz-${seed}-${i}`, input, expected });
  }
  return out;
}

describe("seeded fuzz: 2,000 mixed-script cases against their known placeholders (N4)", () => {
  const cases = piiFuzzCases(20261029, 2000);

  it("the generator really mixes scripts (not just ASCII)", () => {
    const nonAscii = cases.filter((c) => /[\u0080-\uffff]/.test(c.input)).length;
    expect(nonAscii).toBeGreaterThan(1800);
    expect(new Set(cases.map((c) => c.input)).size).toBeGreaterThan(1900);
    // Every digit form the generator can write turns up somewhere.
    const all = cases.map((c) => c.input).join("");
    for (const zero of [0xFF10, 0x0660, 0x06F0, 0x0966, 0x1D7CE, 0x1E950]) expect(all).toContain(String.fromCodePoint(zero + 4));
    for (const forms of NFKC_DIGITS) expect(all).toContain(forms[4]);
  });

  it("every case comes out exactly as expected, on both rule forms, and twice is the same as once", () => {
    const bad: string[] = [];
    for (const c of cases) {
      const got = redactPii(c.input);
      if (got !== c.expected) bad.push(`${c.id}: ${JSON.stringify(c.input)} → ${JSON.stringify(got)}, expected ${JSON.stringify(c.expected)}`);
      else if (runCompat(c.input) !== c.expected) bad.push(`${c.id} (compat): ${JSON.stringify(c.input)}`);
      else if (redactPii(got) !== got) bad.push(`${c.id} (not idempotent)`);
    }
    expect(bad.slice(0, 10)).toEqual([]);
  });

  it("no digit survives inside a redacted part", () => {
    for (const c of cases) expect(redactPii(c.input).replace(/10:30|\$67\.56|2026|\b[234]\b/g, ""), c.id).not.toMatch(/\p{Nd}/u);
  });
});
