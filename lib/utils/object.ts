export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Deep-clones and freezes plain JSON values so cached schemas cannot be mutated. */
export function freezeJsonValue<T>(value: T): T {
  const ancestors = new Set<object>();

  function cloneAndFreeze(current: unknown): unknown {
    if (
      current === null ||
      current === undefined ||
      typeof current === "string" ||
      typeof current === "boolean" ||
      (typeof current === "number" && Number.isFinite(current))
    ) {
      return current;
    }
    if (typeof current !== "object") {
      throw new Error("JSON Schema must contain only plain JSON values.");
    }
    if (ancestors.has(current)) {
      throw new Error("JSON Schema cannot contain circular references.");
    }
    ancestors.add(current);
    const cloned = Array.isArray(current)
      ? current.map(cloneAndFreeze)
      : Object.fromEntries(
          Object.entries(current).map(([key, child]) => [key, cloneAndFreeze(child)]),
        );
    ancestors.delete(current);
    return Object.freeze(cloned);
  }

  return cloneAndFreeze(value) as T;
}
