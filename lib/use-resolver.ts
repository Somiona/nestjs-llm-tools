import type { Type } from "@nestjs/common";
import type { ModuleRef } from "@nestjs/core";
import type {
  ToolInterceptor,
  ToolInterceptorEntry,
  ToolInterceptorFn,
  ToolPlugin,
  ToolUseEntry,
} from "./core/types";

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

/**
 * Resolves a class token, instance, or function entry passed via `use` / `@UseToolInterceptors`.
 * Class tokens are looked up in NestJS DI first, falling back to `new entry()` for zero-arg classes.
 */
export function resolveUseEntry<TContext>(
  entry: ToolUseEntry<TContext>,
  moduleRef?: ModuleRef,
): ToolInterceptorFn<TContext> | ToolInterceptor<TContext> | ToolPlugin<TContext> {
  if (isClassToken<TContext>(entry)) {
    if (moduleRef) {
      try {
        return moduleRef.get(entry, { strict: false });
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

/** Resolves all `ToolPlugin` instances from `useEntries` in declaration order. */
export function resolvePlugins<TContext>(
  useEntries: readonly ToolUseEntry<TContext>[],
  moduleRef?: ModuleRef,
): ToolPlugin<TContext>[] {
  const plugins: ToolPlugin<TContext>[] = [];
  for (const entry of useEntries) {
    const resolved = resolveUseEntry(entry, moduleRef);
    if (isPluginObject<TContext>(resolved)) {
      plugins.push(resolved);
    }
  }
  return plugins;
}

/** Resolves all interceptor functions (standalone or plugin-attached) from `useEntries`. */
export function resolveGlobalInterceptors<TContext>(
  useEntries: readonly ToolUseEntry<TContext>[],
  moduleRef?: ModuleRef,
): ToolInterceptorFn<TContext>[] {
  const fns: ToolInterceptorFn<TContext>[] = [];
  for (const entry of useEntries) {
    const resolved = resolveUseEntry(entry, moduleRef);
    if (typeof resolved === "function") {
      fns.push(resolved);
    } else if (resolved && typeof resolved.intercept === "function") {
      fns.push(resolved.intercept.bind(resolved));
    }
  }
  return fns;
}

/** Resolves a single `ToolInterceptorEntry` into a callable `ToolInterceptorFn`. */
export function resolveInterceptorFn<TContext>(
  entry: ToolInterceptorEntry<TContext>,
  moduleRef?: ModuleRef,
): ToolInterceptorFn<TContext> {
  const resolved = resolveUseEntry(entry, moduleRef);
  if (typeof resolved === "function") {
    return resolved;
  }
  if (resolved && typeof resolved.intercept === "function") {
    return resolved.intercept.bind(resolved);
  }
  throw new Error("Invalid ToolInterceptor entry.");
}
