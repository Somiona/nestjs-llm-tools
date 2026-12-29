import type { Type } from "@nestjs/common";
import type { z } from "zod";
import type { DEFINED_TOOL_SYMBOL } from "./constants";

// ---------------------------------------------------------------------------
// Core Tool Definitions
// ---------------------------------------------------------------------------

export type Awaitable<T> = T | Promise<T>;

export type JsonSchemaObject = Readonly<Record<string, unknown>>;

/** Extensible tool metadata map supporting both string keys and collision-free symbol keys. */
export type ToolMeta = Readonly<Record<string | symbol, unknown>>;

/** Advisory hints describing a tool's side-effect profile (used by guards & presets). */
export interface ToolAnnotations {
  readonly readOnly?: boolean;
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
  readonly openWorld?: boolean;
}

/** Per-invocation runtime metadata passed as the optional 3rd argument to handlers. */
export interface ToolCallMeta {
  readonly callId?: string;
  readonly toolName: string;
  readonly signal: AbortSignal;
}

/** Original NestJS class and method reference retained for `Reflector` metadata lookups. */
export interface NestToolSource {
  readonly target: Type<unknown>;
  readonly handler: (...args: any[]) => unknown;
  readonly propertyKey?: string | symbol;
}

declare const SCHEMA_TYPES_BRAND: unique symbol;
declare const CONTEXT_KEY_TYPE: unique symbol;

export interface ToolSchemaAdapter<out TOutput = unknown, in TInput = TOutput> {
  readonly jsonSchema: JsonSchemaObject;
  parse(value: unknown): Awaitable<TOutput>;
  /** Phantom type carrier; unused at runtime. */
  readonly [SCHEMA_TYPES_BRAND]?: (input: TInput) => TOutput;
}

/** Server-side normalized tool descriptor. Use provider adapters to project for LLMs. */
export interface ToolDefinition<TInput = any, TOutput = any, in TContext = never> {
  readonly name: string;
  readonly description: string;
  readonly summary?: string;
  readonly tags: readonly string[];
  readonly annotations: Readonly<Required<ToolAnnotations>>;
  readonly inputSchema: JsonSchemaObject;
  readonly outputSchema?: JsonSchemaObject;
  readonly inputValidator: ToolSchemaAdapter<TInput, never>;
  readonly outputValidator?: ToolSchemaAdapter<TOutput, never>;
  readonly source?: NestToolSource;
  readonly interceptors?: readonly ToolInterceptorEntry<TContext>[];
  readonly meta?: ToolMeta;
  readonly execute: (input: TInput, context: TContext, meta: ToolCallMeta) => Awaitable<TOutput>;
}

/** Intermediate handle returned by `defineTool()`, auto-discovered on NestJS providers. */
export type DefinedTool<
  TInput = any,
  TOutput = any,
  TContext = never,
  TName extends string | undefined = string | undefined,
  TTags extends readonly string[] = readonly string[],
> = {
  readonly [DEFINED_TOOL_SYMBOL]: true;
  readonly description: string;
  readonly summary?: string;
  readonly tags: TTags;
  readonly annotations: Readonly<Required<ToolAnnotations>>;
  readonly inputSchema: JsonSchemaObject;
  readonly outputSchema?: JsonSchemaObject;
  readonly inputValidator: ToolSchemaAdapter<TInput, never>;
  readonly outputValidator?: ToolSchemaAdapter<TOutput, never>;
  readonly interceptors?: readonly ToolInterceptorEntry<TContext>[];
  readonly meta?: ToolMeta;
  readonly execute: (input: TInput, context: TContext, meta: ToolCallMeta) => Awaitable<TOutput>;
} & (undefined extends TName
  ? { readonly name?: Exclude<TName, undefined> }
  : { readonly name: TName });

/** Type-erased `ToolDefinition` for heterogeneous tool collections scoped to `TContext`. */
export type AnyToolDefinition<TContext = never> = ToolDefinition<any, any, TContext>;

/** Type-erased `DefinedTool` for heterogeneous registration APIs scoped to `TContext`. */
export type AnyDefinedTool<TContext = never> = DefinedTool<any, any, TContext>;

/** Callable disposer returned by `LlmToolsService.register()`; also works with TS 5.2 `using`. */
export type ToolRegistration = (() => void) & Disposable;

// ---------------------------------------------------------------------------
// Interceptors, Plugins & Execution
// ---------------------------------------------------------------------------

/** Read-only context passed to `ToolInterceptor`, modeled after NestJS `ExecutionContext`. */
export interface ToolExecutionContext<out TContext = unknown> {
  readonly tool: AnyToolDefinition;
  readonly args: unknown;
  readonly context: TContext;
  readonly signal: AbortSignal;
  readonly callId?: string;
  /** Original requested tool name when resolved via `resolveMissingTool`. */
  readonly requestedName?: string;
  getClass(): Type<unknown> | undefined;
  getHandler(): ((...args: any[]) => unknown) | undefined;
}

export type ToolNext = (overrideArgs?: unknown) => Promise<unknown>;

export type ToolInterceptorFn<in TContext = unknown> = (
  ctx: ToolExecutionContext<TContext>,
  next: ToolNext,
) => Awaitable<unknown>;

export interface ToolInterceptor<in TContext = unknown> {
  intercept: ToolInterceptorFn<TContext>;
}

export type ToolInterceptorEntry<TContext = unknown> =
  | ToolInterceptorFn<TContext>
  | ToolInterceptor<TContext>
  | Type<ToolInterceptor<TContext>>;

export interface ToolPlugin<TContext = unknown> {
  /** Pure pipe hook: filter, add, or transform the visible tools for this turn. */
  resolveTools?(
    tools: readonly AnyToolDefinition<TContext>[],
    ctx: { readonly context: TContext; readonly signal: AbortSignal },
  ): Awaitable<readonly AnyToolDefinition<TContext>[]>;

  /** Fallback hook when an exact tool name is not found (e.g. fuzzy name correction). */
  resolveMissingTool?(
    requestedName: string,
    tools: readonly AnyToolDefinition<TContext>[],
    ctx: { readonly context: TContext },
  ): AnyToolDefinition<TContext> | undefined;

  /** Optional execution interceptor with the exact same signature as ToolInterceptor. */
  intercept?: ToolInterceptorFn<TContext>;
}

export type ToolUseEntry<TContext = unknown> =
  | ToolInterceptorEntry<TContext>
  | ToolPlugin<TContext>
  | Type<ToolPlugin<TContext>>;

export interface ResolveToolsOptions<TContext = unknown> {
  readonly context?: TContext;
  readonly tags?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface ToolExecuteRequest<TContext = unknown> {
  readonly name: string;
  readonly arguments: string | Record<string, unknown>;
  readonly context?: TContext;
  readonly signal?: AbortSignal;
  readonly callId?: string;
  /** Optional legacy positional injection escape hatch. */
  readonly inject?: Record<number, unknown>;
}

export interface ResolvedToolkit<TContext = unknown> {
  readonly tools: readonly AnyToolDefinition<TContext>[];
  readonly context: TContext;
  execute<TResult = unknown>(
    request: Omit<ToolExecuteRequest<TContext>, "context"> & { readonly context?: TContext },
  ): Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Decorator Options & Legacy Container Shapes
// ---------------------------------------------------------------------------

export interface LlmToolParam {
  readonly name: string;
  readonly type: "string" | "number" | "boolean" | z.ZodType;
  readonly description?: string;
  readonly optional?: boolean;
}

/**
 * Options accepted by `@ToolParam()`.
 * When passing a Zod schema, use Zod's own `.optional()` / `.default()` instead of `optional: true`.
 */
export type ToolParamOptions =
  | string
  | {
      readonly name?: string;
      readonly description?: string;
      readonly type?: "string" | "number" | "boolean";
      readonly optional?: boolean;
    }
  | {
      readonly name?: string;
      readonly description?: string;
      readonly type: z.ZodType;
      readonly optional?: never;
    };

export interface LlmToolOptions<TInstance = unknown> {
  readonly name?: string;
  readonly description: string | ((instance: TInstance) => string);
  readonly summary?: string;
  readonly tags?: readonly string[];
  readonly annotations?: ToolAnnotations;
  readonly input?: z.ZodType<Record<string, unknown>>;
  readonly output?: z.ZodType;
  readonly meta?: ToolMeta;
}

/** Legacy container item shape retained for backward compatibility with TOOL_CONTAINER_TOKEN. */
export interface LlmToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly summary?: string;
  readonly tags?: readonly string[];
  readonly annotations?: Readonly<Required<ToolAnnotations>>;
  readonly inputSchema?: JsonSchemaObject;
  readonly parameters: Record<number, LlmToolParam>;
}

export interface MappedToolParam extends LlmToolParam {
  readonly paramIndex: number;
}

export interface MappedToolDefinition extends LlmToolDefinition {
  readonly handlerParamLen: number;
  readonly instance: unknown;
  readonly handler: (...args: any[]) => unknown;
  readonly parameters: Record<string, MappedToolParam>;
  readonly definition: AnyToolDefinition;
}

interface ContextKeyBrand<in out T> {
  /** Phantom type carrier; unused at runtime. */
  readonly [CONTEXT_KEY_TYPE]?: (value: T) => T;
}

export type ContextKey<T> = symbol & ContextKeyBrand<T>;

export interface TypedStateMap {
  get<T>(key: ContextKey<T>): T | undefined;
  set<T>(key: ContextKey<T>, value: T): this;
  has<T>(key: ContextKey<T>): boolean;
  delete<T>(key: ContextKey<T>): boolean;
}
