import ipaddr from "ipaddr.js";
import { isValidIP } from "./ip-detection";

const PUBLIC_SERVICE_ADDRESSES = new Set(["192.0.0.9", "192.0.0.10", "2001:1::1", "2001:1::2", "2001:1::3"]);

// Accept public unicast endpoints. In particular, a mapped private IPv4
// address must receive the same classification as its IPv4 spelling.
export function canonicalPublicAddress(value: string): string | null {
  if (!isValidIP(value)) return null;
  const address = ipaddr.process(value.trim());
  const literal = address.toString();
  if (PUBLIC_SERVICE_ADDRESSES.has(literal)) return literal;
  const range = address.range();
  if (range === "as112" || range === "as112v6" || range === "amt") return literal;
  if (range !== "unicast") return null;
  if (address instanceof ipaddr.IPv6 && (address.parts[0] & 0xe000) !== 0x2000) return null;
  return literal;
}
