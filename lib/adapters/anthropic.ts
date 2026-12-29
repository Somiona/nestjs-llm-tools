import type { JsonSchemaObject, ToolDefinition } from "../core/types";

const ANTHROPIC_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export interface AnthropicTool {
  readonly name: string;
  readonly description: string;
  readonly input_schema: JsonSchemaObject;
}

export interface ToAnthropicToolsOptions {
  /** Validate tool names against Anthropic's `^[a-zA-Z0-9_-]{1,128}$` constraint. @default true */
  readonly validateNames?: boolean;
}

/**
 * Formats tool definitions for the Anthropic Messages API.
 *
 * @example
 * ```ts
 * const toolkit = await llmTools.resolve({ context });
 * const tools = toAnthropicTools(toolkit.tools);
 * ```
 */
export function toAnthropicTools(
  tools: readonly Pick<ToolDefinition, "name" | "description" | "inputSchema">[],
  options: ToAnthropicToolsOptions = {},
): AnthropicTool[] {
  const validateNames = options.validateNames ?? true;

  return tools.map((tool) => {
    if (validateNames && !ANTHROPIC_TOOL_NAME_PATTERN.test(tool.name)) {
      throw new Error(
        `Invalid Anthropic tool name "${tool.name}". Must match ${ANTHROPIC_TOOL_NAME_PATTERN.source}.`,
      );
    }
    return {
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    };
  });
}
