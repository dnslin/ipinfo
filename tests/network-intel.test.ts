import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRegistration, parseRouting } from "../lib/network-intel";
import { classifyWebRTC, parseCandidate } from "../lib/webrtc";

test("routing combines the announced prefix with its RPKI validation", () => {
  const routing = parseRouting(
    { data: { asns: ["21859", "137702"], prefix: "114.114.112.0/21" } },
    { data: { status: "valid", validating_roas: [{ origin: "21859", prefix: "114.114.112.0/20", validity: "valid", max_length: 24 }] } },
  );
  assert.deepEqual(routing, { prefix: "114.114.112.0/21", originAsns: [21859, 137702], rpki: { status: "valid", roas: [{ origin: 21859, prefix: "114.114.112.0/20", maxLength: 24 }] } });
  assert.equal(parseRouting({ data: { asns: [], prefix: null } }, null), null, "unannounced addresses have no routing");
  assert.equal(parseRouting({ data: { asns: ["1"], prefix: "1.0.0.0/24" } }, { data: { status: "surprise" } })?.rpki, null);
});

test("RDAP registration reads the registrant, nested abuse contacts and the registry", () => {
  const registration = parseRegistration({
    handle: "NET-8-8-8-0-2", name: "GOGL", startAddress: "8.8.8.0", endAddress: "8.8.8.255", type: "DIRECT ALLOCATION", port43: "whois.arin.net",
    cidr0_cidrs: [{ v4prefix: "8.8.8.0", length: 24 }],
    entities: [{
      roles: ["registrant"], vcardArray: ["vcard", [["fn", {}, "text", "Google LLC"]]],
      entities: [{ roles: ["abuse"], vcardArray: ["vcard", [["fn", {}, "text", "Abuse"], ["email", {}, "text", "network-abuse@google.com"]]] }],
    }],
    events: [{ eventAction: "registration", eventDate: "2023-12-28T17:24:33-05:00" }, { eventAction: "last changed", eventDate: "2023-12-28T17:24:56-05:00" }],
    links: [{ rel: "self", href: "https://rdap.arin.net/registry/ip/8.8.8.0" }],
  });
  assert.equal(registration?.organization, "Google LLC");
  assert.deepEqual(registration?.cidrs, ["8.8.8.0/24"]);
  assert.deepEqual(registration?.abuseEmails, ["network-abuse@google.com"]);
  assert.equal(registration?.registry, "ARIN");
  assert.equal(registration?.registered, "2023-12-28T17:24:33-05:00");
});

test("APNIC records without a registrant fall back to the description remark", () => {
  const registration = parseRegistration({
    name: "XFInfo", country: "CN", port43: "whois.apnic.net",
    remarks: [{ title: "description", description: ["NanJing XinFeng Information Technologies, Inc.", "Room 207"] }],
    entities: [{ roles: ["abuse"], vcardArray: ["vcard", [["email", {}, "text", "ipas@cnnic.cn"], ["email", { pref: "1" }, "text", "ipas@cnnic.cn"]]] }],
  });
  assert.equal(registration?.organization, "NanJing XinFeng Information Technologies, Inc.");
  assert.deepEqual(registration?.abuseEmails, ["ipas@cnnic.cn"]);
  assert.equal(registration?.registry, "APNIC");
});

test("ICE candidates are parsed and a public address that differs from the page's exit is a leak", () => {
  const candidates = [
    "candidate:842163049 1 udp 1677729535 1.1.1.1 61234 typ srflx raddr 0.0.0.0 rport 0 generation 0",
    "candidate:1 1 udp 2122260223 4b8e1c6a-1111-2222-3333-444455556666.local 54400 typ host generation 0",
    "candidate:2 1 udp 2122260223 192.168.1.20 54401 typ host",
    "not a candidate",
  ].map(parseCandidate).filter((item) => item !== null);
  assert.equal(candidates.length, 3);
  const leak = classifyWebRTC(candidates, ["8.8.8.8", null]);
  assert.equal(leak.status, "leak");
  assert.deepEqual(leak.leakedIPs, ["1.1.1.1"]);
  assert.deepEqual(leak.localIPs, ["192.168.1.20"]);
  assert.equal(leak.mdnsHidden, true);
  assert.equal(classifyWebRTC(candidates, ["1.1.1.1"]).status, "consistent");
  assert.equal(classifyWebRTC([], ["1.1.1.1"]).status, "no-public");
});

test("a public IPv6 host is compared only to observed IPv6 exits", () => {
  const candidates = [{ type: "host", address: "2606:4700::1111" }] as const;
  const classify = (...known: string[]) => classifyWebRTC([...candidates], known);
  assert.equal(classify("2606:4700:0000:0:0:0:0:1111").status, "consistent");
  assert.deepEqual(classify("2606:4700::2222").leakedIPs, ["2606:4700::1111"]);
  assert.equal(classify("1.1.1.1").status, "uncompared");
  assert.equal(classify().status, "uncompared");
});

test("relay, mDNS, reserved and private candidates do not identify a public exit", () => {
  const result = classifyWebRTC([
    { type: "host", address: "Hidden.LOCAL" }, { type: "relay", address: "1.1.1.1" },
    { type: "srflx", address: "::ffff:192.168.1.3" }, { type: "host", address: "2001:db8::7" },
    { type: "prflx", address: "203.0.113.7" }, { type: "host", address: "ff02::1" },
  ], ["1.1.1.1"]);
  assert.equal(result.status, "no-public");
  assert.deepEqual(result.publicIPs, []);
  assert.deepEqual(result.localIPs, []);
  assert.equal(result.mdnsHidden, true);
  assert.equal(classifyWebRTC([{ type: "host", address: "::ffff:1.1.1.1" }], ["1.1.1.1"]).status, "consistent");
});
