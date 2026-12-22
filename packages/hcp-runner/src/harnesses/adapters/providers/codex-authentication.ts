import {createHash} from "node:crypto";
import {realpath, stat} from "node:fs/promises";
import {homedir} from "node:os";
import {join, resolve} from "node:path";
import {z} from "zod";
import type {ProviderInstanceConfig} from "../../../config/index.js";
import {HarnessAdapterError, ProviderAuthenticationError, sameProviderSubject, type ProviderSubject, type ProviderSubjectObservation} from "../types.js";
import {CodexRpc, CodexRpcRequestError} from "./codex-rpc.js";

/** Codex uses these instead of the profile's stored login, so the profile no longer identifies the account. */
const overridingCredentials = ["CODEX_ACCESS_TOKEN", "CODEX_API_KEY"] as const;
/** The app-server answers an unknown method with one of these, depending on its release. */
const unknownMethodCodes: readonly (number | undefined)[] = [-32600, -32601];
const VERIFY_DEADLINE_MS = 20_000;

const statusSchema = z.object({authMethod: z.string().nullable()});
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

type CodexLogin = {status: "observed"; subject: ProviderSubject; userId: string; workspaceId: string};
type Unverified = Extract<ProviderSubjectObservation, {status: "unverified"}>;
const unverified = (reason: Unverified["reason"], message: string): Unverified => ({status: "unverified", reason, message});

/** The environment every Codex process of this instance runs in; a probe must not see another one. */
export function codexProcessEnvironment(provider: ProviderInstanceConfig): NodeJS.ProcessEnv {
  return {...process.env, ...provider.env, ...(provider.home ? {CODEX_HOME: provider.home} : {})};
}

function reference(...identity: string[]): string {
  return createHash("sha256").update(JSON.stringify(["hcp.provider-authentication.v1", "codex", "openai", ...identity])).digest("hex");
}

/** Reads the login this process sends its model requests with. No token is requested and no login is refreshed. */
async function readLogin(rpc: Pick<CodexRpc, "request">, signal: AbortSignal): Promise<CodexLogin | Unverified> {
  const {authMethod} = statusSchema.parse(await rpc.request("getAuthStatus", {includeToken: false, refreshToken: false}, {signal}));
  if (authMethod === null) return unverified("unauthenticated", "Codex is signed out in this profile. Sign in, then refresh.");
  if (authMethod !== "chatgpt")
    return unverified("unsupported", "Codex reports a verifiable account only for a ChatGPT sign-in.");
  const {account, requiresOpenaiAuth, userId, workspaceRouting} = accountSchema.parse(await rpc.request("account/read", {refreshToken: false}, {signal}));
  if (userId === undefined || workspaceRouting === undefined)
    return unverified("unsupported", "This Codex release does not report the signed-in account. Update Codex.");
  if (account?.type !== "chatgpt" || !requiresOpenaiAuth)
    return unverified("unsupported", "This Codex profile does not send its requests with the ChatGPT sign-in.");
  if (userId === null || workspaceRouting === null)
    return unverified("probe_failed", "Codex could not confirm the signed-in account. Check the connection, then refresh.");
  const workspaceId = workspaceRouting.chatgptAccountId;
  return {status: "observed", userId, workspaceId,
    subject: {method: "subscription", identity_scope: reference("workspace", workspaceId), verified_subject_ref: reference("user", workspaceId, userId)}};
}

/**
 * Codex reloads its stored login after a token refresh or a 401 when the workspace matches, without comparing
 * the user. Only a personal workspace belongs to one user, so only there can a running process not change account.
 */
async function checkIsolation(rpc: Pick<CodexRpc, "request">, login: CodexLogin, signal: AbortSignal): Promise<Unverified | undefined> {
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
      return unverified("isolation_unproved", "Codex cannot keep a running session on one person's login inside a shared ChatGPT workspace. Use a personal workspace.");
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
  signal: AbortSignal): Promise<ProviderSubjectObservation> {
  const env = codexProcessEnvironment(provider);
  const conflict = overridingCredentials.find(name => env[name]);
  if (conflict) return unverified("conflicting_credentials", `${conflict} is set on this machine and can override the profile's login. Remove it, then restart the runner.`);
  if (await sharesCredentialStore(provider, peers))
    return unverified("isolation_unproved", "Another Codex profile on this machine uses the same login. Give each profile its own home folder.");
  signal.throwIfAborted();
  const rpc = new CodexRpc(provider.executable_path ?? "codex", homedir(), env);
  try {
    await rpc.request("initialize", {clientInfo: {name: "hcp-runner", version: "0.0.0"}, capabilities: {experimentalApi: true}}, {signal});
    rpc.notify("initialized");
    const login = await readLogin(rpc, signal);
    if (login.status === "unverified") return login;
    return await checkIsolation(rpc, login, signal) ?? {status: "observed", subject: login.subject};
  } finally {await rpc.process.stop();}
}

/** Proves that this exact app-server runs with the required login. */
export async function verifyCodexExecution(rpc: Pick<CodexRpc, "request">, required: ProviderSubject): Promise<void> {
  const login = await readLogin(rpc, AbortSignal.timeout(VERIFY_DEADLINE_MS));
  if (login.status === "unverified")
    throw new ProviderAuthenticationError(login.reason === "unsupported" ? "unsupported" : "unverified", login.message);
  if (!sameProviderSubject(login.subject, required))
    throw new ProviderAuthenticationError("binding_changed", "Codex started with a different login than this session requires.");
}

/** Ends the process as soon as it reports a login other than the required one. Lasts as long as the process. */
export function watchCodexExecution(rpc: CodexRpc, required: ProviderSubject): void {
  rpc.observeNotifications(message => {
    if (message.method !== "account/updated") return;
    // Sent once per process, when routing discovery finishes for the login that was already verified.
    if (z.object({reason: z.literal("workspaceRoutingReady")}).safeParse(message.params).success) return;
    void verifyCodexExecution(rpc, required).catch((error: unknown) => rpc.retire(error instanceof Error ? error
      : new HarnessAdapterError("provider_authentication_unverified", "Codex could not confirm its login.")));
  });
}
