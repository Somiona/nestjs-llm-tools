export const TOOLS_METAKEY: unique symbol = Symbol.for("nestjs-llm-tools:tools");
export const TOOL_PARAM_METAKEY: unique symbol = Symbol.for("nestjs-llm-tools:tool-param");
export const TOOL_CONTEXT_METAKEY: unique symbol = Symbol.for("nestjs-llm-tools:tool-context");
export const TOOL_SIGNAL_METAKEY: unique symbol = Symbol.for("nestjs-llm-tools:tool-signal");
export const TOOL_INTERCEPTORS_METAKEY: unique symbol = Symbol.for(
  "nestjs-llm-tools:tool-interceptors",
);

export const DEFINED_TOOL_SYMBOL: unique symbol = Symbol.for("nestjs-llm-tools:defined-tool");

export const TOOL_CONTAINER_TOKEN: unique symbol = Symbol.for("nestjs-llm-tools:tool-container");
export const MODULE_CONFIG_TOKEN: unique symbol = Symbol.for("nestjs-llm-tools:module-config");
export const MAPPED_TOOLS_TOKEN: unique symbol = Symbol.for("nestjs-llm-tools:mapped-tools");
export const TOOL_USE_ITEMS_TOKEN: unique symbol = Symbol.for("nestjs-llm-tools:tool-use-items");
