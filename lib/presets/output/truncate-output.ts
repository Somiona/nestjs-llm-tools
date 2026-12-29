import type { ToolDefinition, ToolInterceptorFn } from "../../core/types";
import { isPlainObject } from "../../utils/object";
import { sliceUtf8Head, sliceUtf8Tail, utf8ByteLength } from "../../utils/utf8";

export { sliceUtf8Head, sliceUtf8Tail, utf8ByteLength };

export const DEFAULT_OUTPUT_MAX_BYTES = 24_576;
const MIN_USABLE_MAX_BYTES = 128;
const DEFAULT_PRESERVE_KEYS = ["type", "id", "count", "total", "hasMore", "nextCursor"] as const;

export interface TruncateOutputHintInfo {
  readonly tool: ToolDefinition;
  readonly originalBytes: number;
  readonly maxBytes: number;
}

export interface TruncateOutputOptions {
  /** Maximum UTF-8 byte size for a single tool result. @default 24576 */
  readonly maxBytes?: number;
  /** Optional per-tool byte cap override. */
  readonly resolveMaxBytes?: (tool: ToolDefinition) => number | undefined;
  /** Fraction of remaining space allocated to the head slice (remainder goes to tail). @default 0.6 */
  readonly headRatio?: number;
  /** Scalar object keys preserved on truncated plain-object payloads. */
  readonly preserveKeys?: readonly string[];
  /** Hint appended to truncated outputs to guide the model toward narrower follow-up queries. */
  readonly hint?: (info: TruncateOutputHintInfo) => string;
}

function extractPreservedKeys(
  data: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const preserved: Record<string, unknown> = {};
  for (const key of keys) {
    const value = data[key];
    if (
      typeof value === "number" ||
      typeof value === "boolean" ||
      (typeof value === "string" && utf8ByteLength(value) <= 128)
    ) {
      preserved[key] = value;
    }
  }
  return preserved;
}

function truncateString(text: string, maxBytes: number, headRatio: number, marker: string): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  const markerBytes = utf8ByteLength(marker);
  if (maxBytes <= markerBytes + 8) return sliceUtf8Head(text, maxBytes);
  const available = maxBytes - markerBytes;
  const headBytes = Math.floor(available * headRatio);
  return `${sliceUtf8Head(text, headBytes)}${marker}${sliceUtf8Tail(text, available - headBytes)}`;
}

/**
 * Truncates an oversized JSON-serializable value into a valid structured envelope containing
 * preserved scalar summary keys plus UTF-8-safe `head`/`tail` slices within `maxBytes`.
 */
function truncateStructuredValue(
  value: unknown,
  serialized: string,
  originalBytes: number,
  maxBytes: number,
  headRatio: number,
  preserveKeys: readonly string[],
  hint: string,
): Record<string, unknown> {
  const preserved = isPlainObject(value) ? extractPreservedKeys(value, preserveKeys) : {};
  const totalItems = Array.isArray(value) ? { totalItems: value.length } : {};

  const build = (sliceBudget: number): Record<string, unknown> => {
    const effective = Math.max(0, sliceBudget);
    const headBytes = Math.floor(effective * headRatio);
    return {
      ...preserved,
      truncated: true,
      originalBytes,
      maxBytes,
      ...totalItems,
      head: sliceUtf8Head(serialized, headBytes),
      tail: sliceUtf8Tail(serialized, effective - headBytes),
      hint,
    };
  };

  const shellBytes = utf8ByteLength(JSON.stringify(build(0)));
  if (shellBytes >= maxBytes) {
    return { truncated: true, originalBytes, maxBytes, ...totalItems };
  }

  let budget = maxBytes - shellBytes;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const candidate = build(budget);
    const bytes = utf8ByteLength(JSON.stringify(candidate));
    if (bytes <= maxBytes) return candidate;
    budget = Math.max(0, budget - Math.ceil((bytes - maxBytes) * 1.15) - 16);
    if (budget === 0) break;
  }

  return build(0);
}

/**
 * Caps tool output size in UTF-8 bytes so a single tool call cannot blow up context.
 *
 * Keeps both the start and end of oversized outputs without splitting multi-byte
 * characters. Structured objects stay valid JSON with summary keys (like `total`
 * and `hasMore`) preserved, plus a short hint telling the model how to narrow its query.
 *
 * @example
 * ```ts
 * LlmToolsModule.forRoot({
 *   use: [
 *     truncateOutput({ maxBytes: 16_384 }),
 *   ],
 * });
 * ```
 */
export function truncateOutput<TContext = unknown>(
  options: TruncateOutputOptions = {},
): ToolInterceptorFn<TContext> {
  const defaultMaxBytes = options.maxBytes ?? DEFAULT_OUTPUT_MAX_BYTES;
  const headRatio = Math.min(0.95, Math.max(0.05, options.headRatio ?? 0.6));
  const preserveKeys = options.preserveKeys ?? DEFAULT_PRESERVE_KEYS;
  const buildHint =
    options.hint ??
    (({ originalBytes, maxBytes }) =>
      `Output truncated (${originalBytes} > ${maxBytes} bytes). Narrow filters, select fewer fields, or paginate.`);

  return async (ctx, next) => {
    const result = await next();
    if (result === null || result === undefined) return result;

    const maxBytes = Math.max(
      MIN_USABLE_MAX_BYTES,
      Math.floor(options.resolveMaxBytes?.(ctx.tool) ?? defaultMaxBytes),
    );

    if (typeof result === "string") {
      const originalBytes = utf8ByteLength(result);
      if (originalBytes <= maxBytes) return result;
      const hint = buildHint({ tool: ctx.tool, originalBytes, maxBytes });
      return truncateString(result, maxBytes, headRatio, `\n...[truncated: ${hint}]...\n`);
    }

    const serialized = JSON.stringify(result);
    if (serialized === undefined) return result;
    const originalBytes = utf8ByteLength(serialized);
    if (originalBytes <= maxBytes) return result;

    const hint = buildHint({ tool: ctx.tool, originalBytes, maxBytes });
    return truncateStructuredValue(
      result,
      serialized,
      originalBytes,
      maxBytes,
      headRatio,
      preserveKeys,
      hint,
    );
  };
}
