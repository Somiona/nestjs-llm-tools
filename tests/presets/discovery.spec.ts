import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { Injectable } from "@nestjs/common";
import z from "zod";
import { defineTool, LlmTool, ToolNotFoundError } from "../../index";
import { dynamicTools, toolSearch } from "../../lib/presets/discovery";
import { createToolsTestApp, type ToolsTestApp } from "../helpers/create-test-app";

describe("presets/dynamic-tools", () => {
  interface TenantCtx {
    tenantId: string;
    version: number;
  }

  let ctxApp: ToolsTestApp<TenantCtx>;
  const providerSpy = jest.fn((ctx: TenantCtx) => [
    defineTool({
      name: `tenant_${ctx.tenantId}_query`,
      description: `Query tenant ${ctx.tenantId}`,
      input: z.strictObject({ q: z.string() }),
      execute: ({ q }) => `${ctx.tenantId}:${ctx.version}:${q}`,
    }),
  ]);

  beforeAll(async () => {
    ctxApp = await createToolsTestApp<TenantCtx>({
      moduleOptions: {
        use: [
          dynamicTools<TenantCtx>({
            provide: (ctx) => providerSpy(ctx),
            cache: { key: (ctx) => `${ctx.tenantId}:${ctx.version}`, maxEntries: 4 },
          }),
        ],
      },
    });
  });

  afterAll(async () => {
    await ctxApp.close();
  });

  it("should inject runtime tools, cache by key, and execute them via ResolvedToolkit", async () => {
    const tk1 = await ctxApp.service.resolve({ context: { tenantId: "acme", version: 1 } });
    const tk2 = await ctxApp.service.resolve({ context: { tenantId: "acme", version: 1 } });

    expect(providerSpy).toHaveBeenCalledTimes(1);
    expect(tk1.tools.map((t) => t.name)).toEqual(["tenant_acme_query"]);
    expect(tk2.tools.map((t) => t.name)).toEqual(["tenant_acme_query"]);
    expect(await tk1.execute({ name: "tenant_acme_query", arguments: { q: "orders" } })).toBe(
      "acme:1:orders",
    );

    const tk3 = await ctxApp.service.resolve({ context: { tenantId: "acme", version: 2 } });
    expect(providerSpy).toHaveBeenCalledTimes(2);
    expect(await tk3.execute({ name: "tenant_acme_query", arguments: { q: "orders" } })).toBe(
      "acme:2:orders",
    );
  });
});

describe("presets/discovery/tool-search", () => {
  interface SessionCtx {
    sessionId: string;
  }

  @Injectable()
  class CatalogTools {
    @LlmTool({
      name: "core_time",
      description: "Get current server time",
      tags: ["core.clock"],
      annotations: { readOnly: true },
    })
    now() {
      return "2026-01-01T00:00:00Z";
    }

    @LlmTool({
      name: "billing_list_invoices",
      description: "List customer invoices and payment statuses",
      summary: "List billing invoices",
      tags: ["billing.read"],
      annotations: { readOnly: true },
    })
    listInvoices() {
      return [{ id: "inv_1", status: "paid" }];
    }

    @LlmTool({
      name: "shipping_track_package",
      description: "Track courier package delivery status",
      summary: "Track shipment status",
      tags: ["shipping.read"],
      annotations: { readOnly: true },
    })
    trackPackage() {
      return { status: "in_transit" };
    }
  }

  let ctxApp: ToolsTestApp<SessionCtx>;

  beforeAll(async () => {
    ctxApp = await createToolsTestApp<SessionCtx>({
      moduleOptions: {
        use: [
          toolSearch<SessionCtx>({
            pinned: ["core.*"],
            session: { getId: (ctx) => ctx.sessionId },
          }),
        ],
      },
      providers: [CatalogTools],
    });
  });

  afterAll(async () => {
    await ctxApp.close();
  });

  it("should expose only pinned tools + search_tools initially and activate matches per session", async () => {
    const s1 = { sessionId: "sess_1" };
    const s2 = { sessionId: "sess_2" };

    const turn1 = await ctxApp.service.resolve({ context: s1 });
    expect(turn1.tools.map((t) => t.name)).toEqual(["core_time", "search_tools"]);
    await expect(turn1.execute({ name: "billing_list_invoices", arguments: {} })).rejects.toThrow(
      ToolNotFoundError,
    );

    const found = await turn1.execute<{ tools: { name: string; summary: string }[] }>({
      name: "search_tools",
      arguments: { query: "billing invoices" },
    });
    expect(found.tools).toEqual([
      { name: "billing_list_invoices", summary: "List billing invoices" },
    ]);

    const turn2 = await ctxApp.service.resolve({ context: s1 });
    expect(turn2.tools.map((t) => t.name)).toEqual([
      "core_time",
      "billing_list_invoices",
      "search_tools",
    ]);
    expect(await turn2.execute({ name: "billing_list_invoices", arguments: {} })).toEqual([
      { id: "inv_1", status: "paid" },
    ]);

    const otherSession = await ctxApp.service.resolve({ context: s2 });
    expect(otherSession.tools.map((t) => t.name)).toEqual(["core_time", "search_tools"]);
  });

  it("should isolate default single-session state without magic string keys and validate session.getId", async () => {
    const defaultApp = await createToolsTestApp({
      moduleOptions: { use: [toolSearch({ pinned: ["core.*"] })] },
      providers: [CatalogTools],
    });
    try {
      const turn1 = await defaultApp.service.resolve();
      expect(turn1.tools.map((t) => t.name)).toEqual(["core_time", "search_tools"]);

      await turn1.execute({ name: "search_tools", arguments: { query: "shipping" } });
      const turn2 = await defaultApp.service.resolve();
      expect(turn2.tools.map((t) => t.name)).toEqual([
        "core_time",
        "shipping_track_package",
        "search_tools",
      ]);
    } finally {
      await defaultApp.close();
    }

    expect(() => toolSearch({ session: {} as any })).toThrow(/session\.getId must be a function/);
  });

  it("should infer TContext across sibling callbacks via NoInfer without explicit type arguments", () => {
    const dyn = dynamicTools({
      provide: (ctx: { tenantId: string }) => [
        defineTool({
          name: `dyn_${ctx.tenantId}`,
          description: "Dynamic tool",
          execute: () => ctx.tenantId,
        }),
      ],
      cache: {
        key: (ctx) => ctx.tenantId.toUpperCase(),
      },
    });

    const search = toolSearch({
      session: { getId: (ctx: { sessionId: string }) => ctx.sessionId },
      pinned: [(_tool, ctx) => ctx.sessionId.startsWith("admin_")],
    });

    expect(dyn.resolveTools).toBeDefined();
    expect(search.resolveTools).toBeDefined();
  });
});
