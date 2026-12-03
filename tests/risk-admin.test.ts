import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { NextRequest } from "next/server";
import { GET as health } from "../app/api/health/route";
import { GET as status, POST as initialize } from "../app/api/init/route";
import { riskDatabase } from "../lib/risk/database";
import { databaseDownloader } from "../lib/geoip/downloader";
import { geoIPReader } from "../lib/geoip/reader";
import { databaseUpdater } from "../lib/geoip/updater";
import { startupCheckService } from "../lib/geoip/startup-check";

const oldToken = process.env.API_TOKEN;
afterEach(() => {
  mock.restoreAll();
  if (oldToken === undefined) delete process.env.API_TOKEN;
  else process.env.API_TOKEN = oldToken;
});
const post = (body: object, token?: string) => initialize(new NextRequest("http://localhost/api/init", {
  method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
}));

test("health reports missing risk sources without downloading or failing a healthy City service", async () => {
  mock.method(databaseDownloader, "checkDatabases", async () => []);
  mock.method(geoIPReader, "loaded", () => ({ city: true, asn: false, geocn: false }));
  const update = mock.method(riskDatabase, "update", async () => { throw new Error("health must not download"); });
  const response = await health();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.risk.sources.length, 7);
  assert.equal(body.risk.sources[0].available, false);
  assert.equal(update.mock.callCount(), 0);
});

test("initialization status includes risk state without contacting sources", async () => {
  mock.method(startupCheckService, "checkDatabases", async () => []);
  const update = mock.method(riskDatabase, "update", async () => { throw new Error("status must not download"); });
  const body = await (await status()).json();
  assert.equal(body.data.risk.sources.length, 7);
  assert.equal(update.mock.callCount(), 0);
});

test("unauthorized manual updates never reach risk sources", async () => {
  process.env.API_TOKEN = "test-admin-token";
  const update = mock.method(riskDatabase, "update", async () => []);
  assert.equal((await post({ update: true })).status, 401);
  assert.equal(update.mock.callCount(), 0);
});

test("authorized manual updates include independent risk failures", async () => {
  process.env.API_TOKEN = "test-admin-token";
  mock.method(databaseUpdater, "run", async () => []);
  mock.method(startupCheckService, "checkDatabases", async () => []);
  const update = mock.method(riskDatabase, "update", async () => [{ id: "drop4", outcome: "failed", message: "HTTP 503" }]);
  const response = await post({ update: true }, "test-admin-token");
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.success, false);
  assert.deepEqual(body.data.riskResults[0], { id: "drop4", outcome: "failed", message: "数据更新失败", code: "UPDATE_FAILED" });
  assert.equal(update.mock.calls[0].arguments[0], "force");
});

test("initialization fills missing risk data without hiding partial failures", async () => {
  delete process.env.API_TOKEN;
  mock.method(startupCheckService, "performStartupCheck", async () => {});
  mock.method(startupCheckService, "getStatus", () => ({ isChecking: false, isDownloading: false, databases: [], isReady: true, canQuery: true, error: null }));
  const update = mock.method(riskDatabase, "update", async () => [{ id: "drop4", outcome: "failed", message: "timeout" }]);
  const body = await (await post({})).json();
  assert.equal(body.data.canQuery, true);
  assert.equal(body.data.riskResults[0].outcome, "failed");
  assert.match(body.message, /部分/);
  assert.equal(update.mock.calls[0].arguments[0], "missing");
});

test("retrying initialization inside the update interval does not claim missing data is ready", async () => {
  delete process.env.API_TOKEN;
  mock.method(startupCheckService, "performStartupCheck", async () => {});
  mock.method(startupCheckService, "getStatus", () => ({ isChecking: false, isDownloading: false, databases: [], isReady: true, canQuery: true, error: null }));
  mock.method(riskDatabase, "update", async () => [{ id: "drop4", outcome: "skipped" }]);
  const body = await (await post({})).json();
  assert.equal(body.data.risk.sources[0].available, false);
  assert.match(body.message, /部分/);
  assert.notEqual(body.message, "数据库初始化完成");
});

test("health and init omit internal diagnostics from nested sources and updates", async () => {
  const marker = "/private/staging/geoip-fixture";
  const database = { name: "city", isValid: false, exists: true, lastModified: null, size: 1, error: marker };
  const sources = riskDatabase.getStatus().map((item) => ({ ...item, error: marker }));
  mock.method(riskDatabase, "getStatus", () => sources);
  mock.method(databaseDownloader, "checkDatabases", async () => [database]);
  mock.method(databaseUpdater, "getState", () => ({
    intervalHours: 24, lastCheckedAt: null, nextCheckAt: null,
    lastResults: [{ name: "city", outcome: "skipped", message: marker }],
  }));
  mock.method(startupCheckService, "getStatus", () => ({
    isChecking: false, isDownloading: false, databases: [database], isReady: false, canQuery: false, error: marker,
  }));
  const healthBody = await (await health()).json();
  const initBody = await (await status()).json();
  for (const body of [healthBody, initBody.data]) {
    assert.equal(body.databases[0].code, "DATABASE_UNAVAILABLE");
    assert.equal(body.risk.sources[0].code, "RISK_SOURCE_FAILED");
    assert.equal(body.update.lastResults[0].outcome, "skipped");
    assert.ok(!JSON.stringify(body).includes(marker));
  }
});

test("health returns a bounded diagnostic when checking the local database throws", async () => {
  mock.method(databaseDownloader, "checkDatabases", async () => { throw new Error("cannot read /private/marker-db"); });
  const log = mock.method(console, "error", () => {});
  const response = await health();
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.code, "STATUS_FAILED");
  assert.doesNotMatch(JSON.stringify(body), /marker-db/);
  assert.ok(log.mock.calls.some((call) => call.arguments.join(" ").includes("marker-db")));
});
