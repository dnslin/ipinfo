import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { NextRequest } from "next/server";
import { GET } from "../app/api/risk/route";
import { riskDatabase } from "../lib/risk/database";

const oldLimit = process.env.API_RATE_LIMIT;
afterEach(() => {
  mock.restoreAll();
  if (oldLimit === undefined) delete process.env.API_RATE_LIMIT;
  else process.env.API_RATE_LIMIT = oldLimit;
});
const query = (ip: string) => GET(new NextRequest(`http://localhost/api/risk?ip=${encodeURIComponent(ip)}`, {
  headers: { "x-real-ip": "9.9.9.9" },
}));

test("risk API normalizes mapped addresses and queries locally without GeoIP", async () => {
  process.env.API_RATE_LIMIT = "0";
  mock.method(globalThis, "fetch", async () => { throw new Error("API lookup must not contact an upstream"); });
  const lookup = mock.method(riskDatabase, "query", async (ip: string) => ({ ip, sources: [], assessment: { level: "unknown", reasons: [] } }));
  const response = await query("::ffff:8.8.8.8");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ip, "8.8.8.8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(lookup.mock.calls[0].arguments[0], "8.8.8.8");
});

test("risk API rejects invalid, private and mapped-private input before querying", async () => {
  process.env.API_RATE_LIMIT = "0";
  const lookup = mock.method(riskDatabase, "query", async () => { throw new Error("must not query"); });
  for (const ip of ["", "localhost", "8.8.8", "8.8.8.999", "127.0.0.1", "10.0.0.1", "::ffff:192.168.1.1", "fe80::1", "::1", "192.0.2.1", "2001:db8::1", "198.18.0.1"]) {
    const response = await query(ip);
    assert.equal(response.status, 400, ip);
    assert.ok((await response.json()).error);
  }
  assert.equal(lookup.mock.callCount(), 0);
});

test("risk API exposes application failure instead of returning a clean result", async () => {
  process.env.API_RATE_LIMIT = "0";
  mock.method(riskDatabase, "query", async () => { throw new Error("unexpected index failure"); });
  const response = await query("8.8.8.8");
  assert.equal(response.status, 500);
  assert.match((await response.json()).error, /查询失败/);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("risk API costs one rate-limit token and does not cache rejections", async () => {
  process.env.API_RATE_LIMIT = "1";
  mock.method(riskDatabase, "query", async () => ({ ip: "8.8.8.8", sources: [] }));
  assert.equal((await query("8.8.8.8")).status, 200);
  const response = await query("8.8.8.8");
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("cache-control"), "no-store");
});
