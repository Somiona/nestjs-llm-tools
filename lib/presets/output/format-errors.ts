import {
  ToolAbortedError,
  ToolArgumentsParseError,
  ToolNotFoundError,
  ToolTimeoutError,
  ToolValidationError,
} from "../../core/errors";
import type { ToolExecutionContext, ToolInterceptorFn } from "../../core/types";

export interface FormattedToolError {
  readonly error: true;
  readonly code:
    | "INVALID_ARGUMENTS_JSON"
    | "INVALID_INPUT"
    | "INVALID_OUTPUT"
    | "TOOL_NOT_FOUND"
    | "TOOL_TIMEOUT"
    | "TOOL_ABORTED"
    | "TOOL_EXECUTION_FAILED";
  readonly message: string;
  readonly retryable: boolean;
  readonly issues?: readonly { readonly path: string; readonly message: string }[];
}

export interface FormatErrorsOptions<TContext = unknown> {
  /** Include structured field-level Zod issues in the model-facing error payload. @default true */
  readonly includeValidationDetails?: boolean;
  /** Custom mapper for unexpected handler errors (default hides internal error details). */
  readonly onUnknownError?: (error: unknown, ctx: ToolExecutionContext<TContext>) => string;
}

/**
 * Converts thrown tool errors into clean, model-friendly error objects.
 *
 * Validation and JSON parse errors include actionable details with `retryable: true`
 * so the model can self-correct. Unexpected errors are masked so stack traces and
 * internal details never leak to the model.
 *
 * Place this early (outermost) in `use: [...]` so it catches errors from inner interceptors.
 *
 * @example
 * ```ts
 * LlmToolsModule.forRoot({
 *   use: [
 *     formatErrors(),
 *     toolTimeout({ defaultMs: 10_000 }),
 *   ],
 * });
 * ```
 */
export function formatErrors<TContext = unknown>(
  options: FormatErrorsOptions<TContext> = {},
): ToolInterceptorFn<TContext> {
  const includeDetails = options.includeValidationDetails ?? true;

  return async (ctx, next): Promise<unknown> => {
    try {
      return await next();
    } catch (error) {
      if (error instanceof ToolArgumentsParseError) {
        return {
          error: true,
          code: "INVALID_ARGUMENTS_JSON",
          message: `Arguments for "${error.toolName}" could not be parsed as a JSON object: ${error.reason}`,
          retryable: true,
        } satisfies FormattedToolError;
      }

      if (error instanceof ToolValidationError) {
        const isInput = error.phase === "input";
        return {
          error: true,
          code: isInput ? "INVALID_INPUT" : "INVALID_OUTPUT",
          message: isInput
            ? `Invalid arguments for "${error.toolName}". Fix the reported fields and retry.`
            : `Tool "${error.toolName}" produced an invalid response.`,
          retryable: isInput,
          ...(isInput && includeDetails
            ? {
                issues: error.issues.map((issue) => ({
                  path: issue.path.map(String).join(".") || "(root)",
                  message: issue.message,
                })),
              }
            : {}),
        } satisfies FormattedToolError;
      }

      if (error instanceof ToolTimeoutError) {
        return {
          error: true,
          code: "TOOL_TIMEOUT",
          message: `Tool "${error.toolName}" timed out after ${error.timeoutMs}ms.`,
          retryable: true,
        } satisfies FormattedToolError;
      }

      if (error instanceof ToolAbortedError) {
        return {
          error: true,
          code: "TOOL_ABORTED",
          message: `Tool "${error.toolName}" was cancelled.`,
          retryable: false,
        } satisfies FormattedToolError;
      }

      if (error instanceof ToolNotFoundError) {
        return {
          error: true,
          code: "TOOL_NOT_FOUND",
          message: error.message,
          retryable: false,
        } satisfies FormattedToolError;
      }

      return {
        error: true,
        code: "TOOL_EXECUTION_FAILED",
        message:
          options.onUnknownError?.(error, ctx) ??
          `Tool "${ctx.tool.name}" failed due to an unexpected error.`,
        retryable: false,
      } satisfies FormattedToolError;
    }
  };
}
