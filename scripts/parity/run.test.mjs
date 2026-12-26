import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { compare, runPack, subset } from "./run.mjs";
import { validatePacks } from "./validate.mjs";

test("recursive JSON subset reports missing and unequal leaves", () => {
  assert.deepEqual(subset({ user: { id: "u1", email: "a@example.test" } }, { user: { id: "u1" } }), []);
  assert.match(subset({ user: {} }, { user: { id: "u1" } }).join("\n"), /user\.id: missing/);
  assert.match(subset({ status: 500 }, { status: 200 }).join("\n"), /expected 200/);
});

test("compare enforces status, exact JSON and cache/CORS headers", () => {
  const response = { status: 200, json: { ok: true }, headers: { "cache-control": "no-store", "content-type": "application/json; charset=utf-8" } };
  assert.deepEqual(compare(response, { status: 200, json: { ok: true }, headers: { "cache-control": "no-store", "content-type": "application/json" } }), []);
  assert.equal(compare(response, { status: 204, json: { ok: false }, required_headers: ["retry-after"] }).length, 3);
});

test("runner preserves query strings and interpolates expected responses", async () => {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    assert.equal(req.url, "/auth/v1/token?grant_type=password");
    res.writeHead(200, { "content-type": "application/json", "x-origin": "https://app.example.test" });
    res.end(JSON.stringify({ user: { email: "parity@example.test" } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = server.address();
    const testCase = {
      id: "environment-and-query",
      request: { method: "GET", path: "/auth/v1/token?grant_type=password" },
      expect: {
        status: 200,
        json_subset: { user: { email: "${PARITY_USER_EMAIL}" } },
        headers: { "x-origin": "${PARITY_ORIGIN}" },
      },
    };
    const target = {
      name: "test", url: `http://127.0.0.1:${port}`,
      env: { PARITY_USER_EMAIL: "parity@example.test", PARITY_ORIGIN: "https://app.example.test" },
    };
    assert.equal((await runPack({ cases: [testCase] }, [target]))[0].status, "passed");
    const missing = await runPack({ cases: [testCase] }, [{ ...target, env: { PARITY_ORIGIN: "https://app.example.test" } }]);
    assert.match(missing[0].failures.join("\n"), /missing environment: PARITY_USER_EMAIL/);
    assert.equal(requests, 1, "a case with missing environment must not send a request");
  } finally {
    server.close();
  }
});

test("runner supports concurrent requests and fails known gaps by default", async () => {
  let active = 0;
  let maximum = 0;
  const server = http.createServer(async (_req, res) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 30));
    active -= 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = server.address();
    const target = { name: "test", url: `http://127.0.0.1:${port}`, env: {} };
    const pack = { cases: [{ id: "parallel", request: { method: "GET", path: "/x" }, repeat: 2, concurrency: 2, repeat_identical: true, expect: { status: 200, json: { ok: true } } }] };
    const result = await runPack(pack, [target]);
    assert.equal(result[0].status, "passed");
    assert.equal(maximum, 2);
    const gap = { cases: [{ ...pack.cases[0], id: "gap", repeat: 1, concurrency: 1, known_gap: "not aligned" }] };
    assert.equal((await runPack(gap, [target]))[0].status, "failed");
    assert.equal((await runPack(gap, [target], { allowKnownGaps: true }))[0].status, "passed");
  } finally {
    server.close();
  }
});

test("checked-in fixtures cover every required domain and arithmetic invariant", async () => {
  const root = new URL("./fixtures/", import.meta.url);
  const routes = JSON.parse(await readFile(new URL("routes.json", root), "utf8"));
  const financial = JSON.parse(await readFile(new URL("financial-golden.json", root), "utf8"));
  assert.deepEqual(validatePacks(routes, financial), []);
});
