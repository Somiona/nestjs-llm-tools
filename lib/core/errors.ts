import type { z } from "zod";

export type ToolValidationPhase = "input" | "output";

const ERROR_KIND_SYMBOL = Symbol.for("nestjs-llm-tools:error-kind");

function isErrorKind(
  ctor: abstract new (...args: any[]) => Error,
  self: unknown,
  value: unknown,
  kind: string,
): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (self !== ctor) {
    return Object.prototype.isPrototypeOf.call((self as { prototype: object }).prototype, value);
  }
  return (value as { [ERROR_KIND_SYMBOL]?: unknown })[ERROR_KIND_SYMBOL] === kind;
}

export class ToolValidationError extends Error {
  readonly [ERROR_KIND_SYMBOL] = "ToolValidationError";

  static override [Symbol.hasInstance](value: unknown): boolean {
    return isErrorKind(ToolValidationError, this, value, "ToolValidationError");
  }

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
  readonly [ERROR_KIND_SYMBOL] = "ToolNotFoundError";

  static override [Symbol.hasInstance](value: unknown): boolean {
    return isErrorKind(ToolNotFoundError, this, value, "ToolNotFoundError");
  }

  constructor(readonly toolName: string) {
    super(`No llm tool with name "${toolName}" found.`);
    this.name = "ToolNotFoundError";
  }
}

export class ToolArgumentsParseError extends Error {
  readonly [ERROR_KIND_SYMBOL] = "ToolArgumentsParseError";

  static override [Symbol.hasInstance](value: unknown): boolean {
    return isErrorKind(ToolArgumentsParseError, this, value, "ToolArgumentsParseError");
  }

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
  readonly [ERROR_KIND_SYMBOL] = "ToolTimeoutError";

  static override [Symbol.hasInstance](value: unknown): boolean {
    return isErrorKind(ToolTimeoutError, this, value, "ToolTimeoutError");
  }

  constructor(
    readonly toolName: string,
    readonly timeoutMs: number,
  ) {
    super(`Tool "${toolName}" timed out after ${timeoutMs}ms.`);
    this.name = "ToolTimeoutError";
  }
}

export class ToolAbortedError extends Error {
  readonly [ERROR_KIND_SYMBOL] = "ToolAbortedError";

  static override [Symbol.hasInstance](value: unknown): boolean {
    return isErrorKind(ToolAbortedError, this, value, "ToolAbortedError");
  }

  constructor(
    readonly toolName: string,
    readonly reason?: unknown,
  ) {
    super(`Tool "${toolName}" execution was aborted.`);
    this.name = "ToolAbortedError";
  }
}
