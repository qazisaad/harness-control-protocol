import {createHash} from "node:crypto";
import {homedir} from "node:os";
import type {Query, SDKUserMessage, Settings} from "@anthropic-ai/claude-agent-sdk";
import {z} from "zod";
import type {ProviderInstanceConfig} from "../../../config/index.js";
import {HarnessAdapterError, ProviderAuthenticationError, sameProviderSubject, type ProviderSubject, type ProviderSubjectObservation} from "../types.js";
import type {ClaudeQueryFactory} from "./claude-runtime.js";
import {NativeProcess} from "./native-process.js";

export const CLAUDE_API_ORIGIN = "https://api.anthropic.com";
const API_KEY = "ANTHROPIC_API_KEY";
const VERIFY_DEADLINE_MS = 15_000;

/** Launch variables that select another credential, endpoint or backend than the profile's API key. */
const overridingVariables = [
  "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_UNIX_SOCKET", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_PROFILE",
  "ANTHROPIC_FEDERATION_RULE_ID", "ANTHROPIC_IDENTITY_TOKEN", "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR", "CLAUDE_CODE_API_BASE_URL", "CLAUDE_CODE_HOST_AUTH_ENV_VAR", "CLAUDE_CODE_HOST_CREDS_FILE",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_MANTLE", "CLAUDE_CODE_USE_GATEWAY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
] as const;

type Unverified = Extract<ProviderSubjectObservation, {status: "unverified"}>;
const unverified = (reason: Unverified["reason"], message: string): Unverified => ({status: "unverified", reason, message});

/** The environment every Claude process of this instance runs in. */
export function claudeProcessEnvironment(provider: ProviderInstanceConfig): NodeJS.ProcessEnv {
  return {...process.env, ...provider.env, ...(provider.home ? {CLAUDE_CONFIG_DIR: provider.home} : {})};
}

/**
 * A stored claude.ai or Console login cannot be protected: a running Claude process adopts whichever account signs in
 * to its config directory next, and its organization pin is checked only at startup. Only a key fixed in the profile's
 * own launch environment stays put, and there the provider instance hash covers a replacement.
 */
function unprotectable(provider: ProviderInstanceConfig): Unverified | undefined {
  if (!provider.env[API_KEY])
    return unverified("unsupported", `Claude cannot keep a running session on one stored login. Set ${API_KEY} in this profile to use an organization API key.`);
  const env = claudeProcessEnvironment(provider);
  const conflict = overridingVariables.find(name => env[name]);
  return conflict && unverified("conflicting_credentials", `${conflict} is set for this profile and can override its API key. Remove it, then restart the runner.`);
}

/**
 * Launch options of one Claude process. A protected process runs host-managed, so Claude ignores its stored login and
 * every credential, endpoint and backend in settings files or `.claude.json`, which no readback would otherwise reveal.
 */
export function claudeLaunchAuthentication(provider: ProviderInstanceConfig, required: ProviderSubject | undefined,
  origin = CLAUDE_API_ORIGIN): {env: NodeJS.ProcessEnv; settings: Pick<Settings, "env">} {
  const env = claudeProcessEnvironment(provider);
  if (!required) return {env, settings: {}};
  const refusal = unprotectable(provider);
  if (refusal) throw rejected(refusal);
  return {env: {...env, ANTHROPIC_BASE_URL: origin, CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1"},
    // Not a credential. A release that ignores host management adopts it and reports it as its source, which is refused.
    settings: {env: {ANTHROPIC_AUTH_TOKEN: "host-management-is-off"}}};
}

function rejected(observation: Unverified): ProviderAuthenticationError {
  return new ProviderAuthenticationError(observation.reason === "unsupported" ? "unsupported" : "unverified", observation.message);
}

/** The Claude API names the organization a key belongs to on every response. Listing models is not billed. */
async function readOrganization(provider: ProviderInstanceConfig, origin: string, signal: AbortSignal): Promise<ProviderSubjectObservation> {
  let response: Response;
  try {
    response = await fetch(`${origin}/v1/models?limit=1`, {redirect: "error", signal,
      headers: {"x-api-key": provider.env[API_KEY]!, "anthropic-version": "2023-06-01"}});
  } catch {
    signal.throwIfAborted();
    // The original error can quote a malformed key, so it is not kept as a cause.
    throw new HarnessAdapterError("claude_identity_unavailable", "The Claude API could not be reached to identify the API key.");
  }
  await response.body?.cancel();
  if (response.status === 401) return unverified("unauthenticated", "The Claude API rejected this profile's API key. Replace it, then refresh.");
  const organization = response.ok ? response.headers.get("anthropic-organization-id") : null;
  if (!organization) return unverified("probe_failed", "The Claude API did not identify the API key's organization. Refresh to check it again.");
  const reference = (kind: string) => createHash("sha256")
    .update(JSON.stringify(["hcp.provider-authentication.v1", "claude", "anthropic", kind, organization])).digest("hex");
  // An API key acts for its organization, not for a person, so the organization is both the scope and the subject.
  return {status: "observed", subject: {method: "api_key", identity_scope: reference("organization"), verified_subject_ref: reference("api_key_owner")}};
}

const accountSchema = z.object({apiProvider: z.string().optional(), apiKeySource: z.string().optional(), tokenSource: z.string().optional()});
const settingsSchema = z.object({effective: z.record(z.string(), z.unknown())});

/** What this process says it authenticates with. The SDK rejects with untyped errors when its process is gone. */
async function readProcess(stream: Query): Promise<Unverified | undefined> {
  const reader = stream as Query & {getSettings?: () => Promise<unknown>};
  if (typeof reader.getSettings !== "function") return unverified("unsupported", "This Claude release does not report its effective settings. Update Claude Code.");
  const [account, settings] = await Promise.all([reader.accountInfo(), reader.getSettings()]).catch(() => {
    throw new HarnessAdapterError("claude_identity_unavailable", "Claude did not report its credential source.");
  });
  // Host management skips an administrator's login restriction, so it must not be used where one applies.
  const {effective} = settingsSchema.parse(settings);
  if (["forceLoginOrgUUID", "forceLoginMethod", "forceLoginGatewayUrl"].some(name => effective[name] !== undefined))
    return unverified("unsupported", "An administrator restricts how Claude signs in on this machine, which excludes API keys.");
  const {apiProvider, apiKeySource, tokenSource} = accountSchema.parse(account);
  if (apiProvider !== "firstParty" || apiKeySource !== API_KEY || (tokenSource ?? "none") !== "none")
    return unverified("conflicting_credentials", "Claude does not run with only this profile's API key. Update Claude Code and remove other credentials.");
  return undefined;
}

async function withDeadline<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const aborted = new Promise<never>((_, reject) => {abort = () => reject(signal.reason);});
  signal.addEventListener("abort", abort, {once: true});
  try {return await Promise.race([operation, aborted]);}
  finally {signal.removeEventListener("abort", abort);}
}

/** Observes the login from a fresh Claude process launched like a protected session. Sends no model request. */
export async function observeClaudeAuthentication(provider: ProviderInstanceConfig, signal: AbortSignal, factory: ClaudeQueryFactory,
  origin = CLAUDE_API_ORIGIN): Promise<ProviderSubjectObservation> {
  const refusal = unprotectable(provider);
  if (refusal) return refusal;
  const observed = await readOrganization(provider, origin, signal);
  if (observed.status === "unverified") return observed;
  const launch = claudeLaunchAuthentication(provider, observed.subject, origin);
  let finish!: () => void, child: NativeProcess | undefined;
  const finished = new Promise<void>(resolve => {finish = resolve;});
  async function* noPrompts(): AsyncGenerator<SDKUserMessage> {await finished;}
  const stream = factory({prompt: noPrompts(), options: {
    pathToClaudeCodeExecutable: provider.executable_path ?? "claude", cwd: homedir(), env: launch.env,
    settingSources: [], settings: {disableAllHooks: true, ...launch.settings}, tools: [], mcpServers: {}, strictMcpConfig: true,
    permissionMode: "dontAsk", persistSession: false,
    spawnClaudeCodeProcess: options => {
      child = new NativeProcess(options.command, options.args, homedir(), options.env);
      child.child.stderr.resume();
      return child.child;
    },
  }});
  try {
    return await withDeadline(readProcess(stream), signal) ?? observed;
  } finally {
    finish();
    stream.close();
    await child?.stop();
  }
}

/** Proves that this exact process runs with the required login. Call before every prompt. */
export async function verifyClaudeExecution(stream: Query, provider: ProviderInstanceConfig, required: ProviderSubject,
  origin = CLAUDE_API_ORIGIN): Promise<void> {
  const signal = AbortSignal.timeout(VERIFY_DEADLINE_MS);
  const [conflict, observed] = await Promise.all([withDeadline(readProcess(stream), signal), readOrganization(provider, origin, signal)])
    .catch((error: unknown) => {
      if (signal.aborted) throw new ProviderAuthenticationError("unverified", "Claude did not confirm its login in time.");
      throw error;
    });
  if (conflict) throw rejected(conflict);
  if (observed.status === "unverified") throw rejected(observed);
  if (!sameProviderSubject(observed.subject, required))
    throw new ProviderAuthenticationError("binding_changed", "Claude started with a different login than this session requires.");
}

/** Claude repeats its credential source at the start of each command. */
export function confirmClaudeCredentialSource(init: {apiKeySource?: unknown}, required: ProviderSubject | undefined): void {
  if (required && init.apiKeySource !== API_KEY)
    throw new ProviderAuthenticationError("unverified", "Claude reported another credential than this session requires.");
}
