import { normalizeRiskCIDR, normalizeRiskIP } from "./matcher";
import type { ParsedRiskSource, RiskRecord, RiskSource } from "./types";

const HOUR = 60 * 60 * 1000;
const X4B = "https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output";
const DROP_INFO = "https://www.spamhaus.org/blocklists/do-not-route-or-peer/";
const X4B_INFO = "https://github.com/X4BNet/lists_vpn";

export const RISK_SOURCES: RiskSource[] = [
  { id: "drop4", kind: "maliciousNetwork", family: 4, name: "Spamhaus DROP IPv4", url: "https://www.spamhaus.org/drop/drop_v4.json", infoUrl: DROP_INFO, intervalMs: 12 * HOUR, maxAgeMs: 72 * HOUR, minIntervalMs: HOUR },
  { id: "drop6", kind: "maliciousNetwork", family: 6, name: "Spamhaus DROP IPv6", url: "https://www.spamhaus.org/drop/drop_v6.json", infoUrl: DROP_INFO, intervalMs: 12 * HOUR, maxAgeMs: 72 * HOUR, minIntervalMs: HOUR },
  { id: "vpn4", kind: "vpn", family: 4, name: "X4B VPN IPv4", url: `${X4B}/vpn/ipv4.txt`, infoUrl: X4B_INFO, intervalMs: 24 * HOUR, maxAgeMs: 7 * 24 * HOUR, minIntervalMs: HOUR },
  { id: "vpn6", kind: "vpn", family: 6, name: "X4B VPN IPv6", url: `${X4B}/vpn/ipv6.txt`, infoUrl: X4B_INFO, intervalMs: 24 * HOUR, maxAgeMs: 7 * 24 * HOUR, minIntervalMs: HOUR },
  { id: "hosting4", kind: "hostingOrVpn", family: 4, name: "X4B Datacenter IPv4", url: `${X4B}/datacenter/ipv4.txt`, infoUrl: X4B_INFO, intervalMs: 24 * HOUR, maxAgeMs: 7 * 24 * HOUR, minIntervalMs: HOUR },
  { id: "hosting6", kind: "hostingOrVpn", family: 6, name: "X4B Datacenter IPv6", url: `${X4B}/datacenter/ipv6.txt`, infoUrl: X4B_INFO, intervalMs: 24 * HOUR, maxAgeMs: 7 * 24 * HOUR, minIntervalMs: HOUR },
  { id: "tor", kind: "tor", family: 4, name: "Tor Project", url: "https://check.torproject.org/exit-addresses", infoUrl: "https://check.torproject.org/api/bulk", intervalMs: HOUR, maxAgeMs: 6 * HOUR, minIntervalMs: HOUR },
];

function parseDrop(source: RiskSource, lines: Iterable<string>): ParsedRiskSource {
  const records: RiskRecord[] = [];
  let metadata: { timestamp: number; records: number; copyright?: string } | null = null;
  for (const line of lines) {
    const row = JSON.parse(line);
    if (!row || typeof row !== "object") throw new Error("记录不是 JSON 对象");
    if (metadata) throw new Error("metadata 必须位于末尾");
    if (row.type === "metadata") {
      if (!Number.isInteger(row.records) || row.records < 0 || !Number.isFinite(row.timestamp)) throw new Error("metadata 缺少有效记录数或时间");
      metadata = row;
    } else {
      if (typeof row.cidr !== "string" || typeof row.sblid !== "string" || !row.sblid) throw new Error("缺少 CIDR 或 SBL 编号");
      records.push({ cidr: normalizeRiskCIDR(row.cidr, source.family), sblId: row.sblid });
    }
  }
  if (!metadata || metadata.records !== records.length) throw new Error("metadata 记录数与正文不一致或缺失");
  return {
    records,
    publishedAt: new Date(metadata.timestamp * 1000).toISOString(),
    attribution: [typeof metadata.copyright === "string" ? metadata.copyright : "The Spamhaus Project", "DROP terms: https://www.spamhaus.org/blocklists/drop-fair-use-policy/"],
  };
}

function parseNetworks(source: RiskSource, lines: Iterable<string>): ParsedRiskSource {
  const networks = new Set<string>();
  const records: RiskRecord[] = [];
  for (const line of lines) {
    if (line.startsWith("#")) continue;
    const cidr = normalizeRiskCIDR(line, source.family);
    if (!networks.has(cidr)) records.push({ cidr });
    networks.add(cidr);
  }
  if (!networks.size) throw new Error("未包含有效网段，不能用空白响应替换名单");
  return {
    records,
    publishedAt: null,
    attribution: ["Copyright (c) 2026 X4B (Mathew Heard)", "MIT License: https://github.com/X4BNet/lists_vpn#license", "IP address data powered by IPLocate.io — CC BY-SA 4.0: https://creativecommons.org/licenses/by-sa/4.0/"],
  };
}

function torDate(value: string): string {
  const iso = `${value.replace(" ", "T")}.000Z`;
  const time = new Date(iso);
  if (!Number.isFinite(time.getTime()) || time.toISOString() !== iso) throw new Error(`无效观测时间：${value}`);
  return iso;
}

function parseTor(lines: Iterable<string>): ParsedRiskSource {
  const exits = new Map<string, RiskRecord>();
  let publishedAt: string | null = null;
  for (const line of lines) {
    if (/^ExitNode\s+\S+$/.test(line)) continue;
    const time = line.match(/^(Published|LastStatus) (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})$/);
    if (time) {
      const date = torDate(time[2]);
      if (time[1] === "Published" && (!publishedAt || date > publishedAt)) publishedAt = date;
      continue;
    }
    const exit = line.match(/^ExitAddress (\S+) (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})$/);
    if (!exit) throw new Error(`无法识别出口记录：${line.slice(0, 120)}`);
    const ip = normalizeRiskIP(exit[1]);
    const observedAt = torDate(exit[2]);
    const cidr = normalizeRiskCIDR(`${ip}/32`, 4);
    const previous = exits.get(ip);
    if (!previous?.observedAt || observedAt > previous.observedAt) exits.set(ip, { cidr, observedAt });
  }
  if (!exits.size) throw new Error("没有出口记录，不能用空白响应替换名单");
  return { records: [...exits.values()], publishedAt, attribution: ["Tor Project / TorDNSEL: https://check.torproject.org/api/bulk"] };
}

function* sourceLines(body: string, maxLines: number): Generator<string> {
  let count = 0;
  let start = 0;
  while (start < body.length) {
    if (++count > maxLines) throw new Error("风险来源超过行数限制");
    const newline = body.indexOf("\n", start);
    const end = newline < 0 ? body.length : newline;
    const line = body.slice(start, end).trim();
    if (line) yield line;
    start = end + 1;
  }
}

export function parseRiskSource(source: RiskSource, body: string): ParsedRiskSource {
  try {
    const lines = sourceLines(body, source.maxLines ?? 250_000);
    if (source.kind === "maliciousNetwork") return parseDrop(source, lines);
    if (source.kind === "tor") return parseTor(lines);
    return parseNetworks(source, lines);
  } catch (error) {
    throw new Error(`${source.name} 数据解析失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
