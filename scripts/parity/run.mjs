import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const stable = (value) => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
};

export function subset(actual, expected, path = "$") {
  if (isObject(expected)) {
    if (!isObject(actual)) return [`${path}: expected an object`];
    return Object.entries(expected).flatMap(([key, value]) =>
      Object.hasOwn(actual, key) ? subset(actual[key], value, `${path}.${key}`) : [`${path}.${key}: missing`]);
  }
  return Object.is(actual, expected) ? [] : [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
}

export function atPath(value, path) {
  return path.split(".").reduce((current, key) => isObject(current) ? current[key] : undefined, value);
}

function interpolate(value, env) {
  if (typeof value === "string") return value.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_, name) => env.get(name) ?? "");
  if (Array.isArray(value)) return value.map((item) => interpolate(item, env));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, env)]));
  return value;
}

function requiredEnvironment(test) {
  const names = new Set(test.required_env ?? []);
  if (test.request.token_env) names.add(test.request.token_env);
  const discover = (value) => {
    if (typeof value === "string") {
      for (const match of value.matchAll(/\$\{([A-Z][A-Z0-9_]*)\}/g)) names.add(match[1]);
    } else if (Array.isArray(value)) value.forEach(discover);
    else if (isObject(value)) Object.values(value).forEach(discover);
  };
  discover(test.request);
  discover(test.expect);
  return [...names];
}

async function execute(base, test, env) {
  const request = interpolate(test.request, env);
  const url = new URL(base);
  const requestUrl = new URL(request.path, "http://parity.invalid");
  url.pathname = `${url.pathname.replace(/\/$/, "")}${requestUrl.pathname}`;
  url.search = requestUrl.search;
  const headers = new Headers(request.headers ?? {});
  if (request.token_env) headers.set("authorization", `Bearer ${env.get(request.token_env)}`);
  if (request.json !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(url, {
    method: request.method,
    headers,
    body: request.json === undefined ? undefined : JSON.stringify(request.json),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 1_048_576) throw new Error("response exceeds the 1 MiB parity limit");
  const text = new TextDecoder().decode(bytes);
  let json;
  if (text) {
    try { json = JSON.parse(text); } catch { /* non-JSON is reported by JSON expectations */ }
  }
  return {
    status: response.status,
    headers: Object.fromEntries([...response.headers].map(([k, v]) => [k.toLowerCase(), v])),
    json,
    text,
  };
}

export function compare(actual, expected) {
  const failures = [];
  if (actual.status !== expected.status) failures.push(`status: expected ${expected.status}, got ${actual.status}`);
  if (expected.json !== undefined && stable(actual.json) !== stable(expected.json)) failures.push("JSON body differs from the exact contract");
  if (expected.json_subset !== undefined) failures.push(...subset(actual.json, expected.json_subset));
  for (const path of expected.required_json_paths ?? []) {
    if (atPath(actual.json, path) === undefined) failures.push(`JSON path ${path} is missing`);
  }
  for (const [name, value] of Object.entries(expected.headers ?? {})) {
    const actualValue = actual.headers[name.toLowerCase()];
    if (actualValue === undefined) failures.push(`header ${name} is missing`);
    else if (name.toLowerCase() === "content-type" ? !actualValue.startsWith(value) : actualValue !== value) {
      failures.push(`header ${name}: expected ${JSON.stringify(value)}, got ${JSON.stringify(actualValue)}`);
    }
  }
  for (const name of expected.required_headers ?? []) {
    if (actual.headers[name.toLowerCase()] === undefined) failures.push(`header ${name} is missing`);
  }
  return failures;
}

export async function runPack(pack, targets, options = {}) {
  const results = [];
  for (const test of pack.cases) {
    if (options.tag && !test.tags?.includes(options.tag)) continue;
    for (const target of targets) {
      const env = new Map(Object.entries(target.env ?? {}));
      const missing = requiredEnvironment(test).filter((name) => !env.get(name));
      if (missing.length) {
        results.push({ id: test.id, target: target.name, status: "failed", failures: [`missing environment: ${missing.join(", ")}`] });
        continue;
      }
      if (test.known_gap && !options.allowKnownGaps) {
        results.push({ id: test.id, target: target.name, status: "failed", failures: [`known parity gap: ${test.known_gap}`] });
        continue;
      }
      try {
        const count = test.repeat ?? 1;
        const concurrency = test.concurrency ?? 1;
        const responses = [];
        for (let offset = 0; offset < count; offset += concurrency) {
          const batch = Array.from({ length: Math.min(concurrency, count - offset) }, () => execute(target.url, test, env));
          responses.push(...await Promise.all(batch));
        }
        const expected = interpolate(test.expect, env);
        const failures = responses.flatMap((response, index) => compare(response, expected).map((f) => `response ${index + 1}: ${f}`));
        if (test.repeat_identical && new Set(responses.map((r) => stable(r.json))).size > 1) failures.push("replayed responses are not identical");
        results.push({ id: test.id, target: target.name, status: failures.length ? "failed" : "passed", failures });
      } catch (error) {
        results.push({ id: test.id, target: target.name, status: "failed", failures: [error.message] });
      }
    }
  }
  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const value = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const file = value("--pack") ?? new URL("./fixtures/routes.json", import.meta.url).pathname;
  const targets = args.reduce((out, arg, index) => {
    if (arg !== "--target") return out;
    const spec = args[index + 1];
    const split = spec?.indexOf("=");
    if (!spec || split < 1) throw new Error("--target requires name=base-url");
    const name = spec.slice(0, split);
    out.push({ name, url: spec.slice(split + 1), env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key.startsWith("PARITY_")).map(([key, val]) => [key, val ?? ""]),
    ) });
    return out;
  }, []);
  if (!targets.length) throw new Error("provide at least one --target name=base-url");
  const pack = JSON.parse(await readFile(file, "utf8"));
  const results = await runPack(pack, targets, { tag: value("--tag"), allowKnownGaps: args.includes("--allow-known-gaps") });
  console.log(JSON.stringify({ results, passed: results.filter((r) => r.status === "passed").length, failed: results.filter((r) => r.status !== "passed").length }, null, 2));
  if (results.some((r) => r.status !== "passed")) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
