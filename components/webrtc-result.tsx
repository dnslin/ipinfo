import { Radio } from "lucide-react";
import type { WebRTCResult } from "@/lib/webrtc";

const VERDICTS: Record<WebRTCResult["status"], { text: string; warn?: boolean }> = {
  leak: { text: "发现出口差异", warn: true },
  uncompared: { text: "发现公网地址，缺少同协议出口参照" },
  consistent: { text: "与网页出口一致" },
  "no-public": { text: "未观察到公网地址" },
  unsupported: { text: "浏览器不支持 WebRTC" },
};

const EXPLANATIONS: Record<WebRTCResult["status"], string> = {
  leak: "WebRTC 提供了与同协议网页出口不同的公网地址。",
  uncompared: "部分公网地址缺少同协议的网页出口，暂时无法完成比较。",
  consistent: "WebRTC 看到的公网地址与网页请求的出口相同，没有额外暴露地址。",
  "no-public": "本次检测未收集到可识别的公网候选地址。",
  unsupported: "当前浏览器没有提供 RTCPeerConnection，无法通过 WebRTC 获取地址。",
};

export function WebRTCSummary({ result }: { result: WebRTCResult }) {
  const verdict = VERDICTS[result.status];
  const local = result.localIPs.length ? result.localIPs.join(", ") : result.mdnsHidden ? "已由浏览器隐藏（mDNS）" : "未获取";
  return (
    <section className="proxy-panel" aria-labelledby="webrtc-title">
      <div className="proxy-head">
        <h2 id="webrtc-title"><Radio />WebRTC 泄露检测</h2>
        <span className="proxy-verdict" data-proxy={verdict.warn || undefined}>{verdict.text}</span>
      </div>
      <dl className="proxy-sources">
        <div><dt>WebRTC 公网地址</dt><dd className="font-mono">{result.publicIPs.join(", ") || "未获取"}</dd></div>
        <div><dt>与网页出口不同的地址</dt><dd className="font-mono">{result.leakedIPs.join(", ") || "无"}</dd></div>
        <div><dt>本机内网地址</dt><dd className="font-mono">{local}</dd></div>
      </dl>
      <p className="proxy-meta">{EXPLANATIONS[result.status]}</p>
    </section>
  );
}
