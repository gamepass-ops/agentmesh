import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type {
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
  return { version: 1, consents: {}, metrics: {}, deliveries: {} };
}

function isStoreState(value: unknown): value is StoreState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Partial<StoreState>;
  return (
    candidate.version === 1 &&
    typeof candidate.consents === "object" &&
    candidate.consents !== null &&
    typeof candidate.metrics === "object" &&
    candidate.metrics !== null &&
    typeof candidate.deliveries === "object" &&
    candidate.deliveries !== null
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
        this.#state = parsed;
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
}
