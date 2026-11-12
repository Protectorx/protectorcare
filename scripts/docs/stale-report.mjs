#!/usr/bin/env node
// Staleness report for the platform documentation (npm run docs:stale).
//
// Each page records `last_verified: <sha>`, the commit its writer checked it against, and `sources`,
// the files its labels, messages and rules are pinned to. This lists every page whose sources have
// commits after that sha (`git log <sha>..HEAD -- <sources>`), so a writer can re-check the page and
// bump `last_verified`. It is deliberately NOT a gate: it always exits 0. In GitHub Actions the list
// also goes to the job summary. Needs full history (actions/checkout with fetch-depth: 0).
//
//   npm run docs:stale [-- --docs <dir>] [-- --repo <dir>]   (defaults: docs/platform in this repository)

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listPages, parsePage } from "./parse-docs.mjs";

const argv = process.argv.slice(2);
const opt = (name) => (argv.indexOf(name) === -1 ? null : argv[argv.indexOf(name) + 1] ?? null);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(opt("--repo") ?? resolve(here, "../.."));
const docsDir = resolve(repoRoot, opt("--docs") ?? "docs/platform");

const git = (args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const md = (s) => String(s).replace(/\|/g, "\\|");

function report() {
  const pages = [...listPages(docsDir), "_example.md"];
  const stale = [];
  const unchecked = [];
  for (const path of pages) {
    let text;
    try {
      text = readFileSync(resolve(docsDir, path), "utf8");
    } catch {
      continue;
    }
    const fm = parsePage(text, path).frontMatter ?? {};
    const sha = typeof fm.last_verified === "string" ? fm.last_verified : "";
    const sources = Array.isArray(fm.sources) ? fm.sources.filter((s) => typeof s === "string" && !s.startsWith("-")) : [];
    if (!/^[0-9a-f]{7,40}$/.test(sha)) {
      unchecked.push({ path, why: "no valid last_verified sha" });
      continue;
    }
    try {
      git(["cat-file", "-e", `${sha}^{commit}`]);
    } catch {
      unchecked.push({ path, why: `commit ${sha} is not in this clone's history` });
      continue;
    }
    if (sources.length === 0) continue;
    const commits = git(["log", "--format=%h", `${sha}..HEAD`, "--", ...sources]).split("\n").filter(Boolean);
    if (commits.length === 0) continue;
    const files = git(["diff", "--name-only", `${sha}..HEAD`, "--", ...sources]).split("\n").filter(Boolean);
    stale.push({ path, sha, commits: commits.length, files });
  }

  const lines = ["## Documentation staleness", ""];
  lines.push(`${pages.length} page${pages.length === 1 ? "" : "s"} checked: ${stale.length} with sources changed since they were last verified.`, "");
  if (stale.length) {
    lines.push("| Page | Verified at | Commits since | Changed sources |", "|---|---|---|---|");
    for (const s of stale) {
      const shown = s.files.length ? s.files.map((f) => `\`${md(f)}\``).join(", ") : "(renamed or deleted)";
      lines.push(`| \`docs/platform/${md(s.path)}\` | \`${s.sha}\` | ${s.commits} | ${shown} |`);
    }
    lines.push("", "Re-check each page against its sources, fix what changed, then set `last_verified` to the commit you checked.");
  }
  if (unchecked.length) {
    lines.push("", "Could not check:", "");
    for (const u of unchecked) lines.push(`- \`docs/platform/${md(u.path)}\`: ${u.why}`);
  }
  return `${lines.join("\n")}\n`;
}

let out;
try {
  out = report();
} catch (e) {
  out = `## Documentation staleness\n\nThe report could not run: ${e.message}\n`;
}
process.stdout.write(out);
if (process.env.GITHUB_STEP_SUMMARY) {
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, out);
  } catch {
    // The summary is a convenience; the report is already on stdout.
  }
}
process.exitCode = 0;
