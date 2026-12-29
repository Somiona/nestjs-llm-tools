import type { ToolDefinition, ToolInterceptorFn } from "../../core/types";
import { isPlainObject } from "../../utils/object";

export type CompactOutputMode = "auto" | "tsv" | "markdown-table" | "compact-json" | "raw";

export interface CompactOutputOptions {
  /** Rendering strategy. @default "auto" */
  readonly mode?: CompactOutputMode;
  /** Minimum homogeneous row count before auto-converting arrays to TSV. @default 3 */
  readonly minArrayLength?: number;
  /** Display placeholder for `null` / `undefined` table cells. @default "—" */
  readonly nullDisplay?: string;
  /** Strip `null` and `undefined` properties in compact JSON mode. @default true */
  readonly stripNullish?: boolean;
  /** Per-tool mode override (for example reading `tool.meta?.outputFormat`). */
  readonly resolveMode?: (tool: ToolDefinition) => CompactOutputMode | undefined;
}

function isScalar(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/**
 * Validates that `rows` is a homogeneous array of flat scalar-valued plain objects
 * meeting `minLength`, returning the union of headers and row records for tabular rendering.
 */
function extractFlatTable(
  rows: readonly unknown[],
  minLength: number,
): { headers: string[]; rows: Record<string, unknown>[] } | undefined {
  if (rows.length < minLength) return undefined;
  const headerSet = new Set<string>();
  const records: Record<string, unknown>[] = [];

  for (const row of rows) {
    if (!isPlainObject(row)) return undefined;
    const entries = Object.entries(row);
    if (entries.length === 0) return undefined;
    for (const [key, val] of entries) {
      if (!isScalar(val)) return undefined;
      headerSet.add(key);
    }
    records.push(row);
  }

  return { headers: [...headerSet], rows: records };
}

function formatTsvCell(value: unknown, nullDisplay: string): string {
  if (value === null || value === undefined) return nullDisplay;
  return String(value)
    .replace(/\\/gu, "\\\\")
    .replace(/\t/gu, "\\t")
    .replace(/\r/gu, "\\r")
    .replace(/\n/gu, "\\n");
}

function renderTsv(
  headers: readonly string[],
  rows: readonly Record<string, unknown>[],
  nullDisplay: string,
): string {
  const lines = [headers.join("\t")];
  for (const row of rows) {
    lines.push(headers.map((h) => formatTsvCell(row[h], nullDisplay)).join("\t"));
  }
  return lines.join("\n");
}

function formatMarkdownCell(value: unknown, nullDisplay: string): string {
  if (value === null || value === undefined) return nullDisplay;
  return String(value).replace(/\|/gu, "\\|").replace(/\r?\n/gu, " ");
}

function renderMarkdownTable(
  headers: readonly string[],
  rows: readonly Record<string, unknown>[],
  nullDisplay: string,
): string {
  const headerLine = `| ${headers.join(" | ")} |`;
  const sepLine = `| ${headers.map(() => "---").join(" | ")} |`;
  const bodyLines = rows.map(
    (row) => `| ${headers.map((h) => formatMarkdownCell(row[h], nullDisplay)).join(" | ")} |`,
  );
  return [headerLine, sepLine, ...bodyLines].join("\n");
}

function stripNullishDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNullishDeep);
  if (isPlainObject(value)) {
    const cleaned: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (child === null || child === undefined) continue;
      cleaned[key] = stripNullishDeep(child);
    }
    return cleaned;
  }
  return value;
}

/**
 * Compacts a structured value according to `mode`: renders flat arrays (or `{ scalarMeta, items }`
 * envelopes) as TSV/Markdown tables when eligible, or falls back to compact JSON.
 */
function renderValue(
  value: unknown,
  mode: CompactOutputMode,
  minArrayLength: number,
  nullDisplay: string,
  stripNullish: boolean,
): unknown {
  if (mode === "raw" || value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (mode === "compact-json") {
    return JSON.stringify(stripNullish ? stripNullishDeep(value) : value);
  }

  const effectiveMin = mode === "auto" ? minArrayLength : 1;
  const renderTable = mode === "markdown-table" ? renderMarkdownTable : renderTsv;

  if (Array.isArray(value)) {
    const table = extractFlatTable(value, effectiveMin);
    if (table) return renderTable(table.headers, table.rows, nullDisplay);
    return JSON.stringify(stripNullish ? stripNullishDeep(value) : value);
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    const arrayEntries = entries.filter(([, v]) => Array.isArray(v));
    if (
      arrayEntries.length === 1 &&
      entries.every(([k, v]) => k === arrayEntries[0]![0] || isScalar(v))
    ) {
      const [arrayKey, arrayVal] = arrayEntries[0]!;
      const table = extractFlatTable(arrayVal as unknown[], effectiveMin);
      if (table) {
        const metaParts = entries
          .filter(([k, v]) => k !== arrayKey && (!stripNullish || (v !== null && v !== undefined)))
          .map(([k, v]) => `${k}=${formatTsvCell(v, nullDisplay)}`);
        const prefix = metaParts.length > 0 ? `${metaParts.join(" ")}\n` : "";
        return `${prefix}${renderTable(table.headers, table.rows, nullDisplay)}`;
      }
    }
  }

  return JSON.stringify(stripNullish ? stripNullishDeep(value) : value);
}

/**
 * Compacts structured tool outputs to save LLM tokens.
 *
 * In `"auto"` mode, flat object arrays (and `{ total, items }` envelopes) are rendered
 * as compact TSV tables instead of repeating JSON keys on every row. Other objects
 * become compact JSON with `null`/`undefined` fields stripped.
 *
 * @example
 * ```ts
 * LlmToolsModule.forRoot({
 *   use: [
 *     compactOutput({ mode: "auto", minArrayLength: 3 }),
 *   ],
 * });
 * ```
 */
export function compactOutput<TContext = unknown>(
  options: CompactOutputOptions = {},
): ToolInterceptorFn<TContext> {
  const defaultMode = options.mode ?? "auto";
  const minArrayLength = options.minArrayLength ?? 3;
  const nullDisplay = options.nullDisplay ?? "—";
  const stripNullish = options.stripNullish ?? true;

  return async (ctx, next) => {
    const result = await next();
    const mode = options.resolveMode?.(ctx.tool) ?? defaultMode;
    return renderValue(result, mode, minArrayLength, nullDisplay, stripNullish);
  };
}
