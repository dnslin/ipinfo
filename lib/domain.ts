import ipaddr from "ipaddr.js";
import { isValidIP } from "./ip-detection";

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const INTERNAL_SUFFIXES = ["localhost", "local", "internal", "intranet", "lan", "home", "corp", "localdomain", "home.arpa", "arpa", "test", "invalid", "example"];

// Only this value may be submitted, shared, or echoed back to a client.
export function normalizeQueryTarget(input: string): string | null {
  const value = input.trim();
  if (!value || /[\s\\]/u.test(value)) return null;
  if (isValidIP(value)) return ipaddr.process(value).toString();

  const hostAndPath = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const authority = hostAndPath.split(/[/?#]/, 1)[0];
  if (!authority || authority.includes("@")) return null;
  let hostname: string;
  try {
    hostname = new URL(`http://${authority}`).hostname.replace(/\.$/, "");
  } catch {
    return null;
  }
  const literal = authority.replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
  if (isValidIP(literal)) return ipaddr.process(literal).toString();
  // URL also accepts integer and octal IPv4 forms; only accept explicit IP literals.
  if (isValidIP(hostname) || hostname.length > 253) return null;
  const labels = hostname.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return null;
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(labels[labels.length - 1])) return null;
  if (INTERNAL_SUFFIXES.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))) return null;
  return hostname;
}

export function normalizeDomain(input: string): string | null {
  const target = normalizeQueryTarget(input);
  return target && !isValidIP(target) ? target : null;
}
