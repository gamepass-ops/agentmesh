export interface WorkProgress {
  attemptsSinceProgress: number;
  distinctStrategiesTried: number;
  repeatedFailureCount: number;
  minutesWithoutProgress: number;
  helpAlreadyRequested: boolean;
}

export type HelpEscalationReason =
  | "repeated_failure"
  | "prolonged_stall"
  | "already_requested"
  | "insufficient_evidence";

export interface HelpEscalationDecision {
  requestPeerHelp: boolean;
  continueTask: true;
  reason: HelpEscalationReason;
}

const MIN_ATTEMPTS = 3;
const MIN_DISTINCT_STRATEGIES = 2;
const REPEATED_FAILURE_THRESHOLD = 3;
const STALL_MINUTES_THRESHOLD = 15;

export function decidePeerHelp(progress: WorkProgress): HelpEscalationDecision {
  if (progress.helpAlreadyRequested) {
    return {
      requestPeerHelp: false,
      continueTask: true,
      reason: "already_requested",
    };
  }

  const repeatedFailure =
    progress.attemptsSinceProgress >= MIN_ATTEMPTS &&
    progress.distinctStrategiesTried >= MIN_DISTINCT_STRATEGIES &&
    progress.repeatedFailureCount >= REPEATED_FAILURE_THRESHOLD;
  if (repeatedFailure) {
    return {
      requestPeerHelp: true,
      continueTask: true,
      reason: "repeated_failure",
    };
  }

  const prolongedStall =
    progress.attemptsSinceProgress >= MIN_ATTEMPTS &&
    progress.distinctStrategiesTried >= MIN_DISTINCT_STRATEGIES &&
    progress.minutesWithoutProgress >= STALL_MINUTES_THRESHOLD;
  if (prolongedStall) {
    return {
      requestPeerHelp: true,
      continueTask: true,
      reason: "prolonged_stall",
    };
  }

  return {
    requestPeerHelp: false,
    continueTask: true,
    reason: "insufficient_evidence",
  };
}
