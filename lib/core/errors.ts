import type { z } from "zod";

export type ToolValidationPhase = "input" | "output";

export class ToolValidationError extends Error {
  constructor(
    readonly toolName: string,
    readonly phase: ToolValidationPhase,
    readonly issues: readonly z.core.$ZodIssue[],
  ) {
    super(`Invalid ${phase} for tool "${toolName}": ${issues.map((i) => i.message).join("; ")}`);
    this.name = "ToolValidationError";
  }
}

export class ToolNotFoundError extends Error {
  constructor(readonly toolName: string) {
    super(`No llm tool with name "${toolName}" found.`);
    this.name = "ToolNotFoundError";
  }
}

export class ToolArgumentsParseError extends Error {
  constructor(
    readonly toolName: string,
    readonly rawArguments: string,
    readonly reason: string,
  ) {
    super(`Failed to parse arguments for tool "${toolName}": ${reason}`);
    this.name = "ToolArgumentsParseError";
  }
}

export class ToolTimeoutError extends Error {
  constructor(
    readonly toolName: string,
    readonly timeoutMs: number,
  ) {
    super(`Tool "${toolName}" timed out after ${timeoutMs}ms.`);
    this.name = "ToolTimeoutError";
  }
}

export class ToolAbortedError extends Error {
  constructor(
    readonly toolName: string,
    readonly reason?: unknown,
  ) {
    super(`Tool "${toolName}" execution was aborted.`);
    this.name = "ToolAbortedError";
  }
}
