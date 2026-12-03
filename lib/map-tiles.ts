import { singleton } from "./singleton";
import { mkdir, opendir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const CACHE_DIRECTORY = join(process.cwd(), ".next", "cache", "map-tiles");
const WEEK = 7 * 24 * 60 * 60;
const TILE_HEADERS = ["content-type", "cache-control", "expires", "etag", "last-modified"];
const MIB = 1024 * 1024;
const MAX_RECORD_BYTES = 4 * Math.ceil(MIB / 3) + 64 * 1024;
const MAX_ACTIVE = 8;
const MAX_WAITING = 64;

function positiveLimit(value: string | undefined, fallback: number) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

class TileBusyError extends Error {
  readonly code = "MAP_BUSY";
  constructor(readonly retryAfter: number) { super("地图请求繁忙"); }
}

export function isTileBusy(error: unknown): error is TileBusyError {
  // The bootstrap hook and route can be separate Next.js bundles sharing one cache.
  return error instanceof Error && "code" in error && error.code === "MAP_BUSY" && "retryAfter" in error && typeof error.retryAfter === "number";
}

interface CachedTile {
  body: string;
  headers: Record<string, string>;
  cachedAt: number;
  expiresAt: number;
  age: number;
}

function expiresAt(headers: Headers, now: number, age: number): number {
  const control = headers.get("cache-control") ?? "";
  if (/\bno-cache\b/i.test(control)) return now;
  const maxAge = control.match(/(?:^|,)\s*s-maxage=(\d+)/i) ?? control.match(/(?:^|,)\s*max-age=(\d+)/i);
  if (maxAge) return now + Math.max(0, Number(maxAge[1]) - age) * 1000;
  const expires = Date.parse(headers.get("expires") ?? "");
  return Number.isFinite(expires) ? expires : now + WEEK * 1000;
}

async function refreshTile(tilePath: string, referer: string, cached?: CachedTile): Promise<CachedTile> {
  const headers = new Headers({
    "User-Agent": "IPInfo (+https://github.com/dnslin/ipinfo)",
    Referer: referer,
  });
  if (cached?.headers.etag) headers.set("If-None-Match", cached.headers.etag);
  if (cached?.headers["last-modified"]) headers.set("If-Modified-Since", cached.headers["last-modified"]);
  const response = await fetch(`https://tile.openstreetmap.org/${tilePath}`, {
    headers,
    // 不用原生 cache:no-store，避免 HTTP 客户端自动向 OSM 发送 no-cache。
    next: { revalidate: 0 },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200 && !(response.status === 304 && cached)) {
    await response.body?.cancel();
    throw new Error(`OpenStreetMap 瓦片请求失败（HTTP ${response.status}，${tilePath}）`);
  }

  const tileHeaders = new Headers(response.status === 304 ? cached!.headers : undefined);
  for (const header of TILE_HEADERS) {
    const value = response.headers.get(header);
    if (value !== null) tileHeaders.set(header, value);
  }
  if (!tileHeaders.get("content-type")?.startsWith("image/png")) {
    await response.body?.cancel();
    throw new Error(`OpenStreetMap 未返回 PNG 瓦片（${tilePath}）`);
  }
  if (!tileHeaders.has("cache-control") && !tileHeaders.has("expires")) {
    tileHeaders.set("cache-control", `public, max-age=${WEEK}`);
  }
  const now = Date.now();
  const age = Math.max(0, Number(response.headers.get("age")) || 0);
  cached = {
    body: response.status === 304 ? cached!.body : await readTileBody(response),
    headers: Object.fromEntries(tileHeaders),
    cachedAt: now,
    expiresAt: expiresAt(tileHeaders, now, age),
    age,
  };
  return cached;
}

async function readTileBody(response: Response): Promise<string> {
  if (!response.body) throw new Error("地图瓦片缺少响应体");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MIB) {
        await reader.cancel();
        throw new Error("地图瓦片超出大小上限");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size).toString("base64");
}

type Entry = { size: number; expires?: number };

class TileCache {
  private entries = new Map<string, Entry>();
  private bytes = 0;
  private ready?: Promise<void>;
  private writes = Promise.resolve();
  private readonly budget = positiveLimit(process.env.MAP_TILE_CACHE_BYTES, 256 * MIB);
  private readonly rate = positiveLimit(process.env.MAP_TILE_UPSTREAM_PER_MINUTE, 240);
  private starts: number[] = [];
  private waiting = new Set<() => void>();
  private active = 0;
  private inFlight = new Map<string, Promise<CachedTile>>();

  constructor(private readonly directory: string) {}

  initialize() {
    this.ready ??= this.scan().catch(error => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  private async scan() {
    await mkdir(this.directory, { recursive: true });
    const files = [];
    for await (const file of await opendir(this.directory)) {
      if (!file.isFile() || !/^\d+-\d+-\d+\.png\.json(?:\.tmp)?$/.test(file.name)) continue;
      const path = join(this.directory, file.name);
      const { size, mtimeMs } = await stat(path);
      if (file.name.endsWith(".tmp") || !size || size > MAX_RECORD_BYTES || size > this.budget) {
        await rm(path, { force: true });
      } else {
        files.push({ path, size, mtimeMs });
      }
    }
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    this.entries.clear();
    this.bytes = 0;
    for (const { path, size } of files) {
      this.entries.set(path, { size });
      this.bytes += size;
    }
    await this.makeRoom(0);
  }

  private async remove(path: string) {
    await rm(path, { force: true });
    this.bytes -= this.entries.get(path)?.size ?? 0;
    this.entries.delete(path);
  }

  private async makeRoom(required: number) {
    if (this.bytes + required <= this.budget) return;
    // Evict a batch so a full cache does not rescan every entry for each new tile.
    const target = Math.min(this.budget - required, Math.floor(this.budget * 0.9));
    const now = Date.now();
    for (const [path, entry] of this.entries) {
      if (entry.expires !== undefined && entry.expires <= now) await this.remove(path);
      if (this.bytes <= target) return;
    }
    for (const path of this.entries.keys()) {
      await this.remove(path);
      if (this.bytes <= target) return;
    }
  }

  private async save(path: string, tile: CachedTile) {
    await this.initialize();
    if (/\b(?:no-store|private)\b/i.test(tile.headers["cache-control"] ?? "")) {
      await this.remove(path);
      return;
    }
    const json = JSON.stringify(tile);
    const size = Buffer.byteLength(json);
    if (size > this.budget || size > MAX_RECORD_BYTES) {
      await this.remove(path);
      return;
    }
    // Writes are serialized: the budget includes the old file and its pending replacement.
    await this.makeRoom(size);
    const tmp = path + ".tmp";
    try {
      await writeFile(tmp, json);
      await rename(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
    this.bytes += size - (this.entries.get(path)?.size ?? 0);
    this.entries.delete(path);
    this.entries.set(path, { size, expires: tile.expiresAt });
  }

  private async acquire() {
    if (this.active < MAX_ACTIVE) {
      this.active++;
      return;
    }
    if (this.waiting.size >= MAX_WAITING) throw new TileBusyError(1);
    await new Promise<void>((resolve, reject) => {
      const resume = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        this.waiting.delete(resume);
        reject(new TileBusyError(1));
      }, 4000);
      this.waiting.add(resume);
    });
  }

  private async refresh(tilePath: string, referer: string, path: string, cached?: CachedTile) {
    await this.acquire();
    try {
      const now = Date.now();
      while (this.starts.length && this.starts[0] <= now - 60_000) this.starts.shift();
      if (this.starts.length >= this.rate) {
        throw new TileBusyError(Math.ceil((this.starts[0] + 60_000 - now) / 1000));
      }
      this.starts.push(now);
      const tile = await refreshTile(tilePath, referer, cached);
      this.writes = this.writes.then(() => this.save(path, tile)).catch(error => {
        this.ready = undefined; // Reconcile the directory before the next write after a filesystem error.
        console.error("地图瓦片缓存写入失败", error instanceof Error ? error.name : "Error");
      });
      await this.writes;
      return tile;
    } finally {
      const next = this.waiting.values().next().value;
      if (next) {
        this.waiting.delete(next);
        next();
      } else {
        this.active--;
      }
    }
  }

  async get(tilePath: string, referer: string): Promise<CachedTile> {
    await this.initialize();
    const path = join(this.directory, tilePath.replaceAll("/", "-") + ".json");
    let cached: CachedTile | undefined;
    const entry = this.entries.get(path);
    if (entry) {
      try {
        cached = JSON.parse(await readFile(path, "utf8")) as CachedTile;
        entry.expires = cached.expiresAt;
        if (cached.expiresAt > Date.now()) return cached;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("地图缓存记录无效");
        cached = undefined;
      }
    }
    let pending = this.inFlight.get(path);
    if (!pending) {
      pending = this.refresh(tilePath, referer, path, cached).finally(() => this.inFlight.delete(path));
      this.inFlight.set(path, pending);
    }
    return pending;
  }
}

const caches = singleton("map-tile-caches", () => new Map<string, TileCache>());
function cacheFor(directory: string) {
  let cache = caches.get(directory);
  if (!cache) {
    cache = new TileCache(directory);
    caches.set(directory, cache);
  }
  return cache;
}

export const initializeMapCache = () => cacheFor(CACHE_DIRECTORY).initialize();

/** 只缓存当前视口请求的 OSM 瓦片；过期使用上游校验标识重验。 */
export async function fetchMapTile(tilePath: string, referer: string, cacheDirectory = CACHE_DIRECTORY): Promise<{ body: Buffer; headers: Headers }> {
  const cached = await cacheFor(cacheDirectory).get(tilePath, referer);
  const headers = new Headers(cached.headers);
  headers.set("age", String(cached.age + Math.floor((Date.now() - cached.cachedAt) / 1000)));
  return { body: Buffer.from(cached.body, "base64"), headers };
}
