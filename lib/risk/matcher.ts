import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import type { RiskRecord } from "./types";

export function normalizeRiskIP(ip: string): string {
  const value = ip.trim();
  if (!isIP(value) || value.includes("%")) throw new Error(`无效的 IP 地址：${ip}`);
  return ipaddr.process(value).toString();
}

function parseNetwork(cidr: string, family?: 4 | 6) {
  const slash = cidr.indexOf("/");
  const original = cidr.slice(0, slash);
  const version = isIP(original);
  if (slash < 0 || !version || original.includes("%")) throw new Error(`无效的 CIDR：${cidr}`);
  if (family && version !== family) throw new Error(`CIDR 地址族不匹配：${cidr}`);
  // 通用 parseCIDR 会先尝试 IPv6，并为每条 IPv4 抛出异常；已知地址族时调用对应公开 API。
  const [address, prefix] = version === 4 ? ipaddr.IPv4.parseCIDR(cidr) : ipaddr.IPv6.parseCIDR(cidr);
  return { bytes: address instanceof ipaddr.IPv4 ? address.octets : address.toByteArray(), prefix };
}

function networkCIDR(bytes: number[], prefix: number, original: string): string {
  const whole = Math.floor(prefix / 8);
  const remainder = prefix % 8;
  let changed = false;
  for (let index = whole; index < bytes.length; index++) {
    const masked = index === whole && remainder ? bytes[index] & (255 << (8 - remainder)) : 0;
    changed ||= masked !== bytes[index];
    bytes[index] = masked;
  }
  if (bytes.length === 4 && !changed && original.endsWith(`/${prefix}`)) return original;
  const address = bytes.length === 4 ? bytes.join(".") : ipaddr.fromByteArray(bytes).toString();
  return `${address}/${prefix}`;
}

export function normalizeRiskCIDR(cidr: string, family?: 4 | 6): string {
  const { bytes, prefix } = parseNetwork(cidr, family);
  return networkCIDR(bytes, prefix, cidr);
}

function numericAddress(bytes: number[]): number | bigint {
  if (bytes.length === 4) return bytes[0] * 16777216 + bytes[1] * 65536 + bytes[2] * 256 + bytes[3];
  let value = BigInt(0);
  for (let index = 0; index < bytes.length; index += 4) {
    const word = bytes[index] * 16777216 + bytes[index + 1] * 65536 + bytes[index + 2] * 256 + bytes[index + 3];
    value = (value << BigInt(32)) | BigInt(word);
  }
  return value;
}

function prefixKey(value: number | bigint, hostBits: number): number | bigint {
  return typeof value === "number" ? Math.floor(value / 2 ** hostBits) : value >> BigInt(hostBits);
}

// 每个地址族只查询实际存在的前缀长度，不展开网段或逐项扫描整个名单。
export class RiskMatcher {
  private readonly families = new Map<number, Map<number, Map<number | bigint, RiskRecord | RiskRecord[]>>>();

  constructor(records: RiskRecord[]) {
    for (const record of records) {
      const { bytes, prefix } = parseNetwork(record.cidr);
      const cidr = networkCIDR(bytes, prefix, record.cidr);
      const bits = bytes.length * 8;
      const prefixes = this.families.get(bits) ?? new Map<number, Map<number | bigint, RiskRecord | RiskRecord[]>>();
      this.families.set(bits, prefixes);
      const networks = prefixes.get(prefix) ?? new Map<number | bigint, RiskRecord | RiskRecord[]>();
      prefixes.set(prefix, networks);
      const key = prefixKey(numericAddress(bytes), bits - prefix);
      const stored = networks.get(key);
      const normalized = cidr === record.cidr ? record : { ...record, cidr };
      if (!stored) networks.set(key, normalized);
      else {
        const matches = Array.isArray(stored) ? stored : [stored];
        if (!matches.some((item) => item.sblId === record.sblId && item.observedAt === record.observedAt)) {
          matches.push(normalized);
          networks.set(key, matches);
        }
      }
    }
    for (const [bits, prefixes] of this.families) this.families.set(bits, new Map([...prefixes].sort(([a], [b]) => b - a)));
  }

  match(ip: string): RiskRecord[] {
    const bytes = ipaddr.process(normalizeRiskIP(ip)).toByteArray();
    const bits = bytes.length * 8;
    const value = numericAddress(bytes);
    const results: RiskRecord[] = [];
    for (const [prefix, networks] of this.families.get(bits) ?? []) {
      const records = networks.get(prefixKey(value, bits - prefix));
      if (Array.isArray(records)) results.push(...records);
      else if (records) results.push(records);
    }
    return results;
  }
}
