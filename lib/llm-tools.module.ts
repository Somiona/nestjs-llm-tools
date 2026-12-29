import { Module, type DynamicModule, type ModuleMetadata, type Provider } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import {
  MAPPED_TOOLS_TOKEN,
  MODULE_CONFIG_TOKEN,
  TOOL_CONTAINER_TOKEN,
  TOOL_USE_ITEMS_TOKEN,
} from "./core/constants";
import type { ToolUseEntry } from "./core/types";
import { LlmToolsLoader } from "./llm-tools.loader";
import { LlmToolsService } from "./llm-tools.service";

export interface LlmToolsModuleOptions<TContext = unknown> {
  /**
   * Prefix tool name with class name when no explicit `name` is provided.
   * @default true
   */
  prefixClassName?: boolean;
  /**
   * Separator between class name and method name when `prefixClassName` is true.
   * Defaults to `"_"` for OpenAI / Anthropic tool name compatibility (`^[a-zA-Z0-9_-]{1,64}$`).
   * @default "_"
   */
  nameSeparator?: string;
  /** Additional NestJS modules imported for DI-managed interceptors/plugins. */
  imports?: ModuleMetadata["imports"];
  /** Additional providers available to interceptors/plugins. */
  providers?: Provider[];
  /** Global interceptors and plugins executed in order. */
  use?: readonly ToolUseEntry<TContext>[];
}

@Module({})
export class LlmToolsModule {
  // Fresh instances per forRoot() call so multiple apps in one process don't share tool state
  private static createStateProviders(): Provider[] {
    return [
      {
        provide: TOOL_CONTAINER_TOKEN,
        useValue: [],
      },
      {
        provide: MAPPED_TOOLS_TOKEN,
        useValue: {},
      },
    ];
  }

  /**
   * Registers the global `LlmToolsModule` with isolated per-app tool registries,
   * automatic NestJS tool discovery, and optional global interceptors/plugins.
   */
  static forRoot<TContext = unknown>(options?: LlmToolsModuleOptions<TContext>): DynamicModule {
    const resolvedOptions = {
      prefixClassName: options?.prefixClassName ?? true,
      nameSeparator: options?.nameSeparator ?? "_",
    };

    return {
      module: LlmToolsModule,
      imports: [DiscoveryModule, ...(options?.imports ?? [])],
      providers: [
        ...this.createStateProviders(),
        { provide: MODULE_CONFIG_TOKEN, useValue: resolvedOptions },
        { provide: TOOL_USE_ITEMS_TOKEN, useValue: options?.use ?? [] },
        ...(options?.providers ?? []),
        LlmToolsLoader,
        LlmToolsService,
      ],
      global: true,
      exports: [LlmToolsService, TOOL_CONTAINER_TOKEN],
    };
  }
}
