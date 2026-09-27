// Guard (audit 2026-09, "158 fetchers discard Supabase errors"): every React Query queryFn that
// awaits a Supabase call must handle its `error`. A fetcher that destructures only `{ data }`, or
// destructures `error` and never reads it, turns an RLS / column-grant / network failure into an
// empty list — the "errors shown as empty states" the owner rules forbid.
//
// This parses every source file with the TypeScript compiler and fails on any such queryFn, so the
// pattern cannot creep back in. (A lint rule would need a custom plugin; this is the same check.)
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import ts from "typescript";

const ROOT = path.resolve(__dirname, "..");
const SUPA = /\.(from|rpc)\(|\.storage\b|\bdbRpc\b|\.rpc\b/;

function walk(dir: string, out: string[] = []): string[] {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) {
      if (f !== "test" && f !== "__tests__" && f !== "node_modules") walk(p, out);
    } else if (/\.tsx?$/.test(f) && !/\.test\.|\.d\.ts$/.test(f)) out.push(p);
  }
  return out;
}

const unwrap = (e: ts.Node): ts.Node => {
  let n = e;
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n)) n = n.expression;
  return n;
};

function offenders(): string[] {
  const found: string[] = [];
  for (const file of walk(ROOT)) {
    const src = fs.readFileSync(file, "utf8");
    if (!src.includes("queryFn")) continue;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const rel = path.relative(ROOT, file);
    const fns: ts.Node[] = [];
    (function find(n: ts.Node) {
      if (ts.isPropertyAssignment(n) && n.name.getText(sf) === "queryFn") {
        const v = unwrap(n.initializer);
        if (ts.isArrowFunction(v) || ts.isFunctionExpression(v)) fns.push(v);
      }
      ts.forEachChild(n, find);
    })(sf);

    for (const fn of fns) {
      const fnText = fn.getText(sf);
      if (!SUPA.test(fnText)) continue;
      (function visit(n: ts.Node) {
        if (ts.isVariableStatement(n) && n.declarationList.declarations.length === 1) {
          const d = n.declarationList.declarations[0];
          const init = d.initializer && unwrap(d.initializer);
          if (init && ts.isAwaitExpression(init) && ts.isObjectBindingPattern(d.name)) {
            const inner = init.expression.getText(sf);
            if (!/functions\.invoke|fetch\(|auth\./.test(inner)) {
              const els = d.name.elements;
              const names = els.map((e) => (e.propertyName ?? e.name).getText(sf));
              if (names.includes("data") || names.includes("count")) {
                const errEl = els.find((e) => (e.propertyName ?? e.name).getText(sf) === "error");
                const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
                if (!errEl) {
                  found.push(`${rel}:${line} destructures data without error`);
                } else {
                  const local = errEl.name.getText(sf);
                  let used = false;
                  (function refs(m: ts.Node) {
                    if (used) return;
                    if (ts.isIdentifier(m) && m.text === local && m.pos >= n.end) {
                      const p = m.parent;
                      if (!(ts.isPropertyAccessExpression(p) && p.name === m) && !(ts.isPropertyAssignment(p) && p.name === m)) used = true;
                    }
                    ts.forEachChild(m, refs);
                  })(fn);
                  if (!used) found.push(`${rel}:${line} ignores its error`);
                }
              }
            }
          }
        }
        ts.forEachChild(n, visit);
      })(fn);
    }
  }
  return found;
}

describe("React Query fetchers surface Supabase errors", () => {
  it("no queryFn discards its Supabase error", () => {
    expect(offenders()).toEqual([]);
  });
});
