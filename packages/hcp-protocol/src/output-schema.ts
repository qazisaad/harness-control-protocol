import { z } from "zod";

export const HARNESS_OUTPUT_SCHEMA_MAX_BYTES = 64 * 1024;

/**
 * Bounded JSON Schema object contract for native structured output enforcement.
 * Requires an object root (`type: "object"`), matching OpenAI Codex and Anthropic Claude.
 */
export const harnessOutputSchemaSchema = z
  .object({
    type: z.literal("object"),
  })
  .catchall(z.json())
  .refine(
    value => new TextEncoder().encode(JSON.stringify(value)).byteLength <= HARNESS_OUTPUT_SCHEMA_MAX_BYTES,
    "Output schema exceeds the bounded 64 KiB JSON Schema limit.",
  );

export type HarnessOutputSchema = z.infer<typeof harnessOutputSchemaSchema>;
