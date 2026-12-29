import { describe, expect, it } from "@jest/globals";
import Ajv from "ajv";
import type { ChatCompletionFunctionTool } from "openai/resources/index.mjs";
import z from "zod";
import { toAnthropicTools } from "../../lib/adapters/anthropic";
import { toGeminiTools } from "../../lib/adapters/gemini";
import { toOpenAITools } from "../../lib/adapters/openai";
import { defineTool, materializeDefinedTool } from "../../lib/core/define-tool";

describe("adapters (OpenAI, Anthropic, Gemini)", () => {
  const weatherTool = materializeDefinedTool(
    defineTool({
      name: "weather_get",
      description: "Get weather for a city",
      input: z.strictObject({
        city: z.string().describe("City name"),
        unit: z.enum(["c", "f"]).optional().describe("Temperature unit"),
      }),
      execute: ({ city }) => ({ city }),
    }),
    "weather_get",
  );

  const dottedTool = materializeDefinedTool(
    defineTool({
      name: "weather.get",
      description: "Dotted tool name",
      input: z.strictObject({}),
      execute: () => "ok",
    }),
    "weather.get",
  );

  it("should export OpenAI-compatible function tools matching ChatCompletionFunctionTool", () => {
    const tools: ChatCompletionFunctionTool[] = toOpenAITools([weatherTool], { strict: true });

    expect(tools).toEqual([
      {
        type: "function",
        function: {
          name: "weather_get",
          description: "Get weather for a city",
          strict: true,
          parameters: {
            type: "object",
            properties: {
              city: { type: "string", description: "City name" },
              unit: { type: "string", enum: ["c", "f"], description: "Temperature unit" },
            },
            required: ["city"],
            additionalProperties: false,
          },
        },
      },
    ]);
    expect(new Ajv().validateSchema(tools[0]!.function.parameters!)).toBe(true);
  });

  it("should export Anthropic and Gemini tool declarations", () => {
    expect(toAnthropicTools([weatherTool])).toEqual([
      {
        name: "weather_get",
        description: "Get weather for a city",
        input_schema: weatherTool.inputSchema,
      },
    ]);

    const gemini = toGeminiTools([weatherTool, dottedTool]);
    expect(gemini.map((t) => t.name)).toEqual(["weather_get", "weather.get"]);
    expect(gemini[0]?.parametersJsonSchema).toEqual(weatherTool.inputSchema);
  });

  it.each([
    { label: "OpenAI", fn: () => toOpenAITools([dottedTool]), pattern: /Invalid OpenAI tool name/ },
    {
      label: "Anthropic",
      fn: () => toAnthropicTools([dottedTool]),
      pattern: /Invalid Anthropic tool name/,
    },
  ])("should reject dotted tool names in $label adapter by default", ({ fn, pattern }) => {
    expect(fn).toThrow(pattern);
  });

  it("should allow opting out of name validation when explicitly requested", () => {
    expect(toOpenAITools([dottedTool], { validateNames: false })[0]?.function.name).toBe(
      "weather.get",
    );
    expect(toAnthropicTools([dottedTool], { validateNames: false })[0]?.name).toBe("weather.get");
  });
});
