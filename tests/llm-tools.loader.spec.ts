import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import type { INestApplication } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { Test, TestingModule } from "@nestjs/testing";
import z from "zod";
import {
  MAPPED_TOOLS_TOKEN,
  MODULE_CONFIG_TOKEN,
  TOOL_CONTAINER_TOKEN,
} from "../lib/core/constants";
import type { LlmToolDefinition } from "../lib/core/types";
import { LlmTool, ToolParam } from "../lib/decorators";
import { LlmToolsLoader } from "../lib/llm-tools.loader";

describe("llm-tools.loader", () => {
  let app: INestApplication;
  let llmToolsLoader: LlmToolsLoader;
  let moduleDef: TestingModule;

  beforeAll(async () => {
    class MockToolService {
      @LlmTool("")
      testTool(@ToolParam() param1: string) {
        return param1;
      }

      @LlmTool("")
      testTool2(@ToolParam({ type: z.string(), description: "param1" }) param1: any) {
        return param1;
      }
    }

    moduleDef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [
        { provide: TOOL_CONTAINER_TOKEN, useValue: [] },
        { provide: MAPPED_TOOLS_TOKEN, useValue: {} },
        { provide: MODULE_CONFIG_TOKEN, useValue: { prefixClassName: true } },
        MockToolService,
        LlmToolsLoader,
      ],
    }).compile();

    llmToolsLoader = moduleDef.get(LlmToolsLoader);
    app = moduleDef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("should be defined", () => {
    expect(llmToolsLoader).toBeDefined();
  });

  it("should discover decorated tools with default underscore prefix", () => {
    const container = moduleDef.get<LlmToolDefinition[]>(TOOL_CONTAINER_TOKEN);
    expect(container).toHaveLength(2);
    expect(container[0]?.name).toBe("MockToolService_testTool");
  });

  it("should infer parameter names correctly when @ToolParam is applied", () => {
    const container = moduleDef.get<LlmToolDefinition[]>(TOOL_CONTAINER_TOKEN);
    expect(container[1]?.parameters[0]?.name).toBe("param1");
  });
});
