import type {ProviderInstanceConfig} from "../../../config/index.js";
import type {ProviderSubjectObservation} from "../types.js";

/** `agy` reads AGY_ADC_AUTH as a Go boolean and treats any other text as off. */
const enabledFlags: readonly string[] = ["1", "t", "T", "true", "True", "TRUE"];
const disabledFlags: readonly string[] = ["", "0", "f", "F", "false", "False", "FALSE"];

/** The environment every `agy` process of this instance runs in; a probe must not see another one. */
export function antigravityProcessEnvironment(provider: ProviderInstanceConfig): NodeJS.ProcessEnv {
  return {...process.env, ...provider.env};
}

/** Google Cloud application default credentials, which also carry service accounts and workload identity federation. */
export function usesApplicationDefaultCredentials(provider: ProviderInstanceConfig): boolean {
  return enabledFlags.includes(antigravityProcessEnvironment(provider).AGY_ADC_AUTH ?? "");
}

/** A sign-in setting that `agy` would ignore without an error, running on the machine's Google account instead. */
export function antigravitySignInProblem(provider: ProviderInstanceConfig): string | undefined {
  const flag = antigravityProcessEnvironment(provider).AGY_ADC_AUTH ?? "";
  if (enabledFlags.includes(flag)) return undefined;
  if (disabledFlags.includes(flag)) {
    // A credential file explicitly assigned to this profile signals workload intent.
    // An unrelated application can also set this variable globally on the host.
    if (provider.env?.GOOGLE_APPLICATION_CREDENTIALS)
      return "Set AGY_ADC_AUTH=true to use this profile's GOOGLE_APPLICATION_CREDENTIALS or remove the file setting for personal sign-in.";
    return undefined;
  }
  return "AGY_ADC_AUTH must be 'true' or 'false'. Antigravity ignores other values and uses this machine's Google sign-in.";
}

/**
 * No `agy` sign-in can be bound to a session (checked with 1.6.2), so this reports why and never a subject:
 * - A Google sign-in is stored once per operating-system user. A new, empty `--gemini-dir` is already signed in,
 *   and another process can replace the login.
 * - `agy acp` reports the subscription tier but no account, for any sign-in method. `agy login --status` names an
 *   email, but for its own process, and an email is not a stable subject.
 * Forcing file storage or simulating SSH to split the login is not a supported way to run `agy`.
 */
export function observeAntigravityAuthentication(provider: ProviderInstanceConfig): Extract<ProviderSubjectObservation, {status: "unverified"}> {
  const unsupported = (message: string) => ({status: "unverified", reason: "unsupported", message} as const);
  if (usesApplicationDefaultCredentials(provider))
    return unsupported("Antigravity does not report which Google Cloud identity a session uses, so this profile cannot be tied to one account.");
  const shared = "Antigravity shares one Google sign-in between profiles of this operating-system user and does not report which account a session uses.";
  return unsupported(antigravityProcessEnvironment(provider).GOOGLE_APPLICATION_CREDENTIALS
    ? `${shared} GOOGLE_APPLICATION_CREDENTIALS is not used for sign-in unless AGY_ADC_AUTH is 'true'.` : shared);
}
