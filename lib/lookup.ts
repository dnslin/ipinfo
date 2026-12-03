import { geoIPService } from "./geoip";
import { describeFetchError } from "./network";
import { GeoIPError } from "./geoip/types";
import { isValidIP } from "./ip-detection";
import { normalizeQueryTarget } from "./domain";
import { DomainResolveError, resolveDomain } from "./dns";
import type { IPInfo } from "./store";

export class LookupError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = "LookupError";
  }
}

export function publicLookupError(error: unknown): LookupError {
  if (error instanceof LookupError) return error;
  console.error("查询失败:", describeFetchError(error));
  return new LookupError("查询失败，请稍后重试", 500, "QUERY_FAILED");
}

export const MAX_BATCH = 100;

export function isLookupTarget(target: string): boolean {
  return normalizeQueryTarget(target) !== null;
}

/**
 * 查询一个 IP 或域名。域名先解析，查询第一个公网地址，并在结果里附上全部解析地址，
 * 界面可以据此切换到其他地址。
 */
export async function lookupTarget(input: string): Promise<IPInfo> {
  const target = normalizeQueryTarget(input);
  if (!target) throw new LookupError("无效的 IP 地址或域名", 400, "INVALID_TARGET");
  let ip = target;
  let resolvedFrom: IPInfo["resolvedFrom"];
  if (!isValidIP(target)) {
    try {
      resolvedFrom = await resolveDomain(target);
    } catch (error) {
      if (error instanceof DomainResolveError) {
        throw new LookupError(error.message, error.code === "DNS_FAILED" ? 502 : error.code === "INVALID_DOMAIN" ? 400 : 404, error.code);
      }
      throw error;
    }
    ip = resolvedFrom.addresses[0];
  }

  try {
    const result = await geoIPService.queryIPInfo(ip);
    return resolvedFrom ? { ...result, resolvedFrom } : result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "未知错误";
    if (error instanceof GeoIPError && error.code === "QUERY_FAILED" && /未找到/.test(message)) throw new LookupError("未找到该 IP 的数据", 404, "NOT_FOUND");
    console.error("GeoIP 查询失败:", describeFetchError(error));
    throw new LookupError("IP 查询暂时不可用", 500, error instanceof GeoIPError ? error.code : "QUERY_FAILED");
  }
}

export type BatchItem = { query: string; ok: true; data: IPInfo } | { query: string; ok: false; error: string };

// 批量查询：去重后限制并发，单条失败不影响其他条目。
export async function lookupBatch(queries: string[], concurrency = 8): Promise<BatchItem[]> {
  const unique = new Map<string, string | null>();
  for (const input of queries) {
    const raw = input.trim();
    if (!raw) continue;
    const target = normalizeQueryTarget(raw);
    unique.set(target ?? raw, target);
  }
  const targets = [...unique.values()];
  const results: BatchItem[] = new Array(targets.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
    while (next < targets.length) {
      const index = next++;
      const query = targets[index];
      if (!query) {
        results[index] = { query: "", ok: false, error: "无效的 IP 地址或域名" };
        continue;
      }
      try {
        results[index] = { query, ok: true, data: await lookupTarget(query) };
      } catch (error) {
        results[index] = { query, ok: false, error: publicLookupError(error).message };
      }
    }
  }));
  return results;
}
