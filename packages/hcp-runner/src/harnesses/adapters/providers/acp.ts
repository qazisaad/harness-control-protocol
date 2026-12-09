import {HCP_VERSION, type HarnessApprovalDecision, type HarnessContextUsage, type HarnessExecutionCapabilities, type HarnessExecutionProfileCapabilities, type HarnessModel, type HarnessModelSelection, type HarnessTurnFinalOutput, type HarnessUsageSnapshot} from "@harness-control/protocol";
import {z} from "zod";
import type {ProviderInstanceConfig} from "../../../config/index.js";
import type {ProviderDriverStatus} from "../../../host/provider-registry.js";
import {NativeInteractions} from "../../native-interactions.js";
import {
  HarnessAdapterError,
  type HarnessAdapter,
  type HarnessAdapterCancelInput,
  type HarnessAdapterEvent,
  type HarnessAdapterSession,
  type HarnessAdapterStartInput,
  type HarnessAdapterStopInput,
  type HarnessAdapterTurnInput,
} from "../types.js";
import {
  ACP_DEADLINES,
  ACP_PROTOCOL_VERSION,
  AcpConnection,
  acpAgentProfile,
  acpInitializeResultSchema,
  type AcpAgentProfile,
  type AcpDeadlines,
} from "./acp-connection.js";
import {retainedContent, retainedFinalText, textChunks} from "./content-projection.js";
import {nativeExecutionCapabilities, NativeTurns} from "./native-turn.js";
import type {NativeTurnLimits, NativeTurnMonitor} from "./native-turn-monitor.js";
import {nativePlanObservation} from "./native-plan.js";
import {adapterMcpServers, assertCliMcpAttachmentProxied, normalizeProviderModels, validateConfigurationInheritance, validateInstructionPlacement} from "./shared.js";

/**
 * One generic driver for any local agent that speaks the Agent Client Protocol (ACP) v1
 * over stdio: Gemini CLI (`gemini --experimental-acp`), OpenCode (`opencode acp`), Kiro,
 * Claude/Codex ACP bridges and others. It follows the ACP specification strictly and has no
 * per-agent branches; what an agent cannot do is declared unsupported and refused explicitly.
 *
 * Mapping: one HCP session owns one agent process and one ACP session. `session/new` (or
 * `session/load` for a continuation) runs at session start; each HCP turn is one
 * `session/prompt`; cancel sends `session/cancel`; `session/request_permission` becomes an
 * HCP approval; `session/update` frames become HCP text, reasoning, tool and plan events.
 */
export const ACP_DRIVER_KIND = "acp";
/** HCP model id that keeps the agent's own current model. */
export const ACP_DEFAULT_MODEL = "default";

/**
 * The agent enforces its own sandbox and decides which actions ask for permission, so HCP
 * can promise neither containment nor auto-approval: only full filesystem access with
 * every permission request the agent sends shown to the user. HCP offers only one-time
 * decisions, because an agent's "always" option may persist a rule beyond this session.
 */
const acpProfile: HarnessExecutionProfileCapabilities = {id: "isolated", runtime_lifetime: "session", native_work: false, session_events: false,
  native_owner_closure: "owned_session", empty_conversation: true, native_plan_observations: ["snapshot"],
  root_interrupt_effect: "unknown"};

/** What a ready probe publishes; session continuation and MCP depend on the agent's initialize response. */
export function acpExecutionCapabilities(agent: Pick<AcpAgentProfile, "loadSession" | "mcpHttp">): HarnessExecutionCapabilities {
  return {
    execution_profiles: [{...structuredClone(acpProfile), mcp_attachments: agent.mcpHttp}],
    // The runner materializes files and app context into the prompt text, which every ACP agent accepts.
    file_inputs: nativeExecutionCapabilities("claude").file_inputs!,
    prompt_context: true,
    structured_output: false,
    streaming: true,
    multi_turn: true,
    session_continuation: agent.loadSession,
    plan_mode: false,
    native_history: false,
    empty_conversation: true,
    live_history_read: false,
    native_history_injection: false,
    history_pagination: false,
    conversation_rollback: false,
    conversation_fork: false,
    active_steering: false,
    manual_compaction: false,
    content_retrieval: true,
    context_usage: false,
    portable_history: false,
    sandbox_modes: ["danger_full_access"],
    approval_policies: ["ask"],
  };
}

const toolKindSchema = z.enum(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"]);
type ToolKind = z.infer<typeof toolKindSchema>;
const toolStatusSchema = z.enum(["pending", "in_progress", "completed", "failed"]);
const contentBlockSchema = z.object({type: z.string().min(1), text: z.string().optional()}).passthrough();
const toolCallSchema = z.object({toolCallId: z.string().min(1).max(512), title: z.string().optional(), kind: toolKindSchema.optional(),
  status: toolStatusSchema.optional(), rawInput: z.json().optional(), rawOutput: z.json().optional(),
  content: z.array(z.json()).nullish(), locations: z.array(z.json()).nullish()}).passthrough();
const planSchema = z.object({entries: z.array(z.object({content: z.string(), priority: z.string().min(1).max(128),
  status: z.string().min(1).max(128)}).passthrough()).max(4096)}).passthrough();
const updateNotificationSchema = z.object({sessionId: z.string().min(1),
  update: z.object({sessionUpdate: z.string().min(1)}).passthrough()});
type AcpUpdate = z.infer<typeof updateNotificationSchema>["update"];
const permissionRequestSchema = z.object({sessionId: z.string().min(1), toolCall: toolCallSchema,
  options: z.array(z.object({optionId: z.string().min(1), name: z.string(), kind: z.enum(["allow_once", "allow_always", "reject_once", "reject_always"])}).passthrough()).min(1)});
type AcpPermissionRequest = z.infer<typeof permissionRequestSchema>;
const ACP_DECISIONS: Record<AcpPermissionRequest["options"][number]["kind"], HarnessApprovalDecision> = {
  allow_once: "accept", allow_always: "accept_always", reject_once: "decline", reject_always: "decline_always"};
type AcpPermissionOutcome = {outcome: {outcome: "cancelled"} | {outcome: "selected"; optionId: string}};
const sessionModelsSchema = z.object({currentModelId: z.string().min(1),
  availableModels: z.array(z.object({modelId: z.string().min(1), name: z.string().optional()}).passthrough())}).passthrough();
const sessionModesSchema = z.object({currentModeId: z.string().min(1),
  availableModes: z.array(z.object({id: z.string().min(1)}).passthrough())}).passthrough();
export const acpSessionResultSchema = z.object({models: sessionModelsSchema.nullish(), modes: sessionModesSchema.nullish()}).passthrough();
const tokenCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
// ACP v1 (unstable): `PromptResponse.usage` is "token usage for this turn".
const promptUsageSchema = z.object({totalTokens: tokenCount, inputTokens: tokenCount, outputTokens: tokenCount}).passthrough();
const promptResultSchema = z.object({stopReason: z.enum(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]),
  usage: promptUsageSchema.nullish()}).passthrough();
// ACP v1 (unstable) `usage_update`: tokens currently in context, the context window, and the cumulative session cost.
const usageUpdateSchema = z.object({used: tokenCount, size: tokenCount,
  cost: z.object({amount: z.number().finite().nonnegative(), currency: z.string().min(1)}).passthrough().nullish()}).passthrough();

/**
 * ACP's prompt usage is labeled per turn, but the field is unstable and its counter docs
 * describe session totals, so the snapshot stays `partial` and must not be billed as complete.
 * Only the three required counters are reported: ACP does not say whether cache reads/writes
 * are inside `inputTokens` or thought tokens inside `outputTokens`, which HCP's subset
 * counters would assert.
 */
export function acpPromptUsage(usage: z.infer<typeof promptUsageSchema>): HarnessUsageSnapshot {
  return {scope: "turn", status: "partial", source: "acp.prompt_response.usage",
    input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, total_tokens: usage.totalTokens};
}

/**
 * `usage_update.cost` is the agent's cumulative cost for the ACP session: a conversation total.
 * It is complete only for a session this process created; after `session/load` the agent may
 * or may not have restored earlier spend. HCP usage carries USD only, so other currencies are not reported.
 */
export function acpSessionCost(cost: {amount: number; currency: string}, origin: "created" | "loaded"): HarnessUsageSnapshot | undefined {
  if (cost.currency.toUpperCase() !== "USD") return undefined;
  return {scope: "conversation", status: origin === "created" ? "complete" : "partial", source: "acp.session.usage_update.cost", cost_usd: cost.amount};
}

/** `used` counts the tokens the retained conversation occupies now; a zero size means the window is unknown. */
export function acpContextUsage(update: {used: number; size: number}, selection: HarnessModelSelection): HarnessContextUsage {
  return {status: "measured", source: "acp.session.usage_update", observed_at: new Date().toISOString(), selection: structuredClone(selection),
    measurement_scope: "retained_conversation", used_tokens: update.used, ...(update.size > 0 ? {capacity_tokens: update.size} : {})};
}

export type AcpTurnObserver = {update(update: AcpUpdate): void; permission(request: AcpPermissionRequest): Promise<AcpPermissionOutcome>};
export type AcpTurnTarget = {
  connection: AcpConnection;
  nativeId: string;
  origin: "created" | "loaded";
  turn?: AcpTurnObserver | undefined;
};
type AcpSession = AcpTurnTarget & {
  /** Agent-reported models; absent when the agent reports none, so only the default model is selectable. */
  models?: {initial: string; available: ReadonlySet<string>};
  model: string;
};

export type AcpHarnessAdapterOptions = {
  probeTimeoutMs?: number;
  /** Liveness limits for turns; production uses NATIVE_TURN_LIMITS. */
  turnLimits?: NativeTurnLimits;
  deadlines?: AcpDeadlines;
};

export class AcpHarnessAdapter implements HarnessAdapter {
  readonly driverKind = ACP_DRIVER_KIND;
  readonly fileContextInputs = true;
  readonly promptContextInputs = true;
  readonly emptyConversation = true;
  readonly executionProfiles = [acpProfile];
  readonly #sessions = new Map<string, AcpSession>();
  readonly #turns: NativeTurns;
  readonly #probeTimeoutMs: number;
  readonly #deadlines: AcpDeadlines;
  #closed = false;

  constructor(options: AcpHarnessAdapterOptions = {}) {
    this.#turns = new NativeTurns(ACP_DRIVER_KIND, options.turnLimits);
    this.#probeTimeoutMs = options.probeTimeoutMs ?? 10_000;
    this.#deadlines = options.deadlines ?? ACP_DEADLINES;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#turns.close();
    await Promise.all([...this.#sessions.keys()].map(sessionId => this.stopSession({sessionId})));
  }

  async probe(provider: ProviderInstanceConfig): Promise<ProviderDriverStatus> {
    const base = {provider_instance_id: provider.id, driver_kind: ACP_DRIVER_KIND, models: acpModels(provider)};
    const configuration = configurationProblem(provider);
    if (configuration) return {...base, installed: false, available: false, status: "unavailable", message: configuration};
    const connection = this.#connect(provider, process.cwd(), {...this.#deadlines, initializeMs: this.#probeTimeoutMs});
    try {
      const init = acpInitializeResultSchema.parse(await initializeAcp(connection));
      const agent = acpAgentProfile(init);
      const version = agent.version ? {version: agent.version} : {};
      if (init.protocolVersion !== ACP_PROTOCOL_VERSION)
        return {...base, ...version, installed: true, available: false, status: "unavailable",
          message: `The agent answered with ACP protocol version ${init.protocolVersion}; this runner supports version ${ACP_PROTOCOL_VERSION}.`};
      return {...base, ...version, installed: true, available: true, status: "ready", execution_capabilities: acpExecutionCapabilities(agent)};
    } catch (error: unknown) {
      if (!(error instanceof HarnessAdapterError || error instanceof z.ZodError)) throw error;
      // A missing executable never gets a process id; any other failure is a running agent that did not initialize.
      const installed = connection.process.child.pid !== undefined;
      return {...base, installed, available: false, status: "unavailable", message: installed
        ? `The ACP agent did not complete initialize: ${error instanceof HarnessAdapterError ? error.message : "invalid initialize response"}`
        : `The ACP agent executable '${provider.executable_path}' could not be started.`};
    } finally {
      await connection.stop();
    }
  }

  async validateStart(input: HarnessAdapterStartInput): Promise<void> {
    if (this.#closed) throw new HarnessAdapterError("runner_closed", "The ACP runtime owner is closed.");
    const payload = input.payload;
    const configuration = configurationProblem(input.provider);
    if (configuration) throw new HarnessAdapterError("acp_provider_configuration_invalid", configuration);
    if (payload.execution_profile !== undefined && payload.execution_profile !== acpProfile.id)
      throw new HarnessAdapterError("execution_profile_unsupported", "ACP agents run in the single 'isolated' profile.");
    if (payload.sandbox_mode !== "danger_full_access")
      throw new HarnessAdapterError("sandbox_unsupported", "ACP agents enforce their own sandbox; HCP cannot contain them, so only danger_full_access is accepted.");
    if (payload.approval_policy !== "ask")
      throw new HarnessAdapterError("approval_policy_unsupported", "ACP agents decide which actions ask for permission; HCP shows every request, so only the 'ask' policy is accepted.");
    if (payload.approval_reviewer === "native_auto")
      throw new HarnessAdapterError("native_approval_review_unsupported", "ACP has no native automatic approval review.");
    if (payload.approval_options || payload.sandbox_options || payload.tool_selection || payload.policy_control_authority)
      throw new HarnessAdapterError("acp_option_unsupported", "ACP has no native readback for approval, sandbox, tool-selection or policy-control options.");
    validateConfigurationInheritance(payload, undefined);
    validateInstructionPlacement(payload, []);
    if (payload.continue_session && !payload.continuation_group_key)
      throw new HarnessAdapterError("continuation_key_required", "Native continuation requires its durable conversation key.");
    if (payload.model_selection.options?.length)
      throw new HarnessAdapterError("unsupported_model_option", "The generic ACP driver accepts a model id without options.");
  }

  async startSession(input: HarnessAdapterStartInput): Promise<HarnessAdapterSession> {
    await this.validateStart(input);
    const payload = input.payload;
    if (this.#sessions.has(payload.session_id)) throw new HarnessAdapterError("acp_session_exists", "This session already has an ACP agent.");
    if (payload.continue_session && !input.nativeConversation)
      throw new HarnessAdapterError("native_continuation_binding", "ACP resume requires the runner-authorized retained binding.");
    const connection = this.#connect(input.provider, payload.cwd, this.#deadlines);
    try {
      const init = acpInitializeResultSchema.parse(await initializeAcp(connection));
      if (init.protocolVersion !== ACP_PROTOCOL_VERSION)
        throw new HarnessAdapterError("acp_protocol_version_unsupported", `The agent answered with ACP protocol version ${init.protocolVersion}; this runner supports version ${ACP_PROTOCOL_VERSION}.`);
      const agent = acpAgentProfile(init);
      const mcpServers = adapterMcpServers(input.mcpServers, payload).map(attachment => {
        if (!agent.mcpHttp) throw new HarnessAdapterError("acp_mcp_http_unsupported", "This ACP agent does not accept HTTP MCP servers, so attachments cannot be connected.");
        // The runner-owned loopback proxy adds HCP proof headers; the agent never sees them.
        assertCliMcpAttachmentProxied(attachment, "ACP agent", "acp");
        return {type: "http", name: attachment.name, url: attachment.url, headers: []};
      });
      let nativeId: string;
      let result: z.infer<typeof acpSessionResultSchema>;
      if (input.nativeConversation) {
        if (!agent.loadSession)
          throw new HarnessAdapterError("continuation_unsupported", "This ACP agent does not support session/load, so the conversation cannot be continued.");
        nativeId = input.nativeConversation.native_thread_id;
        // The agent replays the conversation as session/update frames; no turn observes them, so they are dropped.
        result = acpSessionResultSchema.parse(await connection.request("session/load", {sessionId: nativeId, cwd: payload.cwd, mcpServers}, this.#deadlines.sessionMs).result);
      } else {
        const created = acpSessionResultSchema.extend({sessionId: z.string().min(1).max(512)})
          .parse(await connection.request("session/new", {cwd: payload.cwd, mcpServers}, this.#deadlines.sessionMs).result);
        nativeId = created.sessionId;
        result = created;
      }
      const session: AcpSession = {connection, nativeId, model: ACP_DEFAULT_MODEL, origin: input.nativeConversation ? "loaded" : "created",
        ...(result.models ? {models: {initial: result.models.currentModelId, available: new Set(result.models.availableModels.map(model => model.modelId))}} : {})};
      await this.#selectModel(session, payload.model_selection);
      if (this.#closed) throw new HarnessAdapterError("runner_closed", "The ACP runtime owner closed during startup.");
      this.#sessions.set(payload.session_id, session);
      return {adapter_session_id: payload.session_id, native_thread_id: nativeId};
    } catch (error: unknown) {
      await connection.stop();
      throw error;
    }
  }

  sendTurn(input: HarnessAdapterTurnInput): Promise<HarnessAdapterEvent[]> {
    return this.#turns.run(input, (request, signal, emit, monitor) => this.#runTurn(request, signal, emit, monitor));
  }

  cancelTurn(input: HarnessAdapterCancelInput): Promise<HarnessAdapterEvent[]> {
    return this.#turns.cancel(input.sessionId, input.turnId);
  }

  async stopSession(input: HarnessAdapterStopInput): Promise<HarnessAdapterEvent[]> {
    const events = await this.#turns.stop(input.sessionId);
    const session = this.#sessions.get(input.sessionId);
    this.#sessions.delete(input.sessionId);
    await session?.connection.stop();
    return events;
  }

  #connect(provider: ProviderInstanceConfig, cwd: string, deadlines: AcpDeadlines): AcpConnection {
    return createAcpConnection(provider.executable_path!, provider.launch_args, cwd, {...process.env, ...provider.env}, deadlines,
      (connection, sessionId) => [...this.#sessions.values()].find(session => session.connection === connection && session.nativeId === sessionId));
  }

  async #selectModel(session: AcpSession, selection: HarnessModelSelection, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (selection.options?.length) throw new HarnessAdapterError("unsupported_model_option", "The generic ACP driver accepts a model id without options.");
    if (selection.model === session.model) return;
    if (!session.models)
      throw new HarnessAdapterError("acp_model_unsupported", `This ACP agent reports no selectable models; use model '${ACP_DEFAULT_MODEL}'.`);
    const target = selection.model === ACP_DEFAULT_MODEL ? session.models.initial : selection.model;
    if (!session.models.available.has(target))
      throw new HarnessAdapterError("acp_model_unsupported", `The ACP agent does not offer model '${selection.model}'.`);
    // ACP cancels prompts, not session setup. Retire this connection on setup
    // cancellation: otherwise an unknown model change can outlive its HCP turn.
    const cancelSetup = (): void => {
      void session.connection.retire(new HarnessAdapterError("acp_setup_cancelled", "The ACP session was stopped while selecting its model."));
    };
    signal?.addEventListener("abort", cancelSetup, {once: true});
    try {
      signal?.throwIfAborted();
      await session.connection.request("session/set_model", {sessionId: session.nativeId, modelId: target}, this.#deadlines.sessionMs).result;
      signal?.throwIfAborted();
      session.model = selection.model;
    } finally {
      signal?.removeEventListener("abort", cancelSetup);
    }
  }

  async #runTurn(input: HarnessAdapterTurnInput, signal: AbortSignal, emit: (event: HarnessAdapterEvent) => void,
    monitor: NativeTurnMonitor): Promise<HarnessTurnFinalOutput> {
    const session = this.#sessions.get(input.payload.session_id);
    if (!session) throw new HarnessAdapterError("native_session_unavailable", "The ACP agent for this session is unavailable.");
    if (session.connection.failure) throw session.connection.failure;
    if (input.payload.mode === "plan") throw new HarnessAdapterError("plan_mode_unsupported", "ACP has no portable plan mode.");
    if (input.payload.images?.length || input.inputFileImages?.length)
      throw new HarnessAdapterError("image_input_unsupported", "The generic ACP driver sends text prompts only.");
    signal.throwIfAborted();
    await this.#selectModel(session, input.payload.model_selection ?? input.startPayload.model_selection, signal);
    signal.throwIfAborted();
    return executeAcpPromptTurn(session, input, signal, emit, monitor, this.#deadlines);
  }
}

export function createAcpConnection(
  executable: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  deadlines: AcpDeadlines,
  ownerFor: (connection: AcpConnection, sessionId: string) => AcpTurnTarget | undefined,
): AcpConnection {
  const connection = new AcpConnection(executable, args, cwd, env, deadlines);
  connection.onNotification = (method, params) => {
    if (method !== "session/update") return;
    const notification = updateNotificationSchema.safeParse(params);
    if (!notification.success) {
      void connection.retire(new HarnessAdapterError("acp_protocol_error", "The ACP agent sent a malformed session/update."));
      return;
    }
    // Frames outside a turn (session/load replay, late chunks after a cancel) belong to no HCP turn.
    ownerFor(connection, notification.data.sessionId)?.turn?.update(notification.data.update);
  };
  connection.setRequestHandler("session/request_permission", async params => {
    const request = permissionRequestSchema.parse(params);
    const turn = ownerFor(connection, request.sessionId)?.turn;
    // ACP's cancelled outcome is the answer for a prompt that is no longer running.
    return turn ? turn.permission(request) : {outcome: {outcome: "cancelled"}};
  });
  return connection;
}

export async function executeAcpPromptTurn(
  session: AcpTurnTarget,
  input: HarnessAdapterTurnInput,
  signal: AbortSignal,
  emit: (event: HarnessAdapterEvent) => void,
  monitor: NativeTurnMonitor,
  deadlines: AcpDeadlines,
): Promise<HarnessTurnFinalOutput> {
  const turnId = input.payload.turn_id;
  const nativeId = session.nativeId;
  const interactions = new NativeInteractions(input.startPayload, input.payload, {threadId: nativeId, turnId: () => turnId}, emit);
  input.registerNativeInteractions?.(interactions);
  const toolKinds = new Map<string, ToolKind | undefined>();
  const selection = input.payload.model_selection ?? input.startPayload.model_selection;
  let text = "";
  let activeReasoningItemId: string | undefined;
  let reasoningItemSeq = 0;
  const ensureReasoningStarted = (): string => {
    if (activeReasoningItemId) return activeReasoningItemId;
    activeReasoningItemId = `${turnId}:reasoning:${++reasoningItemSeq}`;
    emit({event_type: "item.started", turn_id: turnId, data: {item_id: activeReasoningItemId, item_type: "reasoning", status: "running"}});
    return activeReasoningItemId;
  };
  const closeReasoning = (): void => {
    if (!activeReasoningItemId) return;
    const itemId = activeReasoningItemId;
    activeReasoningItemId = undefined;
    emit({event_type: "item.completed", turn_id: turnId, data: {item_id: itemId, item_type: "reasoning", status: "completed"}});
  };
  // Only what the agent reports: no usage frame means no usage or context claim.
  let context: HarnessContextUsage | undefined;
  const fail = (message: string): void => {void session.connection.retire(new HarnessAdapterError("acp_protocol_error", message));};
  session.turn = {
    update: update => {
      switch (update.sessionUpdate) {
        case "agent_message_chunk":
        case "agent_thought_chunk": {
          const content = z.object({content: contentBlockSchema}).safeParse(update);
          if (!content.success) return fail(`The ACP agent sent a malformed ${update.sessionUpdate}.`);
          // Non-text blocks (images, resources) have no HCP text event; they still count as activity.
          if (content.data.content.type !== "text" || content.data.content.text === undefined) return monitor.activity();
          if (update.sessionUpdate === "agent_message_chunk") {
            closeReasoning();
            text += content.data.content.text;
            for (const delta of textChunks(content.data.content.text))
              emit({event_type: "content.delta", turn_id: turnId, data: {delta}});
            return;
          }
          const itemId = ensureReasoningStarted();
          for (const delta of textChunks(content.data.content.text))
            emit({event_type: "reasoning.delta", turn_id: turnId, data: {item_id: itemId, delta}});
          return;
        }
        case "tool_call":
        case "tool_call_update": {
          closeReasoning();
          const call = toolCallSchema.safeParse(update);
          if (!call.success) return fail(`The ACP agent sent a malformed ${update.sessionUpdate}.`);
          const {toolCallId: id, status, kind, title, rawInput, rawOutput, content, locations} = call.data;
          if (update.sessionUpdate === "tool_call") toolKinds.set(id, kind);
          else if (!toolKinds.has(id)) return fail("The ACP agent updated a tool call it never announced.");
          const detail = retainedContent({...(kind ? {kind} : {}), ...(rawInput === undefined ? {} : {raw_input: rawInput}),
            ...(rawOutput === undefined ? {} : {raw_output: rawOutput}), ...(content ? {content} : {}), ...(locations ? {locations} : {})}, input.publishContent);
          const terminal = status === "completed" || status === "failed";
          // A running tool is legitimately silent; the watchdog waits for its terminal update.
          if (terminal) monitor.release(`item:${id}`); else if (update.sessionUpdate === "tool_call") monitor.hold(`item:${id}`);
          return emit({event_type: update.sessionUpdate === "tool_call" && !terminal ? "item.started" : terminal ? "item.completed" : "item.updated",
            turn_id: turnId, data: {item_id: id, item_type: "tool_call", ...(status ? {status} : {}), ...(title ? {summary: title} : {}), content: detail}});
        }
        case "plan": {
          const plan = planSchema.safeParse(update);
          if (!plan.success) return fail("The ACP agent sent a malformed plan.");
          // ACP sends the complete plan every time, so each update is a snapshot.
          const native_plan = nativePlanObservation("execution_plan",
            plan.data.entries.map(entry => ({step: entry.content, status: entry.status, priority: entry.priority})),
            {observation: "snapshot", native_reference: nativeId}, input.publishContent);
          return emit({event_type: "turn.plan.updated", turn_id: turnId,
            data: {plan: retainedContent(plan.data.entries, input.publishContent), ...(native_plan ? {native_plan} : {})}});
        }
        case "usage_update": {
          const usage = usageUpdateSchema.safeParse(update);
          if (!usage.success) return fail("The ACP agent sent a malformed usage_update.");
          context = acpContextUsage(usage.data, selection);
          emit({event_type: "context.updated", turn_id: turnId, data: {...context}});
          const cost = usage.data.cost ? acpSessionCost(usage.data.cost, session.origin) : undefined;
          if (cost) emit({event_type: "usage.updated", turn_id: turnId, data: {...cost}});
          return monitor.activity();
        }
        default:
          // Commands, modes, user-message echoes and future update kinds have no HCP event.
          return monitor.activity();
      }
    },
    permission: async request => {
      // ACP names every option; its kinds map one-to-one onto HCP decisions.
      const choices = new Map<HarnessApprovalDecision, {optionId: string; name: string}>();
      for (const option of request.options) {
        const decision = ACP_DECISIONS[option.kind];
        if (!choices.has(decision)) choices.set(decision, {optionId: option.optionId, name: option.name});
      }
      const decline = choices.get("decline")?.optionId;
      const kind = request.toolCall.kind ?? toolKinds.get(request.toolCall.toolCallId);
      const params = {threadId: nativeId, turnId, itemId: request.toolCall.toolCallId,
        availableDecisions: [...choices.keys()],
        title: request.toolCall.title ?? null, kind: kind ?? null,
        // Bounded so a large edit body cannot exceed the approval action limit.
        raw_input: request.toolCall.rawInput === undefined ? null : retainedContent(request.toolCall.rawInput, input.publishContent),
        options: request.options.map(({optionId, name, kind: optionKind}) => ({option_id: optionId, name, kind: optionKind}))};
      let decision: HarnessApprovalDecision;
      try {
        decision = (await interactions.approval(params, approvalType(kind), signal, undefined,
          {decisionLabels: Object.fromEntries([...choices].map(([choice, option]) => [choice, option.name]))})).decision;
      } catch (error: unknown) {
        if (!(error instanceof HarnessAdapterError)) throw error;
        // ACP requires `cancelled` once the prompt is cancelled; an unanswered request is otherwise declined.
        return signal.aborted || !decline ? {outcome: {outcome: "cancelled"}} : {outcome: {outcome: "selected", optionId: decline}};
      }
      const optionId = choices.get(decision)?.optionId;
      if (!optionId) throw new HarnessAdapterError("native_decisions_unsupported", `Decision '${decision}' has no matching ACP permission option.`);
      return {outcome: {outcome: "selected", optionId}};
    },
  };
  const prompt = session.connection.request("session/prompt",
    {sessionId: nativeId, prompt: [{type: "text", text: input.payload.input}]}, "turn_monitor");
  // Cancel and watchdog expiry both abort the signal. The agent must answer the prompt with
  // `cancelled`; if it does not within the cancel deadline the connection retires the agent.
  const cancel = (): void => {
    session.connection.notify("session/cancel", {sessionId: nativeId});
    session.connection.bound(prompt.id, deadlines.cancelMs);
  };
  signal.addEventListener("abort", cancel, {once: true});
  if (signal.aborted) cancel();
  try {
    const {stopReason, usage: reported} = promptResultSchema.parse(await prompt.result);
    const usage = reported ? acpPromptUsage(reported) : undefined;
    if (usage) emit({event_type: "usage.updated", turn_id: turnId, data: {...usage}});
    if (stopReason === "end_turn") {
      closeReasoning();
      return {...retainedFinalText(text, input.publishContent), ...(context ? {context} : {}), ...(usage ? {usage} : {})};
    }
    throw new HarnessAdapterError(`acp_stop_${stopReason}`, {
      max_tokens: "The ACP agent stopped at its output token limit.",
      max_turn_requests: "The ACP agent stopped at its limit of model requests for one turn.",
      refusal: "The ACP agent refused to continue.",
      cancelled: "The ACP agent cancelled the turn on its own.",
    }[stopReason]);
  } finally {
    signal.removeEventListener("abort", cancel);
    session.turn = undefined;
    interactions.close();
    input.registerNativeInteractions?.(undefined);
  }
}

export function initializeAcp(connection: AcpConnection): Promise<unknown> {
  // HCP answers no filesystem or terminal requests, so the agent uses its own tools for both.
  return connection.request("initialize", {protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: {fs: {readTextFile: false, writeTextFile: false}, terminal: false},
    clientInfo: {name: "hcp-runner", version: HCP_VERSION}}, connection.deadlines.initializeMs).result;
}

/** ACP has no standard home variable, and the command must be explicit; agent settings go in `env`. */
function configurationProblem(provider: ProviderInstanceConfig): string | undefined {
  if (!provider.executable_path) return "Set executable_path (and launch_args, such as ['--experimental-acp']) to the agent's ACP command.";
  if (provider.home) return "ACP agents have no standard home setting; set the agent's own configuration variable in env instead.";
  return undefined;
}

function acpModels(provider: ProviderInstanceConfig): HarnessModel[] {
  return provider.models.length ? normalizeProviderModels(provider.models)
    : [{id: ACP_DEFAULT_MODEL, label: "Agent default", is_default: true, capabilities: {option_descriptors: []}}];
}

function approvalType(kind: ToolKind | undefined): "command" | "file_read" | "file_change" | "other" {
  switch (kind) {
    case "execute": return "command";
    case "read": case "search": return "file_read";
    case "edit": case "delete": case "move": return "file_change";
    default: return "other";
  }
}
