import type { ProviderInstanceConfig } from "../../../config/index.js";
import type { ProviderDriverStatus } from "../../../host/provider-registry.js";
import {
  HarnessAdapterError,
  type HarnessAdapter,
  type HarnessAdapterStartInput,
  type HarnessAdapterSession,
  type HarnessAdapterTurnInput,
  type HarnessAdapterEvent,
  type HarnessAdapterCancelInput,
  type HarnessAdapterStopInput,
  type HarnessAdapterConversationInput,
} from "../types.js";
import {
  type CliProcessSpawner,
  type CliProcessResult,
  type CliProcessRunOptions,
  type CliManagedProcess,
  type CodexProcessResult,
  type CodexProcessRunOptions,
  firstLine,
  processFailureMessage,
  shellCommandLine,
  spawnProviderCliProcess,
  startManagedCliProcess,
} from "./cli-process.js";
import {
  normalizeProviderModels,
  adapterMcpServers,
  assertCliMcpAttachmentProxied,
} from "./shared.js";
import {
  NativeTurns,
  nativeExecutionCapabilities,
  validateNativeStart,
} from "./native-turn.js";
import type { NativeTurnLimits } from "./native-turn-monitor.js";
import { createClaudeTurn, type ClaudeQueryFactory } from "./claude-runtime.js";
import {claudeConversation, openReplacementClaudeConversation, readClaudeOwnedHistory, type ClaudeSessionHelper} from "./claude-conversation.js";
import {PersistentClaudeSession} from "./claude-session.js";
import {observeClaudeAuthentication} from "./claude-authentication.js";
import {query} from "@anthropic-ai/claude-agent-sdk";
import {claudeModelCatalog} from "./claude-models.js";
import type {HarnessModel} from "@harness-control/protocol";
export type ClaudeHarnessAdapterOptions = {
  processSpawner?: CliProcessSpawner;
  probeTimeoutMs?: number;
  /** Liveness limits for native turns; production uses NATIVE_TURN_LIMITS. */
  turnLimits?: NativeTurnLimits;
  processKillGraceMs?: number;
  queryFactory?: ClaudeQueryFactory;
  sessionHelper?: ClaudeSessionHelper;
  modelCatalog?: typeof claudeModelCatalog;
  /** Test seam for the Claude API that identifies and serves protected API-key sessions. */
  apiOrigin?: string;
};
export class ClaudeHarnessAdapter implements HarnessAdapter {
  #closed = false;
  async close(): Promise<void> {
    this.#closed = true;
    await this.#turns.close();
    await Promise.all([...this.#persistent.keys()].map(sessionId => this.stopSession({sessionId})));
  }
  readonly fileContextInputs = true;
  readonly ownedImageInputs = true;
  readonly promptContextInputs = true;
  readonly structuredOutput = true;
  readonly executionProfiles = nativeExecutionCapabilities("claude").execution_profiles!;
  readonly sessionEvents = true;
  readonly nativeWork = true;
  readonly sessionSkills = true;
  readonly #persistent = new Map<string, PersistentClaudeSession>();
  readonly #queryFactory: ClaudeQueryFactory;
  readonly #apiOrigin: string | undefined;
  readonly portableHistory = true;
  readonly liveHistoryRead = true;
  readonly instructionPlacements = ["append", "replace"] as const;
  readonly configurationInheritance = nativeExecutionCapabilities("claude").configuration_inheritance!;
  readonly driverKind = "claude";
  readonly conversationOperations = ["read", "rollback", "fork"] as const;
  readonly #sessionHelper: ClaudeSessionHelper | undefined;
  readonly #modelCatalog: typeof claudeModelCatalog;
  readonly #processSpawner: CliProcessSpawner;
  readonly #probeTimeoutMs: number;
  readonly #processKillGraceMs: number;
  readonly #turns: NativeTurns;
  readonly #execute: ReturnType<typeof createClaudeTurn>;
  constructor(options: ClaudeHarnessAdapterOptions = {}) {
    this.#queryFactory = options.queryFactory ?? query;
    this.#apiOrigin = options.apiOrigin;
    this.#sessionHelper = options.sessionHelper;
    this.#modelCatalog = options.modelCatalog ?? claudeModelCatalog;
    this.#processSpawner = options.processSpawner ?? spawnProviderCliProcess;
    this.#probeTimeoutMs = options.probeTimeoutMs ?? 5_000;
    this.#processKillGraceMs = options.processKillGraceMs ?? 1_000;
    this.#turns = new NativeTurns(
      "claude",
      options.turnLimits,
    );
    this.#execute = createClaudeTurn(this.#queryFactory, this.#apiOrigin);
  }
  observeAuthentication(input: Parameters<NonNullable<HarnessAdapter["observeAuthentication"]>>[0]) {
    return observeClaudeAuthentication(input.provider, input.signal, this.#queryFactory, this.#apiOrigin);
  }
  async probe(provider: ProviderInstanceConfig): Promise<ProviderDriverStatus> {
    const executable: string = provider.executable_path ?? "claude";
    const diagnosticPaths: string[] = claudeDiagnosticPaths(
      provider,
      executable,
      process.cwd(),
    );
    const launchArgs: string[] = claudeLaunchArgs(provider);
    const versionResult: CliProcessResult = await this.#runProcess(
      executable,
      [...launchArgs, "--version"],
      {
        cwd: process.cwd(),
        env: claudeEnvironment(provider),
      },
      this.#probeTimeoutMs,
    );
    if (
      versionResult.timedOut ||
      versionResult.error ||
      versionResult.exitCode !== 0
    ) {
      return {
        provider_instance_id: provider.id,
        driver_kind: "claude",
        execution_capabilities: nativeExecutionCapabilities("claude"),
        installed: false,
        available: false,
        status: "unavailable",
        message: versionResult.timedOut
          ? "Claude Code version probe timed out."
          : processFailureMessage(
              versionResult,
              "Claude Code executable is not available.",
              diagnosticPaths,
            ),
        models: normalizeProviderModels(provider.models),
      };
    }

    const authResult: CliProcessResult = await this.#runProcess(
      executable,
      [...launchArgs, "auth", "status", "--json"],
      {
        cwd: process.cwd(),
        env: claudeEnvironment(provider),
      },
      this.#probeTimeoutMs,
    );
    const version: string | undefined = firstLine(versionResult.stdout);
    if (authResult.timedOut || authResult.error) {
      return {
        provider_instance_id: provider.id,
        driver_kind: "claude",
        execution_capabilities: nativeExecutionCapabilities("claude"),
        installed: true,
        available: false,
        status: "unavailable",
        ...(version ? { version } : {}),
        message: authResult.timedOut
          ? "Claude Code authentication probe timed out."
          : processFailureMessage(
              authResult,
              "Claude Code authentication probe failed.",
              diagnosticPaths,
            ),
        models: normalizeProviderModels(provider.models),
      };
    }
    const account = claudeAuthStatus(authResult.stdout);
    if (authResult.exitCode !== 0 || account?.loggedIn === false) {
      return {
        provider_instance_id: provider.id,
        driver_kind: "claude",
        execution_capabilities: nativeExecutionCapabilities("claude"),
        installed: true,
        available: false,
        status: "unauthenticated",
        ...(version ? { version } : {}),
        message: processFailureMessage(
          authResult,
          "Claude Code is not authenticated.",
          diagnosticPaths,
        ),
        loginCommand: shellCommandLine(claudeHomeEnvironment(provider), [executable, ...launchArgs, "auth", "login"]),
        models: normalizeProviderModels(provider.models),
      };
    }

    const modelCapabilities = {image_input: true};
    let models: HarnessModel[] = normalizeProviderModels(provider.models).map(model => ({...model, capabilities: {...model.capabilities, ...modelCapabilities}}));
    let catalogUnavailable = false;
    if (!models.length) {
      try {models = await this.#modelCatalog(provider, process.cwd());}
      catch {catalogUnavailable = true;}
    }
    return {
      provider_instance_id: provider.id,
      driver_kind: "claude",
      execution_capabilities: nativeExecutionCapabilities("claude"),
      installed: true,
      available: true,
      status: "ready",
      ...(version ? { version } : {}),
      authStatus: "authenticated",
      ...(account?.billingHint ? {billingHint: account.billingHint} : {}),
      models,
      ...(catalogUnavailable ? {message: "Claude Code is authenticated; its native model catalog is unavailable."} : {}),
    };
  }

  async validateStart(input: HarnessAdapterStartInput): Promise<void> {
    if (this.#closed) throw new HarnessAdapterError("runner_closed", "Claude runtime owner is closed.");
    validateNativeStart(input, "claude");
    if (input.payload.conversation_transition && input.payload.execution_profile !== "interactive")
      throw new HarnessAdapterError("native_configuration_transition_unsupported", "Idle Claude policy replacement requires the interactive owner.");
  }
  async conversationOperation(input: HarnessAdapterConversationInput) {
    return claudeConversation(input, this.#sessionHelper);
  }
  async startSession(
    input: HarnessAdapterStartInput,
  ): Promise<HarnessAdapterSession> {
    await this.validateStart(input);
    if (this.#closed) throw new HarnessAdapterError("runner_closed", "Claude runtime owner closed during startup.");
    if (input.payload.continue_session && !input.nativeConversation)
      throw new HarnessAdapterError("native_continuation_binding", "Claude resume requires the runner-authorized retained binding.");
    for (const attachment of adapterMcpServers(input.mcpServers, input.payload))
      assertCliMcpAttachmentProxied(attachment, "Claude", "claude");
    if (input.payload.execution_profile === "interactive") {
      if (this.#persistent.has(input.payload.session_id)) throw new HarnessAdapterError("session_exists", "The interactive Claude session already has a native owner.");
      const runtime = new PersistentClaudeSession(input, this.#queryFactory, this.#apiOrigin);
      this.#persistent.set(input.payload.session_id, runtime);
      const native_policy_readback = input.payload.conversation_transition || input.payload.approval_reviewer === "native_auto" || input.payload.approval_options ? await runtime.confirmIdlePolicy()
        : input.payload.sandbox_options ? await runtime.confirmDirectories() : undefined;
      return {adapter_session_id: input.payload.session_id, native_thread_id: runtime.nativeId,
        ...(runtime.nativeCatalogReadback ? {native_mcp_catalog_readback: runtime.nativeCatalogReadback} : {}),
        ...(native_policy_readback ? {native_policy_readback} : {})};
    }
    return { adapter_session_id: input.payload.session_id };
  }
  async sendTurn(
    input: HarnessAdapterTurnInput,
  ): Promise<HarnessAdapterEvent[]> {
    return this.#turns.run(input, async (request, signal, emit, monitor) => {
      await this.validateStart({
        payload: request.startPayload,
        provider: request.provider,
      });
      if (request.startPayload.execution_profile === "interactive") {
        const runtime = this.#persistent.get(request.payload.session_id);
        if (!runtime) throw new HarnessAdapterError("native_owner_unavailable", "The interactive Claude session has no live owner.");
        return runtime.run(request, signal, emit, monitor);
      }
      return this.#execute(request, signal, emit, monitor);
      // The interactive owner loses its native query on a missing session; only turn-lifetime
      // runtimes can retry on a replacement within the same turn.
    }, input.startPayload.execution_profile === "interactive" ? undefined
      : (request, failure, signal) => openReplacementClaudeConversation(request, failure, signal, this.#sessionHelper));
  }
  async cancelTurn(
    input: HarnessAdapterCancelInput,
  ): Promise<HarnessAdapterEvent[]> {
    return this.#turns.cancel(input.sessionId, input.turnId);
  }
  async updateNativePolicy(input: Parameters<NonNullable<HarnessAdapter["updateNativePolicy"]>>[0]) {
    const runtime = this.#persistent.get(input.sessionId);
    if (!runtime || this.#closed) throw new HarnessAdapterError("native_owner_unavailable", "Policy control requires the live interactive Claude owner.");
    await this.validateStart({payload: input.nextPayload, provider: runtime.start.provider});
    return runtime.updateIdlePolicy(input);
  }
  async stopSession(
    input: HarnessAdapterStopInput,
  ): Promise<HarnessAdapterEvent[]> {
    const events = await this.#turns.stop(input.sessionId);
    const runtime = this.#persistent.get(input.sessionId);
    if (runtime) {await runtime.stop(); this.#persistent.delete(input.sessionId);}
    return events;
  }
  async cancelNativeWork(input: Parameters<NonNullable<HarnessAdapter["cancelNativeWork"]>>[0]): Promise<void> {
    const runtime = this.#persistent.get(input.sessionId);
    if (!runtime || input.startPayload.execution_profile !== "interactive") throw new HarnessAdapterError("native_work_unsupported", "Native task control requires the interactive Claude profile.");
    await runtime.cancel(input.work.work_id, input.signal);
  }
  async detachNativeMcpServers(input: Parameters<NonNullable<HarnessAdapter["detachNativeMcpServers"]>>[0]) {
    const runtime = this.#persistent.get(input.sessionId);
    if (!runtime) throw new HarnessAdapterError("native_mcp_detach_busy", "MCP removal requires the live interactive Claude owner.");
    return runtime.detachMcp(input.names, input.signal);
  }
  async readNativeWorkHistory(input: Parameters<NonNullable<HarnessAdapter["readNativeWorkHistory"]>>[0]) {
    const runtime = this.#persistent.get(input.sessionId);
    if (!runtime || input.startPayload.execution_profile !== "interactive")
      throw new HarnessAdapterError("native_work_history_unavailable", "Native child history requires the interactive Claude owner.");
    const owner = runtime.historyOwner(input.work);
    const history = await readClaudeOwnedHistory(input.provider, input.startPayload.cwd, owner, input.signal, input.page, input.publishContent, this.#sessionHelper);
    runtime.historyOwner(input.work);
    return history;
  }
  readRetainedNativeWorkHistory(input: Parameters<NonNullable<HarnessAdapter["readRetainedNativeWorkHistory"]>>[0]) {
    if (input.custody.source !== "claude" || input.work.kind !== "agent" || input.work.native_reference !== input.custody.native_reference
      || input.custody.parent_native_reference !== input.custody.root_native_reference || input.work.parent_work_id)
      throw new HarnessAdapterError("native_work_history_binding", "Retained Claude history requires an admitted top-level local agent.");
    return readClaudeOwnedHistory(input.provider, input.scope.cwd,
      {sessionId: input.custody.root_native_reference, agentId: input.work.native_reference}, input.signal, input.page, input.publishContent, this.#sessionHelper);
  }
  #runProcess(
    executable: string,
    argv: string[],
    options: CliProcessRunOptions,
    timeoutMs: number,
  ): Promise<CliProcessResult> {
    return this.#startProcess(executable, argv, options, timeoutMs).completion;
  }

  #startProcess(
    executable: string,
    argv: string[],
    options: CliProcessRunOptions,
    timeoutMs: number,
  ): CliManagedProcess {
    return startManagedCliProcess({
      processSpawner: this.#processSpawner,
      executable,
      argv,
      runOptions: options,
      timeoutMs,
      processKillGraceMs: this.#processKillGraceMs,
      timeoutErrorMessage: "Claude Code execution timed out.",
      terminatedErrorMessage: "Claude Code process was terminated.",
      startFailureMessage: "Claude Code process failed before start.",
    });
  }
}
function claudeDiagnosticPaths(
  provider: ProviderInstanceConfig,
  executable: string,
  ...paths: string[]
): string[] {
  return [provider.executable_path, provider.home, executable, ...paths].filter(
    (value): value is string => value !== undefined && value.length > 0,
  );
}
function claudeEnvironment(
  provider: ProviderInstanceConfig,
): Record<string, string> {
  return {
    ...provider.env,
    ...claudeHomeEnvironment(provider),
  };
}
/** Only the configuration home; the provider's other environment may hold secrets and is never echoed. */
function claudeHomeEnvironment(provider: ProviderInstanceConfig): Record<string, string> {
  return provider.home ? { CLAUDE_CONFIG_DIR: provider.home } : {};
}
function claudeLaunchArgs(provider: ProviderInstanceConfig): string[] {
  return provider.launch_args;
}
export function claudeAuthStatus(stdout: string): {loggedIn: boolean; billingHint?: ProviderDriverStatus["billingHint"]} | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error: unknown) {
    if (error instanceof Error) {
      return undefined;
    }
    throw error;
  }
  if (!isJsonObject(parsed) || typeof parsed["loggedIn"] !== "boolean") {
    return undefined;
  }
  if (!parsed["loggedIn"]) return {loggedIn: false};
  switch (parsed["apiProvider"]) {
    case "bedrock":
    case "vertex":
    case "foundry":
      return {loggedIn: true, billingHint: "cloud_provider"};
    case "firstParty":
      if (parsed["authMethod"] === "api_key") return {loggedIn: true, billingHint: "api_key"};
      if (parsed["authMethod"] === "claude.ai" && typeof parsed["subscriptionType"] === "string"
          && /^(pro|max|team|enterprise|ultra)$/i.test(parsed["subscriptionType"]))
        return {loggedIn: true, billingHint: "subscription"};
  }
  return {loggedIn: true};
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
