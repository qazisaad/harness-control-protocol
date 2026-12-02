import { z } from "zod";
import type { HarnessModel } from "@harness-control/protocol";
import type { ProviderInstanceConfig } from "../../../config/index.js";
import { CodexRpc } from "./codex-rpc.js";

const pageSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      model: z.string(),
      displayName: z.string(),
      isDefault: z.boolean(),
      supportedReasoningEfforts: z.array(
        z.object({ reasoningEffort: z.string() }),
      ),
      defaultReasoningEffort: z.string(),
      inputModalities: z.array(z.string()).optional(),
      serviceTiers: z.array(z.object({id: z.string().min(1).max(128), name: z.string().min(1).max(128)})).max(16).optional(),
      defaultServiceTier: z.string().min(1).max(128).nullable().optional(),
    }),
  ),
  nextCursor: z.string().nullable().optional(),
});

export async function codexModels(
  provider: ProviderInstanceConfig,
  timeoutMs: number,
): Promise<HarnessModel[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  const rpc = new CodexRpc(provider.executable_path ?? "codex", process.cwd(), {
    ...process.env,
    ...provider.env,
    ...(provider.home ? { CODEX_HOME: provider.home } : {}),
  });
  try {
    await rpc.request("initialize", {
      clientInfo: { name: "hcp-runner", version: "0.0.0" },
      capabilities: {},
    }, { signal });
    rpc.notify("initialized");
    const models: HarnessModel[] = [];
    let cursor: string | undefined;
    do {
      const page = pageSchema.parse(
        await rpc.request("model/list", { ...(cursor ? { cursor } : {}) }, { signal }),
      );
      for (const model of page.data)
        models.push({
          id: model.model,
          label: model.displayName,
          is_default: model.isDefault,
          capabilities: {
            image_input: model.inputModalities?.includes("image") === true,
            option_descriptors: [
              {id: "reasoningSummary", label: "Reasoning summary", type: "select", default_value: "auto",
                values: ["auto", "concise", "detailed", "none"].map(value => ({value, label: value}))},
              {
                id: "reasoningEffort",
                label: "Reasoning effort",
                role: "reasoning_effort",
                type: "select",
                default_value: model.defaultReasoningEffort,
                values: model.supportedReasoningEfforts.map(
                  ({ reasoningEffort }) => ({
                    value: reasoningEffort,
                    label: reasoningEffort,
                  }),
                ),
              },
              // "default" clears the override; native ids such as "priority" select a catalog tier.
              ...(model.serviceTiers?.length ? [{id: "serviceTier", label: "Speed", type: "select" as const,
                default_value: model.defaultServiceTier ?? "default",
                values: [{value: "default", label: "Standard"},
                  ...model.serviceTiers.filter(tier => tier.id !== "default").map(tier => ({value: tier.id, label: tier.name}))]}] : []),
            ],
          },
        });
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return models;
  } finally {
    await rpc.process.stop();
  }
}
