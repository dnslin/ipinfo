// 服务启动时在后台准备数据库并开启定期更新，不阻塞启动，也不再依赖浏览器触发下载。
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { configureOutboundConnections } = await import("./lib/network");
  configureOutboundConnections();
  const { initializeMapCache } = await import("./lib/map-tiles");
  void initializeMapCache().catch(() => console.warn("地图缓存初始化失败，将在请求时重试"));
  if (process.env.GEOIP_PRELOAD !== "0") {
    const { geoIPReader } = await import("./lib/geoip/reader");
    geoIPReader.initialize().catch((error) => console.warn("数据库预加载失败，将在首次查询时重试:", error instanceof Error ? error.message : error));
  }
  const { databaseUpdater } = await import("./lib/geoip/updater");
  databaseUpdater.start();
  const { riskDatabase } = await import("./lib/risk/database");
  riskDatabase.start().catch((error) => console.warn("风险数据初始化失败:", error));
}
