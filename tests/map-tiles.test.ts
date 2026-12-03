import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { fetchMapTile, isTileBusy } from "../lib/map-tiles";
import { GET } from "../app/api/map/[z]/[x]/[y]/route";
import { MAP_TILE_PROVIDERS } from "../lib/geoip/map-types";

afterEach(() => mock.restoreAll());

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

async function directory(t: { after: (fn: () => Promise<void>) => void }) {
  const path = await mkdtemp(join(tmpdir(), "ipinfo-map-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("browser maps request a same-origin tile and retain OpenStreetMap attribution", () => {
  assert.equal(MAP_TILE_PROVIDERS.auto.url, "/api/map/{z}/{x}/{y}.png");
  assert.match(MAP_TILE_PROVIDERS.auto.attribution, /openstreetmap.org\/copyright/);
});

test("a fresh tile is reused from disk without another upstream request", async (t) => {
  const cacheDir = await directory(t);
  const fetchMock = mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    assert.match(headers.get("user-agent")!, /IPInfo.*github.com\/dnslin\/ipinfo/);
    assert.equal(headers.get("referer"), "https://ip.example/");
    assert.equal(headers.get("cache-control"), null);
    assert.equal(options.cache, undefined);
    return new Response(png, { headers: { "content-type": "image/png", "cache-control": "public, max-age=3600", etag: '"tile-1"' } });
  });
  const first = await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir);
  const second = await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir);
  assert.deepEqual(first.body, Buffer.from(png));
  assert.deepEqual(second.body, first.body);
  assert.equal(second.headers.get("etag"), '"tile-1"');
  assert.equal(second.headers.get("cache-control"), "public, max-age=3600");
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("concurrent cold requests share one tile fetch and leave a complete reusable cache record", async (t) => {
  const cacheDir = await directory(t);
  let calls = 0;
  mock.method(globalThis, "fetch", async () => {
    const version = ++calls;
    const body = Buffer.alloc(version === 1 ? 50_000 : 12_000, version);
    await setTimeout(15);
    return new Response(body, { headers: { "content-type": "image/png", "cache-control": "public, max-age=3600" } });
  });
  const tiles = await Promise.all(Array.from({ length: 8 }, () => fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir)));
  assert.equal(calls, 1);
  assert.ok(tiles.every((tile) => tile.body.equals(tiles[0].body)));
  const record = JSON.parse(await readFile(join(cacheDir, "9-425-208.png.json"), "utf8"));
  assert.deepEqual(Buffer.from(record.body, "base64"), tiles[0].body);
  assert.deepEqual((await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir)).body, tiles[0].body);
  assert.equal(calls, 1);
});

test("concurrent upstream failure is shared and a later request can retry", async (t) => {
  const cacheDir = await directory(t);
  let calls = 0;
  mock.method(globalThis, "fetch", async () => {
    const version = ++calls;
    await setTimeout(15);
    return version === 1 ? new Response(null, { status: 503 }) : new Response(png, { headers: { "content-type": "image/png" } });
  });
  const failed = await Promise.allSettled(Array.from({ length: 4 }, () => fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir)));
  assert.ok(failed.every((result) => result.status === "rejected" && /503/.test(String(result.reason))));
  assert.equal(calls, 1);
  assert.deepEqual((await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir)).body, Buffer.from(png));
  assert.equal(calls, 2);
});

test("in-flight requests for the same tile in different cache directories stay independent", async (t) => {
  const first = await directory(t);
  const second = await directory(t);
  const fetchMock = mock.method(globalThis, "fetch", async () => {
    await setTimeout(15);
    return new Response(png, { headers: { "content-type": "image/png" } });
  });
  await Promise.all([fetchMapTile("9/425/208.png", "https://ip.example/", first), fetchMapTile("9/425/208.png", "https://ip.example/", second)]);
  assert.equal(fetchMock.mock.callCount(), 2);
});

test("expired tiles revalidate with both validators and keep their body after HTTP 304", async (t) => {
  const cacheDir = await directory(t);
  let calls = 0;
  mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    calls += 1;
    if (calls === 1) return new Response(png, { headers: {
      "content-type": "image/png", "cache-control": "public, max-age=0",
      etag: '"tile-1"', "last-modified": "Mon, 26 Oct 2026 00:00:00 GMT",
    } });
    const headers = new Headers(options.headers);
    assert.equal(headers.get("if-none-match"), '"tile-1"');
    assert.equal(headers.get("if-modified-since"), "Mon, 26 Oct 2026 00:00:00 GMT");
    return new Response(null, { status: 304, headers: { "cache-control": "public, max-age=7200" } });
  });
  await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir);
  const result = await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir);
  assert.deepEqual(result.body, Buffer.from(png));
  assert.equal(result.headers.get("cache-control"), "public, max-age=7200");
  await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir);
  assert.equal(calls, 2);
});

test("upstream errors and no-store responses are not cached", async (t) => {
  const cacheDir = await directory(t);
  let calls = 0;
  mock.method(globalThis, "fetch", async () => {
    calls += 1;
    if (calls === 1) return new Response("Unavailable", { status: 503 });
    return new Response(png, { headers: { "content-type": "image/png", "cache-control": "no-store" } });
  });
  await assert.rejects(fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir), /503/);
  await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir);
  await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir);
  assert.equal(calls, 3);
});

test("tiles without upstream freshness information use the required seven-day cache", async (t) => {
  const cacheDir = await directory(t);
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response(png, { headers: { "content-type": "image/png" } }));
  const first = await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir);
  const second = await fetchMapTile("9/425/208.png", "https://ip.example/", cacheDir);
  assert.equal(first.headers.get("cache-control"), "public, max-age=604800");
  assert.deepEqual(second.body, first.body);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("the map endpoint returns PNG, supports HTTP 304, and reports upstream budget exhaustion", async (t) => {
  const old = process.env.MAP_TILE_UPSTREAM_PER_MINUTE;
  process.env.MAP_TILE_UPSTREAM_PER_MINUTE = "2";
  t.after(() => {
    if (old === undefined) delete process.env.MAP_TILE_UPSTREAM_PER_MINUTE;
    else process.env.MAP_TILE_UPSTREAM_PER_MINUTE = old;
  });
  mock.method(globalThis, "fetch", async () => new Response(png, { headers: {
    "content-type": "image/png", "cache-control": "no-store", etag: '"map-route-fixture"',
  } }));
  const context = { params: Promise.resolve({ z: "19", x: "524287", y: "524287.png" }) };
  const response = await GET(new NextRequest("https://ip.example/api/map/19/524287/524287.png"), context);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(png));
  const unchanged = await GET(new NextRequest("https://ip.example/api/map/19/524287/524287.png", {
    headers: { "If-None-Match": 'W/"map-route-fixture"' },
  }), context);
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), "");
  const busy = await GET(new NextRequest("https://ip.example/api/map/19/524287/524287.png"), context);
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("cache-control"), "no-store");
  assert.ok(Number(busy.headers.get("retry-after")) >= 1);
  assert.equal((await busy.json()).code, "MAP_BUSY");
});

test("invalid tile coordinates are rejected without an upstream request", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  for (const [z, x, y] of [["20", "0", "0.png"], ["1", "2", "0.png"], ["1", "0", "2.png"], ["1", "0", "0.jpg"], ["-1", "0", "0.png"]]) {
    const response = await GET(new NextRequest(`https://ip.example/api/map/${z}/${x}/${y}`), { params: Promise.resolve({ z, x, y }) });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("startup reconciles legacy cache size and concurrent writes fit the on-disk budget", async (t) => {
  const cacheDir = await directory(t);
  const old = process.env.MAP_TILE_CACHE_BYTES;
  process.env.MAP_TILE_CACHE_BYTES = "550";
  t.after(() => {
    if (old === undefined) delete process.env.MAP_TILE_CACHE_BYTES;
    else process.env.MAP_TILE_CACHE_BYTES = old;
  });
  for (let i = 0; i < 6; i++) {
    await writeFile(join(cacheDir, `2-${i}-0.png.json`), "x".repeat(250));
  }
  await writeFile(join(cacheDir, "2-0-0.png.json.tmp"), "abandoned");
  const diskBytes = async () => {
    const files = await readdir(cacheDir);
    const sizes = await Promise.all(files.map(file => stat(join(cacheDir, file))));
    return sizes.reduce((total, file) => total + file.size, 0);
  };
  let initialSize = 0;
  let first = true;
  mock.method(globalThis, "fetch", async () => {
    if (first) {
      first = false;
      initialSize = await diskBytes();
    }
    return new Response(png, { headers: { "content-type": "image/png" } });
  });
  await fetchMapTile("4/7/0.png", "https://ip.example/", cacheDir);
  assert.ok(initialSize <= 550);
  const tiles = await Promise.all(Array.from({ length: 16 }, (_, i) => fetchMapTile(`6/13/${i}.png`, "https://ip.example/", cacheDir)));
  assert.ok(tiles.every(tile => tile.body.equals(Buffer.from(png))));
  assert.ok(await diskBytes() <= 550);
  assert.ok((await readdir(cacheDir)).every(path => !path.endsWith(".tmp")));
});

test("a desktop viewport queues distinct misses while hot tiles bypass exhausted upstream slots", async (t) => {
  const cacheDir = await directory(t);
  let calls = 0;
  let active = 0;
  let peak = 0;
  let resume!: () => void;
  let signalFull!: () => void;
  const full = new Promise<void>(resolve => { signalFull = resolve; });
  const wait = new Promise<void>(resolve => { resume = resolve; });
  mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls > 1) {
      peak = Math.max(peak, ++active);
      if (active === 8) signalFull();
      await wait;
      active--;
    }
    return new Response(png, { headers: { "content-type": "image/png" } });
  });
  const tile = (i: number) => fetchMapTile(`8/10/${i}.png`, "https://ip.example/", cacheDir);
  await tile(0);
  const viewport = Promise.all(Array.from({ length: 32 }, (_, i) => tile(i + 1)));
  try {
    await full;
    assert.deepEqual((await tile(0)).body, Buffer.from(png));
    assert.equal(calls, 9);
  } finally {
    resume();
  }
  assert.equal((await viewport).length, 32);
  assert.equal(peak, 8);
});

test("tile starts use a finite global minute budget and fresh hits remain available", async (t) => {
  const cacheDir = await directory(t);
  const old = process.env.MAP_TILE_UPSTREAM_PER_MINUTE;
  process.env.MAP_TILE_UPSTREAM_PER_MINUTE = "1";
  t.after(() => {
    if (old === undefined) delete process.env.MAP_TILE_UPSTREAM_PER_MINUTE;
    else process.env.MAP_TILE_UPSTREAM_PER_MINUTE = old;
  });
  const request = mock.method(globalThis, "fetch", async () => new Response(png, { headers: { "content-type": "image/png" } }));
  await fetchMapTile("1/0/0.png", "https://ip.example/", cacheDir);
  await assert.rejects(fetchMapTile("1/0/1.png", "https://ip.example/", cacheDir), error => isTileBusy(error) && error.retryAfter > 0);
  await fetchMapTile("1/0/0.png", "https://ip.example/", cacheDir);
  assert.equal(request.mock.callCount(), 1);
});

test("a decoded body exactly at the limit is accepted and an oversized stream is cancelled", async (t) => {
  const cacheDir = await directory(t);
  let cancelled = false;
  let exact = true;
  mock.method(globalThis, "fetch", async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
        if (exact) controller.close();
        else controller.enqueue(new Uint8Array(1));
      },
      cancel() { cancelled = true; },
    });
    return new Response(body, { headers: { "content-type": "image/png" } });
  });
  const accepted = await fetchMapTile("1/0/0.png", "https://ip.example/", cacheDir);
  assert.equal(accepted.body.length, 1024 * 1024);
  exact = false;
  await assert.rejects(fetchMapTile("1/0/1.png", "https://ip.example/", cacheDir), /大小上限/);
  assert.equal(cancelled, true);
  assert.deepEqual(await readdir(cacheDir), ["1-0-0.png.json"]);
});
