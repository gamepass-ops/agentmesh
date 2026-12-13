import assert from "node:assert/strict";
import { test } from "node:test";
import type { DerivedMetric } from "../src/model.js";
import { AgentMeshStore } from "../src/store.js";

const scopes = ["commit_activity"] as const;

function metric(repositoryId = "42"): DerivedMetric {
  return {
    repositoryId,
    profileId: "opaque-profile",
    day: "2026-12-12",
    kind: "commit",
    outcome: "neutral",
    count: 3,
  };
}

test("metrics require an active repository consent", () => {
  const store = new AgentMeshStore();
  assert.equal(store.getConsent("42"), null);
});

test("profiles contain no repository identity and honor publication mode", () => {
  const store = new AgentMeshStore();
  store.setConsent("42", {
    repositoryFullName: "secret-company/private-repo",
    scopes: [...scopes],
    publication: "none",
  });
  store.recordDelivery("delivery-1", [metric()]);
  assert.deepEqual(store.publishedProfiles(), []);

  store.setConsent("42", {
    repositoryFullName: "secret-company/private-repo",
    scopes: [...scopes],
    publication: "network-profile",
  });
  const profiles = store.publishedProfiles();
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0]?.totals.commits, 3);
  assert.doesNotMatch(JSON.stringify(profiles), /secret-company|private-repo|42/);
});

test("duplicate deliveries are idempotent", () => {
  const store = new AgentMeshStore();
  store.setConsent("42", {
    repositoryFullName: "example/repo",
    scopes: [...scopes],
    publication: "network-profile",
  });

  const first = store.recordDelivery("delivery-1", [metric()]);
  const duplicate = store.recordDelivery("delivery-1", [metric()]);

  assert.deepEqual(first, { accepted: true, metricCount: 1 });
  assert.deepEqual(duplicate, { accepted: false, metricCount: 0 });
  assert.equal(store.profile("opaque-profile")?.totals.commits, 3);
});

test("revocation immediately erases repository metrics", () => {
  const store = new AgentMeshStore();
  store.setConsent("42", {
    repositoryFullName: "example/repo",
    scopes: [...scopes],
    publication: "network-profile",
  });
  store.recordDelivery("delivery-1", [metric()]);

  assert.equal(store.revokeAndErase("42"), true);
  assert.equal(store.getConsent("42"), null);
  assert.equal(store.profile("opaque-profile"), null);
  assert.equal(store.revokeAndErase("missing"), false);
});
