import { NextResponse } from "next/server";
import { databaseDownloader } from "@/lib/geoip/downloader";
import { geoIPReader } from "@/lib/geoip/reader";
import { databaseUpdater } from "@/lib/geoip/updater";
import { riskDatabase } from "@/lib/risk/database";

import { describeFetchError } from "@/lib/network";
import { publicDatabase, publicRiskSource, publicUpdateState } from "@/lib/public-data-status";

// 健康检查：只读取状态，不触发下载。City 库可用即视为可以提供服务。
export async function GET() {
  let databases;
  try {
    databases = await databaseDownloader.checkDatabases();
  } catch (error) {
    console.error("数据库健康检查失败:", describeFetchError(error));
    return NextResponse.json({ status: "down", error: "数据库状态不可用", code: "STATUS_FAILED" }, {
      status: 503, headers: { "Cache-Control": "no-store" },
    });
  }
  const loaded = geoIPReader.loaded();
  const cityReady = loaded.city || databases.some((database) => database.name === "GeoLite2-City.mmdb" && database.isValid);
  const status = cityReady
    ? databases.every((database) => database.isValid) ? "ok" : "degraded"
    : databaseDownloader.isCurrentlyDownloading() ? "starting" : "down";

  return NextResponse.json({
    status,
    uptime: Math.round(process.uptime()),
    databases: databases.map(publicDatabase),
    update: publicUpdateState(databaseUpdater.getState()),
    risk: { autoUpdate: process.env.RISK_AUTO_UPDATE !== "0", sources: riskDatabase.getStatus().map(publicRiskSource) },
  }, {
    status: cityReady ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
