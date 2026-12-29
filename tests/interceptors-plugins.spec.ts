import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import z from "zod";
import {
  defineTool,
  LlmTool,
  ToolNotFoundError,
  ToolParam,
  UseToolInterceptors,
  type ToolExecutionContext,
  type ToolInterceptor,
  type ToolNext,
  type ToolPlugin,
} from "../index";
import { createToolsTestApp, type ToolsTestApp } from "./helpers/create-test-app";

interface AppCtx {
  readonly userId: string;
  readonly role: "admin" | "viewer";
}

const Roles = Reflector.createDecorator<string[]>();

@Injectable()
class RolesToolInterceptor implements ToolInterceptor<AppCtx> {
  constructor(private readonly reflector: Reflector) {}

  intercept(ctx: ToolExecutionContext<AppCtx>, next: ToolNext) {
    const targets = [ctx.getHandler(), ctx.getClass()].filter(Boolean) as Array<
      (...args: any[]) => any
    >;
    const requiredRoles = this.reflector.getAllAndOverride(Roles, targets);
    if (requiredRoles && !requiredRoles.includes(ctx.context.role)) {
      throw new ForbiddenException(`Role "${ctx.context.role}" is not permitted.`);
    }
    return next();
  }
}

describe("nest/interceptors & plugins", () => {
  const trace: string[] = [];

  const globalTrace = async (ctx: ToolExecutionContext<AppCtx>, next: ToolNext) => {
    trace.push(`global:before:${ctx.tool.name}`);
    const result = await next();
    trace.push(`global:after:${ctx.tool.name}`);
    return result;
  };

  const classTrace = async (ctx: ToolExecutionContext<AppCtx>, next: ToolNext) => {
    trace.push(`class:${ctx.tool.name}`);
    return next();
  };

  const trimQuery = async (ctx: ToolExecutionContext<AppCtx>, next: ToolNext) => {
    trace.push(`method:${ctx.tool.name}`);
    const args = ctx.args as { query?: string };
    return typeof args?.query === "string" ? next({ ...args, query: args.query.trim() }) : next();
  };

  const roleVisibilityPlugin: ToolPlugin<AppCtx> = {
    resolveTools(tools, { context }) {
      return context.role === "admin" ? tools : tools.filter((tool) => tool.annotations.readOnly);
    },
  };

  @Injectable()
  @UseToolInterceptors(classTrace)
  class AdminToolsService {
    @LlmTool({
      name: "report_search",
      description: "Search reports",
      tags: ["reports.read"],
      annotations: { readOnly: true },
    })
    @UseToolInterceptors(trimQuery)
    search(@ToolParam() query: string) {
      return { query };
    }

    @Roles(["admin"])
    @LlmTool({
      name: "report_delete",
      description: "Delete a report",
      tags: ["reports.write"],
      annotations: { readOnly: false, destructive: true },
    })
    remove(@ToolParam() id: string) {
      return { deleted: id };
    }

    readonly pingAdmin = defineTool({
      name: "admin_ping",
      description: "Ping admin",
      tags: ["admin.read"],
      annotations: { readOnly: true },
      input: z.strictObject({}),
      execute: () => "admin-pong",
    });
  }

  let ctxApp: ToolsTestApp<AppCtx>;

  beforeAll(async () => {
    ctxApp = await createToolsTestApp<AppCtx>({
      moduleOptions: {
        providers: [RolesToolInterceptor],
        use: [RolesToolInterceptor, globalTrace, roleVisibilityPlugin],
      },
      providers: [AdminToolsService],
    });
  });

  beforeEach(() => {
    trace.length = 0;
  });

  afterAll(async () => {
    await ctxApp.close();
  });

  it("should run global -> class -> method interceptors in order and support next(overrideArgs)", async () => {
    const result = await ctxApp.service.execute({
      name: "report_search",
      arguments: { query: "  quarterly  " },
      context: { userId: "u1", role: "viewer" },
    });

    expect(result).toEqual({ query: "quarterly" });
    expect(trace).toEqual([
      "global:before:report_search",
      "class:report_search",
      "method:report_search",
      "global:after:report_search",
    ]);
  });

  it("should enforce NestJS Reflector metadata via DI-managed ToolInterceptor", async () => {
    await expect(
      ctxApp.service.execute({
        name: "report_delete",
        arguments: { id: "r1" },
        context: { userId: "u1", role: "viewer" },
      }),
    ).rejects.toThrow(ForbiddenException);

    expect(
      await ctxApp.service.execute({
        name: "report_delete",
        arguments: { id: "r1" },
        context: { userId: "u2", role: "admin" },
      }),
    ).toEqual({ deleted: "r1" });
  });

  it("should isolate visible and callable tools per ResolvedToolkit", async () => {
    const viewerToolkit = await ctxApp.service.resolve({
      context: { userId: "u1", role: "viewer" },
      tags: ["reports.*"],
    });

    expect(viewerToolkit.tools.map((t) => t.name)).toEqual(["report_search"]);
    expect(
      await viewerToolkit.execute({ name: "report_search", arguments: { query: "ok" } }),
    ).toEqual({ query: "ok" });

    await expect(viewerToolkit.execute({ name: "admin_ping", arguments: {} })).rejects.toThrow(
      ToolNotFoundError,
    );
    await expect(
      viewerToolkit.execute({ name: "report_delete", arguments: { id: "r1" } }),
    ).rejects.toThrow(ToolNotFoundError);
  });

  it("should throw when an interceptor invokes next() more than once", async () => {
    const badApp = await createToolsTestApp({
      moduleOptions: {
        use: [
          async (_ctx, next) => {
            await next();
            return next();
          },
        ],
      },
    });
    badApp.service.register(defineTool({ name: "noop", description: "Noop", execute: () => "ok" }));

    await expect(badApp.service.callTool("noop", {})).rejects.toThrow(/at most once/);
    await badApp.close();
  });
});
