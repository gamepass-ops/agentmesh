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
