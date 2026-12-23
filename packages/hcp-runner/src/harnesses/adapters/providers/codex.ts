import { codexModels } from "./codex-models.js";
import type { HarnessExecutionCapabilities, HarnessModel, HarnessNativeFeedbackCapabilities } from "@harness-control/protocol";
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
import { nativeConversationOperation, readCodexOwnedHistory } from "../../native-conversation.js";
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
} from "./shared.js";
import {
  NativeTurns,
  nativeExecutionCapabilities,
  validateNativeStart,
} from "./native-turn.js";
import type { NativeTurnLimits } from "./native-turn-monitor.js";
import { runCodexTurn, runRetainedCodexTurn, initializeCodexConversation, materializeEmptyCodexConversation, openReplacementCodexConversation, type CodexRuntimeLease } from "./codex-runtime.js";
import {CodexRpc} from "./codex-rpc.js";
import {codexProcessEnvironment, observeCodexAuthentication} from "./codex-authentication.js";
import {describeProviderReleases, providerHasFeature, providerSupport} from "../../provider-releases.js";
import {CodexOwnedWork} from "./codex-work.js";
import {forkRetainedCodexWork, readRetainedCodexHistory, reconcileRetainedCodexWork} from "./codex-retained-history.js";
import {readCodexSettingsNotification} from "./codex-settings.js";
import {CodexWorkCallbacks} from "./codex-work-callbacks.js";
import {controlCodexGoal} from "./codex-goal-controls.js";
import {realpath} from "node:fs/promises";
import {z} from "zod";
const nativeFeedback: HarnessNativeFeedbackCapabilities = {owner: "live_conversation", classifications: ["bug"], diagnostics: true};
const retainedProfiles = [
  {id: "isolated", runtime_lifetime: "turn", native_work: false, session_events: false},
  {id: "interactive", runtime_lifetime: "session", native_work: true, session_events: true, mcp_attachments: true, native_owner_closure: "owned_session" as const, root_interrupt_effect: "root_only", root_settings_readback: true, approval_prompt_filter: true, sandbox_options: ["network_access", "writable_roots"] as Array<"network_access" | "writable_roots">, writable_roots_enforcement: "os_sandbox" as const, native_approval_review: true, native_plan_observations: ["snapshot"] as Array<"snapshot">, native_plan_proposals: true, native_reasoning_segments: true, native_goals: true, native_execution_outcomes: true, empty_conversation: true, native_work_history: "live_owner", idle_configuration_transition: true,
    retained_native_work_history: true, native_work_fork: true, native_work_terminal_reconciliation: true, native_feedback: nativeFeedback},
] as const;
/** Retained app-server profiles exist only on releases the provider manifest marks `supported`. */
function retainedVersion(version: string | undefined): boolean {
  return providerSupport("codex", version) === "supported";
}
/** Capabilities a ready probe publishes for the reported `codex --version` line. */
export function codexExecutionCapabilities(version: string | undefined): HarnessExecutionCapabilities {
  return {...nativeExecutionCapabilities("codex"), ...(retainedVersion(version) ? {execution_profiles: [...retainedProfiles]} : {})};
}
export type CodexHarnessAdapterOptions = {
  processSpawner?: CliProcessSpawner;
  probeTimeoutMs?: number;
  /** Liveness limits for native turns; production uses NATIVE_TURN_LIMITS. */
  turnLimits?: NativeTurnLimits;
  processKillGraceMs?: number;
  /** Transport of the unbilled OpenAI check that proves an API project key. */
  providerFetch?: typeof fetch;
};
export class CodexHarnessAdapter implements HarnessAdapter {
  #closed = false;
  async close(): Promise<void> {
    this.#closed = true;
    await this.#turns.close();
    await Promise.all([...this.#leases.keys()].map(sessionId => this.stopSession({sessionId})));
  }
  readonly fileContextInputs = true;
  readonly ownedImageInputs = true;
  readonly promptContextInputs = true;
  readonly structuredOutput = true;
  readonly executionProfiles = retainedProfiles;
  readonly nativeWork = true;
  reconcileNativeWork(input: Parameters<NonNullable<HarnessAdapter["reconcileNativeWork"]>>[0]) {
    return reconcileRetainedCodexWork(input);
  }
  readonly sessionEvents = true;
  readonly #leases = new Map<string, CodexRuntimeLease>();
  readonly portableHistory = true;
  readonly liveHistoryRead = true;
  readonly instructionPlacements = ["append", "replace"] as const;
  readonly configurationInheritance = nativeExecutionCapabilities("codex").configuration_inheritance!;
  readonly driverKind = "codex";
  readonly durableMcpContinuation = true;
  readonly conversationOperations = ["read", "rollback", "fork", "inject"] as const;

  conversationOperation(input: HarnessAdapterConversationInput) {
    const lease = this.#leases.get(input.request.session_id);
    if (lease && lease.started?.thread.id !== input.conversation.native_thread_id)
      throw new HarnessAdapterError("native_history_binding", "The retained history owner belongs to another native conversation.");
    return nativeConversationOperation(input.commandId, input.request, input.conversation, input.provider, input.save, input.beginMutation, input.publishContent, lease?.rpc);
  }
  readonly #processSpawner: CliProcessSpawner;
  readonly #probeTimeoutMs: number;
  readonly #modelDiscoveryTimeoutMs: number;
  readonly #processKillGraceMs: number;
  readonly #turns: NativeTurns;
  readonly #providerFetch: typeof fetch;

  constructor(options: CodexHarnessAdapterOptions = {}) {
    this.#processSpawner = options.processSpawner ?? spawnProviderCliProcess;
    this.#probeTimeoutMs = options.probeTimeoutMs ?? 5_000;
    // Model discovery starts the native app-server and reads its entire catalog.
    this.#modelDiscoveryTimeoutMs = options.probeTimeoutMs ?? 30_000;
    this.#processKillGraceMs = options.processKillGraceMs ?? 1_000;
    this.#providerFetch = options.providerFetch ?? fetch;
    this.#turns = new NativeTurns(
      "codex",
      options.turnLimits,
    );
  }
  observeAuthentication(input: Parameters<NonNullable<HarnessAdapter["observeAuthentication"]>>[0]) {
    return observeCodexAuthentication(input.provider, input.peers, input.signal, this.#providerFetch);
  }
  async probe(provider: ProviderInstanceConfig): Promise<ProviderDriverStatus> {
    const executable: string = provider.executable_path ?? "codex";
    const diagnosticPaths: string[] = codexDiagnosticPaths(
      provider,
      executable,
      process.cwd(),
    );
    const launchArgs: string[] = codexLaunchArgs(provider);
    const versionResult: CodexProcessResult = await this.#runProcess(
      executable,
      [...launchArgs, "--version"],
      {
        cwd: process.cwd(),
        env: providerEnvironment(provider),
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
        driver_kind: "codex",
        execution_capabilities: nativeExecutionCapabilities("codex"),
        installed: false,
        available: false,
        status: "unavailable",
        message: versionResult.timedOut
          ? "Codex version probe timed out."
          : processFailureMessage(
              versionResult,
              "Codex executable is not available.",
              diagnosticPaths,
            ),
        models: normalizeProviderModels(provider.models),
      };
    }

    const authResult: CodexProcessResult = await this.#runProcess(
      executable,
      [...launchArgs, "login", "status"],
      {
        cwd: process.cwd(),
        env: providerEnvironment(provider),
      },
      this.#probeTimeoutMs,
    );
    if (authResult.timedOut || authResult.error) {
      const version: string | undefined = firstLine(versionResult.stdout);
      return {
        provider_instance_id: provider.id,
        driver_kind: "codex",
        execution_capabilities: nativeExecutionCapabilities("codex"),
        installed: true,
        available: false,
        status: "unavailable",
        ...(version ? { version } : {}),
        message: authResult.timedOut
          ? "Codex authentication probe timed out."
          : processFailureMessage(
              authResult,
              "Codex authentication probe failed.",
              diagnosticPaths,
            ),
        models: normalizeProviderModels(provider.models),
      };
    }
    if (authResult.exitCode !== 0) {
      const version: string | undefined = firstLine(versionResult.stdout);
      return {
        provider_instance_id: provider.id,
        driver_kind: "codex",
        execution_capabilities: nativeExecutionCapabilities("codex"),
        installed: true,
        available: false,
        status: "unauthenticated",
        ...(version ? { version } : {}),
        message: processFailureMessage(
          authResult,
          "Codex is not authenticated.",
          diagnosticPaths,
        ),
        loginCommand: shellCommandLine(codexHomeEnvironment(provider), [executable, ...launchArgs, "login"]),
        models: normalizeProviderModels(provider.models),
      };
    }

    let models: HarnessModel[];
    let billing: Pick<ProviderDriverStatus, "billingHint"> | undefined;
    try {
      if (provider.models.length > 0) models = normalizeProviderModels(provider.models);
      else ({models, billing} = await codexModels(provider, this.#modelDiscoveryTimeoutMs));
    } catch (error: unknown) {
      return {
        provider_instance_id: provider.id,
        driver_kind: "codex",
        installed: true,
        available: false,
        status: "unavailable",
        message: error instanceof DOMException && error.name === "TimeoutError"
          ? "Codex app-server did not finish model discovery in time."
          : "Codex native model discovery failed.",
        models: [],
        execution_capabilities: nativeExecutionCapabilities("codex"),
      };
    }
    const version: string | undefined = firstLine(versionResult.stdout);
    return {
      provider_instance_id: provider.id,
      driver_kind: "codex",
      execution_capabilities: codexExecutionCapabilities(version),
      installed: true,
      available: true,
      status: "ready",
      ...(version ? { version } : {}),
      authStatus: "authenticated",
      ...(billing ?? codexBillingHint(authResult.stdout, authResult.stderr)),
      models,
    };
  }

  async validateStart(input: HarnessAdapterStartInput): Promise<void> {
    if (this.#closed) throw new HarnessAdapterError("runner_closed", "Codex runtime owner is closed.");
    validateNativeStart(input, "codex");
  }
  async startSession(
    input: HarnessAdapterStartInput,
  ): Promise<HarnessAdapterSession> {
    await this.validateStart(input);
    if (this.#closed) throw new HarnessAdapterError("runner_closed", "Codex runtime owner closed during startup.");
    if (input.payload.continue_session && !input.nativeConversation)
      throw new HarnessAdapterError("native_continuation_binding", "Codex resume requires the runner-authorized retained binding.");
    if (input.payload.execution_profile === "interactive") {
      if (this.#leases.has(input.payload.session_id)) throw new HarnessAdapterError("codex_session_exists", "This session already has a retained native owner.");
      const version = await this.#runProcess(input.provider.executable_path ?? "codex", ["--version"],
        {cwd: input.payload.cwd, env: providerEnvironment(input.provider)}, this.#probeTimeoutMs);
      if (version.timedOut || version.exitCode !== 0 || !retainedVersion(firstLine(version.stdout)))
        throw new HarnessAdapterError("native_profile_unsupported", `Persistent Codex requires the verified ${describeProviderReleases("codex", "supported")} app-server protocol.`);
      if (this.#closed) throw new HarnessAdapterError("runner_closed", "Codex runtime owner closed during its version probe.");
      if (!input.emitSessionEvent || !input.registerSessionInteractions)
        throw new HarnessAdapterError("native_session_owner_required", "Interactive Codex requires registered session observation and interaction owners.");
      const rpc = new CodexRpc(input.provider.executable_path ?? "codex", input.payload.cwd,
        codexProcessEnvironment(input.provider));
      const work = new CodexOwnedWork(rpc, input);
      const callbacks = new CodexWorkCallbacks(rpc, work, input);
      const lease: CodexRuntimeLease = {initialized: false, rpc, work, callbacks, goalMutationOrigins: providerHasFeature("codex", "codex_goal_mutation_origins", firstLine(version.stdout))};
      lease.closeSettings = rpc.observeNotifications(message => {
        if (message.method === "thread/settings/updated") {
          const readback = readCodexSettingsNotification(message);
          if (!readback || !lease.started || readback.threadId === lease.started.thread.id) lease.settings = readback;
        }
        if (message.method === "model/rerouted" && (message.params as {threadId?: unknown})?.threadId === lease.started?.thread.id)
          lease.settings = undefined;
      });
      void rpc.process.closed.then(() => {lease.settings = undefined; lease.closeSettings?.();});
      this.#leases.set(input.payload.session_id, lease);
      const timer = setTimeout(() => {void rpc.process.stop();}, 30_000);
      try {
        const session = {adapter_session_id: input.payload.session_id,
          ...(input.nativeConversation ? {native_thread_id: input.nativeConversation.native_thread_id} : {})};
        const {started} = await initializeCodexConversation({startPayload: input.payload, provider: input.provider, session,
          ...(input.mcpServers ? {mcpServers: input.mcpServers} : {}), ...(input.mcpToolsets ? {mcpToolsets: input.mcpToolsets} : {})},
          input.payload.model_selection, rpc, lease);
        if (!input.nativeConversation) await materializeEmptyCodexConversation(rpc, started.thread.id, input.payload.cwd);
        return {adapter_session_id: input.payload.session_id, native_thread_id: started.thread.id,
          native_policy_readback: {source: "native", execution_profile: "interactive",
            approval_reviewer: started.approvalsReviewer === "auto_review" ? "native_auto" : "user",
            approval_policy: ({untrusted: "ask", "on-request": "auto_edits", never: "full_access"} as const)[started.approvalPolicy as "untrusted" | "on-request" | "never"],
            ...(input.payload.approval_options ? {approval_options: structuredClone(input.payload.approval_options), approval_policy: "auto_edits" as const} : {}),
            ...(input.payload.sandbox_options ? {sandbox_options: structuredClone(input.payload.sandbox_options)} : {}),
            sandbox_mode: ({readOnly: "read_only", workspaceWrite: "workspace_write", dangerFullAccess: "danger_full_access"} as const)[started.sandbox.type as "readOnly" | "workspaceWrite" | "dangerFullAccess"]}};
      } finally {clearTimeout(timer);}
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
        const lease = this.#leases.get(request.payload.session_id);
        if (!lease) throw new HarnessAdapterError("native_session_unavailable", "The persistent native owner is unavailable.");
        // The runner rebinds a replaced conversation; the owner then resumes the new thread on its transport.
        if (lease.started && lease.started.thread.id !== request.session.native_thread_id) delete lease.started;
        return runRetainedCodexTurn(request, signal, emit, monitor, lease);
      }
      return runCodexTurn(request, signal, emit, monitor);
    }, openReplacementCodexConversation);
  }
  async cancelTurn(
    input: HarnessAdapterCancelInput,
  ): Promise<HarnessAdapterEvent[]> {
    return this.#turns.cancel(input.sessionId, input.turnId);
  }
  async stopSession(
    input: HarnessAdapterStopInput,
  ): Promise<HarnessAdapterEvent[]> {
    const events = await this.#turns.stop(input.sessionId);
    const lease = this.#leases.get(input.sessionId);
    await lease?.work?.stop();
    lease?.callbacks?.close();
    lease?.closeSettings?.();
    this.#leases.delete(input.sessionId);
    await lease?.rpc.process.stop();
    return events;
  }
  async cancelNativeWork(input: Parameters<NonNullable<HarnessAdapter["cancelNativeWork"]>>[0]): Promise<void> {
    const lease = this.#leases.get(input.sessionId);
    if (!lease?.work) throw new HarnessAdapterError("native_work_owner_unavailable", "The native child owner is unavailable.");
    await lease.work.cancel(input.work, input.signal);
  }
  async readNativeWorkHistory(input: Parameters<NonNullable<HarnessAdapter["readNativeWorkHistory"]>>[0]) {
    const lease = this.#leases.get(input.sessionId);
    if (!lease?.work) throw new HarnessAdapterError("native_work_history_unavailable", "The native child history owner is unavailable.");
    const nativeReference = await lease.work.verifyHistoryOwner(input.work, input.signal);
    const history = await readCodexOwnedHistory(lease.rpc, nativeReference, input.signal, input.page, input.publishContent);
    await lease.work.verifyHistoryOwner(input.work, input.signal);
    return history;
  }
  readRetainedNativeWorkHistory(input: Parameters<NonNullable<HarnessAdapter["readRetainedNativeWorkHistory"]>>[0]) {
    return readRetainedCodexHistory(input);
  }
  forkNativeWork(input: Parameters<NonNullable<HarnessAdapter["forkNativeWork"]>>[0]) {
    return forkRetainedCodexWork(input);
  }
  async submitNativeFeedback(input: Parameters<NonNullable<HarnessAdapter["submitNativeFeedback"]>>[0]) {
    const lease = this.#leases.get(input.sessionId);
    if (!lease?.initialized || lease.started?.thread.id !== input.nativeThreadId || input.startPayload.execution_profile !== "interactive")
      throw new HarnessAdapterError("native_feedback_owner_unavailable", "Native feedback requires the original live interactive Codex owner.");
    if (input.request.classification !== "bug")
      throw new HarnessAdapterError("native_feedback_unsupported", "This native Codex feedback contract supports bug reports.");
    const response = z.object({threadId: z.string().min(1).max(512)}).parse(await lease.rpc.request("feedback/upload", {
      classification: "bug", includeLogs: input.request.include_diagnostics, threadId: input.nativeThreadId,
      ...(input.request.reason ? {reason: input.request.reason} : {}),
    }, {signal: input.signal}));
    return {feedback_id: response.threadId};
  }
  async controlNativeGoal(input: Parameters<NonNullable<HarnessAdapter["controlNativeGoal"]>>[0]) {
    const lease = this.#leases.get(input.sessionId);
    if (lease && !input.inspectionOnly) {
      if (!lease.initialized || lease.started?.thread.id !== input.nativeThreadId)
        throw new HarnessAdapterError("native_goal_binding", "Goal controls require the original live native conversation.");
      return controlCodexGoal({rpc: lease.rpc, threadId: input.nativeThreadId, cwd: input.cwd,
        operation: input.operation, signal: input.signal, goalMutationOrigins: lease.goalMutationOrigins,
        ...(input.beginMutation ? {beginMutation: input.beginMutation} : {}), ...(lease.goal ? {owner: lease.goal} : {})});
    }
    if (input.operation.action !== "read")
      throw new HarnessAdapterError("native_goal_owner_unavailable", "An inspection transport cannot mutate or restore a native goal owner.");
    input.signal.throwIfAborted();
    const cwd = await realpath(input.cwd);
    const rpc = new CodexRpc(input.provider.executable_path ?? "codex", cwd, codexProcessEnvironment(input.provider));
    const abort = () => {void rpc.process.stop();};
    input.signal.addEventListener("abort", abort, {once: true});
    try {
      await rpc.request("initialize", {clientInfo: {name: "hcp-native-goal-inspection", version: "0.5.0"}, capabilities: {experimentalApi: true}}, {signal: input.signal});
      rpc.notify("initialized");
      return await controlCodexGoal({rpc, threadId: input.nativeThreadId, cwd, operation: input.operation, signal: input.signal});
    } finally {input.signal.removeEventListener("abort", abort); await rpc.process.stop();}
  }
  #runProcess(
    executable: string,
    argv: string[],
    options: CodexProcessRunOptions,
    timeoutMs: number,
  ): Promise<CodexProcessResult> {
    return this.#startProcess(executable, argv, options, timeoutMs).completion;
  }

  #startProcess(
    executable: string,
    argv: string[],
    options: CodexProcessRunOptions,
    timeoutMs: number,
  ): CliManagedProcess {
    return startManagedCliProcess({
      processSpawner: this.#processSpawner,
      executable,
      argv,
      runOptions: options,
      timeoutMs,
      processKillGraceMs: this.#processKillGraceMs,
      timeoutErrorMessage: "Codex execution timed out.",
      terminatedErrorMessage: "Codex process was terminated.",
      startFailureMessage: "Codex process failed before start.",
    });
  }
}
function codexDiagnosticPaths(
  provider: ProviderInstanceConfig,
  executable: string,
  ...paths: string[]
): string[] {
  return [provider.executable_path, provider.home, executable, ...paths].filter(
    (value): value is string => value !== undefined && value.length > 0,
  );
}
function providerEnvironment(
  provider: ProviderInstanceConfig,
): Record<string, string> {
  return {
    ...provider.env,
    ...codexHomeEnvironment(provider),
  };
}
/** Only the configuration home; the provider's other environment may hold secrets and is never echoed. */
function codexHomeEnvironment(provider: ProviderInstanceConfig): Record<string, string> {
  return provider.home ? { CODEX_HOME: provider.home } : {};
}
function codexLaunchArgs(provider: ProviderInstanceConfig): string[] {
  return provider.launch_args;
}


/** Codex writes login status to stderr on some releases. Never forward key fragments. */
export function codexBillingHint(stdout: string, stderr: string) {
  const status = [stdout, stderr].map(line => line.trim()).filter(Boolean).join("\n");
  if (/^Logged in (?:using|with) ChatGPT$/i.test(status)) return {billingHint: "account_plan"} as const;
  if (/^API key configured(?: - [^\r\n]+)?(?:\r?\nAuthentication is checked when you send a request\.)?$/i.test(status))
    return {billingHint: "api_key"} as const;
  if (/^Logged in (?:using|with) (?:an )?API key(?: - [^\r\n]+)?$/i.test(status)) return {billingHint: "api_key"} as const;
  return {};
}
