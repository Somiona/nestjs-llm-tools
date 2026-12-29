import { isDefinedTool, materializeDefinedTool } from "../../core/define-tool";
import type { Awaitable, DefinedTool, ToolDefinition, ToolPlugin } from "../../core/types";
import { BoundedLru } from "../../utils/lru-cache";

export interface DynamicToolsCacheOptions<TContext> {
  /** Cache key derived from request context; return `undefined` to skip caching. */
  readonly key: (context: TContext) => string | undefined;
  /** Maximum cached tool sets kept in LRU memory. @default 128 */
  readonly maxEntries?: number;
}

export interface DynamicToolsOptions<TContext = unknown> {
  readonly provide: (
    context: TContext,
    signal: AbortSignal,
  ) => Awaitable<readonly (ToolDefinition<any, any, TContext> | DefinedTool<any, any, TContext>)[]>;
  readonly cache?: DynamicToolsCacheOptions<NoInfer<TContext>>;
}

/**
 * Injects runtime tools per request (for example tenant-specific, DB-driven, or MCP tools).
 *
 * Added tools are resolved during `llmTools.resolve()` and become callable on the returned
 * `ResolvedToolkit`. Pass `cache` to avoid rebuilding tool definitions on every turn.
 *
 * @example
 * ```ts
 * LlmToolsModule.forRoot({
 *   use: [
 *     dynamicTools<AppContext>({
 *       provide: (ctx) => tenantTools.load(ctx.tenantId),
 *       cache: { key: (ctx) => `${ctx.tenantId}:${ctx.toolVersion}` },
 *     }),
 *   ],
 * });
 * ```
 */
export function dynamicTools<TContext = unknown>(
  options: DynamicToolsOptions<TContext>,
): ToolPlugin<TContext> {
  const cache = new BoundedLru<string, readonly ToolDefinition<any, any, TContext>[]>(
    options.cache?.maxEntries ?? 128,
  );

  return {
    async resolveTools(tools, { context, signal }) {
      const cacheKey = options.cache?.key(context);
      let injected = cacheKey !== undefined ? cache.get(cacheKey) : undefined;

      if (!injected) {
        const raw = await options.provide(context, signal);
        const materialized: ToolDefinition<any, any, TContext>[] = raw.map((item) =>
          isDefinedTool<TContext>(item)
            ? materializeDefinedTool<TContext>(item, item.name ?? "")
            : (item as ToolDefinition<any, any, TContext>),
        );
        injected = materialized;
        if (cacheKey !== undefined) {
          cache.set(cacheKey, materialized);
        }
      }

      return injected.length > 0 ? [...tools, ...injected] : tools;
    },
  };
}
