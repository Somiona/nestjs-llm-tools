import { z } from "zod";
import { validateToolTag } from "../utils/tags";
import { DEFINED_TOOL_SYMBOL } from "./constants";
import { createZodSchemaAdapter, normalizeAnnotations } from "./schema";
import type {
  AnyDefinedTool,
  AnyToolDefinition,
  Awaitable,
  ContextKey,
  DefinedTool,
  NestToolSource,
  ToolAnnotations,
  ToolCallMeta,
  ToolInterceptorEntry,
  ToolMeta,
  TypedStateMap,
} from "./types";

export const EMPTY_INPUT_SCHEMA: z.ZodObject<
  Record<string, never>,
  z.core.$strict
> = z.strictObject({});

export interface DefineToolSpec<
  TInputSchema extends z.ZodType = typeof EMPTY_INPUT_SCHEMA,
  TOutputSchema extends z.ZodType | undefined = undefined,
  TContext = unknown,
  TName extends string | undefined = string | undefined,
  TTags extends readonly string[] = readonly string[],
> {
  readonly name?: TName;
  readonly description: string;
  readonly summary?: string;
  readonly tags?: TTags;
  readonly annotations?: ToolAnnotations;
  readonly input?: TInputSchema;
  readonly output?: TOutputSchema;
  readonly interceptors?: readonly ToolInterceptorEntry<NoInfer<TContext>>[];
  readonly meta?: ToolMeta;
  readonly execute: (
    input: z.output<TInputSchema>,
    context: TContext,
    meta: ToolCallMeta,
  ) => Awaitable<TOutputSchema extends z.ZodType ? z.input<TOutputSchema> : unknown>;
}

/**
 * Defines a type-safe LLM tool with full TypeScript inference on `input` and `output`.
 *
 * Works both as an auto-discovered property on a NestJS `@Injectable()` class and
 * for dynamic/programmatic tools (`llmTools.register()` or `dynamicTools()`).
 *
 * @example
 * ```ts
 * @Injectable()
 * class OrderTools {
 *   readonly createOrder = defineTool({
 *     name: "order_create",
 *     description: "Create a draft order",
 *     input: z.object({ productId: z.string(), qty: z.number().default(1) }),
 *     execute: (input, ctx: AppContext) => this.orders.create(input, ctx.userId),
 *   });
 * }
 * ```
 */
export function defineTool<
  TInputSchema extends z.ZodType = typeof EMPTY_INPUT_SCHEMA,
  TOutputSchema extends z.ZodType | undefined = undefined,
  TContext = unknown,
  const TName extends string | undefined = string | undefined,
  const TTags extends readonly string[] = readonly string[],
>(
  spec: DefineToolSpec<TInputSchema, TOutputSchema, TContext, TName, TTags>,
): DefinedTool<
  z.output<TInputSchema>,
  TOutputSchema extends z.ZodType ? z.output<TOutputSchema> : unknown,
  TContext,
  TName,
  TTags
> {
  const tags = Object.freeze([...new Set(spec.tags ?? [])]) as unknown as TTags;
  tags.forEach(validateToolTag);

  const label = spec.name ?? "anonymous_tool";
  const inputSchema = (spec.input ?? EMPTY_INPUT_SCHEMA) as TInputSchema;
  const inputValidator = createZodSchemaAdapter(inputSchema, label, "input");
  const outputValidator = spec.output
    ? createZodSchemaAdapter(spec.output, label, "output")
    : undefined;

  type ResolvedOutput = TOutputSchema extends z.ZodType ? z.output<TOutputSchema> : unknown;

  const defined = {
    [DEFINED_TOOL_SYMBOL]: true as const,
    ...(spec.name !== undefined ? { name: spec.name } : {}),
    description: spec.description,
    ...(spec.summary !== undefined ? { summary: spec.summary } : {}),
    tags,
    annotations: normalizeAnnotations(spec.annotations),
    inputSchema: inputValidator.jsonSchema,
    ...(outputValidator ? { outputSchema: outputValidator.jsonSchema } : {}),
    inputValidator,
    ...(outputValidator ? { outputValidator } : {}),
    ...(spec.interceptors ? { interceptors: [...spec.interceptors] } : {}),
    ...(spec.meta ? { meta: spec.meta } : {}),
    execute: spec.execute,
  } as unknown as DefinedTool<z.output<TInputSchema>, ResolvedOutput, TContext, TName, TTags>;

  Object.freeze(defined);
  return defined;
}

/** Runtime type guard for handles created by `defineTool()`. */
export function isDefinedTool<TContext = unknown>(
  value: unknown,
): value is AnyDefinedTool<TContext> {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as { [DEFINED_TOOL_SYMBOL]?: unknown })[DEFINED_TOOL_SYMBOL] === true
  );
}

/**
 * Converts a `defineTool()` handle into an immutable `ToolDefinition` by resolving
 * its final name and merging optional NestJS source metadata and outer interceptors.
 */
export function materializeDefinedTool<TContext = unknown>(
  defined: AnyDefinedTool<TContext>,
  resolvedName: string,
  extra?: {
    readonly source?: NestToolSource;
    readonly interceptors?: readonly ToolInterceptorEntry<TContext>[];
  },
): AnyToolDefinition<TContext> {
  const name = defined.name ?? resolvedName;
  if (!name) {
    throw new Error("Tool definition requires a non-empty name.");
  }
  const combinedInterceptors = [...(extra?.interceptors ?? []), ...(defined.interceptors ?? [])];

  return Object.freeze({
    name,
    description: defined.description,
    ...(defined.summary !== undefined ? { summary: defined.summary } : {}),
    tags: defined.tags,
    annotations: defined.annotations,
    inputSchema: defined.inputSchema,
    ...(defined.outputSchema ? { outputSchema: defined.outputSchema } : {}),
    inputValidator: defined.inputValidator,
    ...(defined.outputValidator ? { outputValidator: defined.outputValidator } : {}),
    ...(extra?.source ? { source: extra.source } : {}),
    ...(combinedInterceptors.length > 0 ? { interceptors: combinedInterceptors } : {}),
    ...(defined.meta ? { meta: defined.meta } : {}),
    execute: defined.execute,
  });
}

/** Creates a typed symbol key for sharing values cleanly inside `TypedStateMap` or `tool.meta`. */
export function createContextKey<T>(description: string): ContextKey<T> {
  return Symbol(description) as ContextKey<T>;
}

export function createTypedStateMap(): TypedStateMap {
  const store = new Map<symbol, unknown>();
  return {
    get<T>(key: ContextKey<T>): T | undefined {
      return store.get(key) as T | undefined;
    },
    set<T>(key: ContextKey<T>, value: T) {
      store.set(key, value);
      return this;
    },
    has<T>(key: ContextKey<T>): boolean {
      return store.has(key);
    },
    delete<T>(key: ContextKey<T>): boolean {
      return store.delete(key);
    },
  };
}
