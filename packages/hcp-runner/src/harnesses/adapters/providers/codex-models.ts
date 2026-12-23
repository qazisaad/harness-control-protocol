import { z } from "zod";
import type { HarnessModel } from "@harness-control/protocol";
import type { ProviderInstanceConfig } from "../../../config/index.js";
import { codexProcessEnvironment } from "./codex-authentication.js";
import type {ProviderDriverStatus} from "../../../host/provider-registry.js";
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

type Billing = Pick<ProviderDriverStatus, "billingHint">;
const accountResponse = z.object({
  account: z.object({type: z.string(), planType: z.string().nullish()}).nullable(),
  requiresOpenaiAuth: z.boolean(),
});

/** Prefer the app server used for model discovery over a potentially stale CLI login. */
export function codexAccountBilling(response: unknown): Billing {
  const parsed = accountResponse.safeParse(response);
  if (!parsed.success) return {};
  const {account, requiresOpenaiAuth} = parsed.data;
  switch (account?.type) {
    case "apiKey": return {billingHint: "api_key"};
    case "amazonBedrock":
    case "gcp": return {billingHint: "cloud_provider"};
    case "chatgpt":
      if (!requiresOpenaiAuth) return {};
      // Usage-based workspaces and newly introduced tiers need a neutral label.
      return {billingHint: /^(go|plus|pro|prolite|promax|team|business|self_serve_business_prolite|enterprise|edu|edu_plus|edu_pro)$/.test(account.planType ?? "")
        ? "subscription" : "account_plan"};
    default: return {};
  }
}

export async function codexModels(
  provider: ProviderInstanceConfig,
  timeoutMs: number,
): Promise<{models: HarnessModel[]; billing: Billing | undefined}> {
  const signal = AbortSignal.timeout(timeoutMs);
  const rpc = new CodexRpc(provider.executable_path ?? "codex", process.cwd(), codexProcessEnvironment(provider));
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
    // Older app servers may not implement account/read. Never require it for readiness.
    const billing = await rpc.request("account/read", {refreshToken: false}, {signal, deadlineMs: 4500})
      .then(codexAccountBilling, () => undefined);
    return {models, billing};
  } finally {
    await rpc.process.stop();
  }
}
