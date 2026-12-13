import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { AgentMeshStore } from "../src/store.js";
import { processWebhook, verifySignature } from "../src/webhook.js";

const config = {
  webhookSecret: "webhook-secret-used-for-tests-only-1234",
  pseudonymSalt: "pseudonym-salt-used-for-tests-only-1234",
};

test("webhook signatures are verified with constant-time equality", () => {
  const body = Buffer.from('{"example":true}');
  const signature = `sha256=${createHmac("sha256", config.webhookSecret)
    .update(body)
    .digest("hex")}`;

  assert.equal(verifySignature(body, signature, config.webhookSecret), true);
  assert.equal(verifySignature(body, `${signature}0`, config.webhookSecret), false);
  assert.equal(verifySignature(body, undefined, config.webhookSecret), false);
});

test("unconsented repositories are ignored without persisting payload data", () => {
  const store = new AgentMeshStore();
  const result = processWebhook(
    "push",
    "delivery-1",
    {
      repository: { id: 42, full_name: "private/repo", private: true },
      sender: { id: 9001 },
      commits: [{ message: "secret content" }],
    },
    store,
    config,
  );

  assert.deepEqual(result, {
    status: "ignored",
    reason: "repository_not_consented",
    metricCount: 0,
  });
  assert.deepEqual(store.publishedProfiles(), []);
  assert.deepEqual(store.listConsents(), []);
});

test("consented webhook deliveries are accepted once", () => {
  const store = new AgentMeshStore();
  store.setConsent("42", {
    repositoryFullName: "example/repo",
    scopes: ["commit_activity"],
    publication: "network-profile",
  });
  const payload = {
    repository: { id: 42, full_name: "example/repo", private: false },
    sender: { id: 9001 },
    created_at: "2026-12-12T10:00:00.000Z",
    commits: [{ message: "private text" }],
  };

  const first = processWebhook(
    "push",
    "delivery-1",
    payload,
    store,
    config,
  );
  const duplicate = processWebhook(
    "push",
    "delivery-1",
    payload,
    store,
    config,
  );

  assert.equal(first.status, "accepted");
  assert.equal(first.metricCount, 1);
  assert.equal(duplicate.status, "duplicate");
  assert.equal(store.publishedProfiles()[0]?.totals.commits, 1);
});
