import {codexRequestIdentity} from "./codex-request-identity.js";
import type {RpcRequestContext} from "./codex-rpc.js";
import {z} from "zod";
import type {HarnessApprovalDecision, HarnessApprovalDecisionLabels} from "@harness-control/protocol";
import type {NativeInteractions} from "../../native-interactions.js";
import {HarnessAdapterError} from "../types.js";

const execPolicyAmendmentSchema = z.object({acceptWithExecpolicyAmendment: z.object({
  execpolicy_amendment: z.array(z.string().min(1)).min(1)}).passthrough()}).strict();
const networkAmendmentSchema = z.object({applyNetworkPolicyAmendment: z.object({
  network_policy_amendment: z.object({host: z.string().min(1), action: z.enum(["allow", "deny"])}).passthrough()}).passthrough()}).strict();

type CodexChoice = {decision: HarnessApprovalDecision; native: z.infer<typeof z.json>; label?: string};

/**
 * Translates one advertised native decision. Persistent exec-policy and network-policy amendments
 * become `accept_always` / `decline_always`; the reply returns the exact advertised native value,
 * so HCP never composes a rule the native agent did not propose.
 */
function codexChoice(value: z.infer<typeof z.json>): CodexChoice | undefined {
  if (value === "accept" || value === "decline" || value === "cancel") return {decision: value, native: value};
  if (value === "acceptForSession") return {decision: "accept_for_session", native: value};
  const execPolicy = execPolicyAmendmentSchema.safeParse(value);
  if (execPolicy.success) return {decision: "accept_always", native: value,
    label: `Always allow commands that start with \`${execPolicy.data.acceptWithExecpolicyAmendment.execpolicy_amendment.join(" ")}\``};
  const network = networkAmendmentSchema.safeParse(value);
  if (network.success) {
    const {host, action} = network.data.applyNetworkPolicyAmendment.network_policy_amendment;
    return action === "allow" ? {decision: "accept_always", native: value, label: `Always allow network access to ${host}`}
      : {decision: "decline_always", native: value, label: `Always block network access to ${host}`};
  }
  return undefined;
}

/** Native command/file approval, including the provider's cached and persistent decisions. */
export async function codexApproval(interactions: NativeInteractions, params: unknown,
  kind: "command" | "file_change", signal: AbortSignal, interactive: boolean, context?: RpcRequestContext): Promise<{decision: z.infer<typeof z.json>}> {
  const request = z.object({availableDecisions: z.array(z.json()).nullish(), networkApprovalContext: z.json().nullish()}).passthrough().parse(params);
  // Both amendment kinds map to accept_always. A network approval is about its host, so its host
  // rule wins there; otherwise the command's exec-policy rule wins.
  const preferNetwork = !!request.networkApprovalContext;
  const rank = (value: z.infer<typeof z.json>) => networkAmendmentSchema.safeParse(value).success === preferNetwork ? 0 : 1;
  const advertised = [...(request.availableDecisions ?? [])].sort((left, right) => rank(left) - rank(right));
  const choices = new Map<HarnessApprovalDecision, CodexChoice>();
  for (const value of advertised) {
    const choice = codexChoice(value);
    // Only the verified interactive owner may remember a decision beyond this request.
    if (!choice || (choice.decision !== "accept" && choice.decision !== "decline" && choice.decision !== "cancel" && !interactive)) continue;
    if (!choices.has(choice.decision)) choices.set(choice.decision, choice);
  }
  const decisionLabels: HarnessApprovalDecisionLabels = Object.fromEntries([...choices.values()]
    .flatMap(choice => choice.label ? [[choice.decision, choice.label]] : []));
  const answer = await interactions.approval({...request, ...(request.availableDecisions ? {availableDecisions: [...choices.keys()]} : {})},
    kind, signal, codexRequestIdentity(params, context), {decisionLabels});
  if (!request.availableDecisions) return {decision: answer.decision};
  const chosen = choices.get(answer.decision);
  if (!chosen) throw new HarnessAdapterError("native_session_decision_unavailable", "The native provider did not offer this decision.");
  return {decision: chosen.native};
}

/** Native permission grants for this turn, or for the native session when the owner remembers decisions. */
export async function codexPermissionsApproval(interactions: NativeInteractions, params: unknown, signal: AbortSignal,
  interactive: boolean, context?: RpcRequestContext): Promise<{permissions: Record<string, z.infer<typeof z.json>>; scope: "turn" | "session"}> {
  const request = z.object({threadId: z.string(), turnId: z.string(), itemId: z.string(),
    permissions: z.record(z.string(), z.json())}).passthrough().parse(params);
  const answer = await interactions.approval({...request, additionalPermissions: request.permissions,
    availableDecisions: ["accept", ...(interactive ? ["accept_for_session"] : []), "decline", "cancel"]}, "permissions", signal,
    codexRequestIdentity(params, context));
  if (answer.decision === "accept_for_session") return {permissions: request.permissions, scope: "session"};
  return {permissions: answer.decision === "accept" ? request.permissions : {}, scope: "turn"};
}
