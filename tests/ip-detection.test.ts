import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { checkPrivateIP, detectIPVersion, getClientIP, isPrivateIP } from "../lib/ip-detection";

test("equivalent IPv6 and IPv4-mapped private addresses are classified consistently", () => {
  for (const ip of ["::1", "0:0:0:0:0:0:0:1", "fe80::1", "fe90::1", "febf::1", "fc00::1", "fd12::1", "::ffff:192.168.1.1", "::ffff:7f00:1", "100.64.1.1"]) {
    assert.equal(checkPrivateIP(ip).isPrivate, true, ip);
    assert.equal(isPrivateIP(ip), true, ip);
  }
  for (const ip of ["2001:4860:4860::8888", "::ffff:8.8.8.8", "fc0::1", "fec0::1"]) {
    assert.equal(checkPrivateIP(ip).isPrivate, false, ip);
    assert.equal(isPrivateIP(ip), false, ip);
  }
});

test("IP validation rejects ambiguous IPv4 and malformed IPv6 literals", () => {
  for (const ip of ["010.0.0.1", "fe80:%eth0", "::1]/path[", "127.1", "1.2.3.999", "2001::db8::1"]) {
    assert.equal(detectIPVersion(ip), "invalid", ip);
  }
  assert.equal(detectIPVersion("::ffff:8.8.8.8"), "IPv6");
});

test("the echo uses one configured single-address header", (t) => {
  const env = { ...process.env };
  delete env.CLIENT_IP_HEADER;
  t.mock.property(process, "env", env);
  const from = (headers: Record<string, string>) =>
    getClientIP(new NextRequest("https://8.8.8.8/api/ip", { headers }));
  const supplied = { "CF-Connecting-IP": "1.1.1.1", "X-Forwarded-For": "7.7.7.7", "X-Real-IP": "10.0.0.1" };

  assert.equal(from(supplied), null);
  process.env.CLIENT_IP_HEADER = "X-Real-IP";
  assert.equal(from({}), null);
  assert.equal(from(supplied), "10.0.0.1");
  assert.equal(from({ ...supplied, "X-Real-IP": "1.1.1.1, 10.0.0.1" }), null);
  assert.equal(from({ ...supplied, "X-Real-IP": "1.1.1.1:1234" }), null);
  process.env.CLIENT_IP_HEADER = "bad field";
  assert.equal(from(supplied), null);
});
