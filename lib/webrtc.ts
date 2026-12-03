import ipaddr from "ipaddr.js";
import { isValidIP } from "./ip-detection";
import { canonicalPublicAddress } from "./public-address";

export const DEFAULT_STUN_URLS = ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"];

export interface ICECandidateInfo {
  address: string;
  type: "host" | "srflx" | "prflx" | "relay";
}

export function parseCandidate(candidate: string): ICECandidateInfo | null {
  // candidate:<foundation> <component> <protocol> <priority> <address> <port> typ <type> ...
  const parts = candidate.replace(/^a=/, "").split(/\s+/);
  const typeIndex = parts.indexOf("typ");
  if (parts.length < 8 || typeIndex !== 6) return null;
  const type = parts[7] as ICECandidateInfo["type"];
  if (!["host", "srflx", "prflx", "relay"].includes(type)) return null;
  return { address: parts[4], type };
}

export interface WebRTCResult {
  status: "leak" | "uncompared" | "consistent" | "no-public" | "unsupported";
  publicIPs: string[];
  localIPs: string[];
  // 浏览器用 mDNS 主机名（xxx.local）隐藏了内网地址
  mdnsHidden: boolean;
  leakedIPs: string[];
}

export function classifyWebRTC(candidates: ICECandidateInfo[], knownIPs: (string | null | undefined)[]): WebRTCResult {
  const known = new Set(knownIPs.flatMap((ip) => ip ? canonicalPublicAddress(ip) ?? [] : []));
  const families = new Set([...known].map((ip) => ip.includes(":")));
  const publicIPs = new Set<string>();
  const localIPs = new Set<string>();
  let mdnsHidden = false;
  for (const { type, address } of candidates) {
    if (type === "relay") continue;
    const publicIP = canonicalPublicAddress(address);
    if (publicIP) publicIPs.add(publicIP);
    else if (type === "host" && /\.local\.?$/i.test(address)) mdnsHidden = true;
    else if (type === "host" && isValidIP(address)) {
      const parsed = ipaddr.process(address);
      if (["private", "linkLocal", "loopback", "uniqueLocal", "carrierGradeNat", "deprecatedSiteLocal"].includes(parsed.range())) {
        localIPs.add(parsed.toString());
      }
    }
  }
  const observed = [...publicIPs];
  const comparable = observed.filter((ip) => families.has(ip.includes(":")));
  const leakedIPs = comparable.filter((ip) => !known.has(ip));
  let status: WebRTCResult["status"] = "consistent";
  if (!observed.length) status = "no-public";
  else if (leakedIPs.length) status = "leak";
  else if (comparable.length < observed.length) status = "uncompared";
  return { status, publicIPs: observed, localIPs: [...localIPs], mdnsHidden, leakedIPs };
}

export async function gatherCandidates(stunUrls = DEFAULT_STUN_URLS, timeout = 5000): Promise<ICECandidateInfo[] | null> {
  if (typeof RTCPeerConnection === "undefined") return null;
  const connection = new RTCPeerConnection({ iceServers: [{ urls: stunUrls }] });
  const candidates: ICECandidateInfo[] = [];
  try {
    connection.createDataChannel("probe");
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeout);
      connection.addEventListener("icecandidate", (event) => {
        if (!event.candidate) { clearTimeout(timer); resolve(); return; }
        const parsed = parseCandidate(event.candidate.candidate);
        if (parsed) candidates.push(parsed);
      });
    });
    await connection.setLocalDescription(await connection.createOffer());
    await done;
    return candidates;
  } finally {
    connection.close();
  }
}
