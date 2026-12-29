/** Normalizes a tool identifier for case- and separator-insensitive matching. */
export function normalizeToolName(name: string): string {
  return name.trim().toLowerCase().replace(/[_.-]/g, "");
}

/** Splits text on camelCase boundaries and non-alphanumeric Unicode separators. */
export function tokenizeText(text: string): string[] {
  return text
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Computes Levenshtein edit distance with early exit once every cell in a row
 * exceeds `maxDistance` (returning `maxDistance + 1`).
 */
export function boundedEditDistance(a: string, b: string, maxDistance: number): number {
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 0; i < a.length; i += 1) {
    const curr = [i + 1];
    let rowMin = curr[0]!;
    for (let j = 0; j < b.length; j += 1) {
      const cost = a[i] === b[j] ? 0 : 1;
      const val = Math.min(curr[j]! + 1, prev[j + 1]! + 1, prev[j]! + cost);
      curr[j + 1] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    prev = curr;
  }

  return prev[b.length]!;
}
