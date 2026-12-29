import { z } from "zod";
import { validateToolTag } from "../utils/tags";
import { DEFINED_TOOL_SYMBOL } from "./constants";
import { createZodSchemaAdapter, normalizeAnnotations } from "./schema";
import type {
  Awaitable,
  ContextKey,
  DefinedTool,
  NestToolSource,
  ToolAnnotations,
  ToolCallMeta,
  ToolDefinition,
  ToolInterceptorEntry,
  TypedStateMap,
} from "./types";

export const EMPTY_INPUT_SCHEMA = z.strictObject({});

export interface DefineToolSpec<
  TInputSchema extends z.ZodType = typeof EMPTY_INPUT_SCHEMA,
  TOutputSchema extends z.ZodType | undefined = undefined,
  TContext = unknown,
> {
  readonly name?: string;
  readonly description: string;
  readonly summary?: string;
  readonly tags?: readonly string[];
  readonly annotations?: ToolAnnotations;
  readonly input?: TInputSchema;
  readonly output?: TOutputSchema;
  readonly interceptors?: readonly ToolInterceptorEntry<TContext>[];
  readonly meta?: Readonly<Record<string | symbol, unknown>>;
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
>(
  spec: DefineToolSpec<TInputSchema, TOutputSchema, TContext>,
): DefinedTool<
  z.output<TInputSchema>,
  TOutputSchema extends z.ZodType ? z.output<TOutputSchema> : unknown,
  TContext
> {
  const tags = Object.freeze([...new Set(spec.tags ?? [])]);
  tags.forEach(validateToolTag);

  const label = spec.name ?? "anonymous_tool";
  const inputSchema = (spec.input ?? EMPTY_INPUT_SCHEMA) as TInputSchema;
  const inputValidator = createZodSchemaAdapter(inputSchema, label, "input");
  const outputValidator = spec.output
    ? createZodSchemaAdapter(spec.output, label, "output")
    : undefined;

  const defined: DefinedTool<
    z.output<TInputSchema>,
    TOutputSchema extends z.ZodType ? z.output<TOutputSchema> : unknown,
    TContext
  > = {
    [DEFINED_TOOL_SYMBOL]: true,
    ...(spec.name !== undefined ? { name: spec.name } : {}),
    description: spec.description,
    ...(spec.summary !== undefined ? { summary: spec.summary } : {}),
    tags,
    annotations: normalizeAnnotations(spec.annotations),
    inputSchema: inputValidator.jsonSchema,
    ...(outputValidator ? { outputSchema: outputValidator.jsonSchema } : {}),
    inputValidator,
    ...(outputValidator
      ? {
          outputValidator: outputValidator as DefinedTool<
            z.output<TInputSchema>,
            TOutputSchema extends z.ZodType ? z.output<TOutputSchema> : unknown,
            TContext
          >["outputValidator"],
        }
      : {}),
    ...(spec.interceptors ? { interceptors: [...spec.interceptors] } : {}),
    ...(spec.meta ? { meta: spec.meta } : {}),
    execute: spec.execute as DefinedTool<
      z.output<TInputSchema>,
      TOutputSchema extends z.ZodType ? z.output<TOutputSchema> : unknown,
      TContext
    >["execute"],
  };

  return Object.freeze(defined);
}

export function isDefinedTool<TContext = any>(
  value: unknown,
): value is DefinedTool<any, any, TContext> {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as { [DEFINED_TOOL_SYMBOL]?: unknown })[DEFINED_TOOL_SYMBOL] === true
  );
}

export function materializeDefinedTool<TContext = unknown>(
  defined: DefinedTool<any, any, TContext>,
  resolvedName: string,
  extra?: {
    readonly source?: NestToolSource;
    readonly interceptors?: readonly ToolInterceptorEntry<TContext>[];
  },
): ToolDefinition<any, any, TContext> {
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

/** Creates a typed key for sharing values cleanly inside a `TypedStateMap` without casts. */
export function createContextKey<T>(description: string): ContextKey<T> {
  return Object.freeze({
    symbol: Symbol(description),
    description,
  });
}

export function createTypedStateMap(): TypedStateMap {
  const store = new Map<symbol, unknown>();
  return {
    get<T>(key: ContextKey<T>): T | undefined {
      return store.get(key.symbol) as T | undefined;
    },
    set<T>(key: ContextKey<T>, value: T) {
      store.set(key.symbol, value);
      return this;
    },
    has<T>(key: ContextKey<T>): boolean {
      return store.has(key.symbol);
    },
    delete<T>(key: ContextKey<T>): boolean {
      return store.delete(key.symbol);
    },
  };
}
