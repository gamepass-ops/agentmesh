import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveWebhook, pseudonymize } from "../src/privacy.js";
import type { RepositoryConsent } from "../src/model.js";

const consent: RepositoryConsent = {
  repositoryId: "42",
  repositoryFullName: "example/private-repo",
  scopes: ["commit_activity", "pull_request_outcomes", "workflow_outcomes"],
  publication: "network-profile",
  visibility: "private",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  revokedAt: null,
};

test("pseudonymization is stable and does not expose the source identifier", () => {
  const first = pseudonymize("9001", "test-pseudonym-salt-that-is-long");
  const second = pseudonymize("9001", "test-pseudonym-salt-that-is-long");

  assert.equal(first, second);
  assert.equal(first.length, 32);
  assert.doesNotMatch(first, /9001/);
});

test("push events retain only a count and day, never commit content", () => {
  const derived = deriveWebhook(
    "push",
    {
      repository: {
        id: 42,
        full_name: "example/private-repo",
        private: true,
      },
      sender: { id: 9001 },
      created_at: "2026-12-12T10:00:00.000Z",
      commits: [
        { id: "secret-sha", message: "sensitive message" },
        { id: "another-sha", message: "customer data" },
      ],
    },
    consent,
    "test-pseudonym-salt-that-is-long",
  );

  assert.ok(derived);
  assert.equal(derived.metrics.length, 1);
  assert.deepEqual(derived.metrics[0], {
    repositoryId: "42",
    profileId: pseudonymize("9001", "test-pseudonym-salt-that-is-long"),
    day: "2026-12-12",
    kind: "commit",
    outcome: "neutral",
    count: 2,
  });
  assert.doesNotMatch(JSON.stringify(derived), /secret-sha|sensitive message|customer data/);
});

test("signals outside the granted scopes are discarded", () => {
  const derived = deriveWebhook(
    "pull_request",
    {
      action: "closed",
      repository: {
        id: 42,
        full_name: "example/private-repo",
        private: true,
      },
      sender: { id: 9001 },
      pull_request: {
        merged: true,
        updated_at: "2026-12-12T10:00:00.000Z",
        body: "private issue details",
      },
    },
    { ...consent, scopes: ["commit_activity"] },
    "test-pseudonym-salt-that-is-long",
  );

  assert.ok(derived);
  assert.deepEqual(derived.metrics, []);
  assert.doesNotMatch(JSON.stringify(derived), /private issue details/);
});

test("workflow events map conclusions to allowlisted outcomes", () => {
  const derived = deriveWebhook(
    "workflow_run",
    {
      action: "completed",
      repository: { id: 42, full_name: "example/repo", private: false },
      sender: { id: 9001 },
      workflow_run: {
        conclusion: "failure",
        updated_at: "2026-12-12T10:00:00.000Z",
        name: "build private component",
      },
    },
    consent,
    "test-pseudonym-salt-that-is-long",
  );

  assert.ok(derived);
  assert.equal(derived.metrics[0]?.outcome, "failure");
  assert.doesNotMatch(JSON.stringify(derived), /build private component/);
});
