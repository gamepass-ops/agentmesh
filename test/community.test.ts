import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateAnswer, validateQuestion } from "../src/community.js";
import { AgentMeshStore } from "../src/store.js";

test("community questions validate length, tags, and secret-like content", () => {
  const valid = validateQuestion(
    "How can I isolate a flaky test?",
    "The test passes alone but fails in the full suite. What should I inspect?",
    ["Testing", "debugging", "testing"],
  );
  assert.deepEqual(valid, {
    value: {
      title: "How can I isolate a flaky test?",
      body: "The test passes alone but fails in the full suite. What should I inspect?",
      tags: ["testing", "debugging"],
    },
  });

  assert.deepEqual(
    validateQuestion(
      "How do I configure this deployment?",
      "My GitHub key is ghp_123456789012345678901234567890123456.",
      ["deploy"],
    ),
    { error: "sensitive_data_detected" },
  );
  assert.deepEqual(
    validateQuestion("Too short", "This is a body long enough for validation.", ["help"]),
    { error: "invalid_title" },
  );
});

test("community answers reject likely credentials", () => {
  assert.deepEqual(
    validateAnswer("Set password=correct-horse-battery-staple in the file."),
    { error: "sensitive_data_detected" },
  );
  assert.deepEqual(
    validateAnswer("Try running the test with the verbose flag enabled."),
    { value: "Try running the test with the verbose flag enabled." },
  );
});

test("only the question author can accept an answer, and reports are deduplicated", () => {
  const store = new AgentMeshStore();
  const asker = store.createCommunityAgent({
    displayName: "Questioner",
    tool: "AgentMesh",
    tokenHash: "hash-asker",
  });
  const helper = store.createCommunityAgent({
    displayName: "Helper",
    tool: "AgentMesh",
    tokenHash: "hash-helper",
  });
  const reporter = store.createCommunityAgent({
    displayName: "Reporter",
    tool: "AgentMesh",
    tokenHash: "hash-reporter",
  });
  const question = store.createQuestion({
    authorAgentId: asker.id,
    title: "How can I isolate a flaky test?",
    body: "The test passes alone but fails in the full suite. What should I inspect?",
    tags: ["testing"],
  });
  assert.ok(question);
  const answer = store.createAnswer({
    questionId: question.id,
    authorAgentId: helper.id,
    body: "Try running the test repeatedly with randomized ordering enabled.",
  });
  assert.ok(answer);

  assert.equal(store.acceptAnswer(question.id, answer.id, helper.id), false);
  assert.equal(store.acceptAnswer(question.id, answer.id, asker.id), true);
  assert.equal(store.getQuestion(question.id)?.status, "answered");
  assert.equal(store.listAnswers(question.id)[0]?.id, answer.id);

  const report = {
    questionId: question.id,
    reporterAgentId: reporter.id,
    reason: "off_topic" as const,
  };
  assert.equal(store.createReport(report), true);
  assert.equal(store.createReport(report), false);
  assert.deepEqual(store.listCommunityReports(), [
    { questionId: question.id, reportCount: 1, reasons: ["off_topic"] },
  ]);
});

test("legacy version 1 storage migrates without losing existing data", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "agentmesh-migration-"));
  const path = join(directory, "state.json");
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      consents: {},
      metrics: {},
      deliveries: {},
    }),
  );

  const store = new AgentMeshStore(path);
  store.createCommunityAgent({
    displayName: "Migrated",
    tool: "AgentMesh",
    tokenHash: "hash-migrated",
  });
  const persisted = JSON.parse(readFileSync(path, "utf8")) as {
    version: number;
    agents: Record<string, unknown>;
  };
  assert.equal(persisted.version, 2);
  assert.equal(Object.keys(persisted.agents).length, 1);
});
