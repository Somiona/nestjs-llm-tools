import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { Injectable } from "@nestjs/common";
import {
  LlmTool,
  ToolAbortedError,
  ToolNotFoundError,
  ToolParam,
  ToolTimeoutError,
} from "../../index";
import { fuzzyToolMatch, toolTimeout } from "../../lib/presets/execution";
import { formatErrors } from "../../lib/presets/output";
import { createToolsTestApp, type ToolsTestApp } from "../helpers/create-test-app";

@Injectable()
class OpsTools {
  @LlmTool({
    name: "status_check",
    description: "Read-only status check",
    annotations: { readOnly: true },
  })
  statusCheck(@ToolParam() serviceName: string) {
    return { serviceName, healthy: true };
  }

  @LlmTool({
    name: "database_drop",
    description: "Destructive database drop",
    annotations: { readOnly: false, destructive: true },
  })
  drop(@ToolParam() table: string) {
    return { dropped: table };
  }

  @LlmTool({ name: "slow_job", description: "Slow job" })
  async slowJob(@ToolParam() delayMs: number) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return "done";
  }

  @LlmTool({ name: "crash_job", description: "Throws internal error" })
  crashJob() {
    throw new Error("secret postgres password leaked");
  }
}

describe("presets/execution (toolTimeout, fuzzyToolMatch) & output/formatErrors", () => {
  let guardedApp: ToolsTestApp;
  let rawTimeoutApp: ToolsTestApp;

  beforeAll(async () => {
    guardedApp = await createToolsTestApp({
      moduleOptions: {
        use: [formatErrors(), toolTimeout({ defaultMs: 60 }), fuzzyToolMatch()],
      },
      providers: [OpsTools],
    });

    rawTimeoutApp = await createToolsTestApp({
      moduleOptions: { use: [toolTimeout({ defaultMs: 40 })] },
      providers: [OpsTools],
    });
  });

  afterAll(async () => {
    await guardedApp.close();
    await rawTimeoutApp.close();
  });

  it("should auto-correct readOnly tools concurrently and refuse write tools", async () => {
    const [corrected, exact] = await Promise.all([
      guardedApp.service.callTool("statusCheck", { serviceName: "api" }),
      guardedApp.service.callTool("status_check", { serviceName: "worker" }),
    ]);

    expect(corrected).toEqual({
      data: { serviceName: "api", healthy: true },
      correction: {
        requestedName: "statusCheck",
        executedName: "status_check",
        notice: expect.stringContaining("status_check"),
      },
    });
    expect(exact).toEqual({ serviceName: "worker", healthy: true });

    await expect(guardedApp.service.callTool("databaseDrop", { table: "users" })).rejects.toThrow(
      ToolNotFoundError,
    );
  });

  it.each([
    {
      label: "malformed JSON",
      tool: "status_check",
      args: "{bad",
      expected: { error: true, code: "INVALID_ARGUMENTS_JSON", retryable: true },
    },
    {
      label: "Zod validation error",
      tool: "status_check",
      args: { serviceName: 123 },
      expected: {
        error: true,
        code: "INVALID_INPUT",
        retryable: true,
        issues: [expect.objectContaining({ path: "serviceName" })],
      },
    },
    {
      label: "timeout",
      tool: "slow_job",
      args: { delayMs: 200 },
      expected: { error: true, code: "TOOL_TIMEOUT", retryable: true },
    },
    {
      label: "masked unexpected handler error",
      tool: "crash_job",
      args: {},
      expected: {
        error: true,
        code: "TOOL_EXECUTION_FAILED",
        message: expect.stringContaining("crash_job"),
        retryable: false,
      },
    },
  ])("should format $label safely with formatErrors()", async ({ tool, args, expected }) => {
    const result = await guardedApp.service.callTool(tool, args);
    expect(result).toMatchObject(expected);
    expect(JSON.stringify(result)).not.toContain("secret postgres password");
  });

  it("should throw ToolTimeoutError and ToolAbortedError when formatErrors is not installed", async () => {
    await expect(rawTimeoutApp.service.callTool("slow_job", { delayMs: 200 })).rejects.toThrow(
      ToolTimeoutError,
    );

    const ac = new AbortController();
    ac.abort("user cancelled");
    await expect(
      rawTimeoutApp.service.execute({
        name: "slow_job",
        arguments: { delayMs: 200 },
        signal: ac.signal,
      }),
    ).rejects.toThrow(ToolAbortedError);
  });
});
