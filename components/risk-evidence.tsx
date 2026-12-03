import { ArrowUpRight, ChevronDown, Clock, Info } from "lucide-react";
import type { RiskKind, RiskResult, RiskSignal } from "@/lib/risk/types";

export const RISK_LABELS: Record<RiskKind, string> = {
  maliciousNetwork: "恶意网段", vpn: "VPN 网段", hostingOrVpn: "机房 / VPN", tor: "Tor 出口",
};

export function signalLabel(kind: RiskKind, signal: RiskSignal): string {
  if (signal.state === "unsupported") return "该来源不支持 IPv6";
  if (signal.state === "unavailable") return "数据暂不可用";
  if (signal.state === "not_listed") return "未收录";
  if (kind === "tor" && signal.freshness === "stale") return "历史 Tor 出口";
  return { maliciousNetwork: "命中恶意网段", vpn: "已知 VPN 网段", hostingOrVpn: "机房或 VPN 网段", tor: "已观测 Tor 出口" }[kind];
}

function SourceTime({ label, value }: { label: string; value: string | null }) {
  return <p>{label}：{value ? <time dateTime={value}>{new Date(value).toLocaleString("zh-CN", { hour12: false })}</time> : "未提供"}</p>;
}

export function RiskEvidence({ result }: { result: RiskResult }) {
  const entries = Object.entries(result.signals) as [RiskKind, RiskSignal][];
  const sources = result.sources.filter(source => entries.some(([, signal]) => signal.sourceId === source.id));
  return (
    <details className="risk-details">
      <summary>
        <span className="risk-limitation"><Info aria-hidden="true" />未收录不代表没有风险，网络类型也不代表恶意。</span>
        <span className="risk-toggle"><span className="risk-open-label">查看判断依据</span><span className="risk-close-label">收起判断依据</span><ChevronDown aria-hidden="true" /></span>
      </summary>
      <div className="risk-evidence">
        <h3>数据来源与匹配依据</h3>
        <div className="risk-evidence-list">
          {sources.map(source => {
            const signal = result.signals[source.kind];
            const unsupported = signal.state === "unsupported";
            return (
              <div className="risk-evidence-row" key={source.id}>
                <div className="risk-evidence-source">
                  <a href={source.infoUrl} target="_blank" rel="noreferrer">{source.name}<ArrowUpRight aria-hidden="true" /></a>
                  <p>{RISK_LABELS[source.kind]}</p>
                </div>
                <div className="risk-evidence-match">
                  <p>{signalLabel(source.kind, signal)}</p>
                  {signal.freshness === "stale" && <p className="risk-stale"><Clock aria-hidden="true" />数据已过期，仅供参考</p>}
                  {signal.evidence.map(record => (
                    <div className="risk-evidence-record" key={`${record.cidr}:${record.sblId ?? ""}`}>
                      <span className="font-mono">{record.cidr}</span>{record.sblId && <span className="font-mono">{record.sblId}</span>}
                      {record.observedAt && <SourceTime label="最近观测" value={record.observedAt} />}
                    </div>
                  ))}
                </div>
                <div className="risk-evidence-time">
                  {unsupported ? <p>当前来源未覆盖 IPv6，未执行出口匹配。</p> : <>
                    <SourceTime label="最近成功检查" value={source.checkedAt} />
                    <SourceTime label="上游发布" value={source.publishedAt} />
                    {source.error && <p className="risk-stale">更新失败：{source.error}</p>}
                  </>}
                </div>
                {source.attribution.length > 0 && <p className="risk-attribution">{source.attribution.join(" · ")}</p>}
              </div>
            );
          })}
        </div>
        <p className="risk-evidence-note">恶意记录仅覆盖 DROP 收录的网段。VPN、机房和 Tor 是网络属性，不能单独证明恶意行为。检查时间表示本站成功读取或验证来源的时间，不代表新证据产生的时间。</p>
      </div>
    </details>
  );
}
