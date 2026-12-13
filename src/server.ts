import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { AppConfig } from "./config.js";
import {
  PUBLICATION_MODES,
  SIGNAL_SCOPES,
  type ConsentInput,
  type PublicationMode,
  type SignalScope,
} from "./model.js";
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

function routeSegments(pathname: string): string[] {
  return pathname.split("/").filter(Boolean);
}

export function createAppServer(store: AgentMeshStore, config: AppConfig) {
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
