import {
  type HarnessExecutionCapabilities,
  type HarnessExecutionProfileCapabilities,
  type HarnessModel,
  type HarnessModelSelection,
  type HarnessTurnFinalOutput,
  type HcpSessionStartPayload,
} from "@harness-control/protocol";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {z} from "zod";
import type {ProviderInstanceConfig} from "../../../config/index.js";
import type {ProviderDriverStatus} from "../../../host/provider-registry.js";
import {
  HarnessAdapterError,
  ProviderAuthenticationError,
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
  AcpRequestError,
  acpAgentProfile,
  acpInitializeResultSchema,
  type AcpAgentProfile,
  type AcpDeadlines,
} from "./acp-connection.js";
import {
  ACP_DEFAULT_MODEL,
  acpSessionResultSchema,
  createAcpConnection,
  executeAcpPromptTurn,
  initializeAcp,
  type AcpTurnTarget,
} from "./acp.js";
import {
  antigravityProcessEnvironment,
  antigravitySignInProblem,
  observeAntigravityAuthentication,
  usesApplicationDefaultCredentials,
} from "./antigravity-authentication.js";
import {nativeExecutionCapabilities, NativeTurns} from "./native-turn.js";
import type {NativeTurnLimits, NativeTurnMonitor} from "./native-turn-monitor.js";
import {
  adapterMcpServers,
  assertCliMcpAttachmentProxied,
  normalizeProviderModels,
  validateConfigurationInheritance,
  validateInstructionPlacement,
} from "./shared.js";

const execFileAsync = promisify(execFile);

/**
 * Dedicated HCP driver for Google Antigravity (`agy`).
 *
 * Uses `agy acp` (ACP v1 over stdio) for persistent session lifecycle, streaming text/reasoning,
 * tool activity, plan snapshots, HTTP MCP attachments, `session/load` continuation,
 * `session/set_model`, `session/set_mode` (`default`, `accept-edits`, `plan`), and
 * `--dangerously-skip-permissions` for `full_access`. Discovers live models via `agy models`
 * without creating a conversation.
 */
export const ANTIGRAVITY_DRIVER_KIND = "antigravity";
export const ANTIGRAVITY_DEFAULT_EXECUTABLE = "agy";
export const ANTIGRAVITY_LOGIN_COMMAND = "agy acp --login";

const EFFORT_ORDER = ["none", "low", "medium", "high", "xhigh", "max"] as const;
const EFFORT_PATTERN = /^(.+)-(none|low|medium|high|xhigh|max)$/;
const LABEL_SUFFIX_PATTERN = /^(.+?)\s+\(([^)]+)\)$/;
const AUTH_ERROR_PATTERN = /unauthenticated|not logged in|login required|sign in|authentication required/i;

const antigravityProfile: HarnessExecutionProfileCapabilities = {
  id: "isolated",
  runtime_lifetime: "session",
  native_work: false,
  session_events: false,
  native_owner_closure: "owned_session",
  empty_conversation: true,
  native_plan_observations: ["snapshot"],
  root_interrupt_effect: "unknown",
};

/** What a ready Antigravity probe publishes; continuation and MCP follow `agy acp`'s initialize response. */
export function antigravityExecutionCapabilities(agent: Pick<AcpAgentProfile, "loadSession" | "mcpHttp">): HarnessExecutionCapabilities {
  return {
    execution_profiles: [{...structuredClone(antigravityProfile), mcp_attachments: agent.mcpHttp}],
    file_inputs: nativeExecutionCapabilities("claude").file_inputs!,
    prompt_context: true,
    structured_output: false,
    streaming: true,
    multi_turn: true,
    session_continuation: agent.loadSession,
    plan_mode: true,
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
    approval_policies: ["ask", "auto_edits", "full_access"],
  };
}

/**
 * Parses `agy models` output (`<modelId>\t<Model Label>`) into HCP models.
 * Effort-suffixed variants (e.g. `gemini-4-neon-high` / `Gemini 4 Neon (High)`) are grouped
 * into one base model with a `reasoning_effort` select option; standalone models keep no options.
 */
export function parseAntigravityModels(stdout: string): HarnessModel[] {
  type GroupedModel = {
    id: string;
    label: string;
    efforts?: Map<string, string>;
  };
  const order: string[] = [];
  const entries = new Map<string, GroupedModel>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const tab = rawLine.indexOf("\t");
    if (tab <= 0) continue;
    const rawId = rawLine.slice(0, tab).trim();
    const rawLabel = rawLine.slice(tab + 1).trim();
    if (!rawId || !rawLabel) continue;

    const idMatch = EFFORT_PATTERN.exec(rawId);
    const labelMatch = idMatch ? LABEL_SUFFIX_PATTERN.exec(rawLabel) : null;
    if (idMatch && labelMatch) {
      const baseId = idMatch[1]!;
      const effort = idMatch[2]!;
      const baseLabel = labelMatch[1]!.trim();
      const effortLabel = labelMatch[2]!.trim();
      let group = entries.get(baseId);
      if (!group) {
        group = {id: baseId, label: baseLabel, efforts: new Map()};
        entries.set(baseId, group);
        order.push(baseId);
      }
      const efforts = group.efforts ?? new Map<string, string>();
      group.efforts = efforts;
      efforts.set(effort, effortLabel);
      continue;
    }

    if (!entries.has(rawId)) {
      entries.set(rawId, {id: rawId, label: rawLabel});
      order.push(rawId);
    }
  }

  return order.map((id, index): HarnessModel => {
    const entry = entries.get(id)!;
    if (!entry.efforts || entry.efforts.size === 0) {
      return {
        id: entry.id,
        label: entry.label,
        ...(index === 0 ? {is_default: true} : {}),
        capabilities: {option_descriptors: []},
      };
    }
    const sortedValues = EFFORT_ORDER
      .filter(level => entry.efforts!.has(level))
      .map(level => ({value: level, label: entry.efforts!.get(level)!}));
    const defaultEffort = entry.efforts.has("medium")
      ? "medium"
      : entry.efforts.has("high")
        ? "high"
        : sortedValues[0]!.value;
    return {
      id: entry.id,
      label: entry.label,
      ...(index === 0 ? {is_default: true} : {}),
      capabilities: {
        option_descriptors: [{
          id: "effort",
          label: "Effort",
          role: "reasoning_effort",
          type: "select",
          values: sortedValues,
          default_value: defaultEffort,
        }],
      },
    };
  });
}

type AntigravitySession = AcpTurnTarget & {
  models?: {initial: string; available: ReadonlySet<string>};
  modes?: {available: ReadonlySet<string>};
  /** Active native ACP modelId. */
  nativeModel?: string;
  /** Active native ACP modeId. */
  nativeMode?: string;
  /** Base native ACP modeId for non-plan turns. */
  baseMode: string;
};

export type AntigravityCommandResolver = (
  provider: ProviderInstanceConfig,
  subcommandArgs: readonly string[],
) => {executable: string; args: readonly string[]};

export type AntigravityHarnessAdapterOptions = {
  probeTimeoutMs?: number;
  turnLimits?: NativeTurnLimits;
  deadlines?: AcpDeadlines;
  /** Test seam to redirect `agy` invocations without weakening production `launch_args` validation. */
  resolveCommand?: AntigravityCommandResolver;
};

export class AntigravityHarnessAdapter implements HarnessAdapter {
  readonly driverKind = ANTIGRAVITY_DRIVER_KIND;
  readonly fileContextInputs = true;
  readonly promptContextInputs = true;
  readonly emptyConversation = true;
  readonly executionProfiles = [antigravityProfile];
  readonly #sessions = new Map<string, AntigravitySession>();
  readonly #turns: NativeTurns;
  readonly #probeTimeoutMs: number;
  readonly #deadlines: AcpDeadlines;
  readonly #resolveCommand: AntigravityCommandResolver;
  #closed = false;

  constructor(options: AntigravityHarnessAdapterOptions = {}) {
    this.#turns = new NativeTurns(ANTIGRAVITY_DRIVER_KIND, options.turnLimits);
    this.#probeTimeoutMs = options.probeTimeoutMs ?? 10_000;
    this.#deadlines = options.deadlines ?? ACP_DEADLINES;
    this.#resolveCommand = options.resolveCommand ?? defaultCommandResolver;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#turns.close();
    await Promise.all([...this.#sessions.keys()].map(sessionId => this.stopSession({sessionId})));
  }

  async observeAuthentication(input: Parameters<NonNullable<HarnessAdapter["observeAuthentication"]>>[0]) {
    return observeAntigravityAuthentication(input.provider);
  }

  async #billing(provider: ProviderInstanceConfig): Promise<Pick<ProviderDriverStatus, "billingHint">> {
    if (usesApplicationDefaultCredentials(provider)) return {billingHint: "cloud_provider"};
    const env = antigravityProcessEnvironment(provider);
    // The CLI can still report its saved OAuth login when ACP has a separate key.
    if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_GENAI_USE_VERTEXAI || env.AGY_ACP_CCPA_PROJECT) return {};
    const {executable, args} = this.#resolveCommand(provider, ["login", "--status"]);
    try {
      const result = await execFileAsync(executable, [...args], {
        env, timeout: this.#probeTimeoutMs, maxBuffer: 16384,
      });
      return antigravityBillingHint(result.stdout, result.stderr);
    } catch {
      // Older CLIs lack status support. Never include command output or identity in diagnostics.
      return {};
    }
  }

  async probe(provider: ProviderInstanceConfig): Promise<ProviderDriverStatus> {
    const base = {provider_instance_id: provider.id, driver_kind: ANTIGRAVITY_DRIVER_KIND};
    const configuration = configurationProblem(provider);
    if (configuration) return {...base, installed: false, available: false, status: "unavailable", message: configuration, models: []};

    const connection = this.#connect(provider, ["acp"], process.cwd(), {...this.#deadlines, initializeMs: this.#probeTimeoutMs});
    try {
      const init = acpInitializeResultSchema.parse(await initializeAcp(connection));
      const agent = acpAgentProfile(init);
      const version = agent.version ? {version: agent.version} : {};
      if (init.protocolVersion !== ACP_PROTOCOL_VERSION) {
        return {...base, ...version, installed: true, available: false, status: "unavailable", models: [],
          message: `Antigravity answered with ACP protocol version ${init.protocolVersion}; this runner supports version ${ACP_PROTOCOL_VERSION}.`};
      }
      const [billing, modelsResult] = await Promise.all([this.#billing(provider), provider.models.length > 0
        ? {kind: "ok" as const, models: normalizeProviderModels(provider.models)}
        : this.#discoverModels(provider)]);
      if (modelsResult.kind === "unauthenticated") {
        return {...base, ...version, installed: true, available: false, status: "unauthenticated", authStatus: "unauthenticated",
          ...signInGuidance(provider), models: []};
      }
      if (modelsResult.kind === "failed") {
        return {...base, ...version, installed: true, available: false, status: "unavailable", message: modelsResult.message, models: []};
      }
      return {
        ...base,
        ...version,
        installed: true,
        available: true,
        status: "ready",
        authStatus: "authenticated",
        ...billing,
        models: modelsResult.models,
        execution_capabilities: antigravityExecutionCapabilities(agent),
      };
    } catch (error: unknown) {
      if (error instanceof AcpRequestError && error.code === "acp_auth_required") {
        return {...base, installed: true, available: false, status: "unauthenticated", authStatus: "unauthenticated",
          ...signInGuidance(provider), models: []};
      }
      if (!(error instanceof HarnessAdapterError || error instanceof z.ZodError)) throw error;
      const installed = connection.process.child.pid !== undefined;
      return {...base, installed, available: false, status: "unavailable", models: [], message: installed
        ? `Antigravity did not complete ACP initialize: ${error instanceof HarnessAdapterError ? error.message : "invalid initialize response"}`
        : `The Antigravity executable '${provider.executable_path ?? ANTIGRAVITY_DEFAULT_EXECUTABLE}' could not be started.`};
    } finally {
      await connection.stop();
    }
  }

  async validateStart(input: HarnessAdapterStartInput): Promise<void> {
    if (this.#closed) throw new HarnessAdapterError("runner_closed", "The Antigravity runtime owner is closed.");
    const payload = input.payload;
    const configuration = configurationProblem(input.provider);
    if (configuration) throw new HarnessAdapterError("antigravity_provider_configuration_invalid", configuration);
    if (payload.required_authentication)
      throw new ProviderAuthenticationError("unsupported", observeAntigravityAuthentication(input.provider).message);
    if (payload.execution_profile !== undefined && payload.execution_profile !== antigravityProfile.id)
      throw new HarnessAdapterError("execution_profile_unsupported", "Antigravity runs in the single 'isolated' profile.");
    if (payload.sandbox_mode !== "danger_full_access")
      throw new HarnessAdapterError("sandbox_unsupported", "Antigravity does not enforce OS-level filesystem containment; only danger_full_access is accepted.");
    if (!["ask", "auto_edits", "full_access"].includes(payload.approval_policy))
      throw new HarnessAdapterError("approval_policy_unsupported", `Unsupported Antigravity approval policy '${payload.approval_policy}'.`);
    if (payload.approval_reviewer === "native_auto")
      throw new HarnessAdapterError("native_approval_review_unsupported", "Antigravity does not advertise HCP native automatic approval review.");
    if (payload.approval_options || payload.sandbox_options || payload.tool_selection || payload.policy_control_authority)
      throw new HarnessAdapterError("antigravity_option_unsupported", "Antigravity has no native readback for approval, sandbox, tool-selection or policy-control options.");
    validateConfigurationInheritance(payload, undefined);
    validateInstructionPlacement(payload, []);
    if (payload.continue_session && !payload.continuation_group_key)
      throw new HarnessAdapterError("continuation_key_required", "Native continuation requires its durable conversation key.");
    extractEffortOption(payload.model_selection);
  }

  async startSession(input: HarnessAdapterStartInput): Promise<HarnessAdapterSession> {
    await this.validateStart(input);
    const payload = input.payload;
    if (this.#sessions.has(payload.session_id)) throw new HarnessAdapterError("antigravity_session_exists", "This session already has an Antigravity agent.");
    if (payload.continue_session && !input.nativeConversation)
      throw new HarnessAdapterError("native_continuation_binding", "Antigravity resume requires the runner-authorized retained binding.");

    const acpArgs = payload.approval_policy === "full_access" ? ["acp", "--dangerously-skip-permissions"] : ["acp"];
    const connection = this.#connect(input.provider, acpArgs, payload.cwd, this.#deadlines);
    try {
      const init = acpInitializeResultSchema.parse(await initializeAcp(connection));
      if (init.protocolVersion !== ACP_PROTOCOL_VERSION)
        throw new HarnessAdapterError("acp_protocol_version_unsupported", `Antigravity answered with ACP protocol version ${init.protocolVersion}; this runner supports version ${ACP_PROTOCOL_VERSION}.`);
      const agent = acpAgentProfile(init);
      const mcpServers = adapterMcpServers(input.mcpServers, payload).map(attachment => {
        if (!agent.mcpHttp) throw new HarnessAdapterError("acp_mcp_http_unsupported", "This Antigravity release does not accept HTTP MCP servers, so attachments cannot be connected.");
        assertCliMcpAttachmentProxied(attachment, "Antigravity", ANTIGRAVITY_DRIVER_KIND);
        return {type: "http", name: attachment.name, url: attachment.url, headers: []};
      });

      let nativeId: string;
      let result: z.infer<typeof acpSessionResultSchema>;
      if (input.nativeConversation) {
        if (!agent.loadSession)
          throw new HarnessAdapterError("continuation_unsupported", "This Antigravity release does not support session/load, so the conversation cannot be continued.");
        nativeId = input.nativeConversation.native_thread_id;
        result = acpSessionResultSchema.parse(await connection.request("session/load", {sessionId: nativeId, cwd: payload.cwd, mcpServers}, this.#deadlines.sessionMs).result);
      } else {
        const created = acpSessionResultSchema.extend({sessionId: z.string().min(1).max(512)})
          .parse(await connection.request("session/new", {cwd: payload.cwd, mcpServers}, this.#deadlines.sessionMs).result);
        nativeId = created.sessionId;
        result = created;
      }

      const baseMode = baseModeForApprovalPolicy(payload.approval_policy);
      const session: AntigravitySession = {
        connection,
        nativeId,
        origin: input.nativeConversation ? "loaded" : "created",
        baseMode,
        ...(result.models ? {
          models: {initial: result.models.currentModelId, available: new Set(result.models.availableModels.map(model => model.modelId))},
          nativeModel: result.models.currentModelId,
        } : {}),
        ...(result.modes ? {
          modes: {available: new Set(result.modes.availableModes.map(mode => mode.id))},
          nativeMode: result.modes.currentModeId,
        } : {}),
      };
      await this.#selectModel(session, payload.model_selection);
      await this.#selectMode(session, baseMode);
      if (this.#closed) throw new HarnessAdapterError("runner_closed", "The Antigravity runtime owner closed during startup.");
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

  #connect(provider: ProviderInstanceConfig, subcommandArgs: readonly string[], cwd: string, deadlines: AcpDeadlines): AcpConnection {
    const {executable, args} = this.#resolveCommand(provider, subcommandArgs);
    return createAcpConnection(executable, args, cwd, antigravityProcessEnvironment(provider), deadlines,
      (connection, sessionId) => [...this.#sessions.values()].find(session => session.connection === connection && session.nativeId === sessionId));
  }

  async #discoverModels(provider: ProviderInstanceConfig): Promise<
    | {kind: "ok"; models: HarnessModel[]}
    | {kind: "unauthenticated"}
    | {kind: "failed"; message: string}
  > {
    const {executable, args} = this.#resolveCommand(provider, ["models"]);
    try {
      const {stdout} = await execFileAsync(executable, [...args], {
        env: antigravityProcessEnvironment(provider),
        timeout: this.#probeTimeoutMs,
        maxBuffer: 4 * 1024 * 1024,
      });
      const models = parseAntigravityModels(stdout);
      if (models.length === 0) {
        return {kind: "failed", message: "Antigravity returned no selectable models from `agy models`."};
      }
      return {kind: "ok", models};
    } catch (error: unknown) {
      const stderr = error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string" ? error.stderr.trim() : "";
      const detail = stderr || (error instanceof Error ? error.message : String(error));
      if (AUTH_ERROR_PATTERN.test(detail)) {
        return {kind: "unauthenticated"};
      }
      return {kind: "failed", message: `Antigravity model discovery failed: ${detail.slice(0, 500)}`};
    }
  }

  async #selectModel(session: AntigravitySession, selection: HarnessModelSelection, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const effort = extractEffortOption(selection);
    if (!session.models) {
      if (selection.model === ACP_DEFAULT_MODEL && !effort) return;
      throw new HarnessAdapterError("antigravity_model_unsupported", `Antigravity reported no selectable models; use '${ACP_DEFAULT_MODEL}'.`);
    }
    const target = resolveAntigravityModelId(selection.model, effort, session.models);
    if (target === session.nativeModel) return;
    await this.#runSetupRequest(session, "session/set_model", {sessionId: session.nativeId, modelId: target}, signal, "selecting its model");
    session.nativeModel = target;
  }

  async #selectMode(session: AntigravitySession, modeId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (session.nativeMode === modeId) return;
    if (session.modes && !session.modes.available.has(modeId)) {
      throw new HarnessAdapterError("antigravity_mode_unsupported", `Antigravity does not offer mode '${modeId}'.`);
    }
    await this.#runSetupRequest(session, "session/set_mode", {sessionId: session.nativeId, modeId}, signal, `switching to '${modeId}' mode`);
    session.nativeMode = modeId;
  }

  async #runSetupRequest(
    session: AntigravitySession,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    description: string,
  ): Promise<void> {
    const cancelSetup = (): void => {
      void session.connection.retire(new HarnessAdapterError("acp_setup_cancelled", `The Antigravity session was stopped while ${description}.`));
    };
    signal?.addEventListener("abort", cancelSetup, {once: true});
    try {
      signal?.throwIfAborted();
      await session.connection.request(method, params, this.#deadlines.sessionMs).result;
      signal?.throwIfAborted();
    } finally {
      signal?.removeEventListener("abort", cancelSetup);
    }
  }

  async #runTurn(
    input: HarnessAdapterTurnInput,
    signal: AbortSignal,
    emit: (event: HarnessAdapterEvent) => void,
    monitor: NativeTurnMonitor,
  ): Promise<HarnessTurnFinalOutput> {
    const session = this.#sessions.get(input.payload.session_id);
    if (!session) throw new HarnessAdapterError("native_session_unavailable", "The Antigravity agent for this session is unavailable.");
    if (session.connection.failure) throw session.connection.failure;
    if (input.payload.images?.length || input.inputFileImages?.length)
      throw new HarnessAdapterError("image_input_unsupported", "The Antigravity adapter currently sends text prompts only.");
    signal.throwIfAborted();
    await this.#selectModel(session, input.payload.model_selection ?? input.startPayload.model_selection, signal);
    await this.#selectMode(session, input.payload.mode === "plan" ? "plan" : session.baseMode, signal);
    signal.throwIfAborted();
    return executeAcpPromptTurn(session, input, signal, emit, monitor, this.#deadlines);
  }
}

function defaultCommandResolver(provider: ProviderInstanceConfig, subcommandArgs: readonly string[]): {executable: string; args: readonly string[]} {
  return {executable: provider.executable_path ?? ANTIGRAVITY_DEFAULT_EXECUTABLE, args: subcommandArgs};
}

function configurationProblem(provider: ProviderInstanceConfig): string | undefined {
  if (provider.launch_args.length > 0) return "Antigravity manages its own CLI flags; leave launch_args empty.";
  if (provider.home) return "Antigravity has no standard home setting; pass its configuration variables in env instead.";
  return antigravitySignInProblem(provider);
}

/** `agy acp --login` changes this machine's Google sign-in, which a Google Cloud profile does not use. */
function signInGuidance(provider: ProviderInstanceConfig): Pick<ProviderDriverStatus, "loginCommand" | "message"> {
  return usesApplicationDefaultCredentials(provider)
    ? {message: "Antigravity could not use this profile's Google Cloud credentials. Check GOOGLE_APPLICATION_CREDENTIALS and GOOGLE_CLOUD_PROJECT in its env, then retry."}
    : {loginCommand: ANTIGRAVITY_LOGIN_COMMAND, message: `Antigravity requires sign-in. Run \`${ANTIGRAVITY_LOGIN_COMMAND}\`, then retry.`};
}

function baseModeForApprovalPolicy(policy: HcpSessionStartPayload["approval_policy"]): string {
  switch (policy) {
    case "auto_edits": return "accept-edits";
    case "ask":
    case "full_access":
      return "default";
    default:
      throw new HarnessAdapterError("approval_policy_unsupported", `Unsupported Antigravity approval policy '${String(policy)}'.`);
  }
}

function extractEffortOption(selection: HarnessModelSelection): string | undefined {
  let effort: string | undefined;
  const seen = new Set<string>();
  for (const option of selection.options ?? []) {
    if (seen.has(option.id)) {
      throw new HarnessAdapterError("unsupported_model_option", `Duplicate model option '${option.id}'.`);
    }
    seen.add(option.id);
    if (option.id !== "effort" || typeof option.value !== "string" || option.value.length === 0) {
      throw new HarnessAdapterError("unsupported_model_option", `Antigravity does not support model option '${option.id}'.`);
    }
    effort = option.value;
  }
  return effort;
}

/** Resolves `(model, effort)` to an exact native ACP `modelId` advertised by `session/new`. */
export function resolveAntigravityModelId(
  model: string,
  effort: string | undefined,
  models: {initial: string; available: ReadonlySet<string>},
): string {
  if (model === ACP_DEFAULT_MODEL && !effort) return models.initial;
  if (effort) {
    const candidate = `${model}-${effort}`;
    if (models.available.has(candidate)) return candidate;
    throw new HarnessAdapterError("antigravity_model_unsupported", `Antigravity does not offer model '${model}' with effort '${effort}'.`);
  }
  if (models.available.has(model)) return model;
  for (const preferred of ["medium", "high", "low", "xhigh", "none", "max"]) {
    const candidate = `${model}-${preferred}`;
    if (models.available.has(candidate)) return candidate;
  }
  throw new HarnessAdapterError("antigravity_model_unsupported", `Antigravity does not offer model '${model}'.`);
}

/** Google OAuth covers both free and paid plans. Never export the email or infer a paid tier. */
export function antigravityBillingHint(stdout: string, stderr: string) {
  const status = [stdout, stderr].map(line => line.trim()).filter(Boolean).join("\n");
  return /^Signed in as \S+ \(Google OAuth\)\.$/.test(status) ? {billingHint: "account_plan" as const} : {};
}
