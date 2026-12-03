import { Resolver } from "node:dns/promises";
import { describeFetchError } from "./network";
import { canonicalPublicAddress } from "./public-address";
import { normalizeDomain } from "./domain";

export interface DomainResolution {
  domain: string;
  addresses: string[];
}

export class DomainResolveError extends Error {
  constructor(message: string, readonly code: "INVALID_DOMAIN" | "NOT_FOUND" | "DNS_FAILED") {
    super(message);
    this.name = "DomainResolveError";
  }
}

const TTL = 5 * 60 * 1000;
const cache = new Map<string, { value: DomainResolution; expires: number }>();
const ptrCache = new Map<string, { value: string[]; expires: number }>();

function createResolver() {
  const resolver = new Resolver({ timeout: 2500, tries: 2 });
  const servers = process.env.DNS_SERVERS?.split(",").map((server) => server.trim()).filter(Boolean);
  if (servers?.length) {
    try { resolver.setServers(servers); }
    catch { throw new DomainResolveError("公共 DNS 解析器配置无效", "DNS_FAILED"); }
  } else if (process.env.NODE_ENV === "production") {
    throw new DomainResolveError("公共 DNS 解析器尚未配置", "DNS_FAILED");
  }
  return resolver;
}

export const isGlobalAddress = (address: string) => canonicalPublicAddress(address) !== null;

const missing = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENODATA" || code === "ENOTFOUND" || code === "ENONAME";
};

/**
 * 解析域名的 A 与 AAAA 记录。只返回公网地址：内网地址会暴露服务器所在网络的 DNS，不对外展示。
 */
export async function resolveDomain(input: string): Promise<DomainResolution> {
  const domain = normalizeDomain(input);
  if (!domain) throw new DomainResolveError("无效的域名", "INVALID_DOMAIN");
  const cached = cache.get(domain);
  if (cached && cached.expires > Date.now()) return cached.value;

  const resolver = createResolver();
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(domain), resolver.resolve6(domain)]);
  const failures = [v4, v6].filter((result): result is PromiseRejectedResult => result.status === "rejected");
  const all = [v4, v6].flatMap((result) => result.status === "fulfilled" ? result.value : []);
  const addresses = [...new Set(all)].filter(isGlobalAddress);
  if (!addresses.length) {
    const failed = failures.find((failure) => !missing(failure.reason));
    if (failed) {
      console.warn("公共 DNS 解析失败:", describeFetchError(failed.reason));
      throw new DomainResolveError("公共 DNS 解析失败，请稍后重试", "DNS_FAILED");
    }
    throw new DomainResolveError("没有可用的公网 DNS 记录", "NOT_FOUND");
  }

  const value = { domain, addresses };
  cache.set(domain, { value, expires: Date.now() + TTL });
  if (cache.size > 1000) cache.delete(cache.keys().next().value!);
  return value;
}

// 反向解析（PTR）。没有记录时返回空数组，超时等错误向上抛出。
export async function reverseLookup(ip: string): Promise<string[]> {
  const cached = ptrCache.get(ip);
  if (cached && cached.expires > Date.now()) return cached.value;
  let value: string[];
  try {
    value = [...new Set(await createResolver().reverse(ip))];
  } catch (error) {
    if (!missing(error)) throw error;
    value = [];
  }
  ptrCache.set(ip, { value, expires: Date.now() + TTL });
  if (ptrCache.size > 1000) ptrCache.delete(ptrCache.keys().next().value!);
  return value;
}
