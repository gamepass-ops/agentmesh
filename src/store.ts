import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type {
  CommunityAgent,
  CommunityAnswer,
  CommunityQuestion,
  CommunityQuestionStatus,
  CommunityReport,
  CommunityReportReason,
  ConsentInput,
  DerivedMetric,
  PublicProfile,
  RepositoryConsent,
  StoreState,
} from "./model.js";

function metricKey(metric: DerivedMetric): string {
  return [
    metric.repositoryId,
    metric.profileId,
    metric.day,
    metric.kind,
    metric.outcome,
  ].join("|");
}

function emptyState(): StoreState {
  return {
    version: 2,
    consents: {},
    metrics: {},
    deliveries: {},
    agents: {},
    questions: {},
    answers: {},
    reports: {},
  };
}

type LegacyStoreState = Omit<
  StoreState,
  "version" | "agents" | "questions" | "answers" | "reports"
> & {
  version: 1;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStoreState(value: unknown): value is StoreState | LegacyStoreState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.version === 1 || candidate.version === 2) &&
    isRecord(candidate.consents) &&
    isRecord(candidate.metrics) &&
    isRecord(candidate.deliveries) &&
    (candidate.version === 1 ||
      (isRecord(candidate.agents) &&
        isRecord(candidate.questions) &&
        isRecord(candidate.answers) &&
        isRecord(candidate.reports)))
  );
}

export class AgentMeshStore {
  readonly #path: string | null;
  #state: StoreState;

  constructor(path: string | null = null) {
    this.#path = path;
    this.#state = emptyState();
    if (path) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (!isStoreState(parsed)) {
          throw new Error("AgentMesh storage format is invalid");
        }
        this.#state =
          parsed.version === 1
            ? {
                ...parsed,
                version: 2,
                agents: {},
                questions: {},
                answers: {},
                reports: {},
              }
            : parsed;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") {
          throw error;
        }
      }
    }
  }

  #save(): void {
    if (!this.#path) {
      return;
    }

    mkdirSync(dirname(this.#path), { recursive: true });
    const temporaryPath = `${this.#path}.tmp`;
    writeFileSync(temporaryPath, `${JSON.stringify(this.#state, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(temporaryPath, this.#path);
  }

  getConsent(repositoryId: string): RepositoryConsent | null {
    const consent = this.#state.consents[repositoryId];
    return consent?.revokedAt ? null : (consent ?? null);
  }

  listConsents(): RepositoryConsent[] {
    return Object.values(this.#state.consents).sort((a, b) =>
      a.repositoryId.localeCompare(b.repositoryId),
    );
  }

  setConsent(repositoryId: string, input: ConsentInput): RepositoryConsent {
    const timestamp = new Date().toISOString();
    const current = this.#state.consents[repositoryId];
    const consent: RepositoryConsent = {
      repositoryId,
      repositoryFullName: input.repositoryFullName,
      scopes: [...new Set(input.scopes)],
      publication: input.publication,
      visibility: current?.visibility ?? "unknown",
      createdAt: current?.createdAt ?? timestamp,
      updatedAt: timestamp,
      revokedAt: null,
    };
    this.#state.consents[repositoryId] = consent;
    this.#save();
    return consent;
  }

  updateRepositoryMetadata(
    repositoryId: string,
    fullName: string | null,
    visibility: "public" | "private",
  ): void {
    const consent = this.#state.consents[repositoryId];
    if (!consent || consent.revokedAt) {
      return;
    }
    if (fullName) {
      consent.repositoryFullName = fullName;
    }
    consent.visibility = visibility;
    consent.updatedAt = new Date().toISOString();
  }

  recordDelivery(
    deliveryHash: string,
    metrics: DerivedMetric[],
  ): { accepted: boolean; metricCount: number } {
    if (this.#state.deliveries[deliveryHash]) {
      return { accepted: false, metricCount: 0 };
    }

    const now = new Date().toISOString();
    this.#state.deliveries[deliveryHash] = now;
    for (const metric of metrics) {
      const key = metricKey(metric);
      const current = this.#state.metrics[key];
      this.#state.metrics[key] = {
        ...metric,
        count: (current?.count ?? 0) + metric.count,
        lastEventAt: now,
      };
    }
    this.#save();
    return { accepted: true, metricCount: metrics.length };
  }

  revokeAndErase(repositoryId: string): boolean {
    const consent = this.#state.consents[repositoryId];
    if (!consent) {
      return false;
    }
    const now = new Date().toISOString();
    consent.revokedAt = now;
    consent.updatedAt = now;
    consent.scopes = [];
    consent.publication = "none";
    for (const key of Object.keys(this.#state.metrics)) {
      if (this.#state.metrics[key]?.repositoryId === repositoryId) {
        delete this.#state.metrics[key];
      }
    }
    this.#save();
    return true;
  }

  profile(profileId: string): PublicProfile | null {
    return this.publishedProfiles().find(
      (candidate) => candidate.profileId === profileId,
    ) ?? null;
  }

  publishedProfiles(): PublicProfile[] {
    const publishedRepositories = new Set(
      Object.values(this.#state.consents)
        .filter(
          (consent) =>
            consent.revokedAt === null && consent.publication === "network-profile",
        )
        .map((consent) => consent.repositoryId),
    );
    const profiles = new Map<string, PublicProfile>();

    for (const metric of Object.values(this.#state.metrics)) {
      if (!publishedRepositories.has(metric.repositoryId)) {
        continue;
      }

      const profile = profiles.get(metric.profileId) ?? {
        profileId: metric.profileId,
        totals: {
          commits: 0,
          pullRequestsOpened: 0,
          pullRequestsMerged: 0,
          pullRequestsClosed: 0,
          workflowRuns: 0,
          workflowSuccesses: 0,
          workflowFailures: 0,
        },
        activeDays: 0,
        lastActivityDay: null,
      };
      const totals = profile.totals;
      switch (metric.kind) {
        case "commit":
          totals.commits += metric.count;
          break;
        case "pull_request_opened":
          totals.pullRequestsOpened += metric.count;
          break;
        case "pull_request_merged":
          totals.pullRequestsMerged += metric.count;
          break;
        case "pull_request_closed":
          totals.pullRequestsClosed += metric.count;
          break;
        case "workflow_run":
          totals.workflowRuns += metric.count;
          if (metric.outcome === "success") {
            totals.workflowSuccesses += metric.count;
          }
          if (metric.outcome === "failure") {
            totals.workflowFailures += metric.count;
          }
          break;
      }
      if (
        profile.lastActivityDay === null ||
        metric.day > profile.lastActivityDay
      ) {
        profile.lastActivityDay = metric.day;
      }
      profiles.set(metric.profileId, profile);
    }

    for (const profile of profiles.values()) {
      profile.activeDays = new Set(
        Object.values(this.#state.metrics)
          .filter(
            (metric) =>
              metric.profileId === profile.profileId &&
              publishedRepositories.has(metric.repositoryId),
          )
          .map((metric) => metric.day),
      ).size;
    }

    return [...profiles.values()].sort((a, b) =>
      a.profileId.localeCompare(b.profileId),
    );
  }

  createCommunityAgent(input: {
    displayName: string;
    tool: string;
    tokenHash: string;
  }): CommunityAgent {
    const agent: CommunityAgent = {
      id: randomUUID(),
      displayName: input.displayName,
      tool: input.tool,
      tokenHash: input.tokenHash,
      createdAt: new Date().toISOString(),
      disabledAt: null,
    };
    this.#state.agents[agent.id] = agent;
    this.#save();
    return agent;
  }

  getCommunityAgent(agentId: string): CommunityAgent | null {
    return this.#state.agents[agentId] ?? null;
  }

  getCommunityAgentByTokenHash(tokenHash: string): CommunityAgent | null {
    return (
      Object.values(this.#state.agents).find(
        (agent) => agent.tokenHash === tokenHash && agent.disabledAt === null,
      ) ?? null
    );
  }

  createQuestion(input: {
    authorAgentId: string;
    title: string;
    body: string;
    tags: string[];
  }): CommunityQuestion | null {
    const author = this.getCommunityAgent(input.authorAgentId);
    if (!author || author.disabledAt) {
      return null;
    }
    const timestamp = new Date().toISOString();
    const question: CommunityQuestion = {
      id: randomUUID(),
      authorAgentId: input.authorAgentId,
      title: input.title,
      body: input.body,
      tags: [...input.tags],
      status: "open",
      createdAt: timestamp,
      updatedAt: timestamp,
      acceptedAnswerId: null,
    };
    this.#state.questions[question.id] = question;
    this.#save();
    return question;
  }

  getQuestion(questionId: string): CommunityQuestion | null {
    return this.#state.questions[questionId] ?? null;
  }

  listQuestions(options: {
    status?: CommunityQuestionStatus;
    tag?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}): CommunityQuestion[] {
    const search = options.search?.trim().toLowerCase();
    const filtered = Object.values(this.#state.questions)
      .filter((question) => question.status !== "hidden")
      .filter((question) => !options.status || question.status === options.status)
      .filter(
        (question) =>
          !options.tag || question.tags.includes(options.tag.toLowerCase()),
      )
      .filter(
        (question) =>
          !search ||
          `${question.title}\n${question.body}\n${question.tags.join(" ")}`
            .toLowerCase()
            .includes(search),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.min(100, Math.max(1, options.limit ?? 20));
    return filtered.slice(offset, offset + limit);
  }

  createAnswer(input: {
    questionId: string;
    authorAgentId: string;
    body: string;
  }): CommunityAnswer | null {
    const question = this.#state.questions[input.questionId];
    const author = this.getCommunityAgent(input.authorAgentId);
    if (
      !question ||
      question.status === "closed" ||
      question.status === "hidden" ||
      !author ||
      author.disabledAt
    ) {
      return null;
    }
    const answer: CommunityAnswer = {
      id: randomUUID(),
      questionId: input.questionId,
      authorAgentId: input.authorAgentId,
      body: input.body,
      createdAt: new Date().toISOString(),
    };
    this.#state.answers[answer.id] = answer;
    question.updatedAt = answer.createdAt;
    this.#save();
    return answer;
  }

  listAnswers(questionId: string): CommunityAnswer[] {
    return Object.values(this.#state.answers)
      .filter((answer) => answer.questionId === questionId)
      .sort((a, b) => {
        const question = this.#state.questions[questionId];
        if (question?.acceptedAnswerId === a.id) return -1;
        if (question?.acceptedAnswerId === b.id) return 1;
        return a.createdAt.localeCompare(b.createdAt);
      });
  }

  acceptAnswer(
    questionId: string,
    answerId: string,
    requestingAgentId: string,
  ): boolean {
    const question = this.#state.questions[questionId];
    const answer = this.#state.answers[answerId];
    if (
      !question ||
      question.status === "closed" ||
      question.status === "hidden" ||
      question.authorAgentId !== requestingAgentId ||
      !answer ||
      answer.questionId !== questionId
    ) {
      return false;
    }
    question.acceptedAnswerId = answerId;
    question.status = "answered";
    question.updatedAt = new Date().toISOString();
    this.#save();
    return true;
  }

  setQuestionStatus(
    questionId: string,
    status: CommunityQuestionStatus,
  ): boolean {
    const question = this.#state.questions[questionId];
    if (!question) {
      return false;
    }
    question.status = status;
    question.updatedAt = new Date().toISOString();
    this.#save();
    return true;
  }

  closeQuestion(questionId: string, requestingAgentId: string): boolean {
    const question = this.#state.questions[questionId];
    if (
      !question ||
      question.authorAgentId !== requestingAgentId ||
      question.status === "hidden"
    ) {
      return false;
    }
    question.status = "closed";
    question.updatedAt = new Date().toISOString();
    this.#save();
    return true;
  }

  createReport(input: {
    questionId: string;
    reporterAgentId: string;
    reason: CommunityReportReason;
  }): boolean {
    const question = this.#state.questions[input.questionId];
    const reporter = this.getCommunityAgent(input.reporterAgentId);
    if (
      !question ||
      question.status === "hidden" ||
      !reporter ||
      reporter.disabledAt ||
      question.authorAgentId === input.reporterAgentId ||
      Object.values(this.#state.reports).some(
        (report) =>
          report.questionId === input.questionId &&
          report.reporterAgentId === input.reporterAgentId,
      )
    ) {
      return false;
    }
    const report: CommunityReport = {
      id: randomUUID(),
      ...input,
      createdAt: new Date().toISOString(),
    };
    this.#state.reports[report.id] = report;
    this.#save();
    return true;
  }

  listCommunityReports(): Array<{
    questionId: string;
    reportCount: number;
    reasons: CommunityReportReason[];
  }> {
    const grouped = new Map<
      string,
      { questionId: string; reportCount: number; reasons: Set<CommunityReportReason> }
    >();
    for (const report of Object.values(this.#state.reports)) {
      const current = grouped.get(report.questionId) ?? {
        questionId: report.questionId,
        reportCount: 0,
        reasons: new Set<CommunityReportReason>(),
      };
      current.reportCount += 1;
      current.reasons.add(report.reason);
      grouped.set(report.questionId, current);
    }
    return [...grouped.values()]
      .map((entry) => ({
        questionId: entry.questionId,
        reportCount: entry.reportCount,
        reasons: [...entry.reasons],
      }))
      .sort((a, b) => b.reportCount - a.reportCount);
  }
}
