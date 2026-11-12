// Parser for the platform documentation in docs/platform (design: docs/platform/README.md).
//
// One implementation, shared by:
//   * scripts/docs/build-guides.mjs   — turns tasks with a `help-guide` block into in-app guides
//   * scripts/docs/stale-report.mjs   — lists pages whose source files changed since last checked
//   * src/test/platform-docs.test.ts  — the CI checks (labels, messages, routes, gaps, indexes …)
//
// Node built-ins only, so the staleness workflow can run it without `npm ci`.
// Everything here is deterministic: no clock, no locale-dependent sorting, no absolute paths.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

// ── The page format ─────────────────────────────────────────────────────────────────────────────

/** The H3 sections of a task, in the order they must appear. */
export const SECTION_ORDER = [
  "What it's for",
  "Who can do this",
  "Before you start",
  "Where",
  "Steps",
  "What you see after",
  "If something goes wrong",
  "Rules behind it",
  "Not available",
  "Related",
  "Help guide",
];

/** Sections a task on a `status: current` page may leave out. */
export const OPTIONAL_SECTIONS = ["Not available", "Help guide"];

/** Sections an explainer task (help-guide `kind: explainer`) must have. It has no Steps. */
export const EXPLAINER_REQUIRED_SECTIONS = ["What it's for", "Who can do this", "Related"];

/** Sections whose **bold** spans must be exact UI labels found in the page's sources. */
export const LABEL_SECTIONS = [
  "Before you start",
  "Where",
  "Steps",
  "What you see after",
  "If something goes wrong",
  "Not available",
];

/** Page folders, relative to docs/platform. Pages live only in these folders. */
export const PAGE_FOLDERS = [
  "shared",
  "staff-admin/setup",
  "staff-admin/people",
  "staff-admin/operations",
  "staff-admin/finance",
  "staff-admin/compliance",
  "staff-employee",
  "worker",
  "applicant",
  "firms",
  "plan-manager",
  "support-coordinator",
  "provider",
  "prtcas-operator",
  "participant-family",
];

/** Folder → generated-guide file key (src/lib/help/generated/<key>.ts). participant-family has none. */
export const FOLDER_KEYS = Object.freeze(
  Object.fromEntries(
    PAGE_FOLDERS.filter((f) => f !== "participant-family").map((f) => [f, f.replace(/\//g, "-")]),
  ),
);

/** A gap id: `GAP-nnn` (docs/platform/_gaps.md) or `NEW-<folder-key>-n` (a folder README). */
export const GAP_ID_SOURCE = String.raw`(?:GAP-\d{3}|NEW-[a-z0-9]+(?:-[a-z0-9]+)*-\d+)`;
const GAP_ID_GLOBAL = new RegExp(String.raw`\b${GAP_ID_SOURCE}\b`, "g");
const GAP_CITATION = new RegExp(String.raw`\s*\(${GAP_ID_SOURCE}(?:\s*[,;]\s*${GAP_ID_SOURCE})*\)`, "g");

/** A blockquote that starts with this text is a "Not available" callout wherever it appears. */
export const CALLOUT_PREFIX = "Not available:";

// ── Small helpers ───────────────────────────────────────────────────────────────────────────────

export const normaliseNewlines = (s) => String(s).replace(/\r\n?/g, "\n");

/** Plain code-unit comparison: the same order on every machine and locale. */
export const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", ndash: "–", mdash: "—",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", rarr: "→", "#39": "'", "#x27": "'", "#38": "&",
};
export function decodeEntities(s) {
  return String(s).replace(/&(#39|#x27|#38|[a-z]+);/g, (m, e) => (e in ENTITIES ? ENTITIES[e] : m));
}

/** Compare-friendly text: entities decoded, curly quotes straightened, "…" as "...", spaces collapsed. */
export function normaliseText(s) {
  return decodeEntities(s)
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, "...")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const unescapeMarkdown = (s) => s.replace(/\\([\\`*_[\]()#+\-.!|"'<>~])/g, "$1");

/** Replace each code span by spaces of the same length (newlines kept), so offsets still line up. */
function blankCode(text) {
  return text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (m) => m.replace(/[^\n]/g, " "));
}

/** Code spans in a piece of Markdown: [{ text, index }]. */
export function codeSpans(text) {
  const out = [];
  for (const m of text.matchAll(/(`+)([\s\S]*?[^`])\1(?!`)/g)) {
    let t = m[2];
    if (t.length > 2 && t.startsWith(" ") && t.endsWith(" ")) t = t.slice(1, -1);
    out.push({ text: t, index: m.index });
  }
  return out;
}

/** **Bold** spans (outside code): [{ text, index }]. */
export function boldSpans(text) {
  const out = [];
  for (const m of blankCode(text).matchAll(/\*\*(?=\S)([\s\S]*?\S)\*\*/g)) {
    out.push({ text: unescapeMarkdown(text.slice(m.index + 2, m.index + 2 + m[1].length)), index: m.index });
  }
  return out;
}

/** "Quoted" or “quoted” spans (outside code): [{ text, index }]. */
export function quotedSpans(text) {
  const out = [];
  const blanked = blankCode(text);
  for (const m of blanked.matchAll(/"([^"\n]+)"|“([^”\n]+)”/g)) {
    const inner = text.slice(m.index + 1, m.index + m[0].length - 1);
    out.push({ text: unescapeMarkdown(inner.replace(/\*\*/g, "")), index: m.index });
  }
  return out;
}

/** Markdown → the plain text a reader sees (code, bold, italics, links and escapes removed). */
export function plain(md) {
  const codes = [];
  let s = String(md).replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (m, ticks, body) => {
    let t = body;
    if (t.length > 2 && t.startsWith(" ") && t.endsWith(" ")) t = t.slice(1, -1);
    codes.push(t);
    return `\uE000${codes.length - 1}\uE001`;
  });
  s = s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "$1")
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?![\w])/g, "$1$2");
  s = unescapeMarkdown(s);
  s = s.replace(/\uE000(\d+)\uE001/g, (m, i) => codes[Number(i)]);
  return s.replace(/\s+/g, " ").trim();
}

/** Remove "(GAP-012)" style citations: readers of an in-app guide don't know gap ids. */
export const stripGapCitations = (s) => s.replace(GAP_CITATION, "").replace(/\s+([.,;:])/g, "$1").trim();

/** Every gap id cited in a piece of text. */
export const gapIdsIn = (s) => Array.from(String(s).matchAll(GAP_ID_GLOBAL), (m) => m[0]);

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens. */
export function slugify(heading) {
  return plain(heading)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

/** First sentence of a paragraph (to the first . ! or ? followed by a space or the end). */
export function firstSentence(text) {
  const t = String(text).trim();
  const m = t.match(/^([\s\S]*?[.!?])(?=\s|$)/);
  return (m ? m[1] : t).trim();
}

// ── Matching labels and messages against source files ─────────────────────────────────────────

const ESC = /[.*+?^${}()|[\]\\]/g;
const esc = (c) => c.replace(ESC, "\\$&");
const CHAR_ALTS = {
  "&": String.raw`(?:&amp;|&#38;|&|\{"&"\})`,
  "'": String.raw`(?:'|’|‘|&apos;|&#39;|&#x27;|&rsquo;|&lsquo;|\\'|\\u2019|\{"'"\}|\{"’"\})`,
  '"': String.raw`(?:"|“|”|&quot;|&ldquo;|&rdquo;|\\"|\{'"'\})`,
  "<": String.raw`(?:<|&lt;)`,
  ">": String.raw`(?:>|&gt;)`,
  "–": String.raw`(?:–|&ndash;|\\u2013)`,
  "—": String.raw`(?:—|&mdash;|\\u2014)`,
  "→": String.raw`(?:→|&rarr;|\\u2192)`,
};
const WS_ALT = String.raw`(?:\s|&nbsp;|\{" "\}|\{' '\}|\\n)+`;
const ELLIPSIS_ALT = String.raw`(?:…|\.\.\.|&hellip;|\\u2026)`;

/**
 * The tolerant pattern for one UI label or message fragment. It matches the source's spelling of the
 * same text: `&amp;` for `&`, `&apos;`/curly/escaped apostrophes, JSX `{" "}` and `{"'"}` pieces,
 * line breaks inside JSX text, and a trailing `*` on a required-field label. Case-sensitive. A label
 * that starts or ends with a letter or digit must not run into another one ("Save" is not "Saved").
 */
export function labelRegex(label) {
  const t = normaliseText(String(label)).replace(/\s*\*$/, "");
  let src = "";
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === " ") src += WS_ALT;
    else if (t.startsWith("...", i)) {
      src += ELLIPSIS_ALT;
      i += 2;
    } else src += CHAR_ALTS[c] ?? esc(c);
  }
  if (/^[\p{L}\p{N}]/u.test(t)) src = String.raw`(?<![\p{L}\p{N}])` + src;
  if (/[\p{L}\p{N}]$/u.test(t)) src += String.raw`(?![\p{L}\p{N}])`;
  return new RegExp(src, "u");
}

const PLACEHOLDER = /(?<!\\)\{[^{}\n]+\}/;

/**
 * The parts of a label or message that must be found in a source file. A message with
 * `{placeholders}` is split around them and every fragment of 3 or more characters is kept.
 */
export function fragmentsOf(text) {
  const t = String(text).trim();
  if (!PLACEHOLDER.test(t)) return t ? [t] : [];
  return t
    .split(new RegExp(PLACEHOLDER.source, "g"))
    .map((f) => f.trim())
    .filter((f) => normaliseText(f).length >= 3);
}

/** Reads repository files (cached, newlines normalised); null when missing or not a file. */
export function createSourceReader(repoRoot) {
  const cache = new Map();
  return (rel) => {
    if (cache.has(rel)) return cache.get(rel);
    const abs = resolve(repoRoot, rel);
    let text = null;
    try {
      if (statSync(abs).isFile()) text = normaliseNewlines(readFileSync(abs, "utf8"));
    } catch {
      text = null;
    }
    cache.set(rel, text);
    return text;
  };
}

/**
 * Find a label or message in the page's sources, in the order they are listed. All fragments must be
 * in one file. Returns the file and the RAW matched text of each fragment (what a `toContain` check on
 * the unmodified file will find), or null.
 */
export function findInSources(text, sources, read) {
  const frags = fragmentsOf(text);
  if (frags.length === 0) return null;
  const patterns = frags.map(labelRegex);
  for (const file of sources) {
    const content = read(file);
    if (content == null) continue;
    const raws = [];
    for (const re of patterns) {
      const m = re.exec(content);
      if (!m) break;
      raws.push(m[0]);
    }
    if (raws.length === patterns.length) return { file, raws };
  }
  return null;
}

// ── A minimal YAML subset (front matter and help-guide blocks) ─────────────────────────────────
//
//   key: value            bare, "double-quoted" or 'single-quoted' string (# starts a comment)
//   key: [a, "b, c"]      inline list
//   key:                  block list of strings …
//     - item
//   key:                  … or of small maps
//     - file: path
//       text: "label"
//
// Scalars stay strings; callers convert numbers and booleans. Anything else is an error.

function stripBareComment(s) {
  const m = s.match(/(^|\s)#/);
  return (m ? s.slice(0, m.index) : s).trim();
}

function parseQuoted(s) {
  const q = s[0];
  let out = "";
  let i = 1;
  for (; i < s.length; i++) {
    const c = s[i];
    if (q === '"' && c === "\\" && i + 1 < s.length) {
      const n = s[++i];
      out += n === "n" ? "\n" : n === "t" ? "\t" : n;
    } else if (q === "'" && c === "'" && s[i + 1] === "'") {
      out += "'";
      i++;
    } else if (c === q) break;
    else out += c;
  }
  if (i >= s.length) return { error: "unclosed quote" };
  const rest = s.slice(i + 1).trim();
  if (rest && !rest.startsWith("#")) return { error: `unexpected text after the closing quote: ${rest}` };
  return { value: out };
}

function splitInlineList(body) {
  const items = [];
  let cur = "";
  let q = null;
  for (const c of body) {
    if (q) {
      cur += c;
      if (c === q) q = null;
    } else if (c === '"' || c === "'") {
      q = c;
      cur += c;
    } else if (c === ",") {
      items.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim() || items.length) items.push(cur);
  return items.map((x) => x.trim()).filter((x, i, a) => !(x === "" && i === a.length - 1));
}

export function parseScalar(raw) {
  const s = String(raw).trim();
  if (s.startsWith('"') || s.startsWith("'")) return parseQuoted(s);
  if (s.startsWith("[")) {
    const body = stripBareComment(s);
    if (!body.endsWith("]")) return { error: "an inline list must end with ]" };
    const items = [];
    for (const it of splitInlineList(body.slice(1, -1))) {
      if (it === "") return { error: "empty item in an inline list" };
      const r = parseScalar(it);
      if (r.error) return r;
      if (Array.isArray(r.value)) return { error: "lists inside lists are not supported" };
      items.push(r.value);
    }
    return { value: items };
  }
  return { value: stripBareComment(s) };
}

const isBlankOrComment = (l) => /^\s*(#.*)?$/.test(l);
const KEY_LINE = /^([A-Za-z_][A-Za-z0-9_]*):(?:[ \t]+(.*))?$/;

export function parseMiniYaml(text, firstLine = 1) {
  const lines = normaliseNewlines(text).split("\n");
  const data = {};
  const errors = [];
  const err = (i, message) => errors.push({ line: firstLine + i, message });
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    if (isBlankOrComment(raw)) {
      i++;
      continue;
    }
    const m = raw.match(KEY_LINE);
    if (!m) {
      err(i, /^\s/.test(raw) ? `unexpected indentation: "${raw.trim()}"` : `expected "key: value", got "${raw.trim()}"`);
      i++;
      continue;
    }
    const key = m[1];
    if (Object.prototype.hasOwnProperty.call(data, key)) err(i, `duplicate key "${key}"`);
    const rest = m[2] ?? "";
    if (stripBareComment(rest) !== "" || /^\s*["']/.test(rest)) {
      const r = parseScalar(rest);
      if (r.error) err(i, `${key}: ${r.error}`);
      else data[key] = r.value;
      i++;
      continue;
    }
    // A block list follows (or nothing: the key has no value).
    const items = [];
    i++;
    while (i < lines.length) {
      const l = lines[i];
      if (isBlankOrComment(l)) {
        i++;
        continue;
      }
      const im = l.match(/^(\s+)-(?:[ \t]+(.*))?$/);
      if (!im) {
        if (/^\s/.test(l)) {
          err(i, `unexpected indentation: "${l.trim()}"`);
          i++;
          continue;
        }
        break;
      }
      const indent = im[1].length;
      const itemText = im[2] ?? "";
      const kv = /^["']/.test(itemText) ? null : itemText.match(KEY_LINE);
      if (kv) {
        const obj = {};
        const first = parseScalar(kv[2] ?? "");
        if (first.error) err(i, `${key}: ${first.error}`);
        else obj[kv[1]] = first.value;
        i++;
        while (i < lines.length) {
          const l2 = lines[i];
          if (isBlankOrComment(l2)) {
            i++;
            continue;
          }
          const km = l2.match(/^(\s+)([A-Za-z_][A-Za-z0-9_]*):(?:[ \t]+(.*))?$/);
          if (!km || km[1].length <= indent) break;
          const r = parseScalar(km[3] ?? "");
          if (r.error) err(i, `${key}: ${r.error}`);
          else obj[km[2]] = r.value;
          i++;
        }
        items.push(obj);
      } else {
        const r = parseScalar(itemText);
        if (r.error) err(i, `${key}: ${r.error}`);
        else items.push(r.value);
        i++;
      }
    }
    data[key] = items.length ? items : null;
  }
  return { data, errors };
}

// ── Pages ───────────────────────────────────────────────────────────────────────────────────────

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/;
const HEADING = /^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;

/**
 * Parse one page. `path` is the page's path relative to docs/platform (posix), used in messages.
 * Returns the front matter, the headings with anchors, and the tasks with their sections. Structural
 * problems (missing front matter, sections out of order …) are listed in `problems`, never thrown.
 */
export function parsePage(text, path = "") {
  const lines = normaliseNewlines(text).split("\n");
  const problems = [];
  const problem = (line, message) => problems.push({ line, message });

  let frontMatter = null;
  let frontMatterErrors = [];
  let bodyStart = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end === -1) problem(1, "the front matter block is not closed with ---");
    else {
      const r = parseMiniYaml(lines.slice(1, end).join("\n"), 2);
      frontMatter = r.data;
      frontMatterErrors = r.errors;
      bodyStart = end + 1;
    }
  } else problem(1, "a page starts with a --- front matter block");

  // Pass 1: fenced code blocks.
  const entries = [];
  const blocks = [];
  let fence = null;
  for (let i = bodyStart; i < lines.length; i++) {
    const t = lines[i];
    const n = i + 1;
    const fm = t.match(FENCE);
    if (fence) {
      if (fm && fm[1][0] === fence.ch && fm[1].length >= fence.len && t.trim() === fm[1]) {
        fence.end = n;
        blocks.push(fence);
        entries.push({ n, text: t, fenced: true, block: fence, marker: true });
        fence = null;
      } else {
        fence.lines.push({ n, text: t });
        entries.push({ n, text: t, fenced: true, block: fence });
      }
      continue;
    }
    if (fm) {
      fence = { ch: fm[1][0], len: fm[1].length, info: fm[2] || "", start: n, end: null, lines: [] };
      entries.push({ n, text: t, fenced: true, block: fence, marker: true });
      continue;
    }
    entries.push({ n, text: t, fenced: false });
  }
  if (fence) problem(fence.start, "a fenced code block is not closed");

  // Pass 2: headings, tasks, sections.
  const headings = [];
  const slugCount = new Map();
  let h1 = null;
  const intro = [];
  const tasks = [];
  let task = null;
  let section = null;
  for (const e of entries) {
    const hm = e.fenced ? null : e.text.match(HEADING);
    if (hm) {
      const level = hm[1].length;
      const base = slugify(hm[2]);
      const seen = slugCount.get(base) ?? 0;
      slugCount.set(base, seen + 1);
      const slug = seen ? `${base}-${seen}` : base;
      headings.push({ level, text: plain(hm[2]), slug, line: e.n });
      if (level === 1) {
        if (h1) problem(e.n, "a page has exactly one # heading");
        else h1 = { text: plain(hm[2]), line: e.n };
        if (tasks.length) problem(e.n, "the # heading comes before the tasks");
        task = null;
        section = null;
        continue;
      }
      if (level === 2) {
        task = { title: plain(hm[2]), slug, line: e.n, sections: new Map(), order: [] };
        tasks.push(task);
        section = null;
        continue;
      }
      if (level === 3) {
        if (!task) {
          problem(e.n, `"### ${plain(hm[2])}" is outside a task: put it under a ## task heading`);
          section = null;
          continue;
        }
        const name = plain(hm[2]);
        if (task.sections.has(name)) problem(e.n, `task "${task.title}" has two "${name}" sections`);
        section = { name, line: e.n, entries: [] };
        task.sections.set(name, section);
        task.order.push(name);
        continue;
      }
    }
    if (section) section.entries.push(e);
    else if (task) {
      if (e.text.trim()) problem(e.n, `text directly under the task heading "${task.title}": put it in a ### section`);
    } else if (h1) intro.push(e);
    else if (e.text.trim()) problem(e.n, "text before the # heading");
  }
  if (!h1) problem(bodyStart + 1, "a page needs a # heading (its title)");

  // Links (outside code).
  const links = [];
  for (const e of entries) {
    if (e.fenced) continue;
    for (const m of blankCode(e.text).matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      links.push({ href: m[1], line: e.n });
    }
  }

  return { path, frontMatter, frontMatterErrors, h1, intro, tasks, headings, links, blocks, entries, problems };
}

// ── Reading a task's sections ──────────────────────────────────────────────────────────────────

const sectionEntries = (task, name) => (task.sections.get(name)?.entries ?? []).filter((e) => !e.fenced);

/** Consecutive non-blank, non-fenced lines joined: [{ text, line }]. */
export function chunksOf(entries) {
  const out = [];
  let cur = null;
  for (const e of entries) {
    if (e.fenced || !e.text.trim()) {
      cur = null;
      continue;
    }
    if (!cur) {
      cur = { text: e.text, line: e.n };
      out.push(cur);
    } else cur.text += `\n${e.text}`;
  }
  return out;
}

const lineAt = (chunk, index) => chunk.line + (chunk.text.slice(0, index).match(/\n/g)?.length ?? 0);

/** List items (bulleted or numbered) with their continuation lines: [{ text, line, ordered }]. */
export function listItems(entries) {
  const items = [];
  let cur = null;
  let blank = false;
  for (const e of entries) {
    if (e.fenced) continue;
    const t = e.text;
    if (!t.trim()) {
      blank = true;
      continue;
    }
    const m = t.match(/^ {0,3}([-*+]|\d{1,3}[.)])[ \t]+(.*)$/);
    if (m) {
      cur = { text: m[2], line: e.n, ordered: /\d/.test(m[1]) };
      items.push(cur);
      blank = false;
      continue;
    }
    if (cur && (/^\s{2,}\S/.test(t) || (!blank && !/^\s*(\||>)/.test(t)))) {
      cur.text += ` ${t.trim().replace(/^([-*+]|\d{1,3}[.)])[ \t]+/, "")}`;
      blank = false;
      continue;
    }
    cur = null;
    blank = false;
  }
  return items;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (s[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

/** The first pipe table in a section: { header, rows: [{ cells, line }], line } or null. */
export function tableOf(entries) {
  const rows = entries.filter((e) => !e.fenced);
  for (let i = 0; i + 1 < rows.length; i++) {
    if (!rows[i].text.trim().startsWith("|")) continue;
    if (!/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(rows[i + 1].text)) continue;
    const header = splitRow(rows[i].text);
    const body = [];
    for (let j = i + 2; j < rows.length && rows[j].text.trim().startsWith("|"); j++) {
      body.push({ cells: splitRow(rows[j].text), line: rows[j].n });
    }
    return { header, rows: body, line: rows[i].n };
  }
  return null;
}

/** Paragraphs (chunks that are not lists, tables, quotes or headings): [{ text, line }]. */
export function paragraphsOf(entries) {
  return chunksOf(entries).filter((c) => !/^\s*([-*+]|\d{1,3}[.)])[ \t]|^\s*[|>#]/.test(c.text));
}

/** Blockquotes: [{ text, line }] with the "> " markers removed. */
export function blockquotesOf(entries) {
  return chunksOf(entries)
    .filter((c) => /^\s*>/.test(c.text))
    .map((c) => ({ text: c.text.split("\n").map((l) => l.replace(/^\s*>\s?/, "")).join("\n"), line: c.line }));
}

/** Whether a blockquote is a "Not available:" callout. */
export const isCallout = (quoteText) => quoteText.trimStart().startsWith(CALLOUT_PREFIX);

/** The trailing `→ /route` of a step: { text (without it), route }. */
export function splitStepArrow(md) {
  const m = String(md).match(/\s*`→\s*(\/[^`\s]*)\s*`\s*$/);
  return m ? { text: md.slice(0, m.index), route: m[1] } : { text: md, route: undefined };
}

/** The `help-guide` block of a task: { data, errors, line } or null when the task has none. */
export function helpGuideBlock(task) {
  const sec = task.sections.get("Help guide");
  if (!sec) return null;
  const block = sec.entries.find((e) => e.marker && e.block && e.block.start === e.n)?.block;
  if (!block || block.info !== "help-guide") {
    return { data: null, errors: [{ line: sec.line, message: "the Help guide section holds one ```help-guide block" }], line: sec.line };
  }
  const r = parseMiniYaml(block.lines.map((l) => l.text).join("\n"), block.start + 1);
  return { data: r.data, errors: r.errors, line: block.start };
}

/** Rules behind it bullets with their evidence: [{ rule, evidence: [{ file, snippet }], line }]. */
export function rulesOf(task) {
  return listItems(sectionEntries(task, "Rules behind it")).map((item) => {
    const at = item.text.indexOf("*Source:*");
    const rule = (at === -1 ? item.text : item.text.slice(0, at)).replace(/\s*[—–-]\s*$/, "").trim();
    const evidence = [];
    if (at !== -1) {
      const spans = codeSpans(item.text.slice(at));
      for (let i = 0; i + 1 < spans.length; i += 2) {
        const snip = spans[i + 1].text;
        const quoted = snip.length >= 2 && snip.startsWith('"') && snip.endsWith('"');
        evidence.push({ file: spans[i].text.trim(), snippet: quoted ? snip.slice(1, -1) : null });
      }
      if (spans.length % 2 === 1) evidence.push({ file: spans[spans.length - 1].text.trim(), snippet: null });
    }
    return { rule, evidence, line: item.line };
  });
}

/** Callout text for a task: the Not available section and any "Not available:" blockquote. */
export function calloutsOf(task) {
  const out = [];
  const sec = task.sections.get("Not available");
  if (sec) {
    const quotes = blockquotesOf(sec.entries);
    const text = quotes.length ? quotes : paragraphsOf(sec.entries);
    for (const q of text) out.push({ text: q.text.replace(/^\s*Not available:\s*/, ""), line: q.line, section: true });
  }
  for (const [name, s] of task.sections) {
    if (name === "Not available") continue;
    for (const q of blockquotesOf(s.entries)) {
      if (isCallout(q.text)) out.push({ text: q.text.replace(/^\s*Not available:\s*/, ""), line: q.line, section: false });
    }
  }
  return out;
}

/**
 * Everything on a page that must be found in its sources.
 *   labels:   **bold** spans in the label sections (and in "What it's for" of explainers)
 *   messages: quoted text in What you see after and Not available, and the "You see" column of the
 *             error table (quoted text and `codes`)
 * Each item: { text, line, section, task, kind: "label" | "message" }.
 */
export function pinnedText(page) {
  const out = [];
  for (const task of page.tasks) {
    const explainer = helpGuideBlock(task)?.data?.kind === "explainer";
    const labelSections = explainer ? [...LABEL_SECTIONS, "What it's for"] : LABEL_SECTIONS;
    for (const [name, sec] of task.sections) {
      const chunks = chunksOf(sec.entries);
      const callouts = blockquotesOf(sec.entries).filter((q) => isCallout(q.text)).map((q) => q.line);
      for (const c of chunks) {
        const inCallout = callouts.includes(c.line);
        if (labelSections.includes(name) || inCallout) {
          for (const b of boldSpans(c.text)) out.push({ text: b.text, line: lineAt(c, b.index), section: name, task: task.title, kind: "label" });
        }
        if (name === "What you see after" || name === "Not available" || inCallout) {
          for (const q of quotedSpans(c.text)) out.push({ text: q.text, line: lineAt(c, q.index), section: name, task: task.title, kind: "message" });
        }
      }
      if (name === "If something goes wrong") {
        const t = tableOf(sec.entries);
        for (const row of t?.rows ?? []) {
          const cell = row.cells[0] ?? "";
          for (const q of quotedSpans(cell)) out.push({ text: q.text, line: row.line, section: name, task: task.title, kind: "message" });
          for (const c of codeSpans(cell)) out.push({ text: c.text, line: row.line, section: name, task: task.title, kind: "message" });
        }
      }
    }
  }
  return out;
}

/** Routes the page sends people to: front matter, Where sections and step arrows. [{ route, line, where }] */
export function routesOf(page) {
  const out = [];
  for (const r of Array.isArray(page.frontMatter?.routes) ? page.frontMatter.routes : []) {
    out.push({ route: r, line: 1, where: "front matter routes" });
  }
  for (const task of page.tasks) {
    for (const e of sectionEntries(task, "Where")) {
      for (const c of codeSpans(e.text)) if (c.text.startsWith("/")) out.push({ route: c.text, line: e.n, where: `"${task.title}" → Where` });
    }
    for (const item of listItems(sectionEntries(task, "Steps"))) {
      const { route } = splitStepArrow(item.text);
      if (route) out.push({ route, line: item.line, where: `"${task.title}" → Steps` });
    }
  }
  return out;
}

/** Every gap id cited in the page body: [{ id, line }]. */
export function gapCitations(page) {
  const out = [];
  for (const e of page.entries) for (const id of gapIdsIn(e.text)) out.push({ id, line: e.n });
  return out;
}

/**
 * Text that `_forbidden.json` patterns may not match: the whole body except "Not available"
 * sections and callouts, the evidence part of Rules bullets (`*Source:* ...`) and help-guide
 * `keywords:` lines. Returned as paragraphs so a pattern can span a wrapped line: [{ text, line }].
 */
export function forbiddenScanText(page) {
  const skip = new Set();
  const cut = new Map();
  for (const task of page.tasks) {
    const na = task.sections.get("Not available");
    if (na) {
      skip.add(na.line);
      for (const e of na.entries) skip.add(e.n);
    }
    for (const [, sec] of task.sections) {
      for (const q of blockquotesOf(sec.entries)) {
        if (!isCallout(q.text)) continue;
        const span = q.text.split("\n").length;
        for (let k = 0; k < span; k++) skip.add(q.line + k);
      }
    }
    const rules = task.sections.get("Rules behind it");
    if (rules) {
      let inEvidence = false;
      for (const e of rules.entries) {
        if (/^ {0,3}([-*+]|\d{1,3}[.)])[ \t]/.test(e.text)) inEvidence = false;
        if (inEvidence) {
          skip.add(e.n);
          continue;
        }
        const at = e.text.indexOf("*Source:*");
        if (at !== -1) {
          cut.set(e.n, e.text.slice(0, at));
          inEvidence = true;
        }
      }
    }
  }
  // Intro callouts ("> Not available: …" before the first task).
  for (const q of blockquotesOf(page.intro)) {
    if (!isCallout(q.text)) continue;
    const span = q.text.split("\n").length;
    for (let k = 0; k < span; k++) skip.add(q.line + k);
  }
  const out = [];
  let cur = null;
  let inKeywords = false;
  for (const e of page.entries) {
    let t = cut.has(e.n) ? cut.get(e.n) : e.text;
    // help-guide `keywords:` are search words, never shown to a reader.
    if (e.fenced && !e.marker) {
      if (/^keywords\s*:/.test(t)) {
        inKeywords = /^keywords\s*:\s*(#.*)?$/.test(t);
        t = "";
      } else if (inKeywords && /^\s+-/.test(t)) t = "";
      else inKeywords = false;
    }
    if (skip.has(e.n) || e.marker) t = "";
    const norm = normaliseText(t);
    if (!norm) {
      cur = null;
      continue;
    }
    if (!cur) {
      cur = { text: norm, line: e.n, starts: [{ at: 0, line: e.n }] };
      out.push(cur);
    } else {
      cur.starts.push({ at: cur.text.length + 1, line: e.n });
      cur.text += ` ${norm}`;
    }
  }
  return out;
}

/** Forbidden-pattern hits on a page: [{ id, line, match }]. Patterns come from _forbidden.json. */
export function forbiddenHits(page, patterns) {
  const hits = [];
  const compiled = patterns.map((p) => ({ id: p.id, re: new RegExp(p.pattern, p.flags ?? "i") }));
  for (const para of forbiddenScanText(page)) {
    for (const { id, re } of compiled) {
      const m = para.text.match(re);
      if (!m) continue;
      const line = para.starts.filter((s) => s.at <= m.index).pop()?.line ?? para.line;
      hits.push({ id, line, match: m[0] });
    }
  }
  return hits;
}

// ── Structure ───────────────────────────────────────────────────────────────────────────────────

const ERROR_HEADER = ["You see", "What it means", "What to do"];

/**
 * Format problems on one page: [{ line, message }]. Covers the parse problems, the # heading, the
 * task sections (known, in order, required ones present), numbered Steps, the error table, Rules
 * evidence and gap citations in callouts. Values (roles, modules, routes, labels) are checked by the
 * test, which knows the app.
 */
export function structureProblems(page) {
  const out = [...page.problems, ...page.frontMatterErrors];
  const fm = page.frontMatter ?? {};
  const reference = fm.status === "reference";
  if (page.h1 && typeof fm.title === "string" && page.h1.text !== plain(fm.title)) {
    out.push({ line: page.h1.line, message: `the # heading "${page.h1.text}" differs from the front matter title "${fm.title}"` });
  }
  if (page.h1 && page.tasks.length === 0) out.push({ line: page.h1.line, message: "a page has at least one ## task" });
  for (const q of blockquotesOf(page.intro)) {
    if (isCallout(q.text) && gapIdsIn(q.text).length === 0) out.push({ line: q.line, message: "a Not available callout cites a gap id (GAP-nnn or NEW-…)" });
  }
  for (const task of page.tasks) {
    const where = `task "${task.title}"`;
    const block = helpGuideBlock(task);
    const explainer = block?.data?.kind === "explainer";
    let last = -1;
    for (const name of task.order) {
      const idx = SECTION_ORDER.indexOf(name);
      const line = task.sections.get(name).line;
      if (idx === -1) out.push({ line, message: `${where}: unknown section "### ${name}" (known: ${SECTION_ORDER.join(", ")})` });
      else if (idx < last) out.push({ line, message: `${where}: "### ${name}" is out of order (order: ${SECTION_ORDER.join(" → ")})` });
      else last = idx;
    }
    const required = reference
      ? ["What it's for"]
      : explainer
        ? EXPLAINER_REQUIRED_SECTIONS
        : SECTION_ORDER.filter((s) => !OPTIONAL_SECTIONS.includes(s));
    for (const r of required) if (!task.sections.has(r)) out.push({ line: task.line, message: `${where}: missing "### ${r}"` });
    if (reference && task.sections.has("Steps")) {
      out.push({ line: task.sections.get("Steps").line, message: `${where}: a status: reference page has no Steps — trace them in the source, then set status: current` });
    }
    if (reference && block) out.push({ line: block.line, message: `${where}: a status: reference page has no help-guide blocks` });
    if (explainer && task.sections.has("Steps")) out.push({ line: task.sections.get("Steps").line, message: `${where}: an explainer has no Steps section` });
    if (block) for (const e of block.errors) out.push({ line: e.line, message: `${where}: help-guide: ${e.message}` });

    if (task.sections.has("Steps") && !explainer) {
      const items = listItems(sectionEntries(task, "Steps"));
      if (items.length === 0 || items.some((i) => !i.ordered)) {
        out.push({ line: task.sections.get("Steps").line, message: `${where}: Steps is a numbered list (1. 2. 3.), one action per step` });
      }
    }
    if (task.sections.has("Where") && !tableOf(sectionEntries(task, "Where"))) {
      out.push({ line: task.sections.get("Where").line, message: `${where}: Where starts with a "| You are | How to get there |" table` });
    }
    const errSec = task.sections.get("If something goes wrong");
    const table = errSec ? tableOf(errSec.entries) : null;
    if (table) {
      if (table.header.join("|") !== ERROR_HEADER.join("|")) {
        out.push({ line: table.line, message: `${where}: the error table's columns are "${ERROR_HEADER.join(" | ")}"` });
      }
      for (const row of table.rows) {
        if (row.cells.length !== 3) out.push({ line: row.line, message: `${where}: an error-table row has 3 cells` });
        const first = row.cells[0] ?? "";
        if (quotedSpans(first).length === 0 && codeSpans(first).length === 0) {
          out.push({ line: row.line, message: `${where}: the "You see" cell quotes the message verbatim ("…") or gives the code (\`code\`)` });
        }
      }
    }
    for (const r of rulesOf(task)) {
      if (r.evidence.length === 0) out.push({ line: r.line, message: `${where}: a Rules behind it bullet ends with — *Source:* \`path\` · \`"snippet"\`` });
      for (const ev of r.evidence) if (ev.snippet == null) out.push({ line: r.line, message: `${where}: the evidence for ${ev.file} needs a quoted snippet: \`"…"\`` });
    }
    for (const c of calloutsOf(task)) {
      if (gapIdsIn(c.text).length === 0) out.push({ line: c.line, message: `${where}: a Not available callout cites a gap id (GAP-nnn or NEW-…)` });
    }
  }
  return out;
}

// ── The docs tree ───────────────────────────────────────────────────────────────────────────────

function walk(dir, rel, out) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names.sort(byCodeUnit)) {
    const abs = join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(abs, r, out);
    else out.push(r);
  }
}

/** Every file under docsRoot as a posix relative path, sorted. */
export function listFiles(docsRoot) {
  const out = [];
  if (existsSync(docsRoot)) walk(docsRoot, "", out);
  return out.sort(byCodeUnit);
}

/** Pages: .md files inside a folder (never at the top level), other than README.md. Sorted. */
export function listPages(docsRoot) {
  return listFiles(docsRoot).filter((p) => p.endsWith(".md") && p.includes("/") && !/(^|\/)README\.md$/.test(p));
}

/** The folder a page lives in ("staff-admin/setup/users-and-roles.md" → "staff-admin/setup"). */
export const folderOf = (pagePath) => pagePath.slice(0, pagePath.lastIndexOf("/"));
