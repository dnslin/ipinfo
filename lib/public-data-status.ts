import type { DatabaseStatus, UpdateResult } from "./geoip/downloader";
import type { StartupCheckStatus } from "./geoip/startup-check";
import type { UpdateState } from "./geoip/updater";
import type { RiskSourceStatus, RiskUpdateResult } from "./risk/types";

export function publicDatabase({ name, isValid, version, buildDate, size, error }: DatabaseStatus) {
  return {
    name, isValid, version, buildDate, size,
    ...(error ? { error: "数据库不可用", code: "DATABASE_UNAVAILABLE" } : {}),
  };
}

export function publicStartup({ isChecking, isDownloading, databases, isReady, canQuery, error }: StartupCheckStatus) {
  return {
    isChecking, isDownloading, isReady, canQuery,
    databases: databases.map((database) => ({
      ...publicDatabase(database), exists: database.exists, databaseType: database.databaseType,
      lastModified: database.lastModified,
    })),
    error: error ? "部分数据库不可用" : null,
    ...(error ? { code: "DATABASE_UNAVAILABLE" } : {}),
  };
}

export function publicRiskSource(source: RiskSourceStatus) {
  const { id, kind, family, name, url, infoUrl, available, freshness, recordCount, checkedAt, lastAttemptAt, publishedAt, attribution } = source;
  return {
    id, kind, family, name, url, infoUrl, available, freshness, recordCount, checkedAt, lastAttemptAt, publishedAt, attribution,
    error: source.error ? "风险来源读取或更新失败" : null,
    ...(source.error ? { code: "RISK_SOURCE_FAILED" } : {}),
  };
}

export function publicUpdate(result: UpdateResult | RiskUpdateResult) {
  const { outcome, message } = result;
  const identity = "name" in result ? { name: result.name, version: result.version } : { id: result.id };
  if (outcome === "failed") return { ...identity, outcome, message: "数据更新失败", code: "UPDATE_FAILED" };
  if (!message) return { ...identity, outcome };
  return { ...identity, outcome, message: outcome === "skipped" ? "本次未更新" : "数据版本已检查" };
}

export function publicUpdateState({ intervalHours, lastCheckedAt, nextCheckAt, lastResults }: UpdateState) {
  return { intervalHours, lastCheckedAt, nextCheckAt, lastResults: lastResults.map(publicUpdate) };
}
