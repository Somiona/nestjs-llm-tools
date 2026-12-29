import type { ToolExecutionContext, ToolInterceptorFn } from "./types";

/**
 * Runs an onion-style interceptor chain around `terminal`.
 * Each interceptor may call `next()` at most once during its execution and may
 * pass an `overrideArgs` value to replace `ctx.args` for downstream interceptors.
 */
export async function runInterceptorPipeline<TContext>(
  interceptors: readonly ToolInterceptorFn<TContext>[],
  initialContext: ToolExecutionContext<TContext>,
  terminal: (args: unknown) => Promise<unknown>,
): Promise<unknown> {
  async function dispatch(index: number, currentArgs: unknown): Promise<unknown> {
    const interceptor = interceptors[index];
    if (!interceptor) {
      return terminal(currentArgs);
    }

    const ctx: ToolExecutionContext<TContext> =
      currentArgs === initialContext.args
        ? initialContext
        : { ...initialContext, args: currentArgs };

    let active = true;
    let called = false;

    try {
      return await interceptor(ctx, async (...override: [unknown?]) => {
        if (!active || called) {
          throw new Error("Tool interceptor next() must be called at most once during execution.");
        }
        called = true;
        const nextArgs = override.length > 0 ? override[0] : currentArgs;
        return dispatch(index + 1, nextArgs);
      });
    } finally {
      active = false;
    }
  }

  return dispatch(0, initialContext.args);
}
