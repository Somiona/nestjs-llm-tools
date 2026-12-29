import { z } from "zod";
import { defineTool, materializeDefinedTool } from "../../core/define-tool";
import type { AnyToolDefinition, Awaitable, ToolPlugin } from "../../core/types";
import { BoundedLru } from "../../utils/lru-cache";
import { createTagMatcher } from "../../utils/tags";
import { normalizeToolName, tokenizeText } from "../../utils/text-match";

export type PinnedToolRule<TContext = unknown> =
  | string
  | ((tool: AnyToolDefinition<TContext>, context: TContext) => boolean);

export interface ToolSearchSessionStore {
  get(sessionId: string): Awaitable<ReadonlySet<string> | readonly string[] | undefined>;
  add(sessionId: string, toolNames: readonly string[]): Awaitable<void>;
}

export interface ToolSearchSessionOptions<TContext> {
  readonly getId: (context: TContext) => string;
  readonly store?: ToolSearchSessionStore;
}

export interface ToolSearchMatcherOptions<TContext> {
  /** Name of the auto-injected search tool. @default "search_tools" */
  readonly toolName?: string;
  /** Description shown to the model for the search tool. */
  readonly description?: string;
  /** Maximum tools returned and activated per search call. @default 5 */
  readonly limit?: number;
  /** Optional custom search scorer (for example BM25 or vector embeddings). */
  readonly matcher?: (
    query: string,
    candidates: readonly AnyToolDefinition<TContext>[],
    limit: number,
  ) => Awaitable<readonly AnyToolDefinition<TContext>[]>;
}

export interface ToolSearchOptions<TContext = unknown> {
  /** Tools kept visible on every turn (exact names, tag globs like `"core.*"`, or predicates). */
  readonly pinned?: readonly PinnedToolRule<NoInfer<TContext>>[];
  /** Session state tracking which tools have been activated by previous searches. */
  readonly session?: ToolSearchSessionOptions<TContext>;
  /** Search tool name, limit, and optional custom matcher. */
  readonly search?: ToolSearchMatcherOptions<NoInfer<TContext>>;
}

export function createInMemoryToolSessionStore(maxSessions = 256): ToolSearchSessionStore {
  const sessions = new BoundedLru<string, Set<string>>(maxSessions);

  return {
    get(sessionId: string) {
      return sessions.get(sessionId);
    },
    add(sessionId: string, toolNames: readonly string[]) {
      let set = sessions.get(sessionId);
      if (!set) {
        set = new Set<string>();
        sessions.set(sessionId, set);
      }
      for (const name of toolNames) {
        set.add(name);
      }
    },
  };
}

/**
 * Default lexical scorer for `toolSearch`: returns an exact name match immediately,
 * otherwise ranks candidates by normalized name, prefix, tag, and summary/description tokens.
 */
function defaultSearchTools<TContext>(
  query: string,
  candidates: readonly AnyToolDefinition<TContext>[],
  limit: number,
): AnyToolDefinition<TContext>[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const exact = candidates.find((tool) => tool.name === trimmed);
  if (exact) return [exact];

  const normalizedQuery = normalizeToolName(trimmed);
  const queryTokens = [...new Set(tokenizeText(trimmed))];
  const scored: { tool: AnyToolDefinition<TContext>; score: number }[] = [];

  for (const tool of candidates) {
    const normalizedToolName = normalizeToolName(tool.name);
    if (normalizedToolName === normalizedQuery) {
      scored.push({ tool, score: 1000 });
      continue;
    }

    const nameTokens = tokenizeText(tool.name);
    const tagTokens = tool.tags.flatMap(tokenizeText);
    const summaryTokens = tokenizeText(tool.summary ?? tool.description);

    let score = 0;
    if (normalizedToolName.startsWith(normalizedQuery) && normalizedQuery.length >= 2) {
      score += 20;
    }

    for (const qToken of queryTokens) {
      if (nameTokens.includes(qToken)) score += 10;
      else if (qToken.length >= 3 && nameTokens.some((t) => t.startsWith(qToken))) score += 5;

      if (tagTokens.includes(qToken)) score += 6;
      if (summaryTokens.includes(qToken)) score += 3;
      else if (qToken.length >= 3 && summaryTokens.some((t) => t.startsWith(qToken))) score += 1;
    }

    if (score > 0) {
      scored.push({ tool, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
  return scored.slice(0, limit).map((item) => item.tool);
}

function matchesPinnedRule<TContext>(
  rule: PinnedToolRule<TContext>,
  tool: AnyToolDefinition<TContext>,
  context: TContext,
): boolean {
  if (typeof rule === "function") return rule(tool, context);
  if (tool.name === rule) return true;
  if (rule === "*" || rule.endsWith(".*") || tool.tags.length > 0) {
    try {
      const matcher = createTagMatcher(rule);
      if (tool.tags.some(matcher)) return true;
    } catch {
      // Not a valid tag pattern; exact name match above already handled it.
    }
  }
  return false;
}

/**
 * Lets the model discover tools on demand instead of sending your entire catalog on every turn.
 *
 * Exposes only `pinned` tools plus a lightweight `search_tools` tool initially. When the model
 * searches, matched tools are activated for that session so the next `resolve()` call includes
 * their full schemas.
 *
 * @example
 * ```ts
 * LlmToolsModule.forRoot({
 *   use: [
 *     toolSearch<AppContext>({
 *       pinned: ["core.*"],
 *       session: { getId: (ctx) => ctx.sessionId },
 *     }),
 *   ],
 * });
 * ```
 */
export function toolSearch<TContext = unknown>(
  options: ToolSearchOptions<TContext> = {},
): ToolPlugin<TContext> {
  if (options.session && typeof options.session.getId !== "function") {
    throw new Error("toolSearch session.getId must be a function.");
  }

  const pinnedRules = options.pinned ?? [];
  const defaultActivated = options.session ? undefined : new Set<string>();
  const sessionStore = options.session
    ? (options.session.store ?? createInMemoryToolSessionStore())
    : undefined;
  const getSessionId = options.session?.getId;
  const searchToolName = options.search?.toolName ?? "search_tools";
  const searchLimit = options.search?.limit ?? 5;
  const searchDescription =
    options.search?.description ??
    "Search available tools by name or purpose. Matched tools are activated for subsequent turns.";
  const matcher = options.search?.matcher ?? defaultSearchTools;

  const getActivatedNames = async (context: TContext): Promise<ReadonlySet<string>> => {
    if (defaultActivated) return defaultActivated;
    return new Set((await sessionStore!.get(getSessionId!(context))) ?? []);
  };

  const addActivatedNames = async (context: TContext, names: readonly string[]): Promise<void> => {
    if (defaultActivated) {
      for (const name of names) {
        defaultActivated.add(name);
      }
      return;
    }
    await sessionStore!.add(getSessionId!(context), names);
  };

  return {
    async resolveTools(tools, { context }) {
      const activatedNames = await getActivatedNames(context);

      const visible: AnyToolDefinition<TContext>[] = [];
      const searchable: AnyToolDefinition<TContext>[] = [];

      for (const tool of tools) {
        const isPinned = pinnedRules.some((rule) => matchesPinnedRule(rule, tool, context));
        if (isPinned || activatedNames.has(tool.name)) {
          visible.push(tool);
        } else {
          searchable.push(tool);
        }
      }

      if (searchable.length === 0) return visible;

      const searchTool = materializeDefinedTool(
        defineTool({
          name: searchToolName,
          description: searchDescription,
          summary: "Find and activate additional tools.",
          annotations: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
          input: z.strictObject({
            query: z
              .string()
              .min(1)
              .describe("Tool name or short keywords describing its purpose."),
          }),
          execute: async ({ query }, callCtx: TContext) => {
            const hits = await matcher(query, searchable, searchLimit);
            if (hits.length > 0) {
              await addActivatedNames(
                callCtx,
                hits.map((tool) => tool.name),
              );
            }
            return {
              tools: hits.map((tool) => ({
                name: tool.name,
                summary: tool.summary ?? tool.description,
              })),
            };
          },
        }),
        searchToolName,
      );

      return [...visible, searchTool];
    },
  };
}
