import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Test, TestingModule } from "@nestjs/testing";
import Ajv from "ajv";
import z from "zod";
import {
  defineTool,
  LlmToolsService,
  ToolArgumentsParseError,
  ToolNotFoundError,
  ToolValidationError,
} from "../index";
import { MAPPED_TOOLS_TOKEN, TOOL_CONTAINER_TOKEN } from "../lib/core/constants";
import type { LlmToolDefinition, MappedToolDefinition } from "../lib/core/types";

describe("llm-tools.service", () => {
  let service: LlmToolsService;
  let mockContainer: LlmToolDefinition[];
  let mockTools: Record<string, MappedToolDefinition>;
  let mockHandler: jest.Mock<(...args: any[]) => any>;

  beforeEach(async () => {
    mockHandler = jest.fn((input: { a: number; b: number }) => input.a + input.b);
    mockContainer = [];
    mockTools = {};

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LlmToolsService,
        { provide: MAPPED_TOOLS_TOKEN, useValue: mockTools },
        { provide: TOOL_CONTAINER_TOKEN, useValue: mockContainer },
      ],
    }).compile();

    service = module.get(LlmToolsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("should register programmatic tools and unregister via disposer", async () => {
    const unregister = service.register(
      defineTool({
        name: "math_add",
        description: "Add two numbers",
        input: z.strictObject({ a: z.number(), b: z.number() }),
        execute: (input) => mockHandler(input),
      }),
    );

    expect(service.getToolDefinitions().map((t) => t.name)).toEqual(["math_add"]);
    expect(await service.callTool("math_add", { a: 4, b: 6 })).toBe(10);
    expect(mockHandler).toHaveBeenCalledWith({ a: 4, b: 6 });

    unregister();
    expect(service.getToolDefinitions()).toHaveLength(0);
    await expect(service.callTool("math_add", { a: 1, b: 2 })).rejects.toThrow(ToolNotFoundError);
  });

  it("should reject duplicate programmatic registration", () => {
    const tool = defineTool({ name: "dup_tool", description: "Duplicate", execute: () => "ok" });
    service.register(tool);
    expect(() => service.register(tool)).toThrow(/Duplicate LLM tool name "dup_tool"\./);
  });

  it("should validate both input and output with Zod", async () => {
    service.register(
      defineTool({
        name: "strict_calc",
        description: "Strict calculator",
        input: z.strictObject({ value: z.number().positive() }),
        output: z.object({ doubled: z.number().max(100) }),
        execute: ({ value }) => ({ doubled: value * 2 }),
      }),
    );

    expect(await service.callTool("strict_calc", { value: 10 })).toEqual({ doubled: 20 });

    await expect(service.callTool("strict_calc", { value: -5 })).rejects.toThrow(
      ToolValidationError,
    );
    await expect(service.callTool("strict_calc", { value: -5 })).rejects.toMatchObject({
      phase: "input",
      toolName: "strict_calc",
    });
    await expect(service.callTool("strict_calc", { value: 60 })).rejects.toMatchObject({
      phase: "output",
      toolName: "strict_calc",
    });
  });

  it.each(["{invalid-json", "[1, 2, 3]", JSON.stringify("just-a-string"), "42"])(
    "should reject non-object JSON string %s with ToolArgumentsParseError",
    async (rawArgs) => {
      service.register(defineTool({ name: "ping", description: "Ping", execute: () => "pong" }));
      await expect(service.callTool("ping", rawArgs)).rejects.toThrow(ToolArgumentsParseError);
    },
  );

  it("should treat empty argument strings as empty objects", async () => {
    service.register(defineTool({ name: "ping", description: "Ping", execute: () => "pong" }));
    expect(await service.callTool("ping", "")).toBe("pong");
    expect(await service.callTool("ping", "   ")).toBe("pong");
  });

  it("should convert legacy parameter maps to valid Draft-7 JSON Schema", () => {
    const schema = service.convertToolParamsToJsonSchema({
      0: { name: "query", type: "string", description: "Query text" },
      1: { name: "mode", type: z.enum(["fast", "deep"]).optional(), description: "Mode" },
      2: { name: "limit", type: "number", optional: true },
    });

    expect(schema).toEqual({
      type: "object",
      properties: {
        query: { type: "string", description: "Query text" },
        mode: { type: "string", enum: ["fast", "deep"], description: "Mode" },
        limit: { type: "number" },
      },
      required: ["query"],
      additionalProperties: false,
    });
    expect(new Ajv().validateSchema(schema)).toBe(true);
  });

  it("should return a defensive copy from getTools()", () => {
    const tools1 = service.getTools();
    const tools2 = service.getTools();
    expect(tools1).not.toBe(tools2);
    expect(tools1).not.toBe(mockContainer);
  });
});
