import {randomUUID} from "node:crypto";
import {z} from "zod";
import {sameProviderAuthentication, type ProviderAuthentication, type ProviderAuthenticationBinding,
  type ProviderAuthenticationUnverifiedReason} from "@harness-control/protocol";
import type {ProviderInstanceConfig, RunnerConfig} from "../config/index.js";
import type {RunnerStateStore} from "../state/index.js";
import type {HarnessAdapterRegistry} from "./adapters/registry.js";
import {HarnessAdapterError, ProviderAuthenticationError, sameProviderSubject, type ProviderSubjectObservation} from "./adapters/types.js";

const PROBE_TIMEOUT_MS = 20_000;

/** The provider did not answer, which says nothing about the login. Every other reason ends the login's epoch. */
const inconclusive: ProviderAuthenticationUnverifiedReason = "probe_failed";

/**
 * The one owner of login generations. A generation lasts while fresh observations keep proving the same subject
 * under the same instance configuration; it is persisted so that proof can continue it after a restart.
 */
export class ProviderAuthenticationAuthority {
  readonly #running = new Map<string, Promise<ProviderAuthentication>>();
  readonly #queued = new Map<string, Promise<ProviderAuthentication>>();
  readonly #latest = new Map<string, ProviderAuthentication>();
  readonly #closed = new AbortController();
  readonly #timeoutMs: number;

  constructor(private readonly options: {
    config: RunnerConfig;
    adapters: HarnessAdapterRegistry;
    stateStore: RunnerStateStore;
    configurationHash: (provider: ProviderInstanceConfig) => string;
    /** Called in the same tick in which a generation ends, before any caller learns the new observation. */
    onChanged: (providerInstanceId: string) => void;
    timeoutMs?: number;
  }) {
    this.#timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
    // An instance added again under a removed ID is a new authorization.
    for (const id of options.stateStore.providerAuthenticationIds())
      if (!options.config.provider_instances.some(provider => provider.id === id)) options.stateStore.deleteProviderAuthentication(id);
  }

  close(): void {this.#closed.abort(new HarnessAdapterError("runner_closed", "The runner is closing."));}

  /** The last observation, for display only. It never admits work. */
  latest(providerInstanceId: string): ProviderAuthentication | undefined {return this.#latest.get(providerInstanceId);}

  isCurrent(binding: ProviderAuthenticationBinding): boolean {
    const record = this.options.stateStore.providerAuthentication(binding.provider_instance_id);
    return record !== undefined && sameProviderAuthentication(record.binding, binding);
  }

  /**
   * An observation that began after this call. Probes of one instance run one at a time, so a slow earlier
   * answer cannot replace a later one; callers that arrive during a probe share the next.
   */
  observe(providerInstanceId: string): Promise<ProviderAuthentication> {
    const queued = this.#queued.get(providerInstanceId);
    if (queued) return queued;
    const running = this.#running.get(providerInstanceId);
    if (!running) return this.#start(providerInstanceId);
    const start = () => {
      this.#queued.delete(providerInstanceId);
      return this.#start(providerInstanceId);
    };
    const next = running.then(start, start);
    this.#queued.set(providerInstanceId, next);
    return next;
  }

  /** Admits one protected operation, from fresh evidence only. */
  async require(binding: ProviderAuthenticationBinding): Promise<void> {
    const observed = await this.observe(binding.provider_instance_id);
    if (observed.status === "unverified")
      throw new ProviderAuthenticationError(observed.reason === "unsupported" ? "unsupported" : "unverified", observed.message);
    if (!sameProviderAuthentication(observed.binding, binding))
      throw new ProviderAuthenticationError("binding_changed", "The login on this profile changed after access was granted. Grant access to the current login.");
  }

  #start(providerInstanceId: string): Promise<ProviderAuthentication> {
    const probe = this.#probe(providerInstanceId).finally(() => {this.#running.delete(providerInstanceId);});
    this.#running.set(providerInstanceId, probe);
    return probe;
  }

  async #probe(providerInstanceId: string): Promise<ProviderAuthentication> {
    const provider = this.options.config.provider_instances.find(candidate => candidate.id === providerInstanceId);
    if (!provider) throw new HarnessAdapterError("provider_not_found", `Provider '${providerInstanceId}' is not configured.`);
    const configurationHash = this.options.configurationHash(provider);
    const observation = await this.#observeSubject(provider);
    // Read before settling: a profile edited during the probe was not the one observed.
    const settled: ProviderSubjectObservation = this.options.configurationHash(provider) === configurationHash ? observation
      : {status: "unverified", reason: "probe_failed", message: "The profile changed while its login was being checked. Refresh to check it again."};
    const result = this.#settle(providerInstanceId, configurationHash, settled);
    this.#latest.set(providerInstanceId, result);
    return result;
  }

  async #observeSubject(provider: ProviderInstanceConfig): Promise<ProviderSubjectObservation> {
    const adapter = this.options.adapters.get(provider.driver_kind);
    if (!provider.enabled) return {status: "unverified", reason: "unsupported", message: "This profile is disabled."};
    if (!adapter?.observeAuthentication)
      return {status: "unverified", reason: "unsupported", message: "This coding agent offers no supported way to prove which account a session uses."};
    const peers = this.options.config.provider_instances.filter(peer => peer.id !== provider.id && peer.enabled && peer.driver_kind === provider.driver_kind);
    // An adapter can ignore cancellation. Bound admission independently and discard late evidence.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), this.#timeoutMs);
    const signal = AbortSignal.any([this.#closed.signal, deadline.signal]);
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {abort = () => reject(signal.reason);});
    try {
      signal.throwIfAborted();
      signal.addEventListener("abort", abort, {once: true});
      const result = await Promise.race([adapter.observeAuthentication({provider, peers, signal}), cancelled]);
      signal.throwIfAborted();
      return result;
    } catch (error: unknown) {
      // Native transports fail with adapter errors, unexpected answers with Zod errors, and file checks with errno errors.
      const expected = signal.aborted || error instanceof HarnessAdapterError || error instanceof z.ZodError || error instanceof Error && "code" in error;
      if (!expected) throw error;
      return {status: "unverified", reason: "probe_failed", message: "The coding agent did not confirm its login. Check that it runs, then refresh."};
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  }

  #settle(providerInstanceId: string, configurationHash: string, observation: ProviderSubjectObservation): ProviderAuthentication {
    const store = this.options.stateStore;
    const previous = store.providerAuthentication(providerInstanceId);
    const observed_at = new Date().toISOString();
    if (observation.status === "unverified") {
      if (previous && observation.reason !== inconclusive) {
        store.deleteProviderAuthentication(providerInstanceId);
        this.options.onChanged(providerInstanceId);
      }
      return {...observation, observed_at};
    }
    const continues = previous && previous.configuration_hash === configurationHash && sameProviderSubject(previous.binding, observation.subject);
    const binding: ProviderAuthenticationBinding = continues ? previous.binding
      : {provider_instance_id: providerInstanceId, ...observation.subject, binding_generation: randomUUID()};
    if (!continues) {
      store.saveProviderAuthentication({configuration_hash: configurationHash, binding});
      if (previous) this.options.onChanged(providerInstanceId);
    }
    return {status: "observed", binding, evidence_kind: "provider_runtime", observed_at};
  }
}
