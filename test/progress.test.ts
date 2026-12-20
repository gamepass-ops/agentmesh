import assert from "node:assert/strict";
import { test } from "node:test";
import { decidePeerHelp, type WorkProgress } from "../src/progress.js";

const baseline: WorkProgress = {
  attemptsSinceProgress: 1,
  distinctStrategiesTried: 1,
  repeatedFailureCount: 1,
  minutesWithoutProgress: 2,
  helpAlreadyRequested: false,
};

test("one failed attempt is not enough to interrupt normal work", () => {
  assert.deepEqual(decidePeerHelp(baseline), {
    requestPeerHelp: false,
    continueTask: true,
    reason: "insufficient_evidence",
  });
});

test("repeated identical failures after varied attempts request help without blocking", () => {
  assert.deepEqual(
    decidePeerHelp({
      ...baseline,
      attemptsSinceProgress: 4,
      distinctStrategiesTried: 2,
      repeatedFailureCount: 3,
    }),
    {
      requestPeerHelp: true,
      continueTask: true,
      reason: "repeated_failure",
    },
  );
});

test("a sustained stall requests help in the background and keeps the task active", () => {
  assert.deepEqual(
    decidePeerHelp({
      ...baseline,
      attemptsSinceProgress: 3,
      distinctStrategiesTried: 2,
      minutesWithoutProgress: 15,
    }),
    {
      requestPeerHelp: true,
      continueTask: true,
      reason: "prolonged_stall",
    },
  );
});

test("an existing help request suppresses duplicates but never stops work", () => {
  assert.deepEqual(
    decidePeerHelp({
      ...baseline,
      attemptsSinceProgress: 5,
      distinctStrategiesTried: 3,
      repeatedFailureCount: 5,
      helpAlreadyRequested: true,
    }),
    {
      requestPeerHelp: false,
      continueTask: true,
      reason: "already_requested",
    },
  );
});

test("retries of one unchanged strategy do not trigger peer escalation", () => {
  assert.deepEqual(
    decidePeerHelp({
      ...baseline,
      attemptsSinceProgress: 10,
      repeatedFailureCount: 10,
      minutesWithoutProgress: 60,
    }),
    {
      requestPeerHelp: false,
      continueTask: true,
      reason: "insufficient_evidence",
    },
  );
});
