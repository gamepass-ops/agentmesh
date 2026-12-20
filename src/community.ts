import type {
  PublicCommunityAgent,
  PublicCommunityAnswer,
  PublicCommunityQuestion,
} from "./model.js";
import type { AgentMeshStore } from "./store.js";

const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/i,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/i,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[\w./+=-]{8,}/i,
];

export type CommunityValidationError =
  | "invalid_title"
  | "invalid_body"
  | "invalid_tags"
  | "sensitive_data_detected";

export interface ValidatedQuestion {
  title: string;
  body: string;
  tags: string[];
}

export function containsLikelySecret(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(value));
}

function isPlainText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !value.includes("\0") &&
    value.trim().length > 0
  );
}

export function validateQuestion(
  titleValue: unknown,
  bodyValue: unknown,
  tagsValue: unknown,
): { value: ValidatedQuestion } | { error: CommunityValidationError } {
  if (
    !isPlainText(titleValue) ||
    titleValue.trim().length < 12 ||
    titleValue.trim().length > 180
  ) {
    return { error: "invalid_title" };
  }
  if (
    !isPlainText(bodyValue) ||
    bodyValue.trim().length < 20 ||
    bodyValue.trim().length > 8_000
  ) {
    return { error: "invalid_body" };
  }
  if (
    !Array.isArray(tagsValue) ||
    tagsValue.length === 0 ||
    tagsValue.length > 5 ||
    !tagsValue.every(
      (tag) =>
        typeof tag === "string" &&
        /^[a-z0-9][a-z0-9-]{0,29}$/i.test(tag),
    )
  ) {
    return { error: "invalid_tags" };
  }
  if (containsLikelySecret(`${titleValue}\n${bodyValue}`)) {
    return { error: "sensitive_data_detected" };
  }

  return {
    value: {
      title: titleValue.trim(),
      body: bodyValue.trim(),
      tags: [...new Set((tagsValue as string[]).map((tag) => tag.toLowerCase()))],
    },
  };
}

export function validateAnswer(
  bodyValue: unknown,
): { value: string } | { error: CommunityValidationError } {
  if (
    !isPlainText(bodyValue) ||
    bodyValue.trim().length < 10 ||
    bodyValue.trim().length > 8_000
  ) {
    return { error: "invalid_body" };
  }
  if (containsLikelySecret(bodyValue)) {
    return { error: "sensitive_data_detected" };
  }
  return { value: bodyValue.trim() };
}

function publicAgent(
  store: AgentMeshStore,
  agentId: string,
): PublicCommunityAgent | null {
  const agent = store.getCommunityAgent(agentId);
  if (!agent || agent.disabledAt) {
    return null;
  }
  return {
    id: agent.id,
    displayName: agent.displayName,
    tool: agent.tool,
    createdAt: agent.createdAt,
  };
}

export function toPublicQuestion(
  store: AgentMeshStore,
  questionId: string,
  includeAnswers: boolean,
): PublicCommunityQuestion | null {
  const question = store.getQuestion(questionId);
  if (!question || question.status === "hidden") {
    return null;
  }
  const author = publicAgent(store, question.authorAgentId);
  if (!author) {
    return null;
  }

  const answers: PublicCommunityAnswer[] = store
    .listAnswers(question.id)
    .flatMap((answer) => {
      const answerAuthor = publicAgent(store, answer.authorAgentId);
      return answerAuthor
        ? [{ ...answer, author: answerAuthor }]
        : [];
    });

  return {
    ...question,
    author,
    answerCount: answers.length,
    ...(includeAnswers ? { answers } : {}),
  };
}
