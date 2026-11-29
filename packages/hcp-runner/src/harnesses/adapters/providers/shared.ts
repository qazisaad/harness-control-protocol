import type { HarnessModel, HcpSessionStartPayload } from "@harness-control/protocol";

import type { ProviderInstanceConfig } from "../../../config/index.js";
import {
  HarnessAdapterError,
  type HarnessAdapterEvent,
  type HarnessAdapterMcpServer,
} from "../types.js";

export function validateConfigurationInheritance(payload: HcpSessionStartPayload,
  actual?: import("@harness-control/protocol").HarnessConfigurationInheritance,
  options: readonly import("@harness-control/protocol").HarnessConfigurationInheritance[] = []): typeof actual {
  const requested = Object.entries(payload.configuration_inheritance ?? {});
  if (!requested.length) return actual;
  const matches = (choice: typeof actual) => requested.every(([source, value]) =>
    value === choice?.[source as keyof NonNullable<typeof actual>]);
  if (matches(actual)) return actual;
  const selected = options.find(matches);
  if (selected) return selected;
  const source = requested.find(([source, value]) => value !== actual?.[source as keyof NonNullable<typeof actual>])?.[0] ?? "configuration";
  throw new HarnessAdapterError("configuration_inheritance_unsupported", `This adapter cannot enforce the requested '${source}' inheritance policy in one supported configuration.`);
}

export function validateInstructionRoles(payload: HcpSessionStartPayload, roles?: readonly ("system" | "developer")[]): void {
  for (const role of Object.keys(nativeInstructions(payload))) {
    if (!roles?.includes(role as "system" | "developer"))
      throw new HarnessAdapterError("instruction_role_unsupported", `This adapter cannot deliver the requested '${role}' native instruction role.`);
  }
}

/** Preserve 0.4.12's legacy string delivery while preferring explicit roles. */
export function nativeInstructions(payload: HcpSessionStartPayload): import("@harness-control/protocol").HarnessInstructions {
  if (typeof payload.instructions !== "string") return payload.instructions ?? {};
  if (payload.driver_kind === "codex") return {developer: payload.instructions};
  if (payload.driver_kind === "claude") return {system: payload.instructions};
  throw new HarnessAdapterError("instructions_unsupported", "Use explicit supported instruction roles for this native driver.");
}

export function normalizeProviderModels(models: ProviderInstanceConfig["models"]): HarnessModel[] {
  return models.map((model): HarnessModel => {
    const normalized: HarnessModel = {
      id: model.id,
      label: model.label,
      capabilities: {
        option_descriptors: model.capabilities.option_descriptors.map((option) => {
          const normalizedOption: HarnessModel["capabilities"]["option_descriptors"][number] = {
            id: option.id,
            label: option.label,
            type: option.type,
          };
          if (option.values !== undefined) {
            normalizedOption.values = option.values;
          }
          if (option.default_value !== undefined) {
            normalizedOption.default_value = option.default_value;
          }
          if (option.current_value !== undefined) {
            normalizedOption.current_value = option.current_value;
          }
          if (option.prompt_injected_values !== undefined) {
            normalizedOption.prompt_injected_values = option.prompt_injected_values;
          }
          return normalizedOption;
        }),
      },
    };
    if (model.is_default !== undefined) {
      normalized.is_default = model.is_default;
    }
    return normalized;
  });
}

export function turnFailedEvent(
  turnId: string,
  exitReason: string,
  code: string,
  message: string,
  retryable: boolean,
  details?: Record<string, unknown>,
): HarnessAdapterEvent {
  return {
    event_type: "turn.failed",
    turn_id: turnId,
    data: {
      status: "failed",
      final_output: {
        exit_reason: exitReason,
      },
      error: {
        code,
        message,
        retryable,
        ...(details ? { details } : {}),
      },
    },
  };
}

export function assertCliMcpAttachmentProxied(
  attachment: HarnessAdapterMcpServer,
  providerLabel: string,
  errorPrefix: string,
): void {
  cliMcpServerConfigName(attachment.name, errorPrefix);
  if (Object.keys(attachment.headers).length > 0) {
    throw new HarnessAdapterError(
      `${errorPrefix}_mcp_attachment_requires_proxy`,
      `${providerLabel} MCP attachment '${attachment.name}' must not expose platform headers to ${providerLabel}; route it through the runner-owned proxy.`,
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(attachment.url);
  } catch (error: unknown) {
    if (error instanceof Error) {
      throw new HarnessAdapterError(`${errorPrefix}_mcp_attachment_url_invalid`, error.message);
    }
    throw error;
  }

  const isLoopback: boolean =
    parsedUrl.protocol === "http:" && (parsedUrl.hostname === "127.0.0.1" || parsedUrl.hostname === "localhost");
  if (!isLoopback) {
    throw new HarnessAdapterError(
      `${errorPrefix}_mcp_attachment_requires_proxy`,
      `${providerLabel} MCP attachments must be routed through a runner-owned loopback MCP proxy so HCP proof headers can be injected.`,
    );
  }
}

export function adapterMcpServers(
  resolved: HarnessAdapterMcpServer[] | undefined,
  payload: HcpSessionStartPayload,
): HarnessAdapterMcpServer[] {
  if (resolved) return resolved;
  return payload.mcp_servers.map((attachment): HarnessAdapterMcpServer => {
    if (attachment.transport !== "streamable_http") {
      throw new HarnessAdapterError(
        "mcp_stdio_profile_unresolved",
        `Runner MCP profile '${attachment.profile_id}' must be resolved before starting a provider adapter.`,
      );
    }
    return {
      name: attachment.name,
      transport: "streamable_http",
      url: attachment.url,
      headers: attachment.headers,
      ...(attachment.allowed_tools ? { allowed_tools: attachment.allowed_tools } : {}),
      ...(attachment.denied_tools ? { denied_tools: attachment.denied_tools } : {}),
    };
  });
}

export function cliMcpServerConfigName(name: string, errorPrefix: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    throw new HarnessAdapterError(
      `${errorPrefix}_mcp_attachment_name_invalid`,
      `MCP attachment name '${name}' must contain only ASCII letters, numbers, underscores, or hyphens.`,
    );
  }
  return name;
}

/** The one prompt shape for conversation context that travels with a request instead of native history. */
export function promptWithContext(source: "supplied by the application" | "recovered by HCP from the previous native conversation",
  encodedMessages: string, request: string): string {
  return `Conversation context ${source}:\n${encodedMessages}\n\nCurrent user request:\n${request}`;
}
