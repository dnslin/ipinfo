import type { RiskAssessment, RiskResult, RiskSignals } from "./types";

export function assessRisk(signals: RiskSignals): RiskAssessment {
  const signal = signals.maliciousNetwork;
  if (signal.state === "matched" && signal.freshness === "fresh") {
    return { level: "high", reasons: ["命中 Spamhaus DROP 已知恶意网段。"] };
  }
  if (signal.state === "matched") {
    return { level: "review", reasons: ["历史名单中存在恶意网段记录，数据已过期，当前状态待确认。"] };
  }
  if (signal.state === "not_listed" && signal.freshness === "fresh") {
    return { level: "no_known_evidence", reasons: ["未发现 Spamhaus DROP 已收录的恶意网段记录；未收录不代表没有风险。"] };
  }
  return { level: "unknown", reasons: ["恶意网段数据缺失或已过期，暂无法判断。"] };
}

export function riskCoverage(signals: RiskSignals): RiskResult["coverage"] {
  const all = Object.values(signals);
  const available = all.filter((signal) => signal.state === "matched" || signal.state === "not_listed");
  if (!available.length) return "unavailable";
  return available.length === all.length && available.every((signal) => signal.freshness === "fresh") ? "complete" : "partial";
}
