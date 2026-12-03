import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { singleton } from "../singleton";
import { describeFetchError } from "../network";
import { assessRisk, riskCoverage } from "./assessment";
import { normalizeRiskIP, RiskMatcher } from "./matcher";
import { parseRiskSource, RISK_SOURCES } from "./sources";
import type { ParsedRiskSource, RiskKind, RiskResult, RiskSignals, RiskSource, RiskSourceId, RiskSourceStatus, RiskUpdateResult } from "./types";

interface Snapshot {
  url: string;
  body: string;
  checkedAt: string;
  etag?: string;
  lastModified?: string;
}
interface LoadedSource {
  snapshot: Snapshot;
  matcher: RiskMatcher;
  recordCount: number;
  publishedAt: string | null;
  attribution: string[];
}
interface SourceState {
  loaded?: LoadedSource;
  lastAttemptAt: number | null;
  error: string | null;
}
interface Options {
  directory?: string;
  sources?: readonly RiskSource[];
  fetcher?: typeof fetch;
  now?: () => number;
}
type UpdateMode = "due" | "force" | "missing";
const DAY = 86_400_000;
const KINDS: RiskKind[] = ["maliciousNetwork", "vpn", "hostingOrVpn", "tor"];

function bodyLimit(source: RiskSource): number {
  return source.maxBodyBytes ?? 16 * 1024 * 1024;
}

// Includes JSON escaping and response metadata. Apply the same limit on write and restore.
function snapshotLimit(source: RiskSource): number {
  return 2 * bodyLimit(source) + 64 * 1024;
}

async function readBoundedText(stream: Readable, maxBytes: number): Promise<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("风险来源超过大小限制");
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

function loadedSource(snapshot: Snapshot, parsed: ParsedRiskSource): LoadedSource {
  return { snapshot, matcher: new RiskMatcher(parsed.records), recordCount: parsed.records.length, publishedAt: parsed.publishedAt, attribution: parsed.attribution };
}

export class RiskDatabase {
  private readonly directory: string;
  private readonly sources: readonly RiskSource[];
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly states = new Map<RiskSourceId, SourceState>();
  private initialization: Promise<void> | null = null;
  private running: Promise<RiskUpdateResult[]> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;

  constructor(options: Options = {}) {
    this.directory = options.directory ?? join(process.cwd(), "lib", "data", "risk");
    this.sources = options.sources ?? RISK_SOURCES;
    this.fetcher = options.fetcher ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    for (const source of this.sources) this.states.set(source.id, { lastAttemptAt: null, error: null });
  }

  // 初始化只读本地文件；查询、健康检查都不负责从上游下载。
  initialize(): Promise<void> {
    this.initialization ??= this.restore();
    return this.initialization;
  }

  private async restore(): Promise<void> {
    for (const source of this.sources) {
      const state = this.states.get(source.id)!;
      const path = this.path(source);
      try {
        const limit = snapshotLimit(source);
        const info = await stat(path);
        if (!info.isFile() || info.size > limit) throw new Error("本地快照文件类型或大小超出限制");
        const snapshot: Snapshot = JSON.parse(await readBoundedText(createReadStream(path), limit));
        if (typeof snapshot.body !== "string" || !Number.isFinite(Date.parse(snapshot.checkedAt))) throw new Error("快照缺少正文或有效检查时间");
        if (Buffer.byteLength(snapshot.body) > bodyLimit(source)) throw new Error("快照正文超过大小限制");
        state.loaded = loadedSource(snapshot, parseRiskSource(source, snapshot.body));
        state.lastAttemptAt = Date.parse(snapshot.checkedAt);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        state.error = `读取本地风险数据失败 (${path}): ${describeFetchError(error)}`;
        console.warn(state.error);
      }
    }
  }

  private path(source: RiskSource) { return join(this.directory, `${source.id}.json`); }

  getStatus(): RiskSourceStatus[] {
    const now = this.now();
    return this.sources.map((source) => {
      const state = this.states.get(source.id)!;
      const loaded = state.loaded;
      return {
        id: source.id, kind: source.kind, family: source.family, name: source.name, url: source.url, infoUrl: source.infoUrl,
        available: Boolean(loaded),
        freshness: loaded ? now - Date.parse(loaded.snapshot.checkedAt) > source.maxAgeMs ? "stale" : "fresh" : null,
        recordCount: loaded?.recordCount ?? 0,
        checkedAt: loaded?.snapshot.checkedAt ?? null,
        lastAttemptAt: state.lastAttemptAt === null ? null : new Date(state.lastAttemptAt).toISOString(),
        publishedAt: loaded?.publishedAt ?? null,
        error: state.error,
        attribution: loaded?.attribution ?? [],
      };
    });
  }

  async query(input: string): Promise<RiskResult> {
    const ip = normalizeRiskIP(input);
    await this.initialize();
    const now = this.now();
    const sources = this.getStatus();
    const family = ip.includes(":") ? 6 : 4;
    const signals = Object.fromEntries(KINDS.map((kind) => {
      if (kind === "tor" && family === 6) return [kind, { state: "unsupported", sourceId: "tor", freshness: null, evidence: [] }];
      const source = sources.find((entry) => entry.kind === kind && entry.family === family);
      const loaded = source && this.states.get(source.id)?.loaded;
      if (!source || !loaded) return [kind, { state: "unavailable", sourceId: source?.id ?? null, freshness: null, evidence: [] }];
      const evidence = loaded.matcher.match(ip);
      const historicalTor = kind === "tor" && evidence.length > 0 && evidence.every((record) =>
        !record.observedAt || now - Date.parse(record.observedAt) > DAY);
      return [kind, { state: evidence.length ? "matched" : "not_listed", sourceId: source.id, freshness: historicalTor ? "stale" : source.freshness, evidence }];
    })) as RiskSignals;
    return { ip, queriedAt: new Date(now).toISOString(), assessment: assessRisk(signals), coverage: riskCoverage(signals), signals, sources };
  }

  update(mode: UpdateMode = "due"): Promise<RiskUpdateResult[]> {
    if (!this.running) {
      this.running = (async () => {
        await this.initialize();
        const results: RiskUpdateResult[] = new Array(this.sources.length);
        let next = 0;
        const worker = async () => {
          while (next < this.sources.length) {
            const index = next++;
            results[index] = await this.updateSource(this.sources[index], mode);
          }
        };
        await Promise.all([worker(), worker()]);
        return results;
      })().finally(() => { this.running = null; });
    }
    return this.running;
  }

  private async save(source: RiskSource, snapshot: Snapshot): Promise<void> {
    const partial = `${this.path(source)}.partial`;
    await mkdir(this.directory, { recursive: true });
    try {
      const contents = JSON.stringify(snapshot);
      if (Buffer.byteLength(contents) > snapshotLimit(source)) throw new Error("本地快照超过大小限制");
      await writeFile(partial, contents);
      await rename(partial, this.path(source));
    } catch (error) {
      await rm(partial, { force: true }).catch((cleanupError) => console.warn(`清理风险数据临时文件 ${partial} 失败:`, cleanupError));
      throw error;
    }
  }

  private async updateSource(source: RiskSource, mode: UpdateMode): Promise<RiskUpdateResult> {
    const state = this.states.get(source.id)!;
    const now = this.now();
    const sinceAttempt = state.lastAttemptAt === null ? Infinity : now - state.lastAttemptAt;
    if (sinceAttempt < source.minIntervalMs || (mode === "missing" && state.loaded) ||
      (mode === "due" && state.loaded && !state.error && now - Date.parse(state.loaded.snapshot.checkedAt) < source.intervalMs)) {
      return { id: source.id, outcome: "skipped", message: "未到更新间隔" };
    }
    state.lastAttemptAt = now;
    try {
      const headers = new Headers();
      const previous = state.loaded?.snapshot;
      if (previous?.etag) headers.set("If-None-Match", previous.etag);
      if (previous?.lastModified) headers.set("If-Modified-Since", previous.lastModified);
      const response = await this.fetcher(source.url, { headers, cache: "no-store", signal: AbortSignal.timeout(30_000) });
      const checkedAt = new Date(this.now()).toISOString();
      if (response.status === 304) {
        if (!state.loaded) throw new Error("收到 304，但没有可复用的本地数据");
        const snapshot = { ...state.loaded.snapshot, checkedAt };
        await this.save(source, snapshot);
        state.loaded = { ...state.loaded, snapshot };
        state.error = null;
        return { id: source.id, outcome: "current" };
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      if (!response.body) throw new Error("响应体为空");
      const stream = Readable.fromWeb(response.body as NodeReadableStream);
      const body = await readBoundedText(stream, bodyLimit(source));
      const parsed = parseRiskSource(source, body);
      const snapshot: Snapshot = {
        url: source.url, body, checkedAt: new Date(this.now()).toISOString(),
        etag: response.headers.get("etag") ?? undefined,
        lastModified: response.headers.get("last-modified") ?? undefined,
      };
      const loaded = loadedSource(snapshot, parsed);
      await this.save(source, snapshot);
      state.loaded = loaded;
      state.error = null;
      return { id: source.id, outcome: "updated" };
    } catch (error) {
      state.error = `更新 ${source.name} 失败 (${source.url}): ${describeFetchError(error)}`;
      console.warn(state.error);
      return { id: source.id, outcome: "failed", message: state.error };
    }
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.initialize();
    if (!this.started || process.env.RISK_AUTO_UPDATE === "0") return;
    this.schedule(0);
  }

  private schedule(delay: number) {
    this.timer = setTimeout(async () => {
      try { await this.update(); }
      catch (error) { console.warn("风险数据更新任务失败:", describeFetchError(error)); }
      if (!this.started) return;
      const now = this.now();
      const next = this.sources.map((source) => {
        const state = this.states.get(source.id)!;
        if (state.loaded && !state.error) return Date.parse(state.loaded.snapshot.checkedAt) + source.intervalMs;
        return state.lastAttemptAt === null ? now : state.lastAttemptAt + source.minIntervalMs;
      });
      this.schedule(Math.max(1_000, Math.min(...next) - now));
    }, delay);
    this.timer.unref?.();
  }

  stop() {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

export const riskDatabase = singleton("riskDatabase", () => new RiskDatabase());
