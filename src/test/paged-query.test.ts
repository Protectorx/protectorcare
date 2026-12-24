// @vitest-environment node
// SEC4: the data API returns at most 1,000 rows a request; fetchAllRows reads the rest a page at a time, up to a limit.
import { describe, expect, it, vi } from "vitest";
import { EXPORT_MAX_ROWS, PAGE_ROWS, RequestLimitError, TooManyRowsError, fetchAllById, fetchAllRows, retryUnlessTooManyRows } from "@/lib/paged-query";

/** A table of `n` rows behind a data API that returns at most `cap` rows a request, recording each range asked. */
function api(n: number, cap = 1000) {
  const asked: [number, number][] = [];
  const page = vi.fn((from: number, to: number) => {
    asked.push([from, to]);
    const end = Math.min(to + 1, n, from + cap);
    return Promise.resolve({ data: Array.from({ length: Math.max(0, end - from) }, (_, i) => ({ id: from + i })), error: null });
  });
  return { page, asked };
}

describe("fetchAllRows", () => {
  it("reads every row of a table larger than one page", async () => {
    const { page, asked } = api(2500);
    const { rows, truncated } = await fetchAllRows(page, { max: 10_000 });
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 2500 }, (_, i) => i));
    expect(truncated).toBe(false);
    expect(asked).toEqual([[0, 999], [1000, 1999], [2000, 2999], [2500, 3499]]);
  });

  it("is right when the server returns fewer rows than a page (a lower max-rows)", async () => {
    const { page } = api(1234, 100);
    const { rows } = await fetchAllRows(page, { max: 10_000 });
    expect(rows).toHaveLength(1234);
    expect(new Set(rows.map((r) => r.id)).size).toBe(1234);
  });

  it("refuses a report that would be partial", async () => {
    const { page } = api(3001);
    await expect(fetchAllRows(page, { max: 3000 })).rejects.toBeInstanceOf(TooManyRowsError);
    await expect(fetchAllRows(page, { max: 3000 })).rejects.toThrow(/More than 3,000 rows/);
  });

  it("or returns the first rows up to the limit, saying there were more", async () => {
    const { page } = api(EXPORT_MAX_ROWS + 5);
    const { rows, truncated } = await fetchAllRows(page, { max: EXPORT_MAX_ROWS, overMax: "truncate" });
    expect(rows).toHaveLength(EXPORT_MAX_ROWS);
    expect(truncated).toBe(true);
  });

  it("knows a table of exactly the limit is complete", async () => {
    const { page } = api(3000);
    expect(await fetchAllRows(page, { max: 3000 })).toMatchObject({ truncated: false });
    expect((await fetchAllRows(page, { max: 3000 })).rows).toHaveLength(3000);
  });

  it("passes on an error from the data API", async () => {
    const page = () => Promise.resolve({ data: null, error: { message: "permission denied for table clients" } });
    await expect(fetchAllRows(page, { max: 10 })).rejects.toThrow("permission denied for table clients");
  });

  it("an empty table is one request", async () => {
    const { page, asked } = api(0);
    expect(await fetchAllRows(page, { max: 10 })).toEqual({ rows: [], truncated: false });
    expect(asked).toEqual([[0, 10]]);
  });

  it("pages are the data API's cap", () => {
    expect(PAGE_ROWS).toBe(1000);
  });
});

describe("fetchAllRows across pages that shift", () => {
  it("drops a row read twice because a row was written between pages", async () => {
    // rows 0..1499; after the first page a new row lands in front, so the second page starts one row early
    let rows = Array.from({ length: 1500 }, (_, i) => ({ id: `r${i}` }));
    let calls = 0;
    const page = (from: number, to: number) => {
      const out = rows.slice(from, Math.min(to + 1, from + 1000));
      if (calls++ === 0) rows = [{ id: "new" }, ...rows];
      return Promise.resolve({ data: out, error: null });
    };
    const got = (await fetchAllRows(page, { max: 10_000 })).rows.map((r) => r.id);
    expect(new Set(got).size).toBe(got.length);
    expect(got).toContain("r1499");
  });
});

/** A table of rows with ids `k0000`.. behind a keyset-capable fake builder (gt, order, limit), capped at `cap`. */
function keyset(n: number, cap = 1000) {
  let rows = Array.from({ length: n }, (_, i) => ({ id: `k${String(i).padStart(5, "0")}` }));
  const asked: Array<{ after: string | null; limit: number }> = [];
  const query = () => {
    let after: string | null = null;
    const q = {
      gt: (_c: string, v: string) => { after = v; return q; },
      order: () => q,
      limit: (lim: number) => {
        asked.push({ after, limit: lim });
        const from = after === null ? rows : rows.filter((r) => r.id > after!);
        return Promise.resolve({ data: from.slice(0, Math.min(lim, cap)), error: null });
      },
    };
    return q;
  };
  return { query, asked, insert: (id: string) => { rows = [...rows, { id }].sort((a, b) => (a.id < b.id ? -1 : 1)); } };
}

describe("fetchAllById", () => {
  it("reads every row by id, each page after the last id seen", async () => {
    const t = keyset(2500);
    const { rows, truncated } = await fetchAllById(t.query, { max: 10_000 });
    expect(rows).toHaveLength(2500);
    expect(truncated).toBe(false);
    expect(t.asked.map((a) => a.after)).toEqual([null, "k00999", "k01999", "k02499"]);
  });

  it("reads no row twice and skips none of those there were, whatever is written between pages", async () => {
    const t = keyset(1500);
    const query = () => {
      const q = t.query();
      const limit = q.limit;
      // before the second page, a row is written in front of everything read so far
      q.limit = (n: number) => { if (t.asked.length === 1) t.insert("k00000a"); return limit(n); };
      return q;
    };
    const got = (await fetchAllById(query, { max: 10_000 })).rows.map((r) => r.id);
    expect(new Set(got).size).toBe(got.length);
    expect(got).toHaveLength(1500);
  });

  it("is right when the server returns fewer rows than a page", async () => {
    const t = keyset(1234, 100);
    const { rows } = await fetchAllById(t.query, { max: 10_000 });
    expect(new Set(rows.map((r) => r.id)).size).toBe(1234);
  });

  it("refuses over the limit, with the caller's advice, or truncates and says so", async () => {
    await expect(fetchAllById(keyset(3001).query, { max: 3000, hint: "contact support" })).rejects.toThrow(
      "More than 3,000 rows: contact support.",
    );
    const { rows, truncated } = await fetchAllById(keyset(EXPORT_MAX_ROWS + 5).query, { max: EXPORT_MAX_ROWS, overMax: "truncate" });
    expect([rows.length, truncated]).toEqual([EXPORT_MAX_ROWS, true]);
  });

  it("needs the id column", async () => {
    const query = () => ({ gt: () => query(), order: () => query(), limit: () => Promise.resolve({ data: [{ name: "x" }], error: null }) });
    await expect(fetchAllById(query, { max: 10 })).rejects.toThrow(/must select id/);
  });

  it("passes the data API's error on", async () => {
    const query = () => ({ gt: () => query(), order: () => query(), limit: () => Promise.resolve({ data: null, error: { message: "permission denied" } }) });
    await expect(fetchAllById(query, { max: 10 })).rejects.toThrow("permission denied");
  });
});

describe("retryUnlessTooManyRows", () => {
  it("retries other failures once, never a refusal for too many rows", () => {
    expect(retryUnlessTooManyRows(0, new Error("network"))).toBe(true);
    expect(retryUnlessTooManyRows(1, new Error("network"))).toBe(false);
    expect(retryUnlessTooManyRows(0, new TooManyRowsError(10))).toBe(false);
  });
});

describe("a page refused by the API's request limits (SEC4)", () => {
  it("is a RequestLimitError, which is not retried", async () => {
    const refused = { message: "Too many requests. Try again in 5 seconds.", code: "over_request_rate_limit" };
    const page = () => Promise.resolve({ data: null, error: refused });
    const query = () => ({ gt: () => query(), order: () => query(), limit: page });
    for (const read of [() => fetchAllRows(page, { max: 10 }), () => fetchAllById(query, { max: 10 })]) {
      const e = await read().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(RequestLimitError);
      expect(retryUnlessTooManyRows(0, e)).toBe(false);
    }
    // any other refusal stays a plain error, retried once
    const other = await fetchAllRows(() => Promise.resolve({ data: null, error: { message: "boom", code: "XX000" } }), { max: 10 }).catch((x: unknown) => x);
    expect(other).not.toBeInstanceOf(RequestLimitError);
    expect(retryUnlessTooManyRows(0, other)).toBe(true);
  });
});
