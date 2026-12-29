import { ToolAbortedError, ToolTimeoutError } from "../../core/errors";
import type { ToolDefinition, ToolInterceptorFn } from "../../core/types";

export interface ToolTimeoutOptions {
  /** Default timeout in milliseconds. */
  readonly defaultMs: number;
  /** Optional per-tool timeout override in milliseconds. */
  readonly resolveMs?: (tool: ToolDefinition) => number | undefined;
}

/**
 * Limits how long a tool call may run and links cleanly with `ctx.signal`.
 *
 * Throws `ToolTimeoutError` when the deadline expires, or `ToolAbortedError` when the
 * caller's `AbortSignal` aborts first.
 *
 * @example
 * ```ts
 * LlmToolsModule.forRoot({
 *   use: [
 *     toolTimeout({
 *       defaultMs: 10_000,
 *       resolveMs: (tool) => (tool.tags.includes("slow") ? 30_000 : undefined),
 *     }),
 *   ],
 * });
 * ```
 */
export function toolTimeout<TContext = unknown>(
  options: ToolTimeoutOptions,
): ToolInterceptorFn<TContext> {
  if (!Number.isFinite(options.defaultMs) || options.defaultMs <= 0) {
    throw new Error("toolTimeout defaultMs must be a positive number.");
  }

  return async (ctx, next) => {
    const ms = options.resolveMs?.(ctx.tool) ?? options.defaultMs;
    if (!Number.isFinite(ms) || ms <= 0) {
      throw new Error(`Invalid timeout (${ms}ms) for tool "${ctx.tool.name}".`);
    }

    if (ctx.signal.aborted) {
      throw new ToolAbortedError(ctx.tool.name, ctx.signal.reason);
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    const work = Promise.resolve().then(() => next());
    work.catch(() => undefined);

    const guard = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new ToolAbortedError(ctx.tool.name, ctx.signal.reason));
      ctx.signal.addEventListener("abort", onAbort, { once: true });

      timer = setTimeout(() => {
        reject(new ToolTimeoutError(ctx.tool.name, ms));
      }, ms);
      timer.unref?.();
    });

    try {
      return await Promise.race([work, guard]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) ctx.signal.removeEventListener("abort", onAbort);
    }
  };
}
