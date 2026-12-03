export type RiskKind = "maliciousNetwork" | "vpn" | "hostingOrVpn" | "tor";
export type RiskSourceId = "drop4" | "drop6" | "vpn4" | "vpn6" | "hosting4" | "hosting6" | "tor";
export type Freshness = "fresh" | "stale";

export interface RiskSource {
  id: RiskSourceId;
  kind: RiskKind;
  family: 4 | 6;
  name: string;
  url: string;
  infoUrl: string;
  intervalMs: number;
  maxAgeMs: number;
  minIntervalMs: number;
  maxBodyBytes?: number;
  maxLines?: number;
}

export interface RiskRecord {
  cidr: string;
  sblId?: string;
  observedAt?: string;
}

export interface ParsedRiskSource {
  records: RiskRecord[];
  publishedAt: string | null;
  attribution: string[];
}

export interface RiskSourceStatus {
  id: RiskSourceId;
  kind: RiskKind;
  family: 4 | 6;
  name: string;
  url: string;
  infoUrl: string;
  available: boolean;
  freshness: Freshness | null;
  recordCount: number;
  checkedAt: string | null;
  lastAttemptAt: string | null;
  publishedAt: string | null;
  error: string | null;
  attribution: string[];
}

export interface RiskSignal {
  state: "matched" | "not_listed" | "unavailable" | "unsupported";
  sourceId: RiskSourceId | null;
  freshness: Freshness | null;
  evidence: RiskRecord[];
}

export type RiskSignals = Record<RiskKind, RiskSignal>;
export interface RiskAssessment {
  level: "high" | "review" | "no_known_evidence" | "unknown";
  reasons: string[];
}

export interface RiskResult {
  ip: string;
  queriedAt: string;
  assessment: RiskAssessment;
  coverage: "complete" | "partial" | "unavailable";
  signals: RiskSignals;
  sources: RiskSourceStatus[];
}

export interface RiskUpdateResult {
  id: RiskSourceId;
  outcome: "updated" | "current" | "skipped" | "failed";
  message?: string;
}
