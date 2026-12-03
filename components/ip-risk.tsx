"use client";

import { useEffect, useState } from "react";
import { Clock, Info, RotateCcw, Shield, TriangleAlert } from "lucide-react";
import type { RiskKind, RiskResult } from "@/lib/risk/types";
import { RiskEvidence, RISK_LABELS, signalLabel } from "./risk-evidence";

const TITLES: Record<RiskResult["assessment"]["level"], string> = {
  high: "命中已知恶意网段", review: "发现历史风险记录",
  no_known_evidence: "未发现已收录的恶意记录", unknown: "暂无法判断风险",
};
const ATTRIBUTES: RiskKind[] = ["vpn", "hostingOrVpn", "tor"];

function Retry({ onRetry }: { onRetry?: () => void }) {
  return onRetry ? <button type="button" className="risk-retry" onClick={onRetry}><RotateCcw aria-hidden="true" />重新查询</button> : null;
}

export function RiskResultView({ result, error = null, onRetry }: { result: RiskResult | null; error?: string | null; onRetry?: () => void }) {
  const loading = !result && !error;
  const stale = result && Object.values(result.signals).some(signal => signal.freshness === "stale");
  const freshnessLabel = loading ? "正在查询" : error ? "查询失败" : stale ? "部分数据过期"
    : result?.coverage === "unavailable" ? "数据尚未准备" : result?.coverage === "partial" ? "部分数据不可用" : "数据已更新";
  const level = result?.assessment.level;
  const warning = Boolean(error || stale || (result && result.coverage !== "complete"));
  return (
    <section className="risk-panel" aria-label="IP 风险信息" aria-busy={loading}>
      <div className="risk-heading">
        <h2><Shield aria-hidden="true" />IP 风险信息</h2>
        <span className="risk-freshness" data-warning={warning || undefined}><span aria-hidden="true" />{freshnessLabel}</span>
      </div>
      <div className="risk-body">
        <div className="risk-conclusion" data-level={level} aria-live="polite">
          {loading ? <><span className="risk-skeleton risk-title-skeleton" /><span className="risk-skeleton risk-line-skeleton" /></>
            : error ? <><h3>风险信息查询失败</h3><p>{error}</p><Retry onRetry={onRetry} /></>
              : result ? <>
                <h3>{level === "high" && <TriangleAlert aria-hidden="true" />}{level === "review" && <Clock aria-hidden="true" />}{TITLES[result.assessment.level]}</h3>
                {result.assessment.reasons.map(reason => <p key={reason}>{reason}</p>)}
                {(level === "high" || level === "review") && result.signals.maliciousNetwork.evidence.map(record => (
                  <span className="risk-match-evidence font-mono" key={record.cidr}>{record.cidr}</span>
                ))}
                {level === "unknown" && <Retry onRetry={onRetry} />}
              </> : null}
        </div>
        <dl className="risk-attributes">
          {ATTRIBUTES.map(kind => {
            const signal = result?.signals[kind];
            return <div key={kind}><dt>{RISK_LABELS[kind]}</dt><dd>{loading ? <span className="risk-skeleton risk-value-skeleton" />
              : signal ? <><span className={signal.state === "matched" ? "risk-attribute-tag" : "risk-attribute-text"}>{signalLabel(kind, signal)}</span>
                {signal.freshness === "stale" && <span className="risk-stale risk-attribute-note">数据已过期</span>}</>
                : <span className="risk-attribute-text">暂无法判断</span>}</dd></div>;
          })}
        </dl>
      </div>
      {result ? <RiskEvidence result={result} /> : <div className="risk-foot"><p className="risk-limitation"><Info aria-hidden="true" />未收录不代表没有风险，网络类型也不代表恶意。</p></div>}
    </section>
  );
}

// 每个 IP 独立加载；取消已离开的查询，重试仅重读本地 API，不下载上游名单。
export function IPRiskPanel({ ip }: { ip: string }) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ ip: string; attempt: number; result: RiskResult | null; error: string | null }>({ ip, attempt: 0, result: null, error: null });
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/risk?ip=${encodeURIComponent(ip)}`, { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || `查询失败（${response.status}）`);
        if (!controller.signal.aborted) setState({ ip, attempt, result: body, error: null });
      })
      .catch(error => {
        if (!controller.signal.aborted) setState({ ip, attempt, result: null, error: error instanceof Error ? error.message : "风险信息查询失败" });
      });
    return () => controller.abort();
  }, [ip, attempt]);
  const current = state.ip === ip && state.attempt === attempt ? state : { result: null, error: null };
  return <RiskResultView result={current.result} error={current.error} onRetry={() => setAttempt(value => value + 1)} />;
}
