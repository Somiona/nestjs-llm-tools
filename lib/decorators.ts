import { SetMetadata } from "@nestjs/common";
import type { z } from "zod";
import {
  TOOL_CONTEXT_METAKEY,
  TOOL_INTERCEPTORS_METAKEY,
  TOOL_PARAM_METAKEY,
  TOOL_SIGNAL_METAKEY,
  TOOLS_METAKEY,
} from "./core/constants";
import { defineTool, EMPTY_INPUT_SCHEMA, type DefineToolSpec } from "./core/define-tool";
import type {
  Awaitable,
  DefinedTool,
  LlmToolOptions,
  LlmToolParam,
  ToolCallMeta,
  ToolInterceptorEntry,
  ToolInterceptorFn,
  ToolParamOptions,
  ToolPlugin,
} from "./core/types";
import { getParamName } from "./utils/get-param-name";

// Excludes `undefined` on `propertyKey` so LSP rejects putting param decorators on constructors.
type MethodParamDecorator = (
  target: object,
  propertyKey: string | symbol,
  parameterIndex: number,
) => void;

type TypedMethodDecorator<TConstraint extends (...args: any[]) => unknown> = <
  T extends TConstraint,
>(
  target: object,
  propertyKey: string | symbol,
  descriptor: TypedPropertyDescriptor<T>,
) => TypedPropertyDescriptor<T> | void;

/**
 * Overloads for `@LlmTool()`:
 * - String shorthand or options without `input` -> parameter-decorator mode (`@ToolParam`).
 * - Options with `input` schema -> whole-object mode with compile-time signature checking.
 * - Options with `output` schema -> also checks the method return type in both modes.
 */
export interface LlmToolDecoratorFactory {
  (description: string): TypedMethodDecorator<(...args: any[]) => unknown>;
  <I extends z.ZodType<Record<string, unknown>>, O extends z.ZodType, Self = unknown>(
    options: LlmToolOptions<Self> & { readonly input: I; readonly output: O },
  ): TypedMethodDecorator<
    (input: z.output<I>, context: any, meta: ToolCallMeta) => Awaitable<z.input<O>>
  >;
  <I extends z.ZodType<Record<string, unknown>>, Self = unknown>(
    options: LlmToolOptions<Self> & { readonly input: I; readonly output?: undefined },
  ): TypedMethodDecorator<
    (input: z.output<I>, context: any, meta: ToolCallMeta) => Awaitable<unknown>
  >;
  <O extends z.ZodType, Self = unknown>(
    options: LlmToolOptions<Self> & { readonly input?: never; readonly output: O },
  ): TypedMethodDecorator<(...args: any[]) => Awaitable<z.input<O>>>;
  <Self = unknown>(
    options: LlmToolOptions<Self> & { readonly input?: never },
  ): TypedMethodDecorator<(...args: any[]) => unknown>;
}

/**
 * Marks a NestJS service or controller method as an LLM tool.
 *
 * @example
 * ```ts
 * @LlmTool("Get current weather")
 * getWeather(@ToolParam("City name") city: string) { ... }
 * ```
 */
export const LlmTool: LlmToolDecoratorFactory = ((
  descriptionOrOptions: string | LlmToolOptions,
): MethodDecorator => {
  const options: LlmToolOptions =
    typeof descriptionOrOptions === "string"
      ? { description: descriptionOrOptions }
      : { ...descriptionOrOptions };

  const setMeta = SetMetadata(TOOLS_METAKEY, options);

  return (target, propertyKey, descriptor) => {
    if (typeof descriptor.value !== "function") {
      throw new Error(`@LlmTool can only be applied to methods (${String(propertyKey)}).`);
    }
    if (Reflect.hasOwnMetadata(TOOLS_METAKEY, descriptor.value)) {
      throw new Error(`Duplicate @LlmTool declaration on "${String(propertyKey)}".`);
    }
    return setMeta(target, propertyKey, descriptor);
  };
}) as LlmToolDecoratorFactory;

type PRIMITIVES = "string" | "number" | "boolean";
const PRIMITIVE_TYPE_MAP: Map<object, PRIMITIVES> = new Map();
PRIMITIVE_TYPE_MAP.set(String, "string");
PRIMITIVE_TYPE_MAP.set(Number, "number");
PRIMITIVE_TYPE_MAP.set(Boolean, "boolean");

/**
 * Marks a method parameter as a tool input field.
 * Accepts a description shorthand (`@ToolParam("City name")`) or full options.
 */
export const ToolParam = (option?: ToolParamOptions): MethodParamDecorator => {
  const normalized = typeof option === "string" ? { description: option } : option;

  return function (target: object, propertyKey: string | symbol, parameterIndex: number) {
    if (propertyKey === undefined) {
      throw new Error("@ToolParam can only be applied to method parameters.");
    }

    const existingMeta =
      (Reflect.getOwnMetadata(TOOL_PARAM_METAKEY, target, propertyKey) as
        | Record<number, LlmToolParam>
        | undefined) ?? {};

    if (Object.hasOwn(existingMeta, parameterIndex)) {
      throw new Error(
        `Duplicate @ToolParam at parameter index ${parameterIndex} of "${String(propertyKey)}".`,
      );
    }

    const name = normalized?.name ?? getParamName(target, propertyKey, parameterIndex);
    if (!name) {
      throw new Error(
        `Cannot infer parameter name. Please specify the 'name' option in ToolParam for ${String(propertyKey)}[${parameterIndex}].`,
      );
    }

    let type: LlmToolParam["type"] | undefined = normalized?.type;
    if (type == null) {
      const designTypes = Reflect.getMetadata("design:paramtypes", target, propertyKey) as
        | unknown[]
        | undefined;
      const designType = designTypes?.[parameterIndex];
      if (!designType || !PRIMITIVE_TYPE_MAP.has(designType as object)) {
        throw new Error(
          `Cannot use inferred type ${String(designType)} except for number, string or boolean`,
        );
      }
      type = PRIMITIVE_TYPE_MAP.get(designType as object);
    }

    if (!type) {
      throw new Error(
        `Cannot infer parameter type. Please specify the 'type' option in ToolParam for ${String(propertyKey)}[${parameterIndex}].`,
      );
    }

    const resolvedParam: LlmToolParam = {
      ...(normalized?.description !== undefined ? { description: normalized.description } : {}),
      ...(typeof type === "string" && normalized?.optional ? { optional: true } : {}),
      name,
      type,
    };

    Reflect.defineMetadata(
      TOOL_PARAM_METAKEY,
      { ...existingMeta, [parameterIndex]: resolvedParam },
      target,
      propertyKey,
    );
  };
};

/** Injects the caller's execution context (`context`) into this parameter position. */
export const ToolContext = (): MethodParamDecorator => {
  return function (target: object, propertyKey: string | symbol, parameterIndex: number) {
    if (propertyKey === undefined) {
      throw new Error("@ToolContext can only be applied to method parameters.");
    }
    const existing = Reflect.getOwnMetadata(TOOL_CONTEXT_METAKEY, target, propertyKey) as
      | number
      | undefined;
    if (existing !== undefined) {
      throw new Error(`Duplicate @ToolContext declaration on "${String(propertyKey)}".`);
    }
    Reflect.defineMetadata(TOOL_CONTEXT_METAKEY, parameterIndex, target, propertyKey);
  };
};

/** Injects the cooperative `AbortSignal` for this tool call into this parameter position. */
export const ToolSignal = (): MethodParamDecorator => {
  return function (target: object, propertyKey: string | symbol, parameterIndex: number) {
    if (propertyKey === undefined) {
      throw new Error("@ToolSignal can only be applied to method parameters.");
    }
    const existing = Reflect.getOwnMetadata(TOOL_SIGNAL_METAKEY, target, propertyKey) as
      | number
      | undefined;
    if (existing !== undefined) {
      throw new Error(`Duplicate @ToolSignal declaration on "${String(propertyKey)}".`);
    }
    Reflect.defineMetadata(TOOL_SIGNAL_METAKEY, parameterIndex, target, propertyKey);
  };
};

/**
 * Attach one or more `ToolInterceptor` classes or functions to a provider class,
 * an `@LlmTool` method, or a `defineTool()` class property.
 */
export function UseToolInterceptors(
  ...interceptors: readonly ToolInterceptorEntry<never>[]
): ClassDecorator & MethodDecorator & PropertyDecorator {
  return (target: object, propertyKey?: string | symbol, descriptor?: PropertyDescriptor) => {
    if (propertyKey === undefined) {
      const existing =
        (Reflect.getOwnMetadata(TOOL_INTERCEPTORS_METAKEY, target) as
          | ToolInterceptorEntry<never>[]
          | undefined) ?? [];
      Reflect.defineMetadata(TOOL_INTERCEPTORS_METAKEY, [...existing, ...interceptors], target);
      return;
    }

    if (descriptor && typeof descriptor.value === "function") {
      const existing =
        (Reflect.getOwnMetadata(TOOL_INTERCEPTORS_METAKEY, descriptor.value) as
          | ToolInterceptorEntry<never>[]
          | undefined) ?? [];
      Reflect.defineMetadata(
        TOOL_INTERCEPTORS_METAKEY,
        [...existing, ...interceptors],
        descriptor.value,
      );
      return;
    }

    const existing =
      (Reflect.getOwnMetadata(TOOL_INTERCEPTORS_METAKEY, target, propertyKey) as
        | ToolInterceptorEntry<never>[]
        | undefined) ?? [];
    Reflect.defineMetadata(
      TOOL_INTERCEPTORS_METAKEY,
      [...existing, ...interceptors],
      target,
      propertyKey,
    );
  };
}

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
