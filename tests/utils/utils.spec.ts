import { describe, expect, it } from "@jest/globals";
import {
  BoundedLru,
  boundedEditDistance,
  freezeJsonValue,
  isPlainObject,
  matchesToolTags,
  normalizeToolName,
  sliceUtf8Head,
  sliceUtf8Tail,
  tokenizeText,
  utf8ByteLength,
} from "../../lib/utils";

describe("utils/lru-cache", () => {
  it("should evict the least-recently-used key when capacity is exceeded", () => {
    const cache = new BoundedLru<string, number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBe(1); // touch "a", so "b" is now oldest

    cache.set("c", 3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);
  });

  it("should act as a no-op when capacity is 0 and reject negative capacities", () => {
    const disabled = new BoundedLru<string, number>(0);
    disabled.set("a", 1);
    expect(disabled.get("a")).toBeUndefined();
    expect(() => new BoundedLru(-1)).toThrow(/non-negative integer/);
  });
});

describe("utils/tags", () => {
  it.each([
    [["billing.read"], ["billing.*"], true],
    [["billing"], ["billing.*"], true],
    [["billing_extra"], ["billing.*"], false],
    [["orders.write"], ["billing.*", "orders.write"], true],
    [["anything"], ["*"], true],
    [[], ["billing.*"], false],
  ])("matchesToolTags(%j, %j) === %s", (toolTags, patterns, expected) => {
    expect(matchesToolTags(toolTags, patterns)).toBe(expected);
  });
});

describe("utils/text-match", () => {
  it.each([
    ["WeatherService_getWeather", "weatherservicegetweather"],
    ["  billing.create-invoice  ", "billingcreateinvoice"],
  ])("normalizeToolName(%s) === %s", (input, expected) => {
    expect(normalizeToolName(input)).toBe(expected);
  });

  it("should split camelCase and punctuation in tokenizeText()", () => {
    expect(tokenizeText("billing_createInvoice.v2")).toEqual([
      "billing",
      "create",
      "invoice",
      "v2",
    ]);
  });

  it.each([
    ["weather", "weather", 2, 0],
    ["weather", "weathr", 2, 1],
    ["weather", "wethr", 2, 2],
    ["weather", "completely_different", 2, 3],
  ])("boundedEditDistance(%s, %s, %d) === %d", (a, b, max, expected) => {
    expect(boundedEditDistance(a, b, max)).toBe(expected);
  });
});

describe("utils/utf8", () => {
  it("should never split multi-byte UTF-8 characters when slicing head or tail", () => {
    const sample = "你好🚀世界"; // 3 + 3 + 4 + 3 + 3 = 16 bytes
    expect(utf8ByteLength(sample)).toBe(16);

    for (let limit = 0; limit <= 18; limit += 1) {
      const head = sliceUtf8Head(sample, limit);
      const tail = sliceUtf8Tail(sample, limit);
      expect(utf8ByteLength(head)).toBeLessThanOrEqual(limit);
      expect(utf8ByteLength(tail)).toBeLessThanOrEqual(limit);
      expect(head).not.toContain("\uFFFD");
      expect(tail).not.toContain("\uFFFD");
    }
  });
});

describe("utils/object", () => {
  it("should identify plain objects and deeply freeze JSON values", () => {
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(null)).toBe(false);

    const frozen = freezeJsonValue({ nested: { list: [1, 2] } });
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.nested)).toBe(true);
    expect(Object.isFrozen(frozen.nested.list)).toBe(true);
  });
});
