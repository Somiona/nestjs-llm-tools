// ---------------------------------------------------------------------------
// NestJS Reflection Metadata Keys
// ---------------------------------------------------------------------------

export const TOOLS_METAKEY: unique symbol = Symbol.for("nestjs-llm-tools:tools");
export const TOOL_PARAM_METAKEY: unique symbol = Symbol.for("nestjs-llm-tools:tool-param");
export const TOOL_CONTEXT_METAKEY: unique symbol = Symbol.for("nestjs-llm-tools:tool-context");
export const TOOL_SIGNAL_METAKEY: unique symbol = Symbol.for("nestjs-llm-tools:tool-signal");
export const TOOL_INTERCEPTORS_METAKEY: unique symbol = Symbol.for(
  "nestjs-llm-tools:tool-interceptors",
);

// ---------------------------------------------------------------------------
// NestJS DI Provider Tokens
// ---------------------------------------------------------------------------

export const TOOL_CONTAINER_TOKEN: unique symbol = Symbol.for("nestjs-llm-tools:tool-container");
export const MODULE_CONFIG_TOKEN: unique symbol = Symbol.for("nestjs-llm-tools:module-config");
export const MAPPED_TOOLS_TOKEN: unique symbol = Symbol.for("nestjs-llm-tools:mapped-tools");
export const TOOL_USE_ITEMS_TOKEN: unique symbol = Symbol.for("nestjs-llm-tools:tool-use-items");

// ---------------------------------------------------------------------------
// Runtime Brand & Well-Known Symbols
// ---------------------------------------------------------------------------

export const DEFINED_TOOL_SYMBOL: unique symbol = Symbol.for("nestjs-llm-tools:defined-tool");
export const ERROR_KIND_SYMBOL: unique symbol = Symbol.for("nestjs-llm-tools:error-kind");

/** Uses native `Symbol.dispose` when present, falling back to `Symbol.for("Symbol.dispose")`. */
export const DISPOSE_SYMBOL: typeof Symbol.dispose =
  typeof Symbol.dispose === "symbol"
    ? Symbol.dispose
    : (Symbol.for("Symbol.dispose") as typeof Symbol.dispose);

// ---------------------------------------------------------------------------
// Type-Only Phantom Brand Symbols (erased at runtime)
// ---------------------------------------------------------------------------

export declare const SCHEMA_TYPES_BRAND: unique symbol;
export declare const CONTEXT_KEY_TYPE: unique symbol;
