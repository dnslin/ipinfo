import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeRiskIP, RiskMatcher } from "../lib/risk/matcher";
import { parseRiskSource, RISK_SOURCES } from "../lib/risk/sources";
import { assessRisk, riskCoverage } from "../lib/risk/assessment";
import type { RiskSignal, RiskSignals, RiskSourceId } from "../lib/risk/types";

const source = (id: RiskSourceId) => RISK_SOURCES.find((entry) => entry.id === id)!;
const drop = (records: object[]) => [...records, { type: "metadata", timestamp: 1793259842, records: records.length, copyright: "Copyright test source" }].map((row) => JSON.stringify(row)).join("\n");
const signal = (state: RiskSignal["state"] = "not_listed", freshness: RiskSignal["freshness"] = "fresh"): RiskSignal => ({ state, freshness, sourceId: "drop4", evidence: state === "matched" ? [{ cidr: "198.51.100.0/24", sblId: "SBL42" }] : [] });
const signals = (maliciousNetwork = signal()): RiskSignals => ({ maliciousNetwork, vpn: signal(), hostingOrVpn: signal(), tor: signal() });

test("risk addresses normalize compressed and mapped IPv6 without accepting legacy IPv4 forms", () => {
  assert.equal(normalizeRiskIP(" 2001:0db8:0000:0000::1 "), "2001:db8::1");
  assert.equal(normalizeRiskIP("::ffff:192.0.2.1"), "192.0.2.1");
  for (const ip of ["127.1", "0x7f000001", "2130706433", "01.2.3.4", "garbage", "fe80::1%eth0"]) assert.throws(() => normalizeRiskIP(ip), /IP/);
});

test("risk matching handles both subnet boundaries, overlap, duplicate and neighboring addresses", () => {
  const matcher = new RiskMatcher([{ cidr: "198.51.100.0/24" }, { cidr: "198.51.100.128/25", sblId: "SBL42" }, { cidr: "198.51.100.128/25", sblId: "SBL42" }, { cidr: "2001:db8::/126" }]);
  assert.deepEqual(matcher.match("198.51.100.0"), [{ cidr: "198.51.100.0/24" }]);
  assert.deepEqual(matcher.match("198.51.100.255").map((row) => row.cidr), ["198.51.100.128/25", "198.51.100.0/24"]);
  assert.equal(matcher.match("::ffff:198.51.100.200").length, 2);
  for (const ip of ["198.51.99.255", "198.51.101.0", "2001:db8::4"]) assert.deepEqual(matcher.match(ip), []);
  for (const ip of ["2001:db8::", "2001:0db8:0:0:0:0:0:3"]) assert.equal(matcher.match(ip).length, 1);
});

test("risk matching includes host routes, zero prefixes, and canonicalizes networks with host bits", () => {
  const matcher = new RiskMatcher([{ cidr: "0.0.0.0/0" }, { cidr: "198.51.100.99/24" }, { cidr: "198.51.100.42/32" }, { cidr: "::/0" }, { cidr: "2001:db8::42/128" }]);
  assert.deepEqual(matcher.match("198.51.100.42").map((row) => row.cidr), ["198.51.100.42/32", "198.51.100.0/24", "0.0.0.0/0"]);
  assert.deepEqual(matcher.match("2001:db8::42").map((row) => row.cidr), ["2001:db8::42/128", "::/0"]);
});

test("same-prefix records keep distinct evidence while exact duplicates are deduplicated", () => {
  const matcher = new RiskMatcher([{ cidr: "198.51.100.0/24", sblId: "SBL1" }, { cidr: "198.51.100.1/24", sblId: "SBL2" }, { cidr: "198.51.100.0/24", sblId: "SBL1" }]);
  assert.deepEqual(matcher.match("198.51.100.42"), [{ cidr: "198.51.100.0/24", sblId: "SBL1" }, { cidr: "198.51.100.0/24", sblId: "SBL2" }]);
});

test("risk matcher rejects malformed CIDR prefixes", () => {
  for (const cidr of ["1.1.1.0/33", "1.1.1.0/-1", "1.1.1.0/24.0", "1.1.1.0/", "1.1.1.0/24extra", "2001:db8::/129", "2001:db8::/+32"]) {
    assert.throws(() => new RiskMatcher([{ cidr }]), /CIDR/);
  }
});

test("DROP parses NDJSON, metadata, source attribution and valid empty data", () => {
  const result = parseRiskSource(source("drop4"), drop([{ cidr: "198.51.100.0/24", sblid: "SBL42", rir: "arin" }]));
  assert.deepEqual(result.records, [{ cidr: "198.51.100.0/24", sblId: "SBL42" }]);
  assert.equal(result.publishedAt, new Date(1793259842 * 1000).toISOString());
  assert.ok(result.attribution.includes("Copyright test source"));
  assert.deepEqual(parseRiskSource(source("drop6"), drop([])).records, []);
});

test("DROP rejects corrupt responses, mismatched counts, unsupported families and missing metadata", () => {
  for (const body of ["", "<html>rate limited</html>", '{"cidr":"1.1.1.0/24"}', drop([{ cidr: "broken", sblid: "SBL42" }]), drop([{ cidr: "2001:db8::/32", sblid: "SBL42" }]), drop([{ cidr: "198.51.100.0/24", sblid: "SBL42" }]).replace('"records":1', '"records":2')]) {
    assert.throws(() => parseRiskSource(source("drop4"), body), /DROP/);
  }
});

test("VPN and hosting lists preserve their separate categories and reject empty or damaged text", () => {
  const result = parseRiskSource(source("vpn6"), "# Source comment\n2001:db8::/32\n2001:db8::/32\n");
  assert.deepEqual(result.records, [{ cidr: "2001:db8::/32" }]);
  assert.equal(source("hosting4").kind, "hostingOrVpn");
  assert.ok(result.attribution.some((entry) => entry.includes("CC BY-SA 4.0")));
  for (const body of ["", "# comment only", "<html>error</html>", "1.1.1.0/24\ngarbage", "2001:db8::/32"]) assert.throws(() => parseRiskSource(source("vpn4"), body), /X4B/);
});

test("Tor records retain the latest observation per exit and reject malformed dates", () => {
  const body = "ExitNode ABCDEF\nPublished 2026-10-28 12:00:00\nLastStatus 2026-10-29 08:00:00\nExitAddress 198.51.100.42 2026-10-29 07:00:00\nExitAddress 198.51.100.43 2026-10-29 07:15:00\nExitNode FEDCBA\nPublished 2026-10-29 09:00:00\nLastStatus 2026-10-29 09:00:00\nExitAddress 198.51.100.42 2026-10-29 08:30:00";
  const result = parseRiskSource(source("tor"), body);
  assert.deepEqual(result.records, [{ cidr: "198.51.100.42/32", observedAt: "2026-10-29T08:30:00.000Z" }, { cidr: "198.51.100.43/32", observedAt: "2026-10-29T07:15:00.000Z" }]);
  assert.equal(result.publishedAt, "2026-10-29T09:00:00.000Z");
  assert.equal(parseRiskSource(source("tor"), "ExitNode ABCDEF\nPublished 2026-10-28 12:00:00\nLastStatus 2026-10-29 09:00:00\nExitAddress 198.51.100.42 2026-10-29 07:00:00").publishedAt, "2026-10-28T12:00:00.000Z", "last status is not the publication timestamp");
  for (const text of ["", "<html>error</html>", body.replace("07:15:00", "29:15:00"), body.replace("198.51.100.43", "not-an-ip"), "ExitAddress 198.51.100.42 2026-02-30 00:00:00"]) assert.throws(() => parseRiskSource(source("tor"), text), /Tor/);
});

test("only fresh malicious evidence produces high risk; stale and missing data remain explicit", () => {
  assert.equal(assessRisk(signals(signal("matched"))).level, "high");
  assert.equal(assessRisk(signals(signal("matched", "stale"))).level, "review");
  assert.equal(assessRisk(signals()).level, "no_known_evidence");
  assert.equal(assessRisk(signals(signal("not_listed", "stale"))).level, "unknown");
  assert.equal(assessRisk(signals(signal("unavailable", null))).level, "unknown");
  const attributes = signals();
  attributes.vpn = attributes.hostingOrVpn = attributes.tor = signal("matched");
  assert.equal(assessRisk(attributes).level, "no_known_evidence");
});

test("coverage describes supported fresh checks, separately from risk assessment", () => {
  assert.equal(riskCoverage(signals()), "complete");
  const stale = signals();
  stale.vpn = signal("not_listed", "stale");
  assert.equal(riskCoverage(stale), "partial");
  const partial = signals(signal("matched"));
  partial.tor = signal("unsupported", null);
  assert.equal(riskCoverage(partial), "partial");
  assert.equal(assessRisk(partial).level, "high");
  partial.vpn = signal("not_listed", "stale");
  assert.equal(riskCoverage(partial), "partial");
  const unavailable = signals(signal("unavailable", null));
  unavailable.vpn = unavailable.hostingOrVpn = signal("unavailable", null);
  unavailable.tor = signal("unsupported", null);
  assert.equal(riskCoverage(unavailable), "unavailable");
});
