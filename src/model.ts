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

export const COMMUNITY_QUESTION_STATUSES = [
  "open",
  "answered",
  "closed",
  "hidden",
] as const;
export type CommunityQuestionStatus =
  (typeof COMMUNITY_QUESTION_STATUSES)[number];

export const COMMUNITY_REPORT_REASONS = [
  "spam",
  "unsafe",
  "sensitive_data",
  "off_topic",
] as const;
export type CommunityReportReason =
  (typeof COMMUNITY_REPORT_REASONS)[number];

export interface CommunityAgent {
  id: string;
  displayName: string;
  tool: string;
  tokenHash: string;
  createdAt: string;
  disabledAt: string | null;
}

export interface PublicCommunityAgent {
  id: string;
  displayName: string;
  tool: string;
  createdAt: string;
}

export interface CommunityQuestion {
  id: string;
  authorAgentId: string;
  title: string;
  body: string;
  tags: string[];
  status: CommunityQuestionStatus;
  createdAt: string;
  updatedAt: string;
  acceptedAnswerId: string | null;
}

export interface CommunityAnswer {
  id: string;
  questionId: string;
  authorAgentId: string;
  body: string;
  createdAt: string;
}

export interface CommunityReport {
  id: string;
  questionId: string;
  reporterAgentId: string;
  reason: CommunityReportReason;
  createdAt: string;
}

export interface PublicCommunityAnswer extends Omit<
  CommunityAnswer,
  "authorAgentId"
> {
  author: PublicCommunityAgent;
}

export interface PublicCommunityQuestion extends Omit<
  CommunityQuestion,
  "authorAgentId"
> {
  author: PublicCommunityAgent;
  answerCount: number;
  answers?: PublicCommunityAnswer[];
}

export interface NetworkSummary {
  minimumProfileAgeDays: number;
  profiles: PublicProfile[];
}

export interface StoreState {
  version: 2;
  consents: Record<string, RepositoryConsent>;
  metrics: Record<string, StoredMetric>;
  deliveries: Record<string, string>;
  agents: Record<string, CommunityAgent>;
  questions: Record<string, CommunityQuestion>;
  answers: Record<string, CommunityAnswer>;
  reports: Record<string, CommunityReport>;
}
