import type { JsonSchemaObject, ToolDefinition } from "../core/types";

const GEMINI_TOOL_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_.:-]{0,127}$/;

export interface GeminiFunctionDeclaration {
  readonly name: string;
  readonly description: string;
  readonly parametersJsonSchema: JsonSchemaObject;
}

export interface ToGeminiToolsOptions {
  /** Validate tool names against Gemini's function declaration pattern. @default true */
  readonly validateNames?: boolean;
}

/**
 * Formats tool definitions as Google Gemini `FunctionDeclaration` objects.
 *
 * @example
 * ```ts
 * const toolkit = await llmTools.resolve({ context });
 * const functionDeclarations = toGeminiTools(toolkit.tools);
 * ```
 */
export function toGeminiTools(
  tools: readonly Pick<ToolDefinition, "name" | "description" | "inputSchema">[],
  options: ToGeminiToolsOptions = {},
): GeminiFunctionDeclaration[] {
  const validateNames = options.validateNames ?? true;

  return tools.map((tool) => {
    if (validateNames && !GEMINI_TOOL_NAME_PATTERN.test(tool.name)) {
      throw new Error(
        `Invalid Gemini tool name "${tool.name}". Must match ${GEMINI_TOOL_NAME_PATTERN.source}.`,
      );
    }
    return {
      name: tool.name,
      description: tool.description,
      parametersJsonSchema: tool.inputSchema,
    };
  });
}
