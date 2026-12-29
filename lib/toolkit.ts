import type { z } from "zod";
import { defineTool, EMPTY_INPUT_SCHEMA, type DefineToolSpec } from "./core/define-tool";
import type {
  Awaitable,
  DefinedTool,
  LlmToolOptions,
  ToolCallMeta,
  ToolInterceptorFn,
  ToolPlugin,
} from "./core/types";
import { LlmTool, type TypedMethodDecorator } from "./decorators";

export interface ScopedLlmToolDecoratorFactory<TContext> {
  (description: string): MethodDecorator;
  <I extends z.ZodType<Record<string, unknown>>, O extends z.ZodType, Self = unknown>(
    options: LlmToolOptions<Self> & { readonly input: I; readonly output: O },
  ): TypedMethodDecorator<
    (input: z.output<I>, context: TContext, meta: ToolCallMeta) => Awaitable<z.input<O>>
  >;
  <I extends z.ZodType<Record<string, unknown>>, Self = unknown>(
    options: LlmToolOptions<Self> & { readonly input: I; readonly output?: undefined },
  ): TypedMethodDecorator<
    (input: z.output<I>, context: TContext, meta: ToolCallMeta) => Awaitable<unknown>
  >;
  <O extends z.ZodType, Self = unknown>(
    options: LlmToolOptions<Self> & { readonly input?: never; readonly output: O },
  ): TypedMethodDecorator<(...args: any[]) => Awaitable<z.input<O>>>;
  <Self = unknown>(options: LlmToolOptions<Self> & { readonly input?: never }): MethodDecorator;
}

export interface ToolKit<TContext> {
  defineTool<
    TInputSchema extends z.ZodType = typeof EMPTY_INPUT_SCHEMA,
    TOutputSchema extends z.ZodType | undefined = undefined,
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
  >;
  defineInterceptor(fn: ToolInterceptorFn<TContext>): ToolInterceptorFn<TContext>;
  definePlugin(plugin: ToolPlugin<TContext>): ToolPlugin<TContext>;
  readonly LlmTool: ScopedLlmToolDecoratorFactory<TContext>;
}

/**
 * Creates app-scoped helpers pre-bound to `TContext` (similar to tRPC's `initTRPC.context<C>()`),
 * so tools, interceptors, and plugins infer your context type automatically.
 *
 * @example
 * ```ts
 * export const { defineTool, defineInterceptor, LlmTool } = createToolKit<AppContext>();
 * ```
 */
export function createToolKit<TContext>(): ToolKit<TContext> {
  return {
    defineTool<
      TInputSchema extends z.ZodType = typeof EMPTY_INPUT_SCHEMA,
      TOutputSchema extends z.ZodType | undefined = undefined,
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
      return defineTool<TInputSchema, TOutputSchema, TContext, TName, TTags>(spec);
    },
    defineInterceptor(fn: ToolInterceptorFn<TContext>): ToolInterceptorFn<TContext> {
      return fn;
    },
    definePlugin(plugin: ToolPlugin<TContext>): ToolPlugin<TContext> {
      return plugin;
    },
    LlmTool: LlmTool as ScopedLlmToolDecoratorFactory<TContext>,
  };
}
