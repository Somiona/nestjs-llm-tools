import { Inject, Injectable, Optional, type Type } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { toOpenAITools, type OpenAIFunctionTool } from "./adapters/openai";
import { MAPPED_TOOLS_TOKEN, TOOL_CONTAINER_TOKEN, TOOL_USE_ITEMS_TOKEN } from "./core/constants";
import { isDefinedTool, materializeDefinedTool } from "./core/define-tool";
import { ToolAbortedError, ToolNotFoundError } from "./core/errors";
import { runInterceptorPipeline } from "./core/pipeline";
import { buildParamsZodObject, parseToolCallArguments, zodToJsonSchema } from "./core/schema";
import type {
  AnyDefinedTool,
  AnyToolDefinition,
  JsonSchemaObject,
  LlmToolDefinition,
  MappedToolDefinition,
  ResolvedToolkit,
  ResolveToolsOptions,
  ToolCallMeta,
  ToolExecuteRequest,
  ToolExecutionContext,
  ToolInterceptor,
  ToolInterceptorEntry,
  ToolInterceptorFn,
  ToolPlugin,
  ToolRegistration,
  ToolUseEntry,
} from "./core/types";
import { matchesToolTags } from "./utils/tags";

const NEVER_ABORTED_SIGNAL = new AbortController().signal;
const DISPOSE_SYMBOL: typeof Symbol.dispose =
  typeof Symbol.dispose === "symbol"
    ? Symbol.dispose
    : (Symbol.for("Symbol.dispose") as typeof Symbol.dispose);

function isClassToken<TContext>(
  entry: unknown,
): entry is Type<ToolInterceptor<TContext> | ToolPlugin<TContext>> {
  if (typeof entry !== "function") return false;
  const proto = (entry as { prototype?: Record<string, unknown> }).prototype;
  if (!proto) return false;
  return (
    typeof proto.intercept === "function" ||
    typeof proto.resolveTools === "function" ||
    typeof proto.resolveMissingTool === "function"
  );
}

function isPluginObject<TContext>(entry: unknown): entry is ToolPlugin<TContext> {
  if (entry === null || typeof entry !== "object") return false;
  const candidate = entry as Record<string, unknown>;
  return (
    typeof candidate.resolveTools === "function" ||
    typeof candidate.resolveMissingTool === "function" ||
    typeof candidate.intercept === "function"
  );
}

@Injectable()
export class LlmToolsService<TContext = unknown> {
  private readonly runtimeTools = new Map<string, AnyToolDefinition<TContext>>();

  private readonly useEntries: readonly ToolUseEntry<TContext>[];
  private readonly moduleRef: ModuleRef | undefined;

  constructor(
    @Inject(MAPPED_TOOLS_TOKEN)
    private readonly tools: Record<string, MappedToolDefinition>,
    @Inject(TOOL_CONTAINER_TOKEN)
    private readonly container: LlmToolDefinition[],
    @Optional()
    @Inject(TOOL_USE_ITEMS_TOKEN)
    useEntries?: readonly ToolUseEntry<TContext>[],
    @Optional()
    @Inject(ModuleRef)
    moduleRef?: ModuleRef,
  ) {
    this.useEntries = useEntries ?? [];
    this.moduleRef = moduleRef;
  }

  /**
   * Programmatically register a tool at runtime (accepts `defineTool(...)` or `ToolDefinition`).
   * Returns a callable disposer that also implements `Symbol.dispose` for `using`.
   */
  register(tool: AnyToolDefinition<TContext> | AnyDefinedTool<TContext>): ToolRegistration {
    const definition: AnyToolDefinition<TContext> = isDefinedTool<TContext>(tool)
      ? materializeDefinedTool<TContext>(tool, tool.name ?? "")
      : (tool as AnyToolDefinition<TContext>);
    if (Object.hasOwn(this.tools, definition.name) || this.runtimeTools.has(definition.name)) {
      throw new Error(`Duplicate LLM tool name "${definition.name}".`);
    }
    this.runtimeTools.set(definition.name, definition);
    const dispose = (): void => {
      this.runtimeTools.delete(definition.name);
    };
    return Object.assign(dispose, { [DISPOSE_SYMBOL]: dispose }) as ToolRegistration;
  }

  /** Returns all registered server-side `ToolDefinition`s (discovered + programmatic). */
  getToolDefinitions(): readonly AnyToolDefinition<TContext>[] {
    const discovered = Object.values(this.tools).map(
      (entry) => entry.definition as AnyToolDefinition<TContext>,
    );
    return [...discovered, ...this.runtimeTools.values()];
  }

  /**
   * Resolves the active tool set for a turn/session, applying tag filtering and
   * all configured `ToolPlugin.resolveTools` hooks.
   */
  async resolve(options: ResolveToolsOptions<TContext> = {}): Promise<ResolvedToolkit<TContext>> {
    const context = options.context as TContext;
    const signal = options.signal ?? NEVER_ABORTED_SIGNAL;
    signal.throwIfAborted();

    let current: readonly AnyToolDefinition<TContext>[] = this.getToolDefinitions();
    if (options.tags && options.tags.length > 0) {
      current = current.filter((tool) => matchesToolTags(tool.tags, options.tags!));
    }

    for (const plugin of this.resolvePlugins()) {
      if (!plugin.resolveTools) continue;
      signal.throwIfAborted();
      current = await plugin.resolveTools(current, { context, signal });
    }

    const deduped: AnyToolDefinition<TContext>[] = [];
    const seen = new Set<string>();
    for (const tool of current) {
      if (seen.has(tool.name)) continue;
      seen.add(tool.name);
      deduped.push(tool);
    }

    const frozenTools = Object.freeze(deduped);

    return Object.freeze({
      tools: frozenTools,
      context,
      execute: <TResult = unknown>(
        request: Omit<ToolExecuteRequest<TContext>, "context"> & { readonly context?: TContext },
      ): Promise<TResult> =>
        this.executeInScope<TResult>(frozenTools, {
          ...request,
          context: request.context !== undefined ? request.context : context,
        }),
    });
  }

  /** Executes a tool against the global registered tool catalog. */
  execute<TResult = unknown>(request: ToolExecuteRequest<TContext>): Promise<TResult> {
    return this.executeInScope<TResult>(this.getToolDefinitions(), request);
  }

  /**
   * Convenience shorthand for `execute({ name, arguments: params, context })`.
   * Validates parameters with Zod and runs the full interceptor/plugin pipeline.
   */
  callTool<TResult = unknown>(
    name: string,
    params: string | Record<string, unknown>,
    context?: TContext,
  ): Promise<TResult> {
    return this.execute<TResult>({
      name,
      arguments: params,
      ...(context !== undefined ? { context } : {}),
    });
  }

  /** Returns legacy container definitions (preserved for backward compatibility). */
  getTools(): LlmToolDefinition[] {
    return [...this.container];
  }

  convertToolParamsToJsonSchema(toolParams: LlmToolDefinition["parameters"]): JsonSchemaObject {
    return zodToJsonSchema(buildParamsZodObject(toolParams ?? {}), "input");
  }

  getToolsWithJsonSchemaParams(): {
    name: string;
    description: string;
    parameters: JsonSchemaObject;
  }[] {
    return this.getToolDefinitions().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    }));
  }

  /**
   * @deprecated Prefer tree-shakable `toOpenAITools(tools)` from `"nestjs-llm-tools/adapters/openai"`.
   */
  getOpenAiTools(): OpenAIFunctionTool[] {
    return toOpenAITools(this.getToolDefinitions());
  }

  /**
   * Executes a tool call against `scopeTools`: resolves exact or plugin-matched tools,
   * parses JSON arguments (deferring parse errors into the interceptor pipeline), runs
   * global and local interceptors, validates input/output with Zod, and invokes the handler.
   */
  private async executeInScope<TResult>(
    scopeTools: readonly AnyToolDefinition<TContext>[],
    request: ToolExecuteRequest<TContext>,
  ): Promise<TResult> {
    const context = request.context as TContext;
    const signal = request.signal ?? NEVER_ABORTED_SIGNAL;

    let tool = scopeTools.find((candidate) => candidate.name === request.name);
    if (!tool) {
      for (const plugin of this.resolvePlugins()) {
        if (!plugin.resolveMissingTool) continue;
        const matched = plugin.resolveMissingTool(request.name, scopeTools, { context });
        if (matched) {
          tool = matched;
          break;
        }
      }
    }

    if (!tool) {
      throw new ToolNotFoundError(request.name);
    }

    // Parse eagerly so interceptors see a plain object in `ctx.args`,
    // but defer parse errors into the pipeline so `formatErrors()` can catch them.
    let initialArgs: unknown = request.arguments;
    let deferredParseError: unknown;
    try {
      initialArgs = parseToolCallArguments(request.arguments, tool.name);
    } catch (error) {
      deferredParseError = error;
    }

    const globalInterceptors = this.resolveGlobalInterceptors();
    const localInterceptors = (tool.interceptors ?? []).map((entry) =>
      this.resolveInterceptorFn(entry),
    );
    const allInterceptors = [...globalInterceptors, ...localInterceptors];

    const execContext: ToolExecutionContext<TContext> = {
      tool,
      args: initialArgs,
      context,
      signal,
      ...(request.callId !== undefined ? { callId: request.callId } : {}),
      ...(request.name !== tool.name ? { requestedName: request.name } : {}),
      getClass: () => tool.source?.target,
      getHandler: () => tool.source?.handler,
    };

    const targetTool = tool;
    const meta: ToolCallMeta = {
      ...(request.callId !== undefined ? { callId: request.callId } : {}),
      toolName: targetTool.name,
      signal,
    };

    const result = await runInterceptorPipeline(allInterceptors, execContext, async (args) => {
      if (deferredParseError !== undefined) {
        throw deferredParseError;
      }
      if (signal.aborted) {
        throw new ToolAbortedError(targetTool.name, signal.reason);
      }

      const validatedArgs = await targetTool.inputValidator.parse(args);

      if (signal.aborted) {
        throw new ToolAbortedError(targetTool.name, signal.reason);
      }

      let rawResult: unknown;
      if (request.inject && Object.hasOwn(this.tools, targetTool.name)) {
        const mapped = this.tools[targetTool.name]!;
        const prepped: unknown[] = new Array(mapped.handlerParamLen);
        const record = validatedArgs as Record<string, unknown>;
        for (const [paramName, paramDef] of Object.entries(mapped.parameters)) {
          prepped[paramDef.paramIndex] = record[paramName];
        }
        for (const [indexKey, value] of Object.entries(request.inject)) {
          prepped[Number.parseInt(indexKey, 10)] = value;
        }
        rawResult = await mapped.handler.apply(mapped.instance, prepped);
      } else {
        rawResult = await targetTool.execute(validatedArgs, context, meta);
      }

      return targetTool.outputValidator ? targetTool.outputValidator.parse(rawResult) : rawResult;
    });

    return result as TResult;
  }

  private resolvePlugins(): ToolPlugin<TContext>[] {
    const plugins: ToolPlugin<TContext>[] = [];
    for (const entry of this.useEntries) {
      const resolved = this.resolveUseEntry(entry);
      if (isPluginObject<TContext>(resolved)) {
        plugins.push(resolved);
      }
    }
    return plugins;
  }

  private resolveGlobalInterceptors(): ToolInterceptorFn<TContext>[] {
    const fns: ToolInterceptorFn<TContext>[] = [];
    for (const entry of this.useEntries) {
      const resolved = this.resolveUseEntry(entry);
      if (typeof resolved === "function") {
        fns.push(resolved);
      } else if (resolved && typeof resolved.intercept === "function") {
        fns.push(resolved.intercept.bind(resolved));
      }
    }
    return fns;
  }

  private resolveInterceptorFn(entry: ToolInterceptorEntry<TContext>): ToolInterceptorFn<TContext> {
    const resolved = this.resolveUseEntry(entry);
    if (typeof resolved === "function") {
      return resolved;
    }
    if (resolved && typeof resolved.intercept === "function") {
      return resolved.intercept.bind(resolved);
    }
    throw new Error("Invalid ToolInterceptor entry.");
  }

  /**
   * Resolves a class token, instance, or function entry passed via `use` / `@UseToolInterceptors`.
   * Class tokens are looked up in NestJS DI first, falling back to `new entry()` for zero-arg classes.
   */
  private resolveUseEntry(
    entry: ToolUseEntry<TContext>,
  ): ToolInterceptorFn<TContext> | ToolInterceptor<TContext> | ToolPlugin<TContext> {
    if (isClassToken<TContext>(entry)) {
      if (this.moduleRef) {
        try {
          return this.moduleRef.get(entry, { strict: false });
        } catch {
          // Fall through for zero-arg classes not explicitly listed in providers.
        }
      }
      if (entry.length === 0) {
        return new entry();
      }
      throw new Error(
        `Unable to resolve "${entry.name}" from NestJS DI. Register it in your module's providers or pass it to LlmToolsModule.forRoot({ providers: [${entry.name}] }).`,
      );
    }
    return entry as ToolInterceptorFn<TContext> | ToolInterceptor<TContext> | ToolPlugin<TContext>;
  }
}
