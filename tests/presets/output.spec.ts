import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { Injectable } from "@nestjs/common";
import { LlmTool } from "../../index";
import { compactOutput, truncateOutput, utf8ByteLength } from "../../lib/presets/output";
import { createToolsTestApp, type ToolsTestApp } from "../helpers/create-test-app";

@Injectable()
class DataTools {
  @LlmTool({ name: "orders_list", description: "List orders" })
  listOrders() {
    return [
      { id: 1, customer: "Alice", note: "urgent\tpriority" },
      { id: 2, customer: "Bob", note: null },
      { id: 3, customer: "Cara", note: "line1\nline2" },
    ];
  }

  @LlmTool({ name: "orders_paged", description: "Paged orders" })
  pagedOrders() {
    return {
      total: 3,
      hasMore: false,
      items: [
        { id: 1, status: "open" },
        { id: 2, status: "paid" },
        { id: 3, status: "paid" },
      ],
    };
  }

  @LlmTool({ name: "sparse_object", description: "Object with nullish noise" })
  sparseObject() {
    return { id: "u_1", nickname: null, bio: undefined, active: true };
  }

  @LlmTool({ name: "huge_text", description: "Large CJK text" })
  hugeText() {
    return "你好世界🚀".repeat(500);
  }

  @LlmTool({ name: "huge_json", description: "Large structured payload" })
  hugeJson() {
    return { total: 200, hasMore: true, nested: { deep: "x".repeat(4000) } };
  }
}

describe("presets/output/compact-output", () => {
  let tsvApp: ToolsTestApp;
  let mdApp: ToolsTestApp;

  beforeAll(async () => {
    tsvApp = await createToolsTestApp({
      moduleOptions: { use: [compactOutput({ mode: "auto" })] },
      providers: [DataTools],
    });
    mdApp = await createToolsTestApp({
      moduleOptions: { use: [compactOutput({ mode: "markdown-table" })] },
      providers: [DataTools],
    });
  });

  afterAll(async () => {
    await tsvApp.close();
    await mdApp.close();
  });

  it("should render flat object arrays and paged envelopes as escaped TSV", async () => {
    expect(await tsvApp.service.callTool<string>("orders_list", {})).toBe(
      [
        "id\tcustomer\tnote",
        "1\tAlice\turgent\\tpriority",
        "2\tBob\t—",
        "3\tCara\tline1\\nline2",
      ].join("\n"),
    );

    expect(await tsvApp.service.callTool<string>("orders_paged", {})).toBe(
      "total=3 hasMore=false\nid\tstatus\n1\topen\n2\tpaid\n3\tpaid",
    );
  });

  it("should strip nullish noise on non-tabular objects and support markdown-table mode", async () => {
    expect(await tsvApp.service.callTool<string>("sparse_object", {})).toBe(
      JSON.stringify({ id: "u_1", active: true }),
    );

    const md = await mdApp.service.callTool<string>("orders_list", {});
    expect(md).toContain("| id | customer | note |");
    expect(md).toContain("| --- | --- | --- |");
  });
});

describe("presets/output/truncate-output", () => {
  let budgetApp: ToolsTestApp;

  beforeAll(async () => {
    budgetApp = await createToolsTestApp({
      moduleOptions: { use: [truncateOutput({ maxBytes: 512 })] },
      providers: [DataTools],
    });
  });

  afterAll(async () => {
    await budgetApp.close();
  });

  it("should enforce UTF-8 safe head/tail byte cap on strings", async () => {
    const text = await budgetApp.service.callTool<string>("huge_text", {});
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(512);
    expect(text).toContain("truncated");
    expect(text).not.toContain("\uFFFD");
  });

  it("should keep structured JSON valid while preserving summary keys", async () => {
    const obj = await budgetApp.service.callTool<Record<string, unknown>>("huge_json", {});
    expect(utf8ByteLength(JSON.stringify(obj))).toBeLessThanOrEqual(512);
    expect(obj).toMatchObject({ total: 200, hasMore: true, truncated: true, maxBytes: 512 });
    expect(typeof obj.head).toBe("string");
    expect(typeof obj.tail).toBe("string");
  });
});
