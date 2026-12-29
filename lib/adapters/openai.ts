import type { JsonSchemaObject, ToolDefinition } from "../core/types";

const OPENAI_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export interface OpenAIFunctionTool {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: JsonSchemaObject;
    readonly strict?: boolean;
  };
}

export interface ToOpenAIToolsOptions {
  /** Set `function.strict = true` for OpenAI Structured Outputs tool calling. */
  readonly strict?: boolean;
  /** Validate tool names against OpenAI's `^[a-zA-Z0-9_-]{1,64}$` constraint. @default true */
  readonly validateNames?: boolean;
}

/**
 * Formats tool definitions for OpenAI's Chat Completions / Responses APIs.
 *
 * @example
 * ```ts
 * const toolkit = await llmTools.resolve({ context });
 * const tools = toOpenAITools(toolkit.tools, { strict: true });
 * ```
 */
export function toOpenAITools(
  tools: readonly Pick<ToolDefinition, "name" | "description" | "inputSchema">[],
  options: ToOpenAIToolsOptions = {},
): OpenAIFunctionTool[] {
  const validateNames = options.validateNames ?? true;

  return tools.map((tool) => {
    if (validateNames && !OPENAI_TOOL_NAME_PATTERN.test(tool.name)) {
      throw new Error(
        `Invalid OpenAI tool name "${tool.name}". Must match ${OPENAI_TOOL_NAME_PATTERN.source}.`,
      );
    }
    return {
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
        ...(options.strict !== undefined ? { strict: options.strict } : {}),
      },
    };
  });
}
