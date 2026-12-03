import { NextRequest, NextResponse } from "next/server";
import { startupCheckService } from "@/lib/geoip/startup-check";
import { databaseUpdater } from "@/lib/geoip/updater";
import { riskDatabase } from "@/lib/risk/database";
import { configuredToken, guardRequest, requireToken, withHeaders } from "@/lib/api-guard";

import { publicRiskSource, publicStartup, publicUpdate, publicUpdateState } from "@/lib/public-data-status";
import { describeFetchError } from "@/lib/network";

export async function GET() {
  try {
    await startupCheckService.checkDatabases();
    return NextResponse.json({ success: true, data: { ...publicStartup(startupCheckService.getStatus()), update: publicUpdateState(databaseUpdater.getState()), risk: { sources: riskDatabase.getStatus().map(publicRiskSource) } } });
  } catch (error) {
    console.error("获取数据库状态失败:", describeFetchError(error));
    return NextResponse.json({ success: false, error: "获取数据库状态失败", code: "STATUS_FAILED" }, { status: 500 });
  }
}

// 请求体 {"update": true} 检查并下载新版本，需要 API_TOKEN；不带请求体时只补齐缺失的数据库。
export async function POST(request: NextRequest) {
  const body: { update?: unknown } = await request.json().catch(() => ({}));
  const update = body?.update === true;

  if (update || configuredToken()) {
    const denied = requireToken(request);
    if (denied) return denied;
  }
  const guard = guardRequest(request, 10);
  if (guard instanceof NextResponse) return guard;

  if (update) {
    try {
      const [results, riskResults] = await Promise.all([databaseUpdater.run(), riskDatabase.update("force")]);
      await startupCheckService.checkDatabases();
      return withHeaders(NextResponse.json({
        success: [...results, ...riskResults].every((result) => result.outcome !== "failed"),
        data: { results: results.map(publicUpdate), riskResults: riskResults.map(publicUpdate), ...publicStartup(startupCheckService.getStatus()), risk: { sources: riskDatabase.getStatus().map(publicRiskSource) } },
      }), guard);
    } catch (error) {
      console.error("数据库更新失败:", describeFetchError(error));
      return withHeaders(NextResponse.json({ success: false, error: "数据库更新失败", code: "UPDATE_FAILED" }, { status: 500 }), guard);
    }
  }

  try {
    const [, riskResults] = await Promise.all([startupCheckService.performStartupCheck(), riskDatabase.update("missing")]);
    const status = startupCheckService.getStatus();
    const riskSources = riskDatabase.getStatus().map(publicRiskSource);
    const complete = status.isReady && riskSources.every((source) => source.available && source.freshness === "fresh" && !source.error);
    return withHeaders(NextResponse.json({
      success: status.canQuery,
      message: complete ? "数据库初始化完成" : "基础查询已可用，部分补充数据库或风险来源不可用",
      data: { ...publicStartup(status), riskResults: riskResults.map(publicUpdate), risk: { sources: riskSources } },
    }), guard);
  } catch (error) {
    console.error("数据库初始化失败:", describeFetchError(error));
    return withHeaders(NextResponse.json({
      success: false,
      error: "数据库初始化失败", code: "INITIALIZATION_FAILED",
      data: publicStartup(startupCheckService.getStatus()),
    }, { status: 503 }), guard);
  }
}
