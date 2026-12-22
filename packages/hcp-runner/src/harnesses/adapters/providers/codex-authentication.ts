import {createHash, createHmac} from "node:crypto";
import {realpath, stat} from "node:fs/promises";
import {homedir} from "node:os";
import {join, resolve} from "node:path";
import {z} from "zod";
import type {ProviderInstanceConfig} from "../../../config/index.js";
import {HarnessAdapterError, ProviderAuthenticationError, sameProviderSubject, type ProviderSubject, type ProviderSubjectObservation} from "../types.js";
import {CodexRpc, CodexRpcRequestError} from "./codex-rpc.js";

/** Codex uses these instead of the profile's stored login, or lets another address answer for it. */
const overridingCredentials = ["CODEX_ACCESS_TOKEN", "CODEX_API_KEY", "CODEX_AUTHAPI_BASE_URL", "CODEX_REFRESH_TOKEN_URL_OVERRIDE"] as const;
/** The app-server answers an unknown method with one of these, depending on its release. */
const unknownMethodCodes: readonly (number | undefined)[] = [-32600, -32601];
const VERIFY_DEADLINE_MS = 20_000;

/** Any of these, even empty, makes Codex use workload identity and ignore the stored login. */
const workloadMarkers = ["OPENAI_FEDERATION_RULE_ID", "OPENAI_IDENTITY_TOKEN_FILE", "OPENAI_IDENTITY_TOKEN_SOURCE",
  "OPENAI_SPIFFE_AUDIENCE", "OPENAI_SPIFFE_ID"] as const;
/** These change which workload identity is requested, but do not select it. */
const workloadInputs = ["OPENAI_WORKLOAD_IDENTITY_CONTEXT", "SPIFFE_ENDPOINT_SOCKET"] as const;
const API_BASE_URL = "https://api.openai.com/v1";
/** Not a real project. A key that belongs to one project must be refused here. */
const CONTROL_PROJECT = "proj_hcpprojectboundarycheck";

const statusSchema = z.object({authMethod: z.string().nullable(), authToken: z.string().nullish()});
const routeSchema = z.object({openai_base_url: z.string().nullish(), chatgpt_base_url: z.string().nullish()});
const apiErrorSchema = z.object({error: z.object({code: z.string().nullish()})});
const accountSchema = z.object({
  account: z.object({type: z.string()}).nullable(),
  requiresOpenaiAuth: z.boolean(),
  // Releases that predate these fields omit them; a current release reports null while it cannot tell.
  userId: z.string().min(1).nullable().optional(),
  workspaceRouting: z.object({chatgptAccountId: z.string().min(1)}).nullable().optional(),
});
const sessionsSchema = z.object({
  activeSessionId: z.string().nullable(),
  sessions: z.array(z.object({
    sessionId: z.string(), userId: z.string().nullable(), selectedWorkspaceAccountId: z.string().nullable(),
    workspaces: z.array(z.object({accountId: z.string(), kind: z.enum(["personal", "workspace"]).nullable()})),
  })),
});

/** The one sign-in this instance is configured for. Codex reporting another one is a refusal, never a fallback. */
type CodexProfile = {method: "subscription" | "workload_identity"} | {method: "api_key"; project: string; organization: string | undefined};
type CodexLogin = {
  status: "observed";
  subject: ProviderSubject;
  /** Asks the provider what Codex cannot report. Runs once per probe; execution only has to match the proved subject. */
  confirm?: (signal: AbortSignal, api: typeof fetch) => Promise<Unverified | undefined>;
};
type ChatgptIdentity = {userId: string; workspaceId: string};
type Rpc = Pick<CodexRpc, "request">;
type Unverified = Extract<ProviderSubjectObservation, {status: "unverified"}>;
const unverified = (reason: Unverified["reason"], message: string): Unverified => ({status: "unverified", reason, message});

/** The environment every Codex process of this instance runs in; a probe must not see another one. */
export function codexProcessEnvironment(provider: ProviderInstanceConfig): NodeJS.ProcessEnv {
  return {...process.env, ...provider.env, ...(provider.home ? {CODEX_HOME: provider.home} : {})};
}

function reference(...identity: string[]): string {
  return createHash("sha256").update(JSON.stringify(["hcp.provider-authentication.v1", "codex", "openai", ...identity])).digest("hex");
}

/** Decides the sign-in from the instance's own settings; one inherited from the runner's environment is a conflict. */
function readProfile(provider: ProviderInstanceConfig): CodexProfile | Unverified {
  const env = codexProcessEnvironment(provider);
  const conflict = overridingCredentials.find(name => env[name]);
  if (conflict) return unverified("conflicting_credentials", `${conflict} is set on this machine and can override the profile's login. Remove it, then restart the runner.`);
  const inherited = (name: string): boolean => process.env[name] !== undefined && provider.env[name] === undefined;
  const refuseInherited = (names: readonly string[]): Unverified | undefined => {
    const name = names.find(inherited);
    return name === undefined ? undefined
      : unverified("conflicting_credentials", `${name} is set for the whole runner and changes this profile's login. Set it on the profile instead, then restart the runner.`);
  };
  const markers = refuseInherited(workloadMarkers);
  if (markers) return markers;
  const project = provider.env.OPENAI_PROJECT;
  if (workloadMarkers.some(name => provider.env[name] !== undefined)) {
    if (project !== undefined)
      return unverified("conflicting_credentials", "This Codex profile sets both an API project and a workload identity. Use one profile for each.");
    return refuseInherited(workloadInputs) ?? {method: "workload_identity"};
  }
  if (project === undefined) return {method: "subscription"};
  if (!/^proj_[A-Za-z0-9_-]+$/.test(project))
    return unverified("unsupported", "OPENAI_PROJECT on this Codex profile is not an OpenAI project ID.");
  if (!provider.home) return unverified("isolation_unproved", "A Codex profile for an API project needs its own home folder.");
  return refuseInherited(["OPENAI_ORGANIZATION"]) ?? {method: "api_key", project, organization: provider.env.OPENAI_ORGANIZATION};
}

/**
 * Reads the login this process sends its model requests with. No login is refreshed. Only an API key is read
 * back, because Codex reports nothing else about it; it stays in memory.
 */
async function readLogin(rpc: Rpc, profile: CodexProfile, signal: AbortSignal): Promise<CodexLogin | Unverified> {
  const {authMethod} = statusSchema.parse(await rpc.request("getAuthStatus", {includeToken: false, refreshToken: false}, {signal}));
  if (authMethod === null) return unverified("unauthenticated", "Codex is signed out in this profile. Sign in, then refresh.");
  switch (profile.method) {
    case "subscription": {
      if (authMethod === "apikey")
        return unverified("unsupported", "To use this profile's API key for protected work, set OPENAI_PROJECT on the profile to the key's project.");
      if (authMethod !== "chatgpt" && authMethod !== "personalAccessToken")
        return unverified("unsupported", "Codex reports a verifiable account only for a ChatGPT sign-in, a Codex access token, an API project key or a workload identity.");
      const identity = await readChatgptIdentity(rpc, signal);
      if ("status" in identity) return identity;
      // OpenAI names the one member an access token belongs to, and Codex neither refreshes nor reloads it in a
      // running process. A browser sign-in is reloaded, so its workspace must rule out another member, also in
      // the process that runs the model: both kinds of sign-in give the same person the same subject.
      if (authMethod === "chatgpt") {
        const refused = await checkIsolation(rpc, identity, signal);
        if (refused) return refused;
      }
      return {status: "observed", subject: chatgptSubject("subscription", identity)};
    }
    case "workload_identity": {
      if (authMethod === "apikey")
        return unverified("unsupported", "This workload identity maps to an API service account, which Codex does not report. Map it to a ChatGPT workspace.");
      if (authMethod !== "chatgptAuthTokens")
        return unverified("unsupported", "This Codex release did not use the profile's workload identity. Update Codex.");
      const identity = await readChatgptIdentity(rpc, signal);
      if ("status" in identity) return identity;
      // Codex pins the first account and user of a workload identity for the life of the process, so a
      // shared workspace needs no isolation check here.
      return {status: "observed", subject: chatgptSubject("workload_identity", identity)};
    }
    case "api_key": {
      if (authMethod !== "apikey")
        return unverified("conflicting_credentials", "This Codex profile names an API project but is not signed in with an API key.");
      const key = statusSchema.parse(await rpc.request("getAuthStatus", {includeToken: true, refreshToken: false}, {signal}));
      if (key.authMethod !== "apikey" || !key.authToken)
        return unverified("probe_failed", "Codex did not confirm the API key it uses. Refresh to check it again.");
      const apiKey = key.authToken;
      return {status: "observed", subject: {method: "api_key", identity_scope: reference("api_project", profile.project),
        verified_subject_ref: createHmac("sha256", apiKey).update(reference("api_key", profile.project)).digest("hex")},
        confirm: (signal, api) => checkApiProject(apiKey, profile.project, profile.organization, signal, api)};
    }
  }
}

function chatgptSubject(method: "subscription" | "workload_identity", {userId, workspaceId}: ChatgptIdentity): ProviderSubject {
  return {method, identity_scope: reference("workspace", workspaceId), verified_subject_ref: reference("user", workspaceId, userId)};
}

/** Codex learns the workspace from an authenticated provider request, so this is more than a decoded token. */
async function readChatgptIdentity(rpc: Rpc, signal: AbortSignal): Promise<ChatgptIdentity | Unverified> {
  const {account, requiresOpenaiAuth, userId, workspaceRouting} = accountSchema.parse(await rpc.request("account/read", {refreshToken: false}, {signal}));
  if (userId === undefined || workspaceRouting === undefined)
    return unverified("unsupported", "This Codex release does not report the signed-in account. Update Codex.");
  if (account?.type !== "chatgpt" || !requiresOpenaiAuth)
    return unverified("unsupported", "This Codex profile does not send its requests with the ChatGPT sign-in.");
  if (userId === null || workspaceRouting === null)
    return unverified("probe_failed", "Codex could not confirm the signed-in account. Check the connection, then refresh.");
  return {userId, workspaceId: workspaceRouting.chatgptAccountId};
}

/**
 * OpenAI accepts the key for its project and refuses it for another. Codex sends the same project header with
 * every model request, so OpenAI keeps enforcing the pair during execution. Listing models is not billed.
 */
async function checkApiProject(apiKey: string, project: string, organization: string | undefined, signal: AbortSignal,
  api: typeof fetch): Promise<Unverified | undefined> {
  const listModels = async (requestedProject: string): Promise<{status: number; code: string | undefined}> => {
    const response = await api(`${API_BASE_URL}/models`, {redirect: "error", signal, headers: {Authorization: `Bearer ${apiKey}`,
      "OpenAI-Project": requestedProject, ...(organization ? {"OpenAI-Organization": organization} : {})}});
    const error = apiErrorSchema.safeParse(await response.json());
    return {status: response.status, code: error.data?.error.code ?? undefined};
  };
  let own: Awaited<ReturnType<typeof listModels>>, control: typeof own;
  try {
    [own, control] = await Promise.all([listModels(project), listModels(CONTROL_PROJECT)]);
  } catch (error: unknown) {
    signal.throwIfAborted();
    // Fetch reports network and header failures as TypeError and a non-JSON answer as SyntaxError. Their text can quote the key.
    if (error instanceof TypeError || error instanceof SyntaxError)
      return unverified("probe_failed", "OpenAI did not confirm the API key. Check the connection, then refresh.");
    throw error;
  }
  if (own.code === "mismatched_project")
    return unverified("conflicting_credentials", "The API key belongs to another project than OPENAI_PROJECT on this Codex profile.");
  if (own.status === 401) return unverified("unauthenticated", "OpenAI refused this profile's API key. Sign in with a valid key, then refresh.");
  if (own.status === 403) return unverified("probe_failed", "OpenAI did not let this API key list models, so it cannot be confirmed. Allow the key to read models.");
  if (own.status !== 200 || control.status === 429 || control.status >= 500)
    return unverified("probe_failed", "OpenAI could not confirm the API key now. Refresh to check it again.");
  if (control.code !== "mismatched_project")
    return unverified("isolation_unproved", "OpenAI did not limit this API key to one project. Use a project or service account key.");
  return undefined;
}

/** A custom address could answer for another account, so protected work uses OpenAI's own addresses only. */
function checkRoute(config: unknown, method: ProviderSubject["method"]): Unverified | undefined {
  const {openai_base_url, chatgpt_base_url} = routeSchema.parse(config);
  const modelRoute = openai_base_url == null || method === "api_key" && openai_base_url.replace(/\/+$/, "") === API_BASE_URL;
  const accountRoute = chatgpt_base_url == null || ["https://chatgpt.com", "https://chat.openai.com"].some(origin =>
    chatgpt_base_url === origin || chatgpt_base_url.startsWith(`${origin}/`));
  return modelRoute && accountRoute ? undefined
    : unverified("unsupported", "This Codex profile sends requests to a custom address, so its account cannot be proved. Remove the custom base URL.");
}

/**
 * Codex reloads its stored login after a token refresh or a 401 when the workspace matches, without comparing
 * the user. Only a personal workspace belongs to one user, so only there can a running process not change account.
 */
async function checkIsolation(rpc: Rpc, login: ChatgptIdentity, signal: AbortSignal): Promise<Unverified | undefined> {
  for (const refreshWorkspaceMetadata of [false, true]) {
    let listed: z.infer<typeof sessionsSchema>;
    try {
      listed = sessionsSchema.parse(await rpc.request("accountSession/list", {refreshWorkspaceMetadata}, {signal}));
    } catch (error: unknown) {
      if (error instanceof CodexRpcRequestError && unknownMethodCodes.includes(error.nativeCode))
        return unverified("unsupported", "This Codex release does not report the signed-in workspace. Update Codex.");
      throw error;
    }
    const active = listed.sessions.find(session => session.sessionId === listed.activeSessionId);
    if (active && (active.userId !== null && active.userId !== login.userId
      || active.selectedWorkspaceAccountId !== null && active.selectedWorkspaceAccountId !== login.workspaceId))
      return unverified("probe_failed", "The Codex sign-in changed while it was being checked. Refresh to check it again.");
    const kind = active?.workspaces.find(workspace => workspace.accountId === login.workspaceId)?.kind;
    if (kind === "personal") return undefined;
    if (kind === "workspace")
      return unverified("isolation_unproved", "Codex cannot keep a running session on one person's login inside a shared ChatGPT workspace. Sign in with a Codex access token (codex login --with-access-token), or use a personal workspace.");
  }
  return unverified("probe_failed", "Codex could not confirm the type of the signed-in workspace. Refresh to check it again.");
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

/** Identifies a login store by location and file identity; its contents are never opened. */
async function credentialStore(provider: ProviderInstanceConfig): Promise<{home: string; file: string | undefined}> {
  const env = codexProcessEnvironment(provider);
  const configured = resolve(env.CODEX_HOME || join(env.HOME || homedir(), ".codex"));
  const home = await realpath(configured).catch((error: unknown) => {if (isMissing(error)) return configured; throw error;});
  // Codex can keep the login in the system keychain, where it is keyed by the home and no file exists.
  const file = await stat(join(home, "auth.json"), {bigint: true}).then(value => `${value.dev}:${value.ino}`,
    (error: unknown) => {if (isMissing(error)) return undefined; throw error;});
  return {home, file};
}

async function sharesCredentialStore(provider: ProviderInstanceConfig, peers: readonly ProviderInstanceConfig[]): Promise<boolean> {
  const [own, ...others] = await Promise.all([provider, ...peers].map(credentialStore));
  return others.some(other => other.home === own!.home || other.file !== undefined && other.file === own!.file);
}

/** Observes the login from a fresh app-server in the instance's own environment. Sends no model request. */
export async function observeCodexAuthentication(provider: ProviderInstanceConfig, peers: readonly ProviderInstanceConfig[],
  signal: AbortSignal, api: typeof fetch = fetch): Promise<ProviderSubjectObservation> {
  const profile = readProfile(provider);
  if ("status" in profile) return profile;
  if (await sharesCredentialStore(provider, peers))
    return unverified("isolation_unproved", "Another Codex profile on this machine uses the same login. Give each profile its own home folder.");
  signal.throwIfAborted();
  const rpc = new CodexRpc(provider.executable_path ?? "codex", homedir(), codexProcessEnvironment(provider));
  try {
    await rpc.request("initialize", {clientInfo: {name: "hcp-runner", version: "0.0.0"}, capabilities: {experimentalApi: true}}, {signal});
    rpc.notify("initialized");
    const login = await readLogin(rpc, profile, signal);
    if (login.status === "unverified") return login;
    const {config} = z.object({config: z.unknown()}).parse(await rpc.request("config/read", {cwd: homedir(), includeLayers: false}, {signal}));
    return checkRoute(config, profile.method) ?? await login.confirm?.(signal, api) ?? {status: "observed", subject: login.subject};
  } finally {await rpc.process.stop();}
}

function refusal({reason, message}: Unverified): ProviderAuthenticationError {
  return new ProviderAuthenticationError(reason === "unsupported" ? "unsupported" : "unverified", message);
}

/** Refuses a conversation whose effective configuration, including its folder's, leaves OpenAI's own addresses. */
export function verifyCodexRoute(config: unknown, required: ProviderSubject): void {
  const refused = checkRoute(config, required.method);
  if (refused) throw refusal(refused);
}

/** Proves that this exact app-server runs with the required login. */
export async function verifyCodexExecution(rpc: Rpc, provider: ProviderInstanceConfig, required: ProviderSubject): Promise<void> {
  const profile = readProfile(provider);
  if ("status" in profile) throw refusal(profile);
  const login = await readLogin(rpc, profile, AbortSignal.timeout(VERIFY_DEADLINE_MS));
  if (login.status === "unverified") throw refusal(login);
  if (!sameProviderSubject(login.subject, required))
    throw new ProviderAuthenticationError("binding_changed", "Codex started with a different login than this session requires.");
}

/** Ends the process as soon as it reports a login other than the required one. Lasts as long as the process. */
export function watchCodexExecution(rpc: CodexRpc, provider: ProviderInstanceConfig, required: ProviderSubject): void {
  rpc.observeNotifications(message => {
    if (message.method !== "account/updated") return;
    // Sent once per process, when routing discovery finishes for the login that was already verified.
    if (z.object({reason: z.literal("workspaceRoutingReady")}).safeParse(message.params).success) return;
    void verifyCodexExecution(rpc, provider, required).catch((error: unknown) => rpc.retire(error instanceof Error ? error
      : new HarnessAdapterError("provider_authentication_unverified", "Codex could not confirm its login.")));
  });
}
