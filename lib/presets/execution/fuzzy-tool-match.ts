import type { AnyToolDefinition, ToolPlugin } from "../../core/types";
import { boundedEditDistance, normalizeToolName } from "../../utils/text-match";

export type FuzzyMatchPolicy = "readOnly" | "allow" | "reject";

export interface FuzzyToolMatchOptions {
  /**
   * Which tools may be auto-corrected on fuzzy match:
   * - `"readOnly"` (default): only tools with `annotations.readOnly === true`
   * - `"allow"`: any visible tool
   * - `"reject"`: never auto-correct
   * @default "readOnly"
   */
  readonly policy?: FuzzyMatchPolicy;
  /** Maximum Levenshtein edit distance on normalized tool names. @default 2 */
  readonly maxDistance?: number;
  /** Allow prefix matching on normalized tool names. @default true */
  readonly prefix?: boolean;
  /** Wrap corrected tool outputs with `{ data, correction }`. @default true */
  readonly attachNotice?: boolean;
  readonly formatNotice?: (requestedName: string, executedName: string) => string;
}

/**
 * Selects the closest candidate tool name using three ranked tiers:
 * normalized exact match > normalized prefix match > bounded Levenshtein distance,
 * breaking ties by shorter distance and then lexicographical tool name order.
 */
function findBestMatch<TContext>(
  requestedName: string,
  tools: readonly AnyToolDefinition<TContext>[],
  prefix: boolean,
  maxDistance: number,
): AnyToolDefinition<TContext> | undefined {
  const key = normalizeToolName(requestedName);
  if (!key) return undefined;

  let best: { tool: AnyToolDefinition<TContext>; rank: number; distance: number } | undefined;

  for (const tool of tools) {
    const candidateKey = normalizeToolName(tool.name);
    let rank: number | undefined;
    let distance = 0;

    if (candidateKey === key) {
      rank = 0;
    } else if (prefix && candidateKey.startsWith(key)) {
      rank = 1;
      distance = candidateKey.length - key.length;
    } else if (maxDistance > 0) {
      const dist = boundedEditDistance(candidateKey, key, maxDistance);
      if (dist <= maxDistance) {
        rank = 2;
        distance = dist;
      }
    }

    if (rank === undefined) continue;
    if (
      !best ||
      rank < best.rank ||
      (rank === best.rank &&
        (distance < best.distance ||
          (distance === best.distance && tool.name.localeCompare(best.tool.name) < 0)))
    ) {
      best = { tool, rank, distance };
    }
  }

  return best?.tool;
}

/**
 * Recovers from minor model typos in tool names (for example `getWeather` -> `get_weather`).
 *
 * Safe by default: only tools with `annotations: { readOnly: true }` are auto-corrected,
 * so write or destructive tools are never executed by guesswork. Corrected results are
 * wrapped in `{ data, correction }` unless `attachNotice: false`.
 *
 * @example
 * ```ts
 * LlmToolsModule.forRoot({
 *   use: [
 *     fuzzyToolMatch({ policy: "readOnly", maxDistance: 2 }),
 *   ],
 * });
 * ```
 */
export function fuzzyToolMatch<TContext = unknown>(
  options: FuzzyToolMatchOptions = {},
): ToolPlugin<TContext> {
  const policy = options.policy ?? "readOnly";
  const maxDistance = options.maxDistance ?? 2;
  const prefix = options.prefix ?? true;
  const attachNotice = options.attachNotice ?? true;

  return {
    resolveMissingTool(requestedName, tools) {
      if (policy === "reject") return undefined;
      const matched = findBestMatch(requestedName, tools, prefix, maxDistance);
      if (!matched) return undefined;
      if (policy === "readOnly" && !matched.annotations.readOnly) {
        return undefined;
      }
      return matched;
    },

    async intercept(ctx, next) {
      const data = await next();
      if (!attachNotice || !ctx.requestedName || ctx.requestedName === ctx.tool.name) {
        return data;
      }

      return {
        data,
        correction: {
          requestedName: ctx.requestedName,
          executedName: ctx.tool.name,
          notice:
            options.formatNotice?.(ctx.requestedName, ctx.tool.name) ??
            `Executed "${ctx.tool.name}" for requested name "${ctx.requestedName}".`,
        },
      };
    },
  };
}
