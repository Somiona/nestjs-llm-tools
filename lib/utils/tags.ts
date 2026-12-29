const TAG_PATTERN = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;

export function validateToolTag(tag: string): void {
  if (typeof tag !== "string" || !TAG_PATTERN.test(tag)) {
    throw new Error(`Invalid tool tag "${String(tag)}".`);
  }
}

export function createTagMatcher(pattern: string): (tag: string) => boolean {
  if (typeof pattern !== "string" || !pattern) {
    throw new Error("Tool tag pattern must be a non-empty string.");
  }
  if (pattern === "*") {
    return () => true;
  }
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -2);
    validateToolTag(prefix);
    return (tag) => tag === prefix || tag.startsWith(`${prefix}.`);
  }
  validateToolTag(pattern);
  return (tag) => tag === pattern;
}

export function matchesToolTags(toolTags: readonly string[], patterns: readonly string[]): boolean {
  if (patterns.length === 0) return true;
  const matchers = patterns.map(createTagMatcher);
  return toolTags.some((tag) => matchers.some((matches) => matches(tag)));
}
