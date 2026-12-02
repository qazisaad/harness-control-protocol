import { HCP_PROVIDER_SETUP_AGENTS, type HcpProviderSetupAgent } from "@harness-control/protocol";

/**
 * The one manifest of coding-agent releases this runner knows: the official npm package, the binary,
 * the tested release setup installs, and how every other release is treated. Adapter version gates,
 * the CLI, remote setup, capability snapshots and the generated provider docs all read it, so a new
 * verified release is one edit here. It ships inside the runner: a release only becomes `supported`
 * after its native protocol is verified against this adapter code, so a remote copy could not safely
 * promote one without a runner release anyway.
 */

/** How this runner treats an installed coding-agent release. */
export type ProviderSupportClass =
  /** Verified against this adapter: the probe publishes the release's execution profiles. */
  | "supported"
  /** Runs basic native turns; the probe publishes no execution profiles. */
  | "graceful"
  /** The probe reports the agent unavailable and launches are refused. */
  | "unsupported";

/** A rule for releases; the first matching rule of a manifest entry wins. */
export type ProviderReleaseRule =
  | { status: ProviderSupportClass; exact: readonly [string, ...string[]] }
  /** `from` inclusive, `below` exclusive, compared on the numeric `x.y.z` core (prereleases included). */
  | { status: ProviderSupportClass; from: string; below: string };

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
  /** Releases that provide each feature; each must be `supported`. */
  features: Partial<Record<ProviderReleaseFeature, readonly string[]>>;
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
    // Each retained app-server profile release is verified individually; other releases run basic turns.
    rules: [{ status: "supported", exact: ["0.160.0", "0.160.1", "0.161.0"] }],
    otherwise: "graceful",
    // 0.161.0 attributes native goal mutations to their origin.
    features: { codex_goal_mutation_origins: ["0.161.0"] },
  },
  opencode: {
    agent: "opencode", displayName: "OpenCode", npmPackage: "opencode-ai", binary: "opencode",
    version: "1.18.34",
    versionPattern: /^(?:opencode\s+)?(\d+\.\d+\.\d+(?:[-+]\S+)?)$/,
    rules: [
      // The only release verified for controlled configuration and interactive permissions.
      { status: "supported", exact: ["1.18.34"] },
      // The oldest release of the HTTP/SSE contract this adapter implements, within its major version.
      { status: "graceful", from: "1.3.15", below: "2.0.0" },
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
  if ("exact" in rule) return rule.exact.includes(release);
  const core = releaseCore(release);
  return !!core && compareCores(core, releaseCore(rule.from)!) >= 0 && compareCores(core, releaseCore(rule.below)!) < 0;
}

function classify(entry: ProviderRelease, release: string | undefined): ProviderSupportClass {
  if (release === undefined) return entry.otherwise;
  return entry.rules.find(rule => ruleMatches(rule, release))?.status ?? entry.otherwise;
}

/** The release an agent's `--version` line reports, by that agent's own version format. */
export function providerRelease(agent: HcpProviderSetupAgent, versionLine: string | undefined): string | undefined {
  return PROVIDER_RELEASES[agent].versionPattern.exec(versionLine ?? "")?.[1];
}

/** Version compatibility policy: strict exact-version pinning (default) or minimum-compatible within major version. */
export type ProviderVersionPolicy = "strict_pinned" | "minimum_compatible";

function minimumSupportedCore(entry: ProviderRelease): [number, number, number] | undefined {
  const candidates: Array<[number, number, number]> = [];
  const defaultCore = releaseCore(entry.version);
  if (defaultCore) candidates.push(defaultCore);
  for (const rule of entry.rules) {
    if (rule.status !== "supported") continue;
    if ("exact" in rule) {
      for (const version of rule.exact) {
        const core = releaseCore(version);
        if (core) candidates.push(core);
      }
    } else {
      const core = releaseCore(rule.from);
      if (core) candidates.push(core);
    }
  }
  if (!candidates.length) return undefined;
  return candidates.reduce((min, cur) => (compareCores(cur, min) < 0 ? cur : min));
}

/** How this runner treats the release an agent's `--version` line reports. */
export function providerSupport(
  agent: HcpProviderSetupAgent,
  versionLine: string | undefined,
  policy: ProviderVersionPolicy = "strict_pinned",
): ProviderSupportClass {
  const entry = PROVIDER_RELEASES[agent];
  const release = providerRelease(agent, versionLine);
  const strict = classify(entry, release);
  if (policy === "strict_pinned" || strict === "supported" || release === undefined) return strict;
  const core = releaseCore(release);
  const minimum = minimumSupportedCore(entry);
  if (core && minimum && core[0] === minimum[0] && compareCores(core, minimum) >= 0) {
    return "supported";
  }
  return strict;
}

/** Whether the reported release provides a native feature only some supported releases have. */
export function providerHasFeature(agent: HcpProviderSetupAgent, feature: ProviderReleaseFeature, versionLine: string | undefined): boolean {
  const release = providerRelease(agent, versionLine);
  return release !== undefined && (PROVIDER_RELEASES[agent].features[feature] ?? []).includes(release);
}

/** Plain-language releases a rule covers, e.g. `0.160.0, 0.160.1 or 0.161.0` or `1.3.15 or newer, below 2.0.0`. */
export function describeReleaseRule(rule: ProviderReleaseRule, quote: (release: string) => string = release => release): string {
  if ("from" in rule) return `${quote(rule.from)} or newer, below ${quote(rule.below)}`;
  const quoted = rule.exact.map(quote);
  return quoted.length === 1 ? quoted[0]! : `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}`;
}

/** The releases an agent's manifest entry gives one class, described for messages and docs. */
export function describeProviderReleases(agent: HcpProviderSetupAgent, status: ProviderSupportClass,
  quote?: (release: string) => string): string {
  const entry = PROVIDER_RELEASES[agent];
  const rules = entry.rules.filter(rule => rule.status === status);
  if (!rules.length) return entry.otherwise === status ? "any" : "none";
  const described = rules.map(rule => describeReleaseRule(rule, quote)).join("; ");
  return entry.otherwise === status ? `${described}; any other release` : described;
}
