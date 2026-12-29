import { z } from "zod";
import { freezeJsonValue } from "../utils/object";
import { ToolArgumentsParseError, ToolValidationError, type ToolValidationPhase } from "./errors";
import type { JsonSchemaObject, LlmToolParam, ToolAnnotations, ToolSchemaAdapter } from "./types";

export const DEFAULT_TOOL_ANNOTATIONS: Readonly<Required<ToolAnnotations>> = Object.freeze({
  readOnly: false,
  destructive: false,
  idempotent: false,
  openWorld: true,
});

export function normalizeAnnotations(
  annotations?: ToolAnnotations,
): Readonly<Required<ToolAnnotations>> {
  return Object.freeze({
    readOnly: annotations?.readOnly ?? DEFAULT_TOOL_ANNOTATIONS.readOnly,
    destructive: annotations?.destructive ?? DEFAULT_TOOL_ANNOTATIONS.destructive,
    idempotent: annotations?.idempotent ?? DEFAULT_TOOL_ANNOTATIONS.idempotent,
    openWorld: annotations?.openWorld ?? DEFAULT_TOOL_ANNOTATIONS.openWorld,
  });
}

export function zodToJsonSchema(
  schema: z.ZodType,
  phase: ToolValidationPhase = "input",
): JsonSchemaObject {
  const raw = z.toJSONSchema(schema, {
    io: phase,
    target: "draft-7",
  }) as Record<string, unknown>;
  delete raw.$schema;
  return freezeJsonValue(raw);
}

export function createZodSchemaAdapter<S extends z.ZodType>(
  schema: S,
  toolName: string,
  phase: ToolValidationPhase = "input",
): ToolSchemaAdapter<z.output<S>, z.input<S>> {
  const jsonSchema = zodToJsonSchema(schema, phase);
  return {
    jsonSchema,
    async parse(value: unknown): Promise<z.output<S>> {
      const result = await schema.safeParseAsync(value);
      if (!result.success) {
        throw new ToolValidationError(toolName, phase, result.error.issues);
      }
      return result.data;
    },
  };
}

/** Converts a single `@ToolParam` descriptor (primitive or Zod schema) into a `z.ZodType`. */
export function paramToZodType(param: LlmToolParam): z.ZodType {
  let schema: z.ZodType;
  if (typeof param.type === "string") {
    switch (param.type) {
      case "string":
        schema = z.string();
        break;
      case "number":
        schema = z.number();
        break;
      case "boolean":
        schema = z.boolean();
        break;
      default:
        throw new Error(
          `Unsupported primitive parameter type "${String(param.type)}" for "${param.name}".`,
        );
    }
    if (param.optional) {
      schema = schema.optional();
    }
  } else {
    schema = param.type;
  }

  return param.description === undefined ? schema : schema.describe(param.description);
}

export function buildParamsZodObject(
  params: Record<number, LlmToolParam>,
): z.ZodObject<Record<string, z.ZodType>> {
  const shape: Record<string, z.ZodType> = Object.create(null);
  for (const param of Object.values(params)) {
    shape[param.name] = paramToZodType(param);
  }
  return z.strictObject(shape);
}

/**
 * Parses and validates raw tool call arguments into a plain JSON object.
 * Empty strings resolve to `{}`; malformed JSON or non-object payloads throw `ToolArgumentsParseError`.
 */
export function parseToolCallArguments(
  rawArguments: string | Record<string, unknown>,
  toolName = "unknown",
): Record<string, unknown> {
  if (typeof rawArguments !== "string") {
    if (rawArguments === null || typeof rawArguments !== "object" || Array.isArray(rawArguments)) {
      throw new ToolArgumentsParseError(
        toolName,
        String(rawArguments),
        "Expected a plain JSON object for tool arguments.",
      );
    }
    return rawArguments;
  }

  if (rawArguments.trim() === "") {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArguments);
  } catch (error) {
    throw new ToolArgumentsParseError(
      toolName,
      rawArguments,
      error instanceof Error ? error.message : "Invalid JSON string.",
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ToolArgumentsParseError(
      toolName,
      rawArguments,
      "Expected a JSON object for tool arguments.",
    );
  }

  return parsed as Record<string, unknown>;
}
