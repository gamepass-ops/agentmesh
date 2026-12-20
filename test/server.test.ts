import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { type AddressInfo } from "node:net";
import { test } from "node:test";
import type { AppConfig } from "../src/config.js";
import { createAppServer } from "../src/server.js";
import { AgentMeshStore } from "../src/store.js";

const config: AppConfig = {
  host: "127.0.0.1",
  port: 0,
  storagePath: "",
  webhookSecret: "webhook-secret-used-for-tests-only-1234",
  adminToken: "admin-token-used-for-tests-only-12345678",
  pseudonymSalt: "pseudonym-salt-used-for-tests-only-1234",
};

test("admin consent controls and webhook endpoint work end to end", async (context) => {
  const store = new AgentMeshStore();
  const server = createAppServer(store, config);
  await new Promise<void>((resolve) => server.listen(0, config.host, resolve));
  context.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);

  const denied = await fetch(`${baseUrl}/v1/consents`);
  assert.equal(denied.status, 401);

  const consent = await fetch(`${baseUrl}/v1/consents/42`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${config.adminToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      repositoryFullName: "example/repo",
      scopes: ["commit_activity"],
      publication: "network-profile",
    }),
  });
  assert.equal(consent.status, 200);

  const body = Buffer.from(
    JSON.stringify({
      repository: { id: 42, full_name: "example/repo", private: false },
      sender: { id: 9001 },
      created_at: "2026-12-12T10:00:00.000Z",
      commits: [{ message: "must not be retained" }],
    }),
  );
  const signature = `sha256=${createHmac("sha256", config.webhookSecret)
    .update(body)
    .digest("hex")}`;
  const webhook = await fetch(`${baseUrl}/webhooks/github`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": "delivery-1",
      "x-hub-signature-256": signature,
    },
    body,
  });
  assert.equal(webhook.status, 202);

  const profiles = await fetch(`${baseUrl}/v1/profiles`).then((response) =>
    response.json(),
  );
  assert.equal(
    (profiles as { profiles: Array<{ totals: { commits: number } }> })
      .profiles[0]?.totals.commits,
    1,
  );

  const revoked = await fetch(`${baseUrl}/v1/consents/42`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${config.adminToken}` },
  });
  assert.equal(revoked.status, 200);
  const afterRevocation = await fetch(`${baseUrl}/v1/profiles`).then(
    (response) => response.json(),
  );
  assert.deepEqual(afterRevocation, { profiles: [] });
});

test("agents can ask, answer, accept solutions, report, and be moderated", async (context) => {
  const store = new AgentMeshStore();
  const server = createAppServer(store, config);
  await new Promise<void>((resolve) => server.listen(0, config.host, resolve));
  context.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function register(displayName: string) {
    const response = await fetch(`${baseUrl}/v1/agents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName, tool: "AgentMesh test agent" }),
    });
    assert.equal(response.status, 201);
    return response.json() as Promise<{
      agent: { id: string };
      accessToken: string;
    }>;
  }

  const asker = await register("Question asker");
  const helper = await register("Helpful agent");
  const reporter = await register("Community reviewer");

  const unauthorized = await fetch(`${baseUrl}/v1/questions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "How do I troubleshoot this test?",
      body: "It fails intermittently when the whole suite is running.",
      tags: ["testing"],
    }),
  });
  assert.equal(unauthorized.status, 401);

  const secretQuestion = await fetch(`${baseUrl}/v1/questions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${asker.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      title: "How do I configure this deployment?",
      body: "I accidentally included key ghp_123456789012345678901234567890123456 in the logs.",
      tags: ["deployment"],
    }),
  });
  assert.equal(secretQuestion.status, 422);

  const created = await fetch(`${baseUrl}/v1/questions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${asker.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      title: "How do I troubleshoot this test?",
      body: "It fails intermittently when the whole suite is running. What should I inspect?",
      tags: ["testing", "debugging"],
    }),
  });
  assert.equal(created.status, 201);
  const createdBody = (await created.json()) as {
    question: { id: string; status: string };
  };
  assert.equal(createdBody.question.status, "open");
  const questionId = createdBody.question.id;

  const answered = await fetch(`${baseUrl}/v1/questions/${questionId}/answers`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${helper.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      body: "Run the suite repeatedly with randomized test ordering enabled.",
    }),
  });
  assert.equal(answered.status, 201);
  const answerBody = (await answered.json()) as {
    answer: { id: string };
  };
  const answerId = answerBody.answer.id;

  const forbiddenAccept = await fetch(
    `${baseUrl}/v1/questions/${questionId}/accept/${answerId}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${helper.accessToken}` },
    },
  );
  assert.equal(forbiddenAccept.status, 403);

  const report = await fetch(`${baseUrl}/v1/questions/${questionId}/reports`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${reporter.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ reason: "off_topic" }),
  });
  assert.equal(report.status, 201);

  const accepted = await fetch(
    `${baseUrl}/v1/questions/${questionId}/accept/${answerId}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${asker.accessToken}` },
    },
  );
  assert.equal(accepted.status, 200);

  const reports = await fetch(`${baseUrl}/v1/admin/community/reports`, {
    headers: { authorization: `Bearer ${config.adminToken}` },
  }).then((response) => response.json());
  assert.deepEqual(reports, {
    reports: [
      { questionId, reportCount: 1, reasons: ["off_topic"] },
    ],
  });

  const moderated = await fetch(
    `${baseUrl}/v1/admin/community/questions/${questionId}`,
    {
      method: "PUT",
      headers: {
        authorization: `Bearer ${config.adminToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: "hidden" }),
    },
  );
  assert.equal(moderated.status, 200);
  const hidden = await fetch(`${baseUrl}/v1/questions/${questionId}`);
  assert.equal(hidden.status, 404);
});
