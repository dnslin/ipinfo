import { NextRequest, NextResponse } from "next/server";
import ipaddr from "ipaddr.js";
import { guarded } from "@/lib/api-guard";
import { isPrivateIP } from "@/lib/ip-detection";
import { riskDatabase } from "@/lib/risk/database";
import { normalizeRiskIP } from "@/lib/risk/matcher";

import { publicRiskSource } from "@/lib/public-data-status";
import { describeFetchError } from "@/lib/network";

async function lookup(request: NextRequest) {
  let ip: string;
  try {
    ip = normalizeRiskIP(request.nextUrl.searchParams.get("ip")?.trim() ?? "");
  } catch {
    return NextResponse.json({ error: "无效的 IP 地址格式" }, { status: 400 });
  }
  if (isPrivateIP(ip) || ipaddr.process(ip).range() === "reserved") {
    return NextResponse.json({ error: "内网和保留地址没有公网风险信息" }, { status: 400 });
  }
  try {
    const result = await riskDatabase.query(ip);
    return NextResponse.json({ ...result, sources: result.sources.map(publicRiskSource) });
  } catch (error) {
    console.error(`风险信息查询 ${ip} 失败:`, describeFetchError(error));
    return NextResponse.json({ error: "风险信息查询失败，请稍后重试", code: "RISK_QUERY_FAILED" }, { status: 500 });
  }
}

const guardedLookup = guarded(lookup);
export async function GET(request: NextRequest) {
  const response = await guardedLookup(request);
  response.headers.set("Cache-Control", "no-store");
  return response;
}
