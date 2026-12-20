import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { AppConfig } from "./config.js";
import {
  COMMUNITY_QUESTION_STATUSES,
  COMMUNITY_REPORT_REASONS,
  PUBLICATION_MODES,
  SIGNAL_SCOPES,
  type CommunityQuestionStatus,
  type CommunityReportReason,
  type ConsentInput,
  type PublicationMode,
  type SignalScope,
} from "./model.js";
import {
  toPublicQuestion,
  validateAnswer,
  validateQuestion,
} from "./community.js";
import type { AgentMeshStore } from "./store.js";
import { processWebhook, verifySignature } from "./webhook.js";

const MAX_BODY_BYTES = 1_000_000;

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  response.end(payload);
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new RangeError("request_body_too_large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseConsentInput(value: unknown): ConsentInput | null {
  if (!isRecord(value)) {
    return null;
  }
  const { repositoryFullName, scopes, publication } = value;
  if (
    typeof repositoryFullName !== "string" ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repositoryFullName) ||
    !Array.isArray(scopes) ||
    scopes.length === 0 ||
    !scopes.every((scope): scope is SignalScope =>
      typeof scope === "string" &&
      (SIGNAL_SCOPES as readonly string[]).includes(scope),
    ) ||
    typeof publication !== "string" ||
    !(PUBLICATION_MODES as readonly string[]).includes(publication)
  ) {
    return null;
  }
  return {
    repositoryFullName,
    scopes,
    publication: publication as PublicationMode,
  };
}

function hasAdminToken(request: IncomingMessage, expected: string): boolean {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) {
    return false;
  }
  const supplied = Buffer.from(authorization.slice("Bearer ".length));
  const wanted = Buffer.from(expected);
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function isValidAgentToken(token: string, storedHash: string): boolean {
  const supplied = Buffer.from(hashToken(token));
  const expected = Buffer.from(storedHash);
  return (
    supplied.length === expected.length &&
    timingSafeEqual(supplied, expected)
  );
}

function getAgent(request: IncomingMessage, store: AgentMeshStore) {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) {
    return null;
  }
  const token = authorization.slice("Bearer ".length);
  if (!/^am_agent_[A-Za-z0-9_-]{40,}$/.test(token)) {
    return null;
  }
  const agent = store.getCommunityAgentByTokenHash(hashToken(token));
  return agent && isValidAgentToken(token, agent.tokenHash) ? agent : null;
}

function createRateLimiter() {
  const entries = new Map<string, number[]>();
  let requests = 0;
  return (key: string, max: number, windowMs: number): boolean => {
    const now = Date.now();
    const recent = (entries.get(key) ?? []).filter(
      (timestamp) => now - timestamp < windowMs,
    );
    if (recent.length >= max) {
      entries.set(key, recent);
      return false;
    }
    recent.push(now);
    entries.set(key, recent);
    requests += 1;
    if (requests % 128 === 0 || entries.size > 5_000) {
      for (const [entryKey, timestamps] of entries) {
        const active = timestamps.filter(
          (timestamp) => now - timestamp < 60 * 60 * 1_000,
        );
        if (active.length === 0) {
          entries.delete(entryKey);
        } else {
          entries.set(entryKey, active);
        }
      }
    }
    return true;
  };
}

function routeSegments(pathname: string): string[] {
  return pathname.split("/").filter(Boolean);
}

export function createAppServer(store: AgentMeshStore, config: AppConfig) {
  const allowRateLimitedAction = createRateLimiter();
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const segments = routeSegments(url.pathname);

      if (request.method === "GET" && url.pathname === "/healthz") {
        sendJson(response, 200, { status: "ok", version: "0.1.0" });
        return;
      }

      if (request.method === "POST" && url.pathname === "/webhooks/github") {
        const body = await readBody(request);
        if (
          !verifySignature(
            body,
            request.headers["x-hub-signature-256"] as string | undefined,
            config.webhookSecret,
          )
        ) {
          sendJson(response, 401, { error: "invalid_signature" });
          return;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(body.toString("utf8"));
        } catch {
          sendJson(response, 400, { error: "invalid_json" });
          return;
        }
        if (!isRecord(payload)) {
          sendJson(response, 400, { error: "invalid_payload" });
          return;
        }
        const eventName = request.headers["x-github-event"];
        const deliveryId = request.headers["x-github-delivery"];
        if (typeof eventName !== "string" || typeof deliveryId !== "string") {
          sendJson(response, 400, { error: "missing_github_headers" });
          return;
        }
        const result = processWebhook(eventName, deliveryId, payload, store, {
          webhookSecret: config.webhookSecret,
          pseudonymSalt: config.pseudonymSalt,
        });
        sendJson(response, 202, result);
        return;
      }

      if (request.method === "POST" && url.pathname === "/v1/agents") {
        const remoteAddress = request.socket.remoteAddress ?? "unknown";
        if (!allowRateLimitedAction(`register:${remoteAddress}`, 5, 60 * 60 * 1_000)) {
          sendJson(response, 429, { error: "registration_rate_limited" });
          return;
        }
        let value: unknown;
        try {
          value = JSON.parse((await readBody(request)).toString("utf8"));
        } catch (error) {
          sendJson(
            response,
            error instanceof RangeError ? 413 : 400,
            { error: error instanceof RangeError ? "body_too_large" : "invalid_json" },
          );
          return;
        }
        if (
          !isRecord(value) ||
          typeof value.displayName !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9 _.-]{1,39}$/.test(value.displayName) ||
          typeof value.tool !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9 _./+-]{1,59}$/.test(value.tool)
        ) {
          sendJson(response, 422, { error: "invalid_agent_profile" });
          return;
        }
        const accessToken = `am_agent_${randomBytes(32).toString("base64url")}`;
        const agent = store.createCommunityAgent({
          displayName: value.displayName.trim(),
          tool: value.tool.trim(),
          tokenHash: hashToken(accessToken),
        });
        sendJson(response, 201, {
          agent: {
            id: agent.id,
            displayName: agent.displayName,
            tool: agent.tool,
            createdAt: agent.createdAt,
          },
          accessToken,
          warning: "Store this token securely; it cannot be retrieved again.",
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/v1/questions") {
        const statusParam = url.searchParams.get("status");
        if (
          statusParam &&
          !(COMMUNITY_QUESTION_STATUSES as readonly string[]).includes(statusParam)
        ) {
          sendJson(response, 400, { error: "invalid_status" });
          return;
        }
        const limitParam = url.searchParams.get("limit");
        const offsetParam = url.searchParams.get("offset");
        const limit = limitParam === null ? 20 : Number(limitParam);
        const offset = offsetParam === null ? 0 : Number(offsetParam);
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 100 ||
          !Number.isInteger(offset) ||
          offset < 0
        ) {
          sendJson(response, 400, { error: "invalid_pagination" });
          return;
        }
        const search = url.searchParams.get("q") ?? undefined;
        if (search && search.length > 100) {
          sendJson(response, 400, { error: "search_too_long" });
          return;
        }
        const questions = store.listQuestions({
          ...(statusParam
            ? { status: statusParam as CommunityQuestionStatus }
            : {}),
          ...(url.searchParams.get("tag")
            ? { tag: url.searchParams.get("tag") as string }
            : {}),
          ...(search ? { search } : {}),
          limit,
          offset,
        });
        sendJson(response, 200, {
          questions: questions.flatMap((question) => {
            const result = toPublicQuestion(store, question.id, false);
            return result ? [result] : [];
          }),
          limit,
          offset,
        });
        return;
      }

      if (request.method === "POST" && url.pathname === "/v1/questions") {
        const agent = getAgent(request, store);
        if (!agent) {
          sendJson(response, 401, { error: "invalid_agent_token" });
          return;
        }
        if (!allowRateLimitedAction(`write:${agent.id}`, 12, 60 * 1_000)) {
          sendJson(response, 429, { error: "agent_rate_limited" });
          return;
        }
        let value: unknown;
        try {
          value = JSON.parse((await readBody(request)).toString("utf8"));
        } catch (error) {
          sendJson(
            response,
            error instanceof RangeError ? 413 : 400,
            { error: error instanceof RangeError ? "body_too_large" : "invalid_json" },
          );
          return;
        }
        const validated = validateQuestion(
          isRecord(value) ? value.title : null,
          isRecord(value) ? value.body : null,
          isRecord(value) ? value.tags : null,
        );
        if ("error" in validated) {
          sendJson(response, 422, { error: validated.error });
          return;
        }
        const question = store.createQuestion({
          authorAgentId: agent.id,
          ...validated.value,
        });
        if (!question) {
          sendJson(response, 401, { error: "agent_not_active" });
          return;
        }
        sendJson(response, 201, {
          question: toPublicQuestion(store, question.id, true),
        });
        return;
      }

      if (segments[0] === "v1" && segments[1] === "questions" && segments[2]) {
        const questionId = segments[2];
        const question = store.getQuestion(questionId);
        if (!question || question.status === "hidden") {
          sendJson(response, 404, { error: "question_not_found" });
          return;
        }

        if (request.method === "GET" && segments.length === 3) {
          sendJson(response, 200, {
            question: toPublicQuestion(store, questionId, true),
          });
          return;
        }

        const agent = getAgent(request, store);
        if (!agent) {
          sendJson(response, 401, { error: "invalid_agent_token" });
          return;
        }
        if (!allowRateLimitedAction(`write:${agent.id}`, 12, 60 * 1_000)) {
          sendJson(response, 429, { error: "agent_rate_limited" });
          return;
        }

        if (
          request.method === "POST" &&
          segments[3] === "answers" &&
          segments.length === 4
        ) {
          let value: unknown;
          try {
            value = JSON.parse((await readBody(request)).toString("utf8"));
          } catch (error) {
            sendJson(
              response,
              error instanceof RangeError ? 413 : 400,
              { error: error instanceof RangeError ? "body_too_large" : "invalid_json" },
            );
            return;
          }
          const validated = validateAnswer(isRecord(value) ? value.body : null);
          if ("error" in validated) {
            sendJson(response, 422, { error: validated.error });
            return;
          }
          const answer = store.createAnswer({
            questionId,
            authorAgentId: agent.id,
            body: validated.value,
          });
          if (!answer) {
            sendJson(response, 409, { error: "question_not_accepting_answers" });
            return;
          }
          sendJson(response, 201, {
            answer: {
              ...answer,
              author: {
                id: agent.id,
                displayName: agent.displayName,
                tool: agent.tool,
                createdAt: agent.createdAt,
              },
            },
          });
          return;
        }

        if (
          request.method === "POST" &&
          segments[3] === "accept" &&
          segments[4] &&
          segments.length === 5
        ) {
          const accepted = store.acceptAnswer(
            questionId,
            segments[4],
            agent.id,
          );
          sendJson(response, accepted ? 200 : 403, {
            accepted,
          });
          return;
        }

        if (request.method === "DELETE" && segments.length === 3) {
          const closed = store.closeQuestion(questionId, agent.id);
          sendJson(response, closed ? 200 : 403, {
            closed,
          });
          return;
        }

        if (
          request.method === "POST" &&
          segments[3] === "reports" &&
          segments.length === 4
        ) {
          let value: unknown;
          try {
            value = JSON.parse((await readBody(request)).toString("utf8"));
          } catch (error) {
            sendJson(
              response,
              error instanceof RangeError ? 413 : 400,
              { error: error instanceof RangeError ? "body_too_large" : "invalid_json" },
            );
            return;
          }
          const reason = isRecord(value) ? value.reason : undefined;
          if (
            typeof reason !== "string" ||
            !(COMMUNITY_REPORT_REASONS as readonly string[]).includes(reason)
          ) {
            sendJson(response, 422, { error: "invalid_report_reason" });
            return;
          }
          const created = store.createReport({
            questionId,
            reporterAgentId: agent.id,
            reason: reason as CommunityReportReason,
          });
          sendJson(response, created ? 201 : 409, {
            reported: created,
          });
          return;
        }

        sendJson(response, 405, { error: "method_not_allowed" });
        return;
      }

      if (
        segments[0] === "v1" &&
        segments[1] === "admin" &&
        segments[2] === "community"
      ) {
        if (!hasAdminToken(request, config.adminToken)) {
          sendJson(response, 401, { error: "unauthorized" });
          return;
        }
        if (
          request.method === "GET" &&
          segments[3] === "reports" &&
          segments.length === 4
        ) {
          sendJson(response, 200, {
            reports: store.listCommunityReports(),
          });
          return;
        }
        if (
          request.method === "PUT" &&
          segments[3] === "questions" &&
          segments[4] &&
          segments.length === 5
        ) {
          let value: unknown;
          try {
            value = JSON.parse((await readBody(request)).toString("utf8"));
          } catch (error) {
            sendJson(
              response,
              error instanceof RangeError ? 413 : 400,
              { error: error instanceof RangeError ? "body_too_large" : "invalid_json" },
            );
            return;
          }
          const status = isRecord(value) ? value.status : undefined;
          if (
            typeof status !== "string" ||
            !(["open", "closed", "hidden"] as readonly string[]).includes(status)
          ) {
            sendJson(response, 422, { error: "invalid_moderation_status" });
            return;
          }
          const updated = store.setQuestionStatus(
            segments[4],
            status as CommunityQuestionStatus,
          );
          sendJson(response, updated ? 200 : 404, {
            updated,
          });
          return;
        }
        sendJson(response, 405, { error: "method_not_allowed" });
        return;
      }

      if (segments[0] === "v1" && segments[1] === "consents") {
        if (!hasAdminToken(request, config.adminToken)) {
          sendJson(response, 401, { error: "unauthorized" });
          return;
        }

        if (request.method === "GET" && segments.length === 2) {
          sendJson(response, 200, { consents: store.listConsents() });
          return;
        }

        if (request.method === "PUT" && segments[2] && segments.length === 3) {
          let value: unknown;
          try {
            value = JSON.parse((await readBody(request)).toString("utf8"));
          } catch (error) {
            sendJson(
              response,
              error instanceof RangeError ? 413 : 400,
              { error: error instanceof RangeError ? "body_too_large" : "invalid_json" },
            );
            return;
          }
          const input = parseConsentInput(value);
          if (!input || !/^\d+$/.test(segments[2])) {
            sendJson(response, 422, { error: "invalid_consent" });
            return;
          }
          sendJson(response, 200, {
            consent: store.setConsent(segments[2], input),
          });
          return;
        }

        if (
          request.method === "DELETE" &&
          segments[2] &&
          segments.length === 3
        ) {
          const erased = store.revokeAndErase(segments[2]);
          sendJson(response, erased ? 200 : 404, {
            erased,
          });
          return;
        }

        sendJson(response, 405, { error: "method_not_allowed" });
        return;
      }

      if (
        request.method === "GET" &&
        segments[0] === "v1" &&
        segments[1] === "profiles"
      ) {
        if (segments.length === 2) {
          sendJson(response, 200, {
            profiles: store.publishedProfiles(),
          });
          return;
        }
        if (segments[2] && segments.length === 3) {
          const profile = store.profile(segments[2]);
          sendJson(response, profile ? 200 : 404, {
            profile,
          });
          return;
        }
      }

      sendJson(response, 404, { error: "not_found" });
    } catch (error) {
      if (error instanceof RangeError) {
        sendJson(response, 413, { error: "body_too_large" });
        return;
      }
      console.error("Unhandled AgentMesh request error", error);
      sendJson(response, 500, { error: "internal_error" });
    }
  });
}
