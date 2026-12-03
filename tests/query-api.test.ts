import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { NextRequest } from "next/server";
import { cliResponse } from "../lib/cli-response";
import { GET, POST } from "../app/api/query/route";
import { geoIPService } from "../lib/geoip";

beforeEach(() => { mock.property(process, "env", { ...process.env, CLIENT_IP_HEADER: "X-Real-IP" }); });
afterEach(() => mock.restoreAll());

test("automatic IP results cannot be cached across visitors", async () => {
  mock.method(geoIPService, "queryIPInfo", async (ip: string) => ({
    ip, country: "美国", countryCode: "US", source: "MaxMind", accuracy: "low", ipVersion: "IPv4",
    location: { latitude: 30, longitude: 120, source: "MaxMind" },
  }));
  for (const ip of ["8.8.8.8", "1.1.1.1"]) {
    const response = await GET(new NextRequest("http://localhost/api/query", { headers: { "x-real-ip": ip } }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ip, ip);
    assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/);
  }
});

test("single, batch and CLI failures keep diagnostics in logs", async () => {
  const marker = "/private/database-fixture";
  const log = mock.method(console, "error", () => {});
  mock.method(geoIPService, "queryIPInfo", async () => { throw new Error(`read ${marker} via https://u:marker-pass@proxy.invalid/path`); });
  const responses = [
    await GET(new NextRequest("http://localhost/api/query?q=8.8.8.8")),
    await POST(new NextRequest("http://localhost/api/query", { method: "POST", body: JSON.stringify({ ips: ["8.8.8.8"] }) })),
    await cliResponse(new NextRequest("http://localhost/"), "text", "8.8.8.8"),
  ];
  assert.deepEqual(responses.map(({ status }) => status), [500, 200, 500]);
  for (const response of responses) {
    const text = await response.text();
    assert.match(text, /查询暂时不可用/);
    assert.doesNotMatch(text, /database-fixture|marker-pass/);
  }
  const diagnostics = log.mock.calls.map((call) => call.arguments.join(" ")).join("\n");
  assert.ok(diagnostics.includes(marker));
  assert.doesNotMatch(diagnostics, /marker-pass/);
});
