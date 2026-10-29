// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * CI GATE — SQL regression suites must not swallow a failure through NULL.
 *
 * Every suite in supabase/tests collects its failures in a text accumulator and raises at the end:
 *
 *     fails := fails || '[X1 expected 3, got ' || v_n || '] ';
 *     ...
 *     if fails <> '' then raise exception 'X REGRESSION FAILED: %', fails; end if;
 *
 * If any part of an appended message is NULL (v_n above, when the row the test reads is missing),
 * `||` makes the whole accumulator NULL. Every later failure is lost with it, and `NULL <> ''` is
 * NULL, so the IF is skipped and the suite PASSES while reporting nothing. The suites therefore use:
 *
 *     fails := fails || coalesce(<message>, '[<suite>:<line> failure (message had a NULL part)]');
 *     if fails is distinct from '' then
 *       raise exception '...%', coalesce(fails, '<a failure message contained NULL; see the suite>');
 *
 * This gate fails on any append that is not wrapped that way, on a final `acc <> ''` / `acc != ''`
 * check, on a RAISE that passes the bare accumulator, and on an accumulator that is never checked.
 * The wrapping can be applied mechanically (the one-off rewriter from the change that added this
 * gate did exactly that, and it implements the same rule as this file).
 *
 * The check reads the SQL with a real PostgreSQL / PL/pgSQL lexer, not a regex: '...' with ''
 * escapes, E'...' with backslash escapes, "quoted identifiers", $tag$ dollar quotes (each body is
 * lexed again as code, so DO bodies and EXECUTE'd DO blocks are checked; a body that does not lex as
 * code, such as prose with an apostrophe, is treated as a string), -- and nested /* comments, and
 * psql backslash commands. So a `;` or `||` inside a string, or an append in a comment, is not
 * misread.
 *
 * What counts:
 * - An accumulator is a variable that is appended to itself (`x := x || ...`, or `=`), is not
 *   declared with an array type (`v_ids uuid[]` builders are skipped), and is compared with ''
 *   somewhere, or is named `fails` / `v_fail`.
 * - An append is wrapped only when its whole right-hand expression is ONE top-level
 *   `coalesce(..., '<string literal>')`. `coalesce(a, 'x') || b` is not wrapped: b can still be NULL.
 * - A final check is safe only as `acc is distinct from ''`, and the RAISE inside it must pass
 *   `coalesce(acc, '<literal>')`, not the bare accumulator.
 *
 * It does not catch the other half of the defect: an assertion such as `if v_status <> 'held' then`
 * that records nothing when v_status is NULL. That needs a judgment per site, so it is a review item,
 * not a lint.
 */

const TESTS_DIR = join(process.cwd(), "supabase", "tests");

/**
 * PENDING: suites this gate does not check yet. When the gate was added, these four were being
 * edited on two other open branches (the subcontractor-claim review fix and the two-person identity
 * fix), so they could not be converted in the same change. A patch with their conversion waits to
 * be applied after both branches merge; once it is applied, empty this list. The "pending list" test
 * below fails as soon as a listed suite already passes, so the list cannot go stale. Do not add new
 * suites here; convert them instead.
 */
const PENDING = new Set<string>([
  "shift_authorisation_guard_regression.sql",
  "subcontractor_design_regression.sql",
  "sub_accounting_sync_regression.sql",
  "audit_money_security_regression.sql",
]);

const NULL_FINAL_MSG = "<a failure message contained NULL; see the suite>";
const DEFAULT_ACCS = new Set(["fails", "v_fail"]);

// ----------------------------------------------------------------------------------------- lexer
type Kind = "ws" | "comment" | "str" | "dollar" | "ident" | "qident" | "num" | "op" | "punct" | "param" | "meta" | "other";
interface Tok { kind: Kind; start: number; end: number; text: string; low: string }

class LexError extends Error {}

const tok = (kind: Kind, start: number, end: number, text: string): Tok =>
  ({ kind, start, end, text, low: kind === "ident" ? text.toLowerCase() : text });

const WS = " \t\r\n\f\v";
const OP_CHARS = "+-*/<>=~!@#%^&|`?";
const IDENT_START = /[A-Za-z_\u0080-\uffff]/;
const IDENT_RE = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/y;
const DOLLAR_TAG_RE = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;
const NUM_RE = /(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const PARAM_RE = /\$\d+/y;

/** The match of a sticky regex at s[i], confined to s[i:end]. */
function matchAt(re: RegExp, s: string, i: number, end: number): string | null {
  re.lastIndex = i;
  const m = re.exec(s);
  if (!m) return null;
  if (i + m[0].length <= end) return m[0];
  re.lastIndex = 0;
  const m2 = re.exec(s.slice(i, end));
  return m2 ? m2[0] : null;
}

/** s[i] is the opening quote; index just past the closing one. '' always escapes, \ too in E''. */
function scanString(s: string, i: number, end: number, backslash: boolean): number {
  let j = i + 1;
  while (j < end) {
    const c = s[j];
    if (backslash && c === "\\") { j += 2; continue; }
    if (c === "'") {
      if (j + 1 < end && s[j + 1] === "'") { j += 2; continue; }
      return j + 1;
    }
    j++;
  }
  throw new LexError(`unterminated string literal at offset ${i}`);
}

function lex(s: string, start = 0, end = s.length, toplevel = false): Tok[] {
  const toks: Tok[] = [];
  let i = start;
  let atLineStart = true;
  while (i < end) {
    const c = s[i];
    if (WS.includes(c)) {
      let j = i;
      while (j < end && WS.includes(s[j])) j++;
      if (s.slice(i, j).includes("\n")) atLineStart = true;
      toks.push(tok("ws", i, j, s.slice(i, j)));
      i = j;
      continue;
    }
    if (toplevel && c === "\\" && atLineStart) { // psql meta-command
      let j = s.indexOf("\n", i);
      if (j < 0 || j > end) j = end;
      toks.push(tok("meta", i, j, s.slice(i, j)));
      i = j;
      continue;
    }
    atLineStart = false;
    if (s.startsWith("--", i)) {
      let j = s.indexOf("\n", i);
      if (j < 0 || j > end) j = end;
      toks.push(tok("comment", i, j, s.slice(i, j)));
      i = j;
      continue;
    }
    if (s.startsWith("/*", i)) {
      let depth = 0;
      let j = i;
      while (j < end) {
        if (s.startsWith("/*", j)) { depth++; j += 2; }
        else if (s.startsWith("*/", j)) { depth--; j += 2; if (depth === 0) break; }
        else j++;
      }
      if (depth !== 0 || j > end) throw new LexError(`unterminated /* comment at offset ${i}`);
      toks.push(tok("comment", i, j, s.slice(i, j)));
      i = j;
      continue;
    }
    if (c === "'") {
      const j = scanString(s, i, end, false);
      toks.push(tok("str", i, j, s.slice(i, j)));
      i = j;
      continue;
    }
    if (IDENT_START.test(c)) { // identifiers, and the prefixed strings E'' B'' X'' N'' U&''
      const word = matchAt(IDENT_RE, s, i, end)!;
      const j = i + word.length;
      const lw = word.toLowerCase();
      if (j < end && s[j] === "'" && ["e", "b", "x", "n"].includes(lw)) {
        const k = scanString(s, j, end, lw === "e");
        toks.push(tok("str", i, k, s.slice(i, k)));
        i = k;
        continue;
      }
      if (lw === "u" && s.startsWith("&'", j)) {
        const k = scanString(s, j + 1, end, false);
        toks.push(tok("str", i, k, s.slice(i, k)));
        i = k;
        continue;
      }
      if (lw === "u" && s.startsWith('&"', j)) {
        let k = s.indexOf('"', j + 2);
        while (k >= 0 && k + 1 < end && s[k + 1] === '"') k = s.indexOf('"', k + 2);
        if (k < 0 || k >= end) throw new LexError(`unterminated U&"" identifier at offset ${i}`);
        toks.push(tok("qident", i, k + 1, s.slice(i, k + 1)));
        i = k + 1;
        continue;
      }
      toks.push(tok("ident", i, j, word));
      i = j;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let k: number;
      for (;;) {
        k = s.indexOf('"', j);
        if (k < 0 || k >= end) throw new LexError(`unterminated quoted identifier at offset ${i}`);
        if (k + 1 < end && s[k + 1] === '"') { j = k + 2; continue; }
        break;
      }
      toks.push(tok("qident", i, k + 1, s.slice(i, k + 1)));
      i = k + 1;
      continue;
    }
    if (c === "$") { // dollar quote, or a $1 parameter
      const tag = matchAt(DOLLAR_TAG_RE, s, i, end);
      if (tag) {
        const k = s.indexOf(tag, i + tag.length);
        if (k < 0 || k + tag.length > end) throw new LexError(`unterminated dollar quote ${tag} at offset ${i}`);
        toks.push(tok("dollar", i, k + tag.length, s.slice(i, k + tag.length)));
        i = k + tag.length;
        continue;
      }
      const p = matchAt(PARAM_RE, s, i, end);
      if (p) { toks.push(tok("param", i, i + p.length, p)); i += p.length; continue; }
      toks.push(tok("other", i, i + 1, c));
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && i + 1 < end && /[0-9]/.test(s[i + 1]))) {
      const n = matchAt(NUM_RE, s, i, end)!;
      toks.push(tok("num", i, i + n.length, n));
      i += n.length;
      continue;
    }
    if (c === ":") {
      if (s.startsWith(":=", i)) { toks.push(tok("op", i, i + 2, ":=")); i += 2; continue; }
      if (s.startsWith("::", i)) { toks.push(tok("punct", i, i + 2, "::")); i += 2; continue; }
      toks.push(tok("punct", i, i + 1, ":"));
      i++;
      continue;
    }
    if (OP_CHARS.includes(c)) { // PostgreSQL's operator rule (scan.l)
      let j = i;
      while (j < end && OP_CHARS.includes(s[j])) {
        if (j > i && (s.startsWith("--", j) || s.startsWith("/*", j))) break;
        j++;
      }
      let op = s.slice(i, j);
      if (op.length > 1 && ![..."~!@#%^&|`?"].some((ch) => op.includes(ch))) {
        while (op.length > 1 && "+-".includes(op[op.length - 1])) op = op.slice(0, -1);
      }
      toks.push(tok("op", i, i + op.length, op));
      i += op.length;
      continue;
    }
    if ("()[],;.".includes(c)) { toks.push(tok("punct", i, i + 1, c)); i++; continue; }
    toks.push(tok("other", i, i + 1, c));
    i++;
  }
  return toks;
}

/** Significant tokens of one code context: the file, or a dollar-quoted body that lexes as code. */
function regions(s: string): Tok[][] {
  const out: Tok[][] = [];
  const stack: Tok[][] = [lex(s, 0, s.length, true)];
  while (stack.length) {
    const sig = stack.pop()!.filter((t) => t.kind !== "ws" && t.kind !== "comment" && t.kind !== "meta");
    out.push(sig);
    for (const t of sig) {
      if (t.kind !== "dollar") continue;
      const tagLen = t.text.indexOf("$", 1) + 1;
      try {
        stack.push(lex(s, t.start + tagLen, t.end - tagLen));
      } catch (e) {
        if (!(e instanceof LexError)) throw e; // not code (prose in a $p$ string): a plain string
      }
    }
  }
  return out;
}

// -------------------------------------------------------------------------------------- analysis
const isIdent = (t: Tok | undefined, name?: string) => !!t && t.kind === "ident" && (name === undefined || t.low === name);
const isPunct = (t: Tok | undefined, ...texts: string[]) => !!t && t.kind === "punct" && texts.includes(t.text);
const STMT_BOUNDARY = new Set([";", "then", "else", "loop", "begin", "declare", ">>"]);
const CLAUSES = new Set(["from", "where", "into", "group", "order", "limit", "union", "having", "offset", "except", "intersect", "window"]);

function findMatching(sig: Tok[], i: number): number {
  const closer = sig[i].text === "(" ? ")" : "]";
  let depth = 0;
  for (let j = i; j < sig.length; j++) {
    if (isPunct(sig[j], "(", "[")) depth++;
    else if (isPunct(sig[j], ")", "]")) {
      depth--;
      if (depth === 0) {
        if (sig[j].text !== closer) throw new LexError(`mismatched bracket at offset ${sig[j].start}`);
        return j;
      }
    }
  }
  throw new LexError(`unbalanced ${sig[i].text} at offset ${sig[i].start}`);
}

/** Index of the ';' at bracket depth 0 that ends the statement containing sig[i]. */
function statementEnd(sig: Tok[], i: number): number | null {
  let depth = 0;
  for (let j = i; j < sig.length; j++) {
    if (isPunct(sig[j], "(", "[")) depth++;
    else if (isPunct(sig[j], ")", "]")) depth--;
    else if (isPunct(sig[j], ";") && depth === 0) return j;
  }
  return null;
}

/** Names declared with an array type anywhere in the file (`v_ids uuid[]`, `v_x text array`). */
function arrayDeclared(regs: Tok[][]): Set<string> {
  const out = new Set<string>();
  for (const sig of regs) {
    for (let i = 1; i < sig.length - 1; i++) {
      const t = sig[i];
      if (t.kind !== "ident" || !(isPunct(sig[i - 1], ";") || isIdent(sig[i - 1], "declare"))) continue;
      const ty = sig[i + 1];
      if (ty.kind !== "ident" || ty.low === "constant") continue;
      let k = i + 2;
      while (k < sig.length && sig[k].kind === "ident" && ["varying", "precision", "with", "without", "time", "zone"].includes(sig[k].low)) k++;
      if (isPunct(sig[k], "(")) k = findMatching(sig, k) + 1;
      if (isPunct(sig[k], "[") || isIdent(sig[k], "array")) out.add(t.low);
    }
  }
  return out;
}

interface Append { acc: number; expr0: number; semi: number }

/** `x := x || <expr>;` (or `x = x || ...` at the start of a statement). */
function selfAppends(sig: Tok[]): Append[] {
  const out: Append[] = [];
  for (let i = 0; i < sig.length - 3; i++) {
    const a = sig[i];
    const op = sig[i + 1];
    if (a.kind !== "ident" || op.kind !== "op" || (op.text !== ":=" && op.text !== "=")) continue;
    if (op.text === "=" && i > 0) {
      const prev = sig[i - 1];
      if (!(isPunct(prev, ";") || (prev.kind === "ident" && STMT_BOUNDARY.has(prev.low)) || (prev.kind === "op" && prev.text === ">>"))) continue;
    }
    if (i > 0 && isPunct(sig[i - 1], ".")) continue; // r.fails := r.fails || ...
    if (!isIdent(sig[i + 2], a.low) || isPunct(sig[i + 3], ".")) continue;
    if (!(sig[i + 3].kind === "op" && sig[i + 3].text === "||")) continue;
    const semi = statementEnd(sig, i + 4);
    if (semi === null || semi === i + 4) throw new LexError(`append at offset ${a.start} has no terminating ';'`);
    out.push({ acc: i, expr0: i + 4, semi });
  }
  return out;
}

const comparedToEmpty = (sig: Tok[], i: number) =>
  sig[i].kind === "ident" && sig[i + 1]?.kind === "op" && ["<>", "!="].includes(sig[i + 1].text) && sig[i + 2]?.kind === "str" && sig[i + 2].text === "''";
const distinctFromEmpty = (sig: Tok[], i: number) =>
  sig[i].kind === "ident" && isIdent(sig[i + 1], "is") && isIdent(sig[i + 2], "distinct") && isIdent(sig[i + 3], "from") && sig[i + 4]?.kind === "str" && sig[i + 4].text === "''";

/** The whole expression sig[e0..e1] is exactly coalesce(..., '<string literal>'). */
function isWrapped(sig: Tok[], e0: number, e1: number): boolean {
  if (!isIdent(sig[e0], "coalesce") || e0 + 1 > e1 || !isPunct(sig[e0 + 1], "(")) return false;
  if (findMatching(sig, e0 + 1) !== e1) return false;
  let depth = 0;
  let lastComma = -1;
  for (let j = e0 + 2; j < e1; j++) {
    if (isPunct(sig[j], "(", "[")) depth++;
    else if (isPunct(sig[j], ")", "]")) depth--;
    else if (isPunct(sig[j], ",") && depth === 0) lastComma = j;
  }
  return lastComma >= 0 && lastComma + 2 === e1 && sig[lastComma + 1].kind === "str";
}

/** A FROM/WHERE/INTO/... at depth 0 in the appended expression: wrapping it would not be valid. */
function topLevelClause(sig: Tok[], e0: number, e1: number): Tok | null {
  let depth = 0;
  let caseDepth = 0;
  for (let j = e0; j <= e1; j++) {
    const t = sig[j];
    if (isPunct(t, "(", "[")) depth++;
    else if (isPunct(t, ")", "]")) depth--;
    else if (t.kind === "ident" && depth === 0) {
      if (t.low === "case") caseDepth++;
      else if (t.low === "end" && caseDepth) caseDepth--;
      else if (caseDepth === 0 && CLAUSES.has(t.low) && !(t.low === "from" && isIdent(sig[j - 1], "distinct"))) return t;
    }
  }
  return null;
}

/** The arguments after the format string of each RAISE in sig[b0..b1): accumulator args, bare or coalesced. */
function raiseArgs(sig: Tok[], b0: number, b1: number, accs: Set<string>): { tok: Tok; bare: boolean }[] {
  const out: { tok: Tok; bare: boolean }[] = [];
  let m = b0;
  while (m < b1) {
    if (!isIdent(sig[m], "raise")) { m++; continue; }
    const end = statementEnd(sig, m);
    if (end === null || end > b1) break;
    let k = m + 1;
    while (k < end && sig[k].kind !== "str" && !isIdent(sig[k], "using")) k++;
    if (k < end && sig[k].kind === "str") {
      k++;
      let depth = 0;
      let arg0 = -1;
      const args: [number, number][] = [];
      for (; k <= end; k++) {
        const t = sig[k];
        if (isPunct(t, "(", "[")) depth++;
        else if (isPunct(t, ")", "]")) depth--;
        if (depth === 0 && (isPunct(t, ",", ";") || isIdent(t, "using"))) {
          if (arg0 >= 0) args.push([arg0, k - 1]);
          if (isPunct(t, ",")) arg0 = k + 1;
          else break;
        }
      }
      for (const [a0, a1] of args) {
        if (a0 === a1 && sig[a0].kind === "ident" && accs.has(sig[a0].low)) out.push({ tok: sig[a0], bare: true });
        else if (a1 - a0 === 5 && isIdent(sig[a0], "coalesce") && isPunct(sig[a0 + 1], "(") && sig[a0 + 2].kind === "ident"
          && accs.has(sig[a0 + 2].low) && isPunct(sig[a0 + 3], ",") && sig[a0 + 4].kind === "str" && isPunct(sig[a0 + 5], ")")) {
          out.push({ tok: sig[a0 + 2], bare: false });
        }
      }
    }
    m = end + 1;
  }
  return out;
}

/** Every NULL-safety violation in one suite's text, as "suite:line message" (empty when clean). */
function violations(text: string, suite: string): string[] {
  const nl: number[] = [];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) nl.push(i);
  const lineOf = (pos: number) => { // 1-based
    let lo = 0;
    let hi = nl.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (nl[mid] < pos) lo = mid + 1; else hi = mid; }
    return lo + 1;
  };
  const v: string[] = [];
  try {
    const regs = regions(text);
    // accumulators
    const appended = new Set<string>();
    const compared = new Set<string>();
    for (const sig of regs) {
      for (const a of selfAppends(sig)) appended.add(sig[a.acc].low);
      for (let i = 0; i < sig.length - 2; i++) if (comparedToEmpty(sig, i) || distinctFromEmpty(sig, i)) compared.add(sig[i].low);
    }
    const arrays = arrayDeclared(regs);
    const accs = new Set([...appended, ...[...compared].filter((n) => DEFAULT_ACCS.has(n))]
      .filter((n) => !arrays.has(n) && (compared.has(n) || DEFAULT_ACCS.has(n))));
    const checked = new Set<string>();
    for (const sig of regs) {
      // appends
      for (const a of selfAppends(sig)) {
        const name = sig[a.acc].low;
        if (!accs.has(name)) continue;
        const line = lineOf(sig[a.acc].start);
        if (isWrapped(sig, a.expr0, a.semi - 1)) continue;
        const kw = topLevelClause(sig, a.expr0, a.semi - 1);
        if (kw) v.push(`${suite}:${line} append has a top-level '${kw.text}' clause; wrap it by hand`);
        v.push(`${suite}:${line} unwrapped append to ${name} (wrap the appended expression in coalesce(..., '<label>'))`);
      }
      // final checks
      for (let i = 0; i < sig.length - 2; i++) {
        const a = sig[i];
        if (a.kind !== "ident" || !accs.has(a.low) || isPunct(sig[i - 1], ".")) continue;
        const unsafe = comparedToEmpty(sig, i);
        const safe = distinctFromEmpty(sig, i);
        if (!unsafe && !safe) continue;
        const line = lineOf(a.start);
        checked.add(a.low);
        if (unsafe) v.push(`${suite}:${line} final check \`${a.low} <> ''\` is NULL-unsafe (use \`is distinct from ''\`)`);
        let j = i - 1;
        while (j >= 0 && !isIdent(sig[j], "if") && !isPunct(sig[j], ";")) j--;
        if (j < 0 || !isIdent(sig[j], "if")) { v.push(`${suite}:${line} \`${a.text} <> ''\` is not inside an IF condition`); continue; }
        let k = i;
        while (k < sig.length && !isIdent(sig[k], "then")) k++;
        const body0 = k + 1;
        let depth = 0;
        let body1 = -1;
        for (let m = body0; m < sig.length; m++) {
          const t = sig[m];
          if (isIdent(t, "if") && !isIdent(sig[m - 1], "end")) depth++;
          else if (isIdent(t, "end") && isIdent(sig[m + 1], "if")) {
            if (depth === 0) { body1 = m; break; }
            depth--;
            m++;
          } else if (depth === 0 && t.kind === "ident" && ["elsif", "elseif", "else"].includes(t.low)) { body1 = m; break; }
        }
        if (body1 < 0) { v.push(`${suite}:${line} final check has no matching END IF`); continue; }
        if (!raiseArgs(sig, body0, body1, new Set([a.low])).length) v.push(`${suite}:${line} final check on ${a.low} raises nothing with the accumulator`);
      }
      // RAISE with the bare accumulator, anywhere
      for (let m = 0; m < sig.length; m++) {
        if (!isIdent(sig[m], "raise")) continue;
        const end = statementEnd(sig, m);
        if (end === null) continue;
        for (const r of raiseArgs(sig, m, end + 1, accs)) {
          if (r.bare) v.push(`${suite}:${lineOf(r.tok.start)} RAISE passes bare ${r.tok.low} (use coalesce(${r.tok.low}, '${NULL_FINAL_MSG}'))`);
        }
      }
    }
    for (const acc of [...accs].sort()) if (!checked.has(acc)) v.push(`${suite}: accumulator ${acc} is never checked with \`is distinct from ''\``);
  } catch (e) {
    if (!(e instanceof LexError)) throw e;
    v.push(`${suite}: could not be read as SQL (${e.message}); this gate cannot vouch for it`);
  }
  const lineNo = (x: string) => Number(/^[^:]*:(\d+)/.exec(x)?.[1] ?? 0);
  return [...new Set(v)].sort((x, y) => lineNo(x) - lineNo(y) || (x < y ? -1 : x > y ? 1 : 0));
}

/** Counts used to show that the scan is not vacuous (an unreadable suite counts as nothing seen). */
function counts(text: string): { appends: number; checks: number } {
  let appends = 0;
  let checks = 0;
  try {
    for (const sig of regions(text)) {
      appends += selfAppends(sig).filter((a) => DEFAULT_ACCS.has(sig[a.acc].low)).length;
      for (let i = 0; i < sig.length - 2; i++) if (DEFAULT_ACCS.has(sig[i].low) && (comparedToEmpty(sig, i) || distinctFromEmpty(sig, i))) checks++;
    }
  } catch (e) {
    if (!(e instanceof LexError)) throw e;
    return { appends: 0, checks: 0 };
  }
  return { appends, checks };
}

const suites = (): string[] =>
  existsSync(TESTS_DIR) ? readdirSync(TESTS_DIR).filter((f) => f.endsWith("_regression.sql")).sort() : [];

// ------------------------------------------------------------------------------------------ tests
const L = (n: number) => `'[t.sql:${n} failure (message had a NULL part)]'`;
const N = `'${NULL_FINAL_MSG}'`;
const SAFE_END = `  if fails is distinct from '' then raise exception 'F: %', coalesce(fails, ${N}); end if;\nend $$;\n`;
const UNWRAPPED = (line: number, acc = "fails") =>
  `t.sql:${line} unwrapped append to ${acc} (wrap the appended expression in coalesce(..., '<label>'))`;
const UNSAFE_CHECK = (line: number, acc = "fails") => `t.sql:${line} final check \`${acc} <> ''\` is NULL-unsafe (use \`is distinct from ''\`)`;
const BARE = (line: number, acc = "fails") => `t.sql:${line} RAISE passes bare ${acc} (use coalesce(${acc}, '${NULL_FINAL_MSG}'))`;

describe("SQL regression suites cannot swallow a failure through NULL", () => {
  it("recognises every form it must (guards against the gate silently matching nothing)", () => {
    const cases: [string, string, string[]][] = [
      ["the original pattern: unwrapped append, `<>` check, bare raise",
        "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || '[A ' || v || ']';\n" +
        "  if fails <> '' then raise exception 'F: %', fails; end if;\nend $$;\n",
        [UNWRAPPED(4), BARE(5), UNSAFE_CHECK(5)]],
      ["the converted pattern is clean",
        `do $$\ndeclare fails text := '';\nbegin\n  fails := fails || coalesce('[A ' || v || ']', ${L(4)});\n${SAFE_END}`,
        []],
      ["`!=` is as unsafe as `<>`; a raise with several args; upper case; no spaces; `=` assignment",
        "do $$\ndeclare FAILS text := ''; n int;\nbegin\n  if n>1 then FAILS:=FAILS||'[n]'||n; end if;\n" +
        "  if n is null then fails = fails || coalesce('[null n]', 'x'); end if;\n" +
        "  if FAILS!='' then\n    if n > 0 then raise notice 'n=%', n; end if;\n    raise exception 'F(%): %', n, FAILS;\n  end if;\nend $$;\n",
        [UNWRAPPED(4), UNSAFE_CHECK(6), BARE(8)]],
      ["`coalesce(a, 'x') || b` is not wrapped (b can still be NULL); a non-literal fallback is not wrapped",
        "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || coalesce(v, 'null') || '] ';\n" +
        `  fails := fails || coalesce('[B ' || v, w);\n  fails := fails || coalesce('[C ' || v, 'C null');\n${SAFE_END}`,
        [UNWRAPPED(4), UNWRAPPED(5)]],
      ["`;`, `||`, quotes and $n$ inside strings; E'' escapes; $1 parameters",
        "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || E'[it\\'s; ok || ] ' || 'don''t; ' || 'pbkdf2$200000$aa';\n" +
        `  execute 'select $1' using fails;\n${SAFE_END}`,
        [UNWRAPPED(4)]],
      ["comments are not code; an append spanning lines with comments inside is one append",
        "-- fails := fails || 'not code';\n/* fails := fails || 'nor /* nested */ this'; */\ndo $$\n" +
        "declare fails text := ''; n int;\nbegin\n  fails := fails || '[X ' -- trailing; comment || here\n" +
        `     || n /* inline; */ || '] '\n  ;\n${SAFE_END}`,
        [UNWRAPPED(6)]],
      ["dollar-quoted strings in a DO body; a DO run through EXECUTE; v_fail; prose in a $p$ string",
        "\\set ON_ERROR_STOP on\nbegin;\ndo $o$\ndeclare v_fail text := ''; v_def text;\nbegin\n" +
        "  if position($q$'Month; YYYY' || x$q$ in v_def) > 0 then v_fail := v_fail || format(' [P %s]', v_def); end if;\n" +
        "  execute $i$\n    do $$ declare fails text := ''; begin\n      fails := fails || 'inner ' || null::text;\n" +
        `      if fails is distinct from '' then raise exception 'inner: %', coalesce(fails, ${N}); end if;\n    end $$\n  $i$;\n` +
        "  perform $p$prose that isn't code; fails := fails || 'x';$p$;\n" +
        "  if v_fail <> '' then raise exception 'outer: %', v_fail; end if;\nend $o$;\nrollback;\n",
        [UNWRAPPED(6, "v_fail"), UNWRAPPED(9), BARE(14, "v_fail"), UNSAFE_CHECK(14, "v_fail")]],
      ["array builders, look-alike names and record fields are not accumulators",
        "do $$\ndeclare fails text := ''; my_fails text := ''; r record; v_dd uuid[] := '{}'; v_d uuid;\nbegin\n" +
        `  my_fails := my_fails || 'x';\n  r.fails := r.fails || 'y';\n  v_dd := v_dd || v_d;\n${SAFE_END}`,
        []],
      ["a CASE and a subquery with FROM inside the expression are one append; a top-level FROM is refused",
        "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || '[' || (select string_agg(a || ';' || b, ',' order by a) from t where c = 'x;y') ||\n" +
        "    case when 1 = 1 then ' a' else ' b' end || extract(epoch from now())::int || '] ';\n" +
        `  fails := fails || x from t;\n${SAFE_END}`,
        [UNWRAPPED(4), "t.sql:6 append has a top-level 'from' clause; wrap it by hand", UNWRAPPED(6)]],
      ["an accumulator that is never checked, and a check that raises something else",
        "do $$\ndeclare fails text := ''; v_fail text := '';\nbegin\n  v_fail := v_fail || coalesce('x', 'y');\n" +
        "  if fails is distinct from '' then raise exception 'F'; end if;\nend $$;\n",
        ["t.sql: accumulator v_fail is never checked with `is distinct from ''`", "t.sql:5 final check on fails raises nothing with the accumulator"]],
      ["an unterminated literal is reported, not passed",
        "do $$ declare fails text := ''; begin end $$;\nselect 'abc",
        ["t.sql: could not be read as SQL (unterminated string literal at offset 53); this gate cannot vouch for it"]],
    ];
    for (const [name, sql, expected] of cases) expect(violations(sql, "t.sql"), name).toEqual(expected);
  });

  it("every suite wraps each failure append and checks with `is distinct from ''`", () => {
    const found: string[] = [];
    for (const f of suites()) if (!PENDING.has(f)) found.push(...violations(readFileSync(join(TESTS_DIR, f), "utf8"), f));
    expect(
      found,
      `A NULL anywhere in a failure message makes the accumulator NULL, which hides every failure and ` +
      `makes the suite pass. Write appends as  acc := acc || coalesce(<message>, '[<suite>:<line> failure ` +
      `(message had a NULL part)]');  and the final check as  if acc is distinct from '' then raise ` +
      `exception '...%', coalesce(acc, '${NULL_FINAL_MSG}');`,
    ).toEqual([]);
  });

  it("actually sees the suites' accumulators (the scan is not vacuous)", () => {
    const files = suites().filter((f) => !PENDING.has(f));
    expect(files.length).toBeGreaterThan(0);
    const blind: string[] = [];
    let total = 0;
    for (const f of files) {
      const text = readFileSync(join(TESTS_DIR, f), "utf8");
      const c = counts(text);
      total += c.appends;
      // A suite that textually appends to fails/v_fail must show at least one append and one check.
      if (/\b(fails|v_fail)\s*:?=\s*\1\s*\|\|/i.test(text) && (c.appends === 0 || c.checks === 0)) blind.push(f);
    }
    expect(blind, "the lexer found no accumulator in these suites, so the gate is not checking them").toEqual([]);
    expect(total).toBeGreaterThan(0);
  });

  it("the pending list only holds suites that exist and still need converting", () => {
    const stale: string[] = [];
    for (const f of PENDING) {
      if (!existsSync(join(TESTS_DIR, f))) stale.push(`${f}: no longer exists`);
      else if (!violations(readFileSync(join(TESTS_DIR, f), "utf8"), f).length) stale.push(`${f}: already passes; remove it from PENDING`);
    }
    expect(stale).toEqual([]);
  });
});
