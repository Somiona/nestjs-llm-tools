import { Inject, Injectable, Scope, type OnModuleInit, type Type } from "@nestjs/common";
import { DiscoveryService, MetadataScanner, Reflector } from "@nestjs/core";
import {
  MAPPED_TOOLS_TOKEN,
  MODULE_CONFIG_TOKEN,
  TOOL_CONTAINER_TOKEN,
  TOOL_CONTEXT_METAKEY,
  TOOL_INTERCEPTORS_METAKEY,
  TOOL_PARAM_METAKEY,
  TOOL_SIGNAL_METAKEY,
  TOOLS_METAKEY,
} from "./core/constants";
import { isDefinedTool, materializeDefinedTool } from "./core/define-tool";
import { buildParamsZodObject, createZodSchemaAdapter, normalizeAnnotations } from "./core/schema";
import type {
  AnyToolDefinition,
  LlmToolDefinition,
  LlmToolOptions,
  LlmToolParam,
  MappedToolDefinition,
  MappedToolParam,
  ToolCallMeta,
  ToolInterceptorEntry,
} from "./core/types";
import { validateToolTag } from "./utils/tags";
import type { LlmToolsModuleOptions } from "./llm-tools.module";

const FORBIDDEN_PARAM_NAMES = new Set(["__proto__", "constructor", "prototype"]);

@Injectable()
export class LlmToolsLoader implements OnModuleInit {
  constructor(
    private readonly discoveryService: DiscoveryService,
    private readonly metadataScanner: MetadataScanner,
    private readonly reflector: Reflector,
    @Inject(TOOL_CONTAINER_TOKEN)
    private readonly container: LlmToolDefinition[],
    @Inject(MAPPED_TOOLS_TOKEN)
    private readonly mapped: Record<string, MappedToolDefinition>,
    @Inject(MODULE_CONFIG_TOKEN)
    private readonly moduleOptions: LlmToolsModuleOptions,
  ) {}

  /**
   * Scans all NestJS providers and controllers for `@LlmTool` methods and `defineTool()`
   * properties, enforces static dependency trees, and registers them into the module store.
   */
  onModuleInit(): void {
    const providers = [
      ...this.discoveryService.getProviders(),
      ...this.discoveryService.getControllers(),
    ];

    const prefixClassName = this.moduleOptions.prefixClassName ?? true;
    const separator = this.moduleOptions.nameSeparator ?? "_";

    for (const provider of providers) {
      if (provider.isAlias) continue;

      const instance: unknown = provider.instance;
      const prototype: object | null | undefined =
        instance && typeof instance === "object"
          ? Object.getPrototypeOf(instance)
          : provider.metatype?.prototype;
      if (!prototype || prototype === Object.prototype) continue;

      const providerClass = prototype.constructor as Type<unknown>;
      const classInterceptors =
        (Reflect.getOwnMetadata(TOOL_INTERCEPTORS_METAKEY, providerClass) as
          | ToolInterceptorEntry<never>[]
          | undefined) ?? [];

      const methods = this.metadataScanner.getAllMethodNames(prototype);
      const definedMethodTools = methods
        .map((methodName) => {
          const method: unknown = Reflect.get(prototype, methodName);
          if (typeof method !== "function") return null;
          const metadata = this.reflector.get<LlmToolOptions | undefined>(TOOLS_METAKEY, method);
          return metadata !== undefined
            ? ([methodName, metadata, method as (...args: any[]) => unknown] as const)
            : null;
        })
        .filter((entry) => entry !== null);

      const definedPropertyTools =
        instance && typeof instance === "object"
          ? Reflect.ownKeys(instance).flatMap((key) => {
              const value: unknown = Reflect.get(instance, key);
              return isDefinedTool<never>(value) ? ([[key, value]] as const) : [];
            })
          : [];

      if (definedMethodTools.length === 0 && definedPropertyTools.length === 0) continue;

      if (provider.scope === Scope.TRANSIENT || !provider.isDependencyTreeStatic()) {
        throw new Error(
          `LLM tool provider "${String(provider.name)}" must have a static dependency tree (Scope.DEFAULT).`,
        );
      }
      if (!instance || typeof instance !== "object") {
        throw new Error(`LLM tool provider "${String(provider.name)}" is not initialized.`);
      }

      for (const [methodName, options, protoMethod] of definedMethodTools) {
        this.registerMethodTool({
          providerName: String(provider.name),
          providerClass,
          classInterceptors,
          instance,
          prototype,
          methodName,
          options,
          protoMethod,
          prefixClassName,
          separator,
        });
      }

      for (const [propertyKey, defined] of definedPropertyTools) {
        const defaultName = prefixClassName
          ? `${String(provider.name)}${separator}${String(propertyKey)}`
          : String(propertyKey);
        const propInterceptors =
          (Reflect.getOwnMetadata(TOOL_INTERCEPTORS_METAKEY, prototype, propertyKey) as
            | ToolInterceptorEntry<never>[]
            | undefined) ?? [];

        const definition = materializeDefinedTool<never>(defined, defaultName, {
          source: { target: providerClass, handler: defined.execute, propertyKey },
          interceptors: [...classInterceptors, ...propInterceptors],
        });

        this.storeTool(definition, {}, instance, defined.execute, defined.execute.length);
      }
    }
  }

  /**
   * Compiles a single `@LlmTool`-decorated method into a `ToolDefinition`, supporting both
   * whole-input Zod schema mode (`options.input`) and positional `@ToolParam` / `@ToolContext` /
   * `@ToolSignal` parameter injection mode.
   */
  private registerMethodTool(args: {
    providerName: string;
    providerClass: Type<unknown>;
    classInterceptors: readonly ToolInterceptorEntry<never>[];
    instance: object;
    prototype: object;
    methodName: string;
    options: LlmToolOptions;
    protoMethod: (...a: any[]) => unknown;
    prefixClassName: boolean;
    separator: string;
  }) {
    const {
      providerName,
      providerClass,
      classInterceptors,
      instance,
      prototype,
      methodName,
      options,
      protoMethod,
      prefixClassName,
      separator,
    } = args;

    const name =
      options.name ?? (prefixClassName ? `${providerName}${separator}${methodName}` : methodName);

    const description =
      typeof options.description === "function"
        ? options.description(instance)
        : options.description;

    const tags = Object.freeze([...new Set(options.tags ?? [])]);
    tags.forEach(validateToolTag);

    const params =
      (Reflect.getOwnMetadata(TOOL_PARAM_METAKEY, prototype, methodName) as
        | Record<number, LlmToolParam>
        | undefined) ?? {};
    const contextIndex = Reflect.getOwnMetadata(TOOL_CONTEXT_METAKEY, prototype, methodName) as
      | number
      | undefined;
    const signalIndex = Reflect.getOwnMetadata(TOOL_SIGNAL_METAKEY, prototype, methodName) as
      | number
      | undefined;

    const methodInterceptors =
      (Reflect.getOwnMetadata(TOOL_INTERCEPTORS_METAKEY, protoMethod) as
        | ToolInterceptorEntry<never>[]
        | undefined) ?? [];
    const interceptors = [...classInterceptors, ...methodInterceptors];

    const designParamTypes = Reflect.getMetadata("design:paramtypes", prototype, methodName) as
      | unknown[]
      | undefined;
    const boundMethod: unknown = Reflect.get(instance, methodName);
    const handler =
      typeof boundMethod === "function" ? (boundMethod as (...a: any[]) => unknown) : protoMethod;
    const handlerParamLen = designParamTypes?.length ?? handler.length;

    const outputValidator = options.output
      ? createZodSchemaAdapter(options.output, name, "output")
      : undefined;

    if (options.input) {
      if (
        Object.keys(params).length > 0 ||
        contextIndex !== undefined ||
        signalIndex !== undefined
      ) {
        throw new Error(
          `Whole-input tool "${name}" cannot be combined with @ToolParam, @ToolContext, or @ToolSignal.`,
        );
      }

      const inputValidator = createZodSchemaAdapter(options.input, name, "input");
      const definition: AnyToolDefinition = Object.freeze({
        name,
        description,
        ...(options.summary !== undefined ? { summary: options.summary } : {}),
        tags,
        annotations: normalizeAnnotations(options.annotations),
        inputSchema: inputValidator.jsonSchema,
        ...(outputValidator ? { outputSchema: outputValidator.jsonSchema } : {}),
        inputValidator,
        ...(outputValidator ? { outputValidator } : {}),
        source: { target: providerClass, handler: protoMethod, propertyKey: methodName },
        ...(interceptors.length > 0 ? { interceptors } : {}),
        ...(options.meta ? { meta: options.meta } : {}),
        execute: (input: unknown, context: unknown, meta: ToolCallMeta) =>
          Reflect.apply(handler, instance, [input, context, meta]),
      });

      this.storeTool(definition, {}, instance, handler, handlerParamLen);
      return;
    }

    const mappedParams: Record<string, MappedToolParam> = Object.create(null);
    const paramIndices = new Set<number>();

    for (const [indexKey, param] of Object.entries(params)) {
      const paramIndex = Number.parseInt(indexKey, 10);
      if (
        !param.name ||
        FORBIDDEN_PARAM_NAMES.has(param.name) ||
        Object.hasOwn(mappedParams, param.name)
      ) {
        throw new Error(`Invalid or duplicate parameter "${param.name}" in tool "${name}".`);
      }
      paramIndices.add(paramIndex);
      mappedParams[param.name] = { ...param, paramIndex };
    }

    if (contextIndex !== undefined && paramIndices.has(contextIndex)) {
      throw new Error(
        `Parameter index ${contextIndex} of tool "${name}" cannot have both @ToolParam and @ToolContext.`,
      );
    }
    if (
      signalIndex !== undefined &&
      (paramIndices.has(signalIndex) || signalIndex === contextIndex)
    ) {
      throw new Error(
        `Parameter index ${signalIndex} of tool "${name}" conflicts with another parameter decorator.`,
      );
    }

    const inputValidator = createZodSchemaAdapter(buildParamsZodObject(params), name, "input");
    const argLength = Math.max(
      handlerParamLen,
      contextIndex !== undefined ? contextIndex + 1 : 0,
      signalIndex !== undefined ? signalIndex + 1 : 0,
      ...Array.from(paramIndices, (idx) => idx + 1),
    );

    const definition: AnyToolDefinition = Object.freeze({
      name,
      description,
      ...(options.summary !== undefined ? { summary: options.summary } : {}),
      tags,
      annotations: normalizeAnnotations(options.annotations),
      inputSchema: inputValidator.jsonSchema,
      ...(outputValidator ? { outputSchema: outputValidator.jsonSchema } : {}),
      inputValidator,
      ...(outputValidator ? { outputValidator } : {}),
      source: { target: providerClass, handler: protoMethod, propertyKey: methodName },
      ...(interceptors.length > 0 ? { interceptors } : {}),
      ...(options.meta ? { meta: options.meta } : {}),
      execute: (input: Record<string, unknown>, context: unknown, meta: ToolCallMeta) => {
        const callArgs: unknown[] = new Array(argLength);
        for (const [paramName, paramDef] of Object.entries(mappedParams)) {
          callArgs[paramDef.paramIndex] = input[paramName];
        }
        if (contextIndex !== undefined) {
          callArgs[contextIndex] = context;
        }
        if (signalIndex !== undefined) {
          callArgs[signalIndex] = meta.signal;
        }
        return Reflect.apply(handler, instance, callArgs);
      },
    });

    this.storeTool(definition, params, instance, handler, argLength, mappedParams);
  }

  /** Registers a compiled tool into both the mapped lookup table and legacy container array. */
  private storeTool(
    definition: AnyToolDefinition,
    params: Record<number, LlmToolParam>,
    instance: unknown,
    handler: (...args: any[]) => unknown,
    handlerParamLen: number,
    mappedParams: Record<string, MappedToolParam> = Object.create(null),
  ) {
    if (Object.hasOwn(this.mapped, definition.name)) {
      throw new Error(`Duplicate LLM tool name "${definition.name}".`);
    }

    const legacyDef: LlmToolDefinition = {
      name: definition.name,
      description: definition.description,
      ...(definition.summary !== undefined ? { summary: definition.summary } : {}),
      tags: definition.tags,
      annotations: definition.annotations,
      inputSchema: definition.inputSchema,
      parameters: params,
    };

    this.mapped[definition.name] = {
      ...legacyDef,
      handler,
      handlerParamLen,
      parameters: mappedParams,
      instance,
      definition,
    };
    this.container.push(legacyDef);
  }
}
