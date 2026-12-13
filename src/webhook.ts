import { createHmac, timingSafeEqual } from "node:crypto";
import { pseudonymize, deriveWebhook } from "./privacy.js";
import type { AgentMeshStore } from "./store.js";

export interface WebhookConfig {
  webhookSecret: string;
  pseudonymSalt: string;
}

export interface WebhookResult {
  status: "accepted" | "duplicate" | "ignored";
  reason?: string;
  metricCount: number;
}

export function verifySignature(
  body: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!signature || !signature.startsWith("sha256=")) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  const actual = signature.slice("sha256=".length);
  if (actual.length !== expected.length || !/^[a-f0-9]+$/i.test(actual)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

export function processWebhook(
  eventName: string,
  deliveryId: string,
  payload: Record<string, unknown>,
  store: AgentMeshStore,
  config: WebhookConfig,
): WebhookResult {
  const repository =
    typeof payload.repository === "object" &&
    payload.repository !== null &&
    !Array.isArray(payload.repository)
      ? (payload.repository as Record<string, unknown>)
      : null;
  const rawRepositoryId = repository?.id;
  if (typeof rawRepositoryId !== "string" && typeof rawRepositoryId !== "number") {
    return { status: "ignored", reason: "repository_not_found", metricCount: 0 };
  }

  const repositoryId = String(rawRepositoryId);
  const consent = store.getConsent(repositoryId);
  if (!consent) {
    return { status: "ignored", reason: "repository_not_consented", metricCount: 0 };
  }

  const derived = deriveWebhook(
    eventName,
    payload,
    consent,
    config.pseudonymSalt,
  );
  if (!derived) {
    return { status: "ignored", reason: "payload_mismatch", metricCount: 0 };
  }

  store.updateRepositoryMetadata(
    repositoryId,
    derived.repositoryFullName,
    derived.visibility,
  );
  const deliveryHash = pseudonymize(deliveryId, config.webhookSecret);
  const result = store.recordDelivery(deliveryHash, derived.metrics);
  return result.accepted
    ? {
        status: "accepted",
        metricCount: result.metricCount,
      }
    : { status: "duplicate", metricCount: 0 };
}
