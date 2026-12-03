import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, mock, test } from "node:test";
import { RiskDatabase } from "../lib/risk/database";
import { RISK_SOURCES } from "../lib/risk/sources";

const HOUR = 3_600_000;
const initialTime = Date.parse("2026-10-29T08:00:00Z");
const drop = RISK_SOURCES.find((source) => source.id === "drop4")!;
const dropBody = (cidrs = ["8.8.8.0/24"]) => [
  ...cidrs.map((cidr) => JSON.stringify({ cidr, sblid: "SBL-TEST", rir: "arin" })),
  JSON.stringify({ type: "metadata", records: cidrs.length, timestamp: initialTime / 1000, copyright: "Test data" }),
].join("\n");
const directories: string[] = [];
const instances: RiskDatabase[] = [];
const originalAutoUpdate = process.env.RISK_AUTO_UPDATE;
afterEach(async () => {
  mock.restoreAll();
  if (originalAutoUpdate === undefined) delete process.env.RISK_AUTO_UPDATE;
  else process.env.RISK_AUTO_UPDATE = originalAutoUpdate;
  instances.splice(0).forEach((database) => database.stop());
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test("automatic refresh waits a full interval after a slow successful download", async () => {
  delete process.env.RISK_AUTO_UPDATE;
  const { database, advance } = await setup(async () => {
    advance(30_000);
    return new Response(dropBody());
  });
  const delays: number[] = [];
  let callback: (() => Promise<void>) | undefined;
  mock.method(globalThis, "setTimeout", (...args: Parameters<typeof setTimeout>) => {
    callback = args[0] as () => Promise<void>;
    delays.push(Number(args[1]));
    return { unref() {} } as NodeJS.Timeout;
  });
  await database.start();
  assert.equal(delays[0], 0);
  await callback!();
  assert.equal(delays[1], drop.intervalMs);
});

test("disabling automatic updates still loads local data without scheduling downloads", async () => {
  const { database, directory } = await setup(async () => new Response(dropBody()));
  await database.update();
  process.env.RISK_AUTO_UPDATE = "0";
  const offline = new RiskDatabase({ directory, sources: [drop], now: () => initialTime, fetcher: async () => { throw new Error("offline"); } });
  instances.push(offline);
  const timer = mock.method(globalThis, "setTimeout", () => { throw new Error("automatic updates disabled"); });
  await offline.start();
  assert.equal((await offline.query("8.8.8.8")).assessment.level, "high");
  assert.equal(timer.mock.callCount(), 0);
});
async function setup(fetcher: typeof fetch, sources = [drop]) {
  const directory = await mkdtemp(join(tmpdir(), "ipinfo-risk-"));
  directories.push(directory);
  let time = initialTime;
  const database = new RiskDatabase({ directory, sources, fetcher, now: () => time });
  instances.push(database);
  return { database, directory, advance: (ms: number) => { time += ms; } };
}

test("missing risk data is unknown and querying never downloads it", async () => {
  const { database } = await setup(async () => { throw new Error("query must not fetch"); });
  const result = await database.query("8.8.8.8");
  assert.equal(result.assessment.level, "unknown");
  assert.equal(result.signals.maliciousNetwork.state, "unavailable");
  assert.equal(result.coverage, "unavailable");
});

test("a downloaded snapshot survives restart without GeoIP or network access", async () => {
  const { database, directory } = await setup(async () => new Response(dropBody(), { headers: { etag: '"v1"' } }));
  assert.equal((await database.update())[0].outcome, "updated");
  assert.equal((await database.query("::ffff:8.8.8.8")).assessment.level, "high");
  const stored = JSON.parse(await readFile(join(directory, "drop4.json"), "utf8"));
  assert.equal(stored.body, dropBody());
  assert.equal(stored.etag, '"v1"');
  const restarted = new RiskDatabase({ directory, sources: [drop], now: () => initialTime, fetcher: async () => { throw new Error("offline"); } });
  assert.equal((await restarted.query("8.8.8.8")).assessment.level, "high");
  assert.equal((await restarted.query("9.9.9.9")).assessment.level, "no_known_evidence");
});

test("304 revalidates the existing body and retains its publication time", async () => {
  let requests = 0;
  const { database, advance } = await setup(async (_url, init) => {
    requests++;
    if (requests === 1) return new Response(dropBody(), { headers: { etag: '"v1"' } });
    assert.equal(new Headers(init?.headers).get("If-None-Match"), '"v1"');
    return new Response(null, { status: 304 });
  });
  await database.update();
  advance(12 * HOUR);
  assert.equal((await database.update())[0].outcome, "current");
  const source = (await database.query("8.8.8.8")).sources[0];
  assert.equal(source.checkedAt, new Date(initialTime + 12 * HOUR).toISOString());
  assert.equal(source.publishedAt, new Date(initialTime).toISOString());
  assert.equal(source.freshness, "fresh");
});

test("manual and scheduled updates share the minimum request interval", async () => {
  let requests = 0;
  const { database, advance } = await setup(async () => { requests++; return new Response(dropBody()); });
  await database.update();
  advance(HOUR - 1);
  assert.equal((await database.update("force"))[0].outcome, "skipped");
  advance(1);
  assert.equal((await database.update("due"))[0].outcome, "skipped");
  assert.equal((await database.update("force"))[0].outcome, "updated");
  assert.equal(requests, 2);
});

test("failed and malformed updates retain old evidence and become stale with time", async () => {
  let response = new Response(dropBody());
  const { database, advance } = await setup(async () => response);
  await database.update();
  advance(73 * HOUR);
  response = new Response("<html>upstream error</html>");
  assert.equal((await database.update())[0].outcome, "failed");
  const hit = await database.query("8.8.8.8");
  assert.equal(hit.assessment.level, "review");
  assert.equal(hit.signals.maliciousNetwork.freshness, "stale");
  assert.ok(hit.sources[0].error);
  assert.equal((await database.query("9.9.9.9")).assessment.level, "unknown");
});

test("a valid empty DROP replacement removes obsolete risk evidence", async () => {
  let body = dropBody();
  const { database, advance } = await setup(async () => new Response(body));
  await database.update();
  advance(12 * HOUR);
  body = dropBody([]);
  assert.equal((await database.update())[0].outcome, "updated");
  const result = await database.query("8.8.8.8");
  assert.equal(result.assessment.level, "no_known_evidence");
  assert.equal(result.sources[0].recordCount, 0);
});

test("one failed source does not prevent another source from becoming available", async () => {
  const vpn = RISK_SOURCES.find((source) => source.id === "vpn4")!;
  const { database } = await setup(async (url) => url === drop.url
    ? new Response("failure", { status: 503 })
    : new Response("8.8.8.0/24\n"), [drop, vpn]);
  const updates = await database.update();
  assert.deepEqual(updates.map((result) => result.outcome), ["failed", "updated"]);
  const result = await database.query("8.8.8.8");
  assert.equal(result.assessment.level, "unknown");
  assert.equal(result.signals.vpn.state, "matched");
  assert.equal(result.coverage, "partial");
});

test("a partial file from an interrupted update cannot replace the last snapshot", async () => {
  const { database, directory } = await setup(async () => new Response(dropBody()));
  await database.update();
  await writeFile(join(directory, "drop4.json.partial"), '{"body":"interrupted');
  const restarted = new RiskDatabase({ directory, sources: [drop], now: () => initialTime });
  assert.equal((await restarted.query("8.8.8.8")).assessment.level, "high");
});

test("concurrent update callers share downloads", async () => {
  let requests = 0;
  const { database } = await setup(async () => { requests++; return new Response(dropBody()); });
  await Promise.all([database.update(), database.update("force"), database.update("missing")]);
  assert.equal(requests, 1);
});

test("Tor old observations stay historical even after a successful source refresh", async () => {
  const tor = RISK_SOURCES.find((source) => source.id === "tor")!;
  const { database } = await setup(async () => new Response(
    "ExitNode 0123456789ABCDEF\nPublished 2026-10-27 00:00:00\nLastStatus 2026-10-27 00:00:00\nExitAddress 8.8.8.8 2026-10-27 00:00:00\n",
  ), [tor]);
  await database.update();
  const result = await database.query("8.8.8.8");
  assert.equal(result.sources[0].freshness, "fresh");
  assert.equal(result.signals.tor.freshness, "stale");
  assert.equal(result.assessment.level, "unknown");
  assert.equal((await database.query("2606:4700:4700::1111")).signals.tor.state, "unsupported");
});

test("bounded feed updates accept the exact byte budget and retain the old snapshot on chunked overflow", async () => {
  const body = dropBody();
  const source = { ...drop, maxBodyBytes: Buffer.byteLength(body) };
  let extra = false;
  let cancelled = false;
  const { database, directory, advance } = await setup(async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from(body));
      if (extra) controller.enqueue(Buffer.from(" "));
      else controller.close();
    },
    cancel() { cancelled = true; },
  })), [source]);
  assert.equal((await database.update())[0].outcome, "updated");
  const before = await readFile(join(directory, "drop4.json"));
  extra = true;
  advance(12 * HOUR);
  assert.equal((await database.update())[0].outcome, "failed");
  assert.equal(cancelled, true);
  assert.deepEqual(await readFile(join(directory, "drop4.json")), before);
  assert.equal((await database.query("8.8.8.8")).signals.maliciousNetwork.state, "matched");
  await assert.rejects(readFile(join(directory, "drop4.json.partial")), { code: "ENOENT" });
});

test("restoring snapshots enforces both JSON and decoded-body limits, and repeated rows consume the row budget", async () => {
  const source = { ...RISK_SOURCES.find((entry) => entry.id === "vpn4")!, maxBodyBytes: 64, maxLines: 2 };
  const { database, directory } = await setup(async () => new Response("8.8.8.0/24\n".repeat(3)), [source]);
  assert.equal((await database.update())[0].outcome, "failed");
  assert.equal(database.getStatus()[0].available, false);
  const checkedAt = new Date(initialTime).toISOString();
  const persisted = (body: string, extra = "") => JSON.stringify({ checkedAt, body, extra });
  for (const contents of [persisted(" ".repeat(65)), persisted("8.8.8.0/24", " ".repeat(70_000))]) {
    await writeFile(join(directory, "vpn4.json"), contents);
    const restarted = new RiskDatabase({ directory, sources: [source] });
    await restarted.initialize();
    assert.equal(restarted.getStatus()[0].available, false);
    assert.ok(restarted.getStatus()[0].error);
  }
});

test("risk updates never process more than two sources at once", async () => {
  let active = 0;
  let peak = 0;
  const sources = RISK_SOURCES.filter((source) => source.kind === "vpn" || source.kind === "hostingOrVpn");
  const { database } = await setup(async (url) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return new Response(String(url).includes("ipv6") ? "2606:4700::/32" : "8.8.8.0/24");
  }, sources);
  assert.deepEqual((await database.update()).map((source) => source.outcome), Array(sources.length).fill("updated"));
  assert.equal(peak, 2);
});
