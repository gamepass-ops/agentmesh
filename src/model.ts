export const SIGNAL_SCOPES = [
  "commit_activity",
  "pull_request_outcomes",
  "workflow_outcomes",
] as const;

export type SignalScope = (typeof SIGNAL_SCOPES)[number];

export const PUBLICATION_MODES = ["none", "network-profile"] as const;
export type PublicationMode = (typeof PUBLICATION_MODES)[number];

export const METRIC_KINDS = [
  "commit",
  "pull_request_opened",
  "pull_request_merged",
  "pull_request_closed",
  "workflow_run",
] as const;
export type MetricKind = (typeof METRIC_KINDS)[number];

export const METRIC_OUTCOMES = [
  "neutral",
  "success",
  "failure",
  "cancelled",
  "timed_out",
  "action_required",
] as const;
export type MetricOutcome = (typeof METRIC_OUTCOMES)[number];

export interface ConsentInput {
  repositoryFullName: string;
  scopes: SignalScope[];
  publication: PublicationMode;
}

export interface RepositoryConsent extends ConsentInput {
  repositoryId: string;
  visibility: "unknown" | "public" | "private";
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
}

export interface DerivedMetric {
  repositoryId: string;
  profileId: string;
  day: string;
  kind: MetricKind;
  outcome: MetricOutcome;
  count: number;
}

export interface StoredMetric extends DerivedMetric {
  lastEventAt: string;
}

export interface PublicProfile {
  profileId: string;
  totals: {
    commits: number;
    pullRequestsOpened: number;
    pullRequestsMerged: number;
    pullRequestsClosed: number;
    workflowRuns: number;
    workflowSuccesses: number;
    workflowFailures: number;
  };
  activeDays: number;
  lastActivityDay: string | null;
}

export interface NetworkSummary {
  minimumProfileAgeDays: number;
  profiles: PublicProfile[];
}

export interface StoreState {
  version: 1;
  consents: Record<string, RepositoryConsent>;
  metrics: Record<string, StoredMetric>;
  deliveries: Record<string, string>;
}
