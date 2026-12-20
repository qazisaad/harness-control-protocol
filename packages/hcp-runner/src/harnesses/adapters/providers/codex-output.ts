import type { HarnessOutputSchema } from "@harness-control/protocol";
import type { z } from "zod";

type Json = z.core.util.JSONType;
type ObjectValue = { [key: string]: Json };
const object = (value: Json | undefined): value is ObjectValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function acceptsNull(schema: Json): boolean {
  if (!object(schema)) return schema === true;
  if (Array.isArray(schema.anyOf)) return schema.anyOf.some(acceptsNull);
  if (Array.isArray(schema.enum)) return schema.enum.includes(null);
  if ("const" in schema) return schema.const === null;
  return schema.type === undefined || schema.type === "null" ||
    (Array.isArray(schema.type) && schema.type.includes("null"));
}

// Codex requires every declared property. Only introduce an omission marker
// where null is not itself a valid domain value.
export function codexOutputSchema(schema: Json): Json {
  if (!object(schema)) return schema;
  const result = { ...schema };
  if (Array.isArray(schema.anyOf)) result.anyOf = schema.anyOf.map(codexOutputSchema);
  if (schema.items !== undefined) result.items = codexOutputSchema(schema.items);
  if (object(schema.properties)) {
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    result.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, child]) => {
      const value = codexOutputSchema(child);
      return [key, required.has(key) || acceptsNull(child) ? value : { anyOf: [value, { type: "null" }] }];
    }));
    result.required = Object.keys(schema.properties);
  }
  return result;
}

export function decodeCodexOutput(schema: HarnessOutputSchema, text: string): Json {
  const value: Json = JSON.parse(text);
  restoreOmissions(schema, value);
  return value;
}

function restoreOmissions(schema: Json, value: Json): void {
  if (!object(schema) || value === null) return;
  if (Array.isArray(schema.anyOf)) {
    const alternatives = schema.anyOf.filter(s => !object(s) || s.type !== "null");
    if (alternatives.length === 1) restoreOmissions(alternatives[0]!, value);
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    for (const item of value) restoreOmissions(schema.items, item);
  }
  if (object(value) && object(schema.properties)) {
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    for (const [key, child] of Object.entries(schema.properties)) {
      if (!Object.hasOwn(value, key)) continue;
      if (value[key] === null && !required.has(key) && !acceptsNull(child)) delete value[key];
      else restoreOmissions(child, value[key]!);
    }
  }
}
