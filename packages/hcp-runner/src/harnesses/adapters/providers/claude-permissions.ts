import {harnessNativeRequestIdentitySchema, type HarnessNativeRequestIdentity} from "@harness-control/protocol";
import {z} from "zod";
import type {HarnessApprovalDecisionLabels} from "@harness-control/protocol";
import type {CanUseTool, PermissionRuleValue, PermissionUpdate, PermissionUpdateDestination} from "@anthropic-ai/claude-agent-sdk";

/** Saved destinations, narrowest first: a proposal for this checkout beats one for every project. */
const SAVED_DESTINATIONS = ["localSettings", "projectSettings", "userSettings"] as const satisfies readonly PermissionUpdateDestination[];
const DESTINATION_LABELS: Partial<Record<PermissionUpdateDestination, string>> = {
  localSettings: "this project, only for you", projectSettings: "this project", userSettings: "all your projects"};
const describeRule = (rule: PermissionRuleValue) => rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName;
const describeRules = (updates: PermissionUpdate[]) =>
  updates.flatMap(update => update.type === "addRules" ? update.rules.map(describeRule) : []).join(", ");
import type {NativeInteractions} from "../../native-interactions.js";

type Owner = {threadId: string; turnId: string; interactions: NativeInteractions; signal: AbortSignal; allowSessionPermissions?: boolean; observeProposal?: (plan: string, identity: HarnessNativeRequestIdentity) => void};
/** Native request identity is resolved by the runtime; application MCP decisions remain separate. */
export function claudePermissions(resolve: (options: Parameters<CanUseTool>[2]) => Owner | undefined): CanUseTool {
  return async (tool, arguments_, options) => {
    const owner = resolve(options);
    if (!owner) return {behavior: "deny", message: "The native request has no confirmed execution owner.", interrupt: false};
    const binding = {threadId: owner.threadId, turnId: owner.turnId, itemId: options.toolUseID};
    const identity = harnessNativeRequestIdentitySchema.parse({source: "native", native_reference: owner.threadId, request_reference: options.requestId, call_reference: options.toolUseID});
    if (tool === "ExitPlanMode" && typeof arguments_.plan === "string") owner.observeProposal?.(arguments_.plan, identity);
    const signal = AbortSignal.any([owner.signal, options.signal]);
    if (tool === "AskUserQuestion") {
      const parsed = z.object({questions: z.array(z.object({question: z.string(), header: z.string(),
        options: z.array(z.object({label: z.string(), description: z.string()})), multiSelect: z.boolean().optional()})).min(1).max(16)}).parse(arguments_);
      const reply = z.object({answers: z.record(z.string(), z.object({answers: z.array(z.string())}))}).parse(await owner.interactions.questions({...binding,
        questions: parsed.questions.map((question, index) => ({...question, id: `question-${index}`, isOther: true}))}, signal, identity));
      if (!Object.keys(reply.answers).length) return {behavior: "deny", message: "The user cancelled the native question.", interrupt: true};
      return {behavior: "allow", updatedInput: {...arguments_, answers: Object.fromEntries(parsed.questions.map((question, index) =>
        [question.question, reply.answers[`question-${index}`]?.answers.join(", ") ?? ""]))}};
    }
    const requestType = tool === "Bash" ? "command" : tool === "Read" ? "file_read" : ["Write", "Edit", "NotebookEdit"].includes(tool) ? "file_change" : "other";
    // Only native-proposed allow rules for this exact tool are offered: the session rule as
    // accept_for_session, and one saved-settings rule as accept_always. HCP never composes a rule
    // or changes the permission mode.
    const proposed = owner.allowSessionPermissions ? (options.suggestions ?? []).flatMap(update =>
      update.type === "addRules" && update.behavior === "allow" && update.rules.length > 0 && update.rules.every(rule => rule.toolName === tool) ? [update] : []) : [];
    const sessionPermissions = structuredClone(proposed.filter(update => update.destination === "session"));
    const savedPermission = SAVED_DESTINATIONS.flatMap(destination => proposed.filter(update => update.destination === destination))[0];
    const savedPermissions = savedPermission ? [structuredClone(savedPermission)] : [];
    const decisionLabels: HarnessApprovalDecisionLabels = {
      ...(sessionPermissions.length ? {accept_for_session: `Allow ${describeRules(sessionPermissions)} for this session`} : {}),
      ...(savedPermission ? {accept_always: `Always allow ${describeRules(savedPermissions)} (${DESTINATION_LABELS[savedPermission.destination]})`} : {}),
    };
    const answer = await owner.interactions.approval({...binding, tool, arguments: z.record(z.string(), z.json()).parse(arguments_),
      ...(sessionPermissions.length ? {session_permission_updates: z.array(z.json()).max(32).parse(sessionPermissions)} : {}),
      ...(savedPermissions.length ? {saved_permission_updates: z.array(z.json()).max(32).parse(savedPermissions)} : {}),
      availableDecisions: ["accept", "decline", "cancel", ...(sessionPermissions.length ? ["accept_for_session"] : []), ...(savedPermissions.length ? ["accept_always"] : [])]},
      requestType, signal, identity, {rejectionFeedback: true, decisionLabels});
    return answer.decision === "accept_for_session" ? {behavior: "allow", updatedInput: arguments_, updatedPermissions: sessionPermissions}
      : answer.decision === "accept_always" ? {behavior: "allow", updatedInput: arguments_, updatedPermissions: savedPermissions}
      : answer.decision === "accept" ? {behavior: "allow", updatedInput: arguments_}
      : {behavior: "deny", message: answer.feedback ?? "The user declined the native action.", interrupt: answer.decision === "cancel"};
  };
}
