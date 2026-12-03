import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RiskResultView } from "../components/ip-risk";
import IPInfoCard from "../components/ip-info-card";
import { NetworkDetails } from "../components/ip-info-details";
import type { IPInfo } from "../lib/store";
import type { RiskResult, RiskSignal, RiskSourceStatus } from "../lib/risk/types";

const missed = (sourceId: RiskSignal["sourceId"]): RiskSignal => ({ state: "not_listed", sourceId, freshness: "fresh", evidence: [] });
const source: RiskSourceStatus = {
  id: "drop4", kind: "maliciousNetwork", family: 4, name: "Spamhaus DROP IPv4",
  url: "https://www.spamhaus.org/drop/drop_v4.json", infoUrl: "https://www.spamhaus.org/blocklists/do-not-route-or-peer/",
  available: true, freshness: "fresh", recordCount: 1, checkedAt: "2026-10-29T01:00:00.000Z",
  lastAttemptAt: "2026-10-29T01:00:00.000Z", publishedAt: "2026-10-28T01:00:00.000Z", error: null,
  attribution: ["(c) The Spamhaus Project"],
};
const result: RiskResult = {
  ip: "1.1.1.1", queriedAt: "2026-10-29T01:01:00.000Z", coverage: "complete",
  assessment: { level: "no_known_evidence", reasons: ["未命中 DROP 恶意网段名单"] },
  signals: { maliciousNetwork: missed("drop4"), vpn: missed("vpn4"), hostingOrVpn: missed("hosting4"), tor: missed("tor") },
  sources: [source],
};
const htmlFor = (data: RiskResult | null, options = {}) => renderToStaticMarkup(createElement(RiskResultView, { result: data, ...options }));
const textOf = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const ipData: IPInfo = { ip: "1.1.1.1", country: "美国", countryCode: "US", registered_country: { code: "US", name: "美国" }, location: { latitude: null, longitude: null, source: null }, accuracy: "low", source: "MaxMind", ipVersion: "IPv4" };

test("risk result explains limited coverage instead of declaring an unlisted IP safe", () => {
  const html = htmlFor(result);
  assert.match(html, /未发现已收录的恶意记录/);
  assert.match(html, /未收录不代表没有风险/);
  assert.doesNotMatch(html, /安全|纯净|100%/);
  assert.match(html, /<details/);
  assert.match(html, /查看判断依据/);
});

test("VPN and hosting are neutral attributes even when both match", () => {
  const html = htmlFor({ ...result, signals: { ...result.signals,
    vpn: { ...missed("vpn4"), state: "matched", evidence: [{ cidr: "1.1.1.0/24" }] },
    hostingOrVpn: { ...missed("hosting4"), state: "matched", evidence: [{ cidr: "1.1.1.0/24" }] },
  } });
  assert.match(html, /已知 VPN 网段/);
  assert.match(html, /机房或 VPN 网段/);
  assert.match(html, /data-level="no_known_evidence"/);
  assert.doesNotMatch(html, /命中已知恶意网段/);
});

test("a high-risk result exposes the matched network and source reference", () => {
  const html = htmlFor({ ...result, assessment: { level: "high", reasons: ["命中 DROP 恶意网段"] }, signals: { ...result.signals,
    maliciousNetwork: { ...missed("drop4"), state: "matched", evidence: [{ cidr: "1.1.1.0/24", sblId: "SBL123" }] },
  } });
  assert.match(html, /命中已知恶意网段/);
  assert.match(html, /1\.1\.1\.0\/24/);
  assert.match(html, /SBL123/);
  assert.match(html, /最近成功检查/);
  assert.match(html, /上游发布/);
  assert.match(html, /The Spamhaus Project/);
});

test("stale evidence retains the update failure and is labeled historical", () => {
  const html = htmlFor({ ...result, coverage: "partial", assessment: { level: "review", reasons: ["数据已过期"] },
    signals: { ...result.signals, maliciousNetwork: { ...missed("drop4"), state: "matched", freshness: "stale", evidence: [{ cidr: "1.1.1.0/24" }] } },
    sources: [{ ...source, freshness: "stale", error: "更新失败：HTTP 503" }],
  });
  assert.match(html, /历史风险记录/);
  assert.match(html, /数据已过期/);
  assert.match(html, /HTTP 503/);
  assert.doesNotMatch(html, /data-level="high"/);
});

test("an expired unlisted VPN source is not shown as a current negative result", () => {
  const html = htmlFor({ ...result, signals: { ...result.signals, vpn: { ...missed("vpn4"), freshness: "stale" } } });
  assert.match(textOf(html), /VPN 网段 未收录.*数据已过期/);
});

test("IPv6 Tor unsupported stays distinct from an unlisted result", () => {
  const html = htmlFor({ ...result, ip: "2606:4700:4700::1111", coverage: "partial", signals: { ...result.signals,
    maliciousNetwork: missed("drop6"), vpn: missed("vpn6"), hostingOrVpn: missed("hosting6"), tor: { state: "unsupported", sourceId: "tor", freshness: null, evidence: [] },
  }, sources: [source, { ...source, id: "drop6", family: 6, name: "Spamhaus DROP IPv6" }] });
  assert.match(html, /该来源不支持 IPv6/);
  assert.match(html, /Spamhaus DROP IPv6/);
  assert.doesNotMatch(html, /Spamhaus DROP IPv4/);
});

test("old Tor observations are marked stale even if the source was just checked", () => {
  const html = htmlFor({ ...result, signals: { ...result.signals, tor: { state: "matched", sourceId: "tor", freshness: "stale", evidence: [{ cidr: "1.1.1.1/32", observedAt: "2026-10-20T00:00:00.000Z" }] } }, sources: [source, { ...source, id: "tor", kind: "tor", name: "Tor Project" }] });
  assert.match(html, /历史 Tor 出口/);
  assert.match(html, /观测/);
});

test("loading and request errors never render an assurance about risk", () => {
  const loading = htmlFor(null);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /正在查询/);
  assert.doesNotMatch(loading, /未发现已收录的恶意记录/);
  const error = htmlFor(null, { error: "查询失败（429）", onRetry: () => {} });
  assert.match(error, /查询失败（429）/);
  assert.match(error, /重新查询/);
  assert.doesNotMatch(error, /未发现已收录的恶意记录/);
});

test("risk panel is between summary and details and is absent for local addresses", () => {
  const html = renderToStaticMarkup(createElement(IPInfoCard, { ipData }));
  const positions = ["网络与位置摘要", "IP 风险信息", "地理位置"].map(value => html.indexOf(value));
  assert.ok(positions.every(value => value >= 0));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  const local = renderToStaticMarkup(createElement(IPInfoCard, { ipData: { ...ipData, ip: "127.0.0.1", source: "Local" } }));
  assert.doesNotMatch(local, /IP 风险信息/);
  assert.doesNotMatch(local, /国家对比/);
});

test("country comparison distinguishes agreement, disagreement and missing information", () => {
  const render = (data: IPInfo) => textOf(renderToStaticMarkup(createElement(NetworkDetails, { data, sourceName: "MaxMind" })));
  assert.match(render(ipData), /国家对比 一致/);
  assert.match(render({ ...ipData, registered_country: { code: "AU", name: "澳大利亚" } }), /国家对比 不一致/);
  assert.match(render({ ...ipData, countryCode: "" }), /国家对比 数据不足/);
  assert.match(render({ ...ipData, registered_country: undefined }), /国家对比 数据不足/);
  assert.match(render({ ...ipData, countryCode: "ZZ" }), /国家对比 数据不足/);
  assert.doesNotMatch(render(ipData), /原生 IP|广播 IP|高风险/);
});
