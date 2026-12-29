import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import {
  Controller,
  Inject,
  Injectable,
  Module,
  Scope,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import Ajv from "ajv";
import z from "zod";
import {
  LlmTool,
  LlmToolsService,
  TOOL_CONTAINER_TOKEN,
  ToolNotFoundError,
  ToolParam,
  ToolValidationError,
  type LlmToolDefinition,
} from "../index";
import { toOpenAITools } from "../lib/adapters/openai";
import { createToolsTestApp, type ToolsTestApp } from "./helpers/create-test-app";

@Injectable()
class WeatherService {
  private readonly defaultUnits = "fahrenheit";

  @LlmTool("Get the current weather for a specific location")
  getWeather(
    @ToolParam({ description: "The city and state, e.g., San Francisco, CA" })
    location: string,
    @ToolParam({
      type: z.enum(["celsius", "fahrenheit"]).optional(),
      description: "Temperature unit",
    })
    units?: string,
  ) {
    return { location, temperature: 72, units: units ?? this.defaultUnits };
  }

  notATool() {
    return "should not be registered";
  }
}

@Injectable()
class UserService {
  @LlmTool("Get the current user's greeting")
  greet(user: { name: string }, @ToolParam() greeting: string) {
    return `${greeting}, ${user.name}!`;
  }
}

@Controller()
class MathController {
  @LlmTool("Add two numbers")
  add(@ToolParam() a: number, @ToolParam() b: number) {
    return a + b;
  }
}

@Module({
  providers: [WeatherService, UserService],
  controllers: [MathController],
})
class FeatureModule {}

describe("LlmToolsModule (integration, default options)", () => {
  let ctxApp: ToolsTestApp;

  beforeAll(async () => {
    ctxApp = await createToolsTestApp({ imports: [FeatureModule] });
  });

  afterAll(async () => {
    await ctxApp.close();
  });

  it("should discover provider and controller tools from imported modules", () => {
    const names = ctxApp.service.getTools().map((t) => t.name);
    expect(names).toHaveLength(3);
    expect(names).toEqual(
      expect.arrayContaining([
        "WeatherService_getWeather",
        "UserService_greet",
        "MathController_add",
      ]),
    );
    expect(names).not.toContain("WeatherService_notATool");
  });

  it("should produce OpenAI-valid definitions with accurate required fields and descriptions", () => {
    const tools = toOpenAITools(ctxApp.service.getToolDefinitions());
    const weather = tools.find((t) => t.function.name === "WeatherService_getWeather");

    expect(weather?.function.parameters).toEqual({
      type: "object",
      properties: {
        location: { type: "string", description: "The city and state, e.g., San Francisco, CA" },
        units: expect.objectContaining({
          type: "string",
          enum: ["celsius", "fahrenheit"],
          description: "Temperature unit",
        }),
      },
      required: ["location"],
      additionalProperties: false,
    });

    const ajv = new Ajv();
    for (const tool of tools) {
      expect(tool.function.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(ajv.validateSchema(tool.function.parameters)).toBe(true);
    }
  });

  it("should execute provider & controller tools with Zod validation and raw JSON string args", async () => {
    expect(
      await ctxApp.service.callTool("WeatherService_getWeather", {
        units: "celsius",
        location: "San Francisco, CA",
      }),
    ).toEqual({ location: "San Francisco, CA", temperature: 72, units: "celsius" });

    expect(
      await ctxApp.service.callTool("WeatherService_getWeather", { location: "Paris" }),
    ).toEqual({ location: "Paris", temperature: 72, units: "fahrenheit" });

    expect(
      await ctxApp.service.callTool("MathController_add", JSON.stringify({ a: 2, b: 3 })),
    ).toBe(5);
  });

  it("should support legacy positional inject via execute() and reject invalid calls", async () => {
    const greeting = await ctxApp.service.execute({
      name: "UserService_greet",
      arguments: { greeting: "Hello" },
      inject: { 0: { name: "Ada" } },
    });
    expect(greeting).toBe("Hello, Ada!");

    await expect(ctxApp.service.callTool("MathController_subtract", {})).rejects.toThrow(
      ToolNotFoundError,
    );
    await expect(ctxApp.service.callTool("MathController_add", { c: 1 })).rejects.toThrow(
      ToolValidationError,
    );
  });
});

describe("LlmToolsModule (naming options)", () => {
  it.each([
    {
      label: "prefixClassName: false",
      moduleOptions: { prefixClassName: false },
      expectedNames: ["getWeather", "greet", "add"],
      addToolName: "add",
    },
    {
      label: "custom nameSeparator: '.'",
      moduleOptions: { nameSeparator: "." },
      expectedNames: ["WeatherService.getWeather", "UserService.greet", "MathController.add"],
      addToolName: "MathController.add",
    },
  ])("should apply $label", async ({ moduleOptions, expectedNames, addToolName }) => {
    const ctxApp = await createToolsTestApp({ moduleOptions, imports: [FeatureModule] });
    try {
      expect(ctxApp.service.getTools().map((t) => t.name)).toEqual(
        expect.arrayContaining(expectedNames),
      );
      expect(await ctxApp.service.callTool(addToolName, { a: 3, b: 4 })).toBe(7);
    } finally {
      await ctxApp.close();
    }
  });
});

describe("LlmToolsModule (discovery lifecycle & safety)", () => {
  const sharedParamOption = { description: "Value to double" };
  let seenInBootstrap: string[] = [];

  @Injectable()
  class HealthService {
    @LlmTool("Check service health")
    ping() {
      return "pong";
    }
  }

  @Injectable()
  class SearchService {
    @LlmTool("Search records")
    search(
      @ToolParam({ description: "Search query" }) query: string,
      @ToolParam({
        type: z.number().int().default(10),
        description: "Maximum results",
      })
      limit?: number,
    ) {
      return { query, limit };
    }
  }

  @Injectable()
  class CalcService {
    @LlmTool("Double a number")
    double(@ToolParam(sharedParamOption) value: number) {
      return value * 2;
    }
  }

  @Injectable({ scope: Scope.REQUEST })
  class UnrelatedRequestService {
    helper() {
      return "ok";
    }
  }

  @Injectable()
  class BootstrapConsumerService implements OnApplicationBootstrap {
    constructor(
      @Inject(TOOL_CONTAINER_TOKEN)
      readonly container: LlmToolDefinition[],
      private readonly toolsService: LlmToolsService,
    ) {}

    onApplicationBootstrap() {
      seenInBootstrap = this.toolsService.getTools().map((t) => t.name);
    }
  }

  let ctxApp: ToolsTestApp;
  let consumer: BootstrapConsumerService;

  beforeAll(async () => {
    ctxApp = await createToolsTestApp({
      providers: [
        HealthService,
        SearchService,
        CalcService,
        UnrelatedRequestService,
        BootstrapConsumerService,
      ],
    });
    consumer = ctxApp.moduleRef.get(BootstrapConsumerService);
  });

  afterAll(async () => {
    await ctxApp.close();
  });

  it("should discover and execute zero-parameter tools without crashing", async () => {
    expect(await ctxApp.service.callTool("HealthService_ping", {})).toBe("pong");
    expect(await ctxApp.service.callTool("HealthService_ping", "")).toBe("pong");
  });

  it("should apply Zod defaults at runtime and finish discovery before onApplicationBootstrap", async () => {
    expect(await ctxApp.service.callTool("SearchService_search", { query: "nestjs" })).toEqual({
      query: "nestjs",
      limit: 10,
    });
    expect(consumer.container).toHaveLength(3);
    expect(seenInBootstrap).toEqual(
      expect.arrayContaining(["HealthService_ping", "SearchService_search", "CalcService_double"]),
    );
  });

  it("should not mutate @ToolParam options and should reject prototype-pollution lookups", async () => {
    expect(sharedParamOption).toEqual({ description: "Value to double" });
    await expect(ctxApp.service.callTool("toString", {})).rejects.toThrow(ToolNotFoundError);
    await expect(ctxApp.service.callTool("CalcService_double", { constructor: 1 })).rejects.toThrow(
      ToolValidationError,
    );
  });
});

describe("LlmToolsModule (fail-fast validation)", () => {
  it("should fail fast on duplicate tool names", async () => {
    @Injectable()
    class FirstService {
      @LlmTool("First ping")
      ping() {
        return 1;
      }
    }

    @Injectable()
    class SecondService {
      @LlmTool("Second ping")
      ping() {
        return 2;
      }
    }

    await expect(
      createToolsTestApp({
        moduleOptions: { prefixClassName: false },
        providers: [FirstService, SecondService],
      }),
    ).rejects.toThrow(/Duplicate LLM tool name "ping"\./);
  });

  it.each([
    { label: "Scope.REQUEST", scope: Scope.REQUEST },
    { label: "Scope.TRANSIENT", scope: Scope.TRANSIENT },
  ])("should fail fast for $label tool providers", async ({ scope }) => {
    @Injectable({ scope })
    class ScopedToolService {
      @LlmTool("Scoped tool")
      run() {
        return "nope";
      }
    }

    await expect(createToolsTestApp({ providers: [ScopedToolService] })).rejects.toThrow(
      /static dependency tree/,
    );
  });
});
