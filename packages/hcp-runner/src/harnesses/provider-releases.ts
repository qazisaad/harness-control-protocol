import { HCP_PROVIDER_SETUP_AGENTS, type HcpProviderSetupAgent } from "@harness-control/protocol";

/**
 * The one manifest of coding-agent releases this runner knows: the official npm package, the binary,
 * the tested release setup installs, and how every other release is treated. Adapter version gates,
 * the CLI, remote setup, capability snapshots and the generated provider docs all read it.
 *
 * Gates are minimum releases, never allow-lists. Coding agents ship weekly and keep their native
 * protocols backward compatible, so every release from the oldest verified one onward gets the full
 * adapter. A release that breaks something fails at its native boundary with a typed adapter error,
 * which is fixed in the adapter; untried releases are never refused. The only upper bound is a
 * replaced native protocol someone has observed, such as OpenCode 2's new server API, and it ends
 * when an adapter for that protocol ships.
 */

/** How this runner treats an installed coding-agent release. */
export type ProviderSupportClass =
  /** Verified against this adapter: the probe publishes the release's execution profiles. */
  | "supported"
  /** Runs basic native turns; the probe publishes no execution profiles. */
  | "graceful"
  /** The probe reports the agent unavailable and launches are refused. */
  | "unsupported";

/**
 * A rule for releases; the first matching rule of a manifest entry wins. `from` is inclusive and
 * `below` exclusive, compared on the numeric `x.y.z` core (prereleases included). Only a rule that
 * hands older releases a lesser class sets `below`.
 */
export type ProviderReleaseRule = { status: ProviderSupportClass; from: string; below?: string };

/** Native features only some supported releases provide. */
export type ProviderReleaseFeature = "codex_goal_mutation_origins";

export type ProviderRelease = {
  agent: HcpProviderSetupAgent;
  displayName: string;
  npmPackage: string;
  binary: string;
  /** The tested release `hcp-runner providers install` and remote setup install; always `supported`. */
  version: string;
  /** Extracts the release from the first `--version` line; a line it does not match is classed `otherwise`. */
  versionPattern: RegExp;
  rules: readonly ProviderReleaseRule[];
  /** The class of a release no rule matches, or of an unreadable version line. */
  otherwise: ProviderSupportClass;
  /** The first release that provides each feature; it must be `supported`. */
  features: Partial<Record<ProviderReleaseFeature, string>>;
};

/** Any `x.y.z` release inside a version line, e.g. `2.1.289 (Claude Code)` or `opencode v1.18.34`. */
const ANY_RELEASE_PATTERN = /(?:^|[^\d.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?![\d.])/;

export const PROVIDER_RELEASES: { readonly [Agent in HcpProviderSetupAgent]: ProviderRelease & { agent: Agent } } = {
  claude: {
    agent: "claude", displayName: "Claude Code", npmPackage: "@anthropic-ai/claude-code", binary: "claude",
    // Claude Code has no version gate; this is the release the native acceptance runs used.
    version: "2.1.289",
    versionPattern: ANY_RELEASE_PATTERN,
    rules: [], otherwise: "supported", features: {},
  },
  codex: {
    agent: "codex", displayName: "Codex", npmPackage: "@openai/codex", binary: "codex",
    version: "0.161.0",
    versionPattern: /^codex-cli (\S+)$/,
    // The first app-server release verified for retained profiles; older ones run basic turns.
    rules: [{ status: "supported", from: "0.160.0" }],
    otherwise: "graceful",
    // 0.161.0 first attributes native goal mutations to their origin.
    features: { codex_goal_mutation_origins: "0.161.0" },
  },
  opencode: {
    agent: "opencode", displayName: "OpenCode", npmPackage: "opencode-ai", binary: "opencode",
    version: "1.18.34",
    // `opencode v2.4.2`, `opencode 1.18.34` or a bare `1.18.34`.
    versionPattern: /^(?:opencode\s+)?v?(\d+\.\d+\.\d+(?:[-+]\S+)?)$/,
    rules: [
      // The first release verified for controlled configuration and interactive permissions. OpenCode
      // 2.0 replaced this HTTP/SSE server with a new `/api` server (new routes, event shapes and a
      // required password), which this adapter does not implement yet.
      { status: "supported", from: "1.18.34", below: "2.0.0" },
      // The oldest release of the HTTP/SSE contract this adapter implements.
      { status: "graceful", from: "1.3.15", below: "1.18.34" },
    ],
    otherwise: "unsupported",
    features: {},
  },
};

export function isProviderSetupAgent(driverKind: string): driverKind is HcpProviderSetupAgent {
  return (HCP_PROVIDER_SETUP_AGENTS as readonly string[]).includes(driverKind);
}

/** Extracts the release number from a probe's version line, e.g. `codex-cli 0.161.0` or `2.1.289 (Claude Code)`. */
export function reportedReleaseVersion(versionLine: string | undefined): string | undefined {
  return ANY_RELEASE_PATTERN.exec(versionLine ?? "")?.[1];
}

function releaseCore(release: string): [number, number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(release);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function compareCores(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < 3; index += 1) if (left[index] !== right[index]) return left[index]! - right[index]!;
  return 0;
}

function ruleMatches(rule: ProviderReleaseRule, release: string): boolean {
  const core = releaseCore(release);
  return !!core && compareCores(core, releaseCore(rule.from)!) >= 0
    && (rule.below === undefined || compareCores(core, releaseCore(rule.below)!) < 0);
}

function classify(entry: ProviderRelease, release: string | undefined): ProviderSupportClass {
  if (release === undefined) return entry.otherwise;
  return entry.rules.find(rule => ruleMatches(rule, release))?.status ?? entry.otherwise;
}

/** The release an agent's `--version` line reports, by that agent's own version format. */
export function providerRelease(agent: HcpProviderSetupAgent, versionLine: string | undefined): string | undefined {
  return PROVIDER_RELEASES[agent].versionPattern.exec(versionLine ?? "")?.[1];
}

/** How this runner treats the release an agent's `--version` line reports. */
export function providerSupport(agent: HcpProviderSetupAgent, versionLine: string | undefined): ProviderSupportClass {
  return classify(PROVIDER_RELEASES[agent], providerRelease(agent, versionLine));
}

/** Whether the reported release provides a native feature only some supported releases have. */
export function providerHasFeature(agent: HcpProviderSetupAgent, feature: ProviderReleaseFeature, versionLine: string | undefined): boolean {
  const core = releaseCore(providerRelease(agent, versionLine) ?? "");
  const first = PROVIDER_RELEASES[agent].features[feature];
  return !!core && first !== undefined && compareCores(core, releaseCore(first)!) >= 0;
}

/** Plain-language releases a rule covers, e.g. `0.160.0 or newer` or `1.3.15 or newer, below 1.18.34`. */
export function describeReleaseRule(rule: ProviderReleaseRule, quote: (release: string) => string = release => release): string {
  return rule.below === undefined ? `${quote(rule.from)} or newer` : `${quote(rule.from)} or newer, below ${quote(rule.below)}`;
}

/** The releases an agent's manifest entry gives one class, described for messages and docs. */
export function describeProviderReleases(agent: HcpProviderSetupAgent, status: ProviderSupportClass,
  quote?: (release: string) => string): string {
  const entry = PROVIDER_RELEASES[agent];
  const rules = entry.rules.filter(rule => rule.status === status);
  if (!rules.length) return entry.otherwise !== status ? "none" : entry.rules.length ? "any other release" : "any";
  const described = rules.map(rule => describeReleaseRule(rule, quote)).join("; ");
  return entry.otherwise === status ? `${described}; any other release` : described;
}

/**
 * Every release the adapter can run (any class but `unsupported`), as one span, e.g. `1.3.15 or
 * newer, below 2.0.0`. The manifest's runnable rules are contiguous, so their span is exact.
 */
export function describeRunnableReleases(agent: HcpProviderSetupAgent, quote?: (release: string) => string): string {
  const entry = PROVIDER_RELEASES[agent];
  if (entry.otherwise !== "unsupported") return "any";
  const runnable = entry.rules.filter(rule => rule.status !== "unsupported");
  if (!runnable.length) return "none";
  const from = runnable.reduce((low, rule) => compareCores(releaseCore(rule.from)!, releaseCore(low)!) < 0 ? rule.from : low, runnable[0]!.from);
  const bounds = runnable.map(rule => rule.below);
  const below = bounds.includes(undefined) ? undefined
    : bounds.reduce((high, bound) => compareCores(releaseCore(bound!)!, releaseCore(high!)!) > 0 ? bound : high);
  return describeReleaseRule({status: "supported", from, ...(below ? {below} : {})}, quote);
}
