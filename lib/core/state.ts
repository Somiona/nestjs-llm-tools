import type { ContextKey, TypedStateMap } from "./types";

/** Creates a typed symbol key for sharing values cleanly inside `TypedStateMap` or `tool.meta`. */
export function createContextKey<T>(description: string): ContextKey<T> {
  return Symbol(description) as ContextKey<T>;
}

/** Creates a symbol-keyed runtime state map with compile-time type safety via `ContextKey<T>`. */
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
