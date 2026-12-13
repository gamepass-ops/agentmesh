import { createHmac } from "node:crypto";
import type {
  DerivedMetric,
  MetricOutcome,
  RepositoryConsent,
  SignalScope,
} from "./model.js";

export function pseudonymize(value: string, salt: string): string {
  return createHmac("sha256", salt).update(value).digest("hex").slice(0, 32);
}

export function redactSecret(value: string): string {
  return createHmac("sha256", "redaction-label").update(value).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function repository(payload: Record<string, unknown>): Record<string, unknown> | null {
  return isRecord(payload.repository) ? payload.repository : null;
}

function profileId(payload: Record<string, unknown>, salt: string): string | null {
  if (!isRecord(payload.sender)) {
    return null;
  }

  const id = payload.sender.id;
  if (typeof id !== "number" && typeof id !== "string") {
    return null;
  }

  return pseudonymize(String(id), salt);
}

function hasScope(consent: RepositoryConsent, scope: SignalScope): boolean {
  return consent.scopes.includes(scope);
}

function day(timestamp: unknown): string {
  const date =
    typeof timestamp === "string" ? new Date(timestamp) : new Date();
  const iso = Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  return iso.slice(0, 10);
}

function workflowOutcome(value: unknown): MetricOutcome | null {
  const allowed: MetricOutcome[] = [
    "success",
    "failure",
    "cancelled",
    "timed_out",
    "action_required",
  ];
  return typeof value === "string" && allowed.includes(value as MetricOutcome)
    ? (value as MetricOutcome)
    : null;
}

export interface DerivedWebhook {
  repositoryId: string;
  repositoryFullName: string | null;
  visibility: "public" | "private";
  metrics: DerivedMetric[];
}

export function deriveWebhook(
  eventName: string,
  payload: Record<string, unknown>,
  consent: RepositoryConsent,
  pseudonymSalt: string,
): DerivedWebhook | null {
  const repo = repository(payload);
  if (!repo || (typeof repo.id !== "number" && typeof repo.id !== "string")) {
    return null;
  }

  const repositoryId = String(repo.id);
  if (repositoryId !== consent.repositoryId) {
    return null;
  }

  const profile = profileId(payload, pseudonymSalt);
  const fullName =
    typeof repo.full_name === "string" ? repo.full_name : null;
  const visibility = repo.private === true ? "private" : "public";
  const metrics: DerivedMetric[] = [];

  if (!profile) {
    return { repositoryId, repositoryFullName: fullName, visibility, metrics };
  }

  if (eventName === "push" && hasScope(consent, "commit_activity")) {
    const commits = Array.isArray(payload.commits) ? payload.commits.length : 0;
    if (commits > 0) {
      metrics.push({
        repositoryId,
        profileId: profile,
        day: day(payload.created_at),
        kind: "commit",
        outcome: "neutral",
        count: Math.min(commits, 10_000),
      });
    }
  }

  if (
    eventName === "pull_request" &&
    hasScope(consent, "pull_request_outcomes") &&
    isRecord(payload.pull_request)
  ) {
    const action = payload.action;
    const merged = payload.pull_request.merged === true;
    if (
      action === "opened" ||
      (action === "closed" && merged) ||
      (action === "closed" && !merged)
    ) {
      metrics.push({
        repositoryId,
        profileId: profile,
        day: day(payload.pull_request.updated_at),
        kind:
          action === "opened"
            ? "pull_request_opened"
            : merged
              ? "pull_request_merged"
              : "pull_request_closed",
        outcome: "neutral",
        count: 1,
      });
    }
  }

  if (
    eventName === "workflow_run" &&
    payload.action === "completed" &&
    hasScope(consent, "workflow_outcomes") &&
    isRecord(payload.workflow_run)
  ) {
    const outcome = workflowOutcome(payload.workflow_run.conclusion);
    if (outcome) {
      metrics.push({
        repositoryId,
        profileId: profile,
        day: day(payload.workflow_run.updated_at),
        kind: "workflow_run",
        outcome,
        count: 1,
      });
    }
  }

  return { repositoryId, repositoryFullName: fullName, visibility, metrics };
}
