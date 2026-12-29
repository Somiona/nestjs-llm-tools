import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { Injectable } from "@nestjs/common";
import z from "zod";
import {
  createContextKey,
  createToolKit,
  createTypedStateMap,
  isDefinedTool,
  TOOL_CONTAINER_TOKEN,
  ToolContext,
  ToolParam,
  ToolSignal,
  ToolTimeoutError,
  ToolValidationError,
  type ContextKey,
  type ToolInterceptorFn,
} from "../../index";
import { createToolsTestApp, type ToolsTestApp } from "../helpers/create-test-app";

class AuthPrincipal {
  constructor(
    readonly userId: string,
    readonly role: "admin" | "member",
  ) {}

  isAdmin() {
    return this.role === "admin";
  }
}

const { LlmTool, defineTool } = createToolKit<AuthPrincipal>();

const CreateNoteInput = z.strictObject({
  title: z.string().min(1).describe("Note title"),
  pinned: z.boolean().default(false),
});

const CreateNoteOutput = z.object({
  id: z.string(),
  title: z.string(),
  pinned: z.boolean(),
  ownerId: z.string(),
});

@Injectable()
class NotesService {
  private readonly prefix = "note";

  readonly listNotes = defineTool({
    name: "notes_list",
    description: "List notes for the current user",
    summary: "List user notes",
    tags: ["notes", "notes.read"],
    annotations: { readOnly: true, idempotent: true },
    input: z.strictObject({
      limit: z.number().int().min(1).max(50).default(10),
    }),
    execute: async (input, ctx) => ({
      prefix: this.prefix,
      ownerId: ctx.userId,
      isAdmin: ctx.isAdmin(),
      limit: input.limit,
    }),
  });

  readonly countNotes = defineTool({
    description: "Count notes",
    annotations: { readOnly: true },
    execute: (_input, ctx) => ({ ownerId: ctx.userId, count: 3 }),
  });

  @LlmTool({
    name: "notes_create",
    description: (self: NotesService) => `Create a ${self.prefix} entry`,
    tags: ["notes.write"],
    annotations: { readOnly: false },
    input: CreateNoteInput,
    output: CreateNoteOutput,
  })
  createNote(input: z.output<typeof CreateNoteInput>, ctx: AuthPrincipal) {
    return {
      id: `${this.prefix}_1`,
      title: input.title,
      pinned: input.pinned,
      ownerId: ctx.userId,
    };
  }

  @LlmTool({
    name: "notes_search",
    description: "Search notes by keyword",
    tags: ["notes.read"],
    annotations: { readOnly: true },
  })
  searchNotes(
    @ToolParam("Keyword to match") keyword: string,
    @ToolParam({ description: "Include archived", optional: true }) includeArchived: boolean,
    @ToolContext() ctx: AuthPrincipal,
    @ToolSignal() signal: AbortSignal,
  ) {
    return {
      keyword,
      includeArchived: includeArchived ?? false,
      ownerId: ctx.userId,
      isAdmin: ctx.isAdmin(),
      aborted: signal.aborted,
    };
  }
}

describe("core/define-tool & typed declarations", () => {
  let ctxApp: ToolsTestApp<AuthPrincipal>;

  beforeAll(async () => {
    ctxApp = await createToolsTestApp<AuthPrincipal>({ providers: [NotesService] });
  });

  afterAll(async () => {
    await ctxApp.close();
  });

  it("should auto-discover defineTool() class properties alongside @LlmTool methods", () => {
    const defs = ctxApp.service.getToolDefinitions();
    expect(defs.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "notes_list",
        "NotesService_countNotes",
        "notes_create",
        "notes_search",
      ]),
    );

    const createDef = defs.find((t) => t.name === "notes_create");
    expect(createDef?.description).toBe("Create a note entry");
    expect(createDef?.outputSchema).toBeDefined();
  });

  it("should preserve context class prototypes and apply Zod defaults", async () => {
    const admin = new AuthPrincipal("u_admin", "admin");

    expect(await ctxApp.service.callTool("notes_list", {}, admin)).toEqual({
      prefix: "note",
      ownerId: "u_admin",
      isAdmin: true,
      limit: 10,
    });
    expect(await ctxApp.service.callTool("NotesService_countNotes", {}, admin)).toEqual({
      ownerId: "u_admin",
      count: 3,
    });
    expect(await ctxApp.service.callTool("notes_create", { title: "Roadmap" }, admin)).toEqual({
      id: "note_1",
      title: "Roadmap",
      pinned: false,
      ownerId: "u_admin",
    });
  });

  it("should support @ToolParam shorthand, optional primitive, @ToolContext, and @ToolSignal", async () => {
    const member = new AuthPrincipal("u_1", "member");
    const controller = new AbortController();

    const result = await ctxApp.service.execute({
      name: "notes_search",
      arguments: { keyword: "meeting" },
      context: member,
      signal: controller.signal,
    });

    expect(result).toEqual({
      keyword: "meeting",
      includeArchived: false,
      ownerId: "u_1",
      isAdmin: false,
      aborted: false,
    });

    const searchDef = ctxApp.service.getToolDefinitions().find((t) => t.name === "notes_search");
    expect(searchDef?.inputSchema).toEqual({
      type: "object",
      properties: {
        keyword: { type: "string", description: "Keyword to match" },
        includeArchived: { type: "boolean", description: "Include archived" },
      },
      required: ["keyword"],
      additionalProperties: false,
    });
  });

  it("should reject invalid whole-input payloads with ToolValidationError", async () => {
    const member = new AuthPrincipal("u_1", "member");
    await expect(ctxApp.service.callTool("notes_create", { title: "" }, member)).rejects.toThrow(
      ToolValidationError,
    );
  });

  it("should reject mixing whole-input @LlmTool with @ToolParam at compile time and runtime", async () => {
    @Injectable()
    class CompileErrorService {
      // @ts-expect-error whole-input schema rejects mismatched positional parameter types in LSP
      @LlmTool({ description: "Broken", input: CreateNoteInput })
      broken(@ToolParam() title: string) {
        return title;
      }
    }

    @Injectable()
    class RuntimeGuardService {
      @LlmTool({ description: "Broken runtime", input: CreateNoteInput })
      broken(@ToolParam({ type: CreateNoteInput }) input: z.output<typeof CreateNoteInput>) {
        return input;
      }
    }

    expect(CompileErrorService).toBeDefined();
    await expect(createToolsTestApp({ providers: [RuntimeGuardService] })).rejects.toThrow(
      /cannot be combined/,
    );
  });

  it("should provide typed symbol keys via createContextKey() usable in TypedStateMap and tool.meta", () => {
    const StartedAt = createContextKey<number>("startedAt");
    const state = createTypedStateMap();

    expect(typeof StartedAt).toBe("symbol");
    expect(StartedAt.description).toBe("startedAt");

    expect(state.has(StartedAt)).toBe(false);
    state.set(StartedAt, 12345);
    expect(state.get(StartedAt)).toBe(12345);
    expect(state.delete(StartedAt)).toBe(true);
    expect(state.get(StartedAt)).toBeUndefined();

    const metaTool = defineTool({
      name: "meta_demo",
      description: "Demo tool with symbol context key in meta",
      meta: { [StartedAt]: 99 },
      execute: () => "ok",
    });
    expect(metaTool.meta?.[StartedAt]).toBe(99);
  });

  it("should use global Symbol.for identities for tokens, defined tools, and cross-bundle errors", () => {
    expect(TOOL_CONTAINER_TOKEN).toBe(Symbol.for("nestjs-llm-tools:tool-container"));
    expect(isDefinedTool({ [Symbol.for("nestjs-llm-tools:defined-tool")]: true })).toBe(true);

    const foreignValidationError = Object.assign(new Error("foreign"), {
      [Symbol.for("nestjs-llm-tools:error-kind")]: "ToolValidationError",
    });
    expect(foreignValidationError instanceof ToolValidationError).toBe(true);
    expect(foreignValidationError instanceof ToolTimeoutError).toBe(false);

    class CustomValidationError extends ToolValidationError {}
    const baseErr = new ToolValidationError("demo", "input", []);
    const subErr = new CustomValidationError("demo", "input", []);
    expect(subErr instanceof ToolValidationError).toBe(true);
    expect(subErr instanceof CustomValidationError).toBe(true);
    expect(baseErr instanceof CustomValidationError).toBe(false);
  });

  it("should preserve literal name/tags via const type parameters and enforce ContextKey invariance", () => {
    const literalTool = defineTool({
      name: "notes_ping",
      tags: ["notes.read", "core"],
      description: "Ping notes",
      execute: () => "pong",
    });

    const exactName: "notes_ping" = literalTool.name;
    const exactTags: readonly ["notes.read", "core"] = literalTool.tags;
    expect(exactName).toBe("notes_ping");
    expect(exactTags).toEqual(["notes.read", "core"]);

    const numKey = createContextKey<number>("count");
    // @ts-expect-error ContextKey<T> must be invariant so widening cannot corrupt stored values
    const widenedKey: ContextKey<number | string> = numKey;
    expect(widenedKey).toBe(numKey);

    const genericInterceptor: ToolInterceptorFn<unknown> = (_ctx, next) => next();
    const scopedInterceptor: ToolInterceptorFn<AuthPrincipal> = genericInterceptor;
    expect(scopedInterceptor).toBe(genericInterceptor);
  });

  it("should support Symbol.dispose / using for LlmToolsService.register()", async () => {
    const tempTool = defineTool({
      name: "temp_disposable_tool",
      description: "Temporary tool cleaned up on scope exit",
      execute: () => "ephemeral",
    });

    {
      using reg = ctxApp.service.register(tempTool);
      expect(typeof reg).toBe("function");
      expect(typeof reg[Symbol.dispose]).toBe("function");
      expect(await ctxApp.service.callTool("temp_disposable_tool", {})).toBe("ephemeral");
    }

    expect(
      ctxApp.service.getToolDefinitions().some((t) => t.name === "temp_disposable_tool"),
    ).toBe(false);
  });
});
