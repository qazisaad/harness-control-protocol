import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PROVIDER_RELEASES,
  describeProviderReleases,
  describeRunnableReleases,
  providerHasFeature,
  providerSupport,
  type ProviderSupportClass,
} from "./provider-releases.js";

test("every tested install release and feature release is supported", () => {
  for (const entry of Object.values(PROVIDER_RELEASES)) {
    const line = entry.agent === "codex" ? `codex-cli ${entry.version}` : entry.version;
    assert.equal(providerSupport(entry.agent, line), "supported", `${entry.agent} installs ${entry.version}`);
    for (const release of Object.values(entry.features)) {
      assert.equal(providerSupport(entry.agent, entry.agent === "codex" ? `codex-cli ${release}` : release), "supported");
    }
  }
});

test("every release from the oldest verified one onward is supported until an observed protocol replacement", () => {
  const cases: Array<[keyof typeof PROVIDER_RELEASES, string | undefined, ProviderSupportClass]> = [
    ["codex", "codex-cli 0.160.0", "supported"],
    ["codex", "codex-cli 0.161.0", "supported"],
    ["codex", "codex-cli 0.161.0-alpha", "supported"],
    ["codex", "codex-cli 0.172.0", "supported"],
    ["codex", "codex-cli 1.4.0", "supported"],
    ["codex", "codex-cli 0.159.9", "graceful"],
    ["codex", "0.161.0", "graceful"],
    ["codex", undefined, "graceful"],
    ["opencode", "1.18.34", "supported"],
    ["opencode", "opencode 1.18.34", "supported"],
    ["opencode", "opencode v1.99.0", "supported"],
    ["opencode", "1.18.34-beta.1", "supported"],
    // OpenCode 2 serves a new `/api` protocol this adapter does not implement yet.
    ["opencode", "opencode v2.4.2", "unsupported"],
    ["opencode", "1.18.33", "graceful"],
    ["opencode", "1.3.15", "graceful"],
    ["opencode", "1.3.15-beta", "graceful"],
    ["opencode", "1.3.14", "unsupported"],
    ["opencode", undefined, "unsupported"],
    ["claude", "2.1.289 (Claude Code)", "supported"],
    ["claude", undefined, "supported"],
  ];
  for (const [agent, line, expected] of cases) assert.equal(providerSupport(agent, line), expected, `${agent} ${line}`);
  assert.equal(providerHasFeature("codex", "codex_goal_mutation_origins", "codex-cli 0.161.0"), true);
  assert.equal(providerHasFeature("codex", "codex_goal_mutation_origins", "codex-cli 0.172.0"), true);
  assert.equal(providerHasFeature("codex", "codex_goal_mutation_origins", "codex-cli 0.160.1"), false);
  assert.equal(providerHasFeature("codex", "codex_goal_mutation_origins", undefined), false);
});

test("release descriptions read as plain language for messages and docs", () => {
  assert.equal(describeProviderReleases("codex", "supported"), "0.160.0 or newer");
  assert.equal(describeProviderReleases("codex", "graceful"), "any other release");
  assert.equal(describeProviderReleases("opencode", "graceful", release => `\`${release}\``), "`1.3.15` or newer, below `1.18.34`");
  assert.equal(describeProviderReleases("opencode", "supported"), "1.18.34 or newer, below 2.0.0");
  assert.equal(describeRunnableReleases("opencode"), "1.3.15 or newer, below 2.0.0");
  assert.equal(describeRunnableReleases("codex"), "any");
  assert.equal(describeProviderReleases("claude", "unsupported"), "none");
});

/**
 * Coding-agent releases belong to the manifest above. A release typed into adapter or runner code is
 * a second gate that drifts when the manifest changes, as `=== "codex-cli 0.161.0"` once did.
 * Comments may cite the release whose behaviour they describe; only string literals are scanned.
 */
const ALLOWED_RELEASE_LITERALS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  // HCP's own client identity in JSON-RPC/MCP `initialize`, not a coding-agent release.
  { pattern: /(?:clientInfo|ManagedMcpSdkClient|McpServer|name: `?["'`][^"'`]*["'`]`?,)\s*.*version: ["'`][\d.]+(?:-mock)?["'`]/, reason: "client identity" },
  { pattern: /\{\s*name: [^}]*version: ["'`][\d.]+["'`]\s*\}/, reason: "client identity" },
  { pattern: /^\s*version: "0\.0\.0-mock",$/, reason: "mock provider" },
  // A persisted account-binding hash input; changing it would orphan existing controlled bindings.
  { pattern: /contract: "opencode-1\.18\.34-controlled-v1"/, reason: "persisted binding identity" },
];

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  }));
  return nested.flat();
}

test("runner code reads coding-agent releases only from the provider manifest", async () => {
  const sourceRoot = fileURLToPath(new URL("..", import.meta.url));
  const manifest = fileURLToPath(new URL("./provider-releases.ts", import.meta.url));
  const findings: string[] = [];
  for (const file of await sourceFiles(sourceRoot)) {
    if (file === manifest) continue;
    const lines = (await readFile(file, "utf8")).split("\n");
    lines.forEach((line, index) => {
      const code = line.trim().startsWith("//") || line.trim().startsWith("*") ? "" : line.replace(/\s\/\/.*$/, "");
      const literals = code.match(/(["'`])(?:(?!\1)[^\\]|\\.)*?\b\d+\.\d+\.\d+\b(?:(?!\1)[^\\]|\\.)*?\1/g) ?? [];
      const releases = literals.filter(literal => !/\b127\.0\.0\.1\b/.test(literal));
      if (releases.length && !ALLOWED_RELEASE_LITERALS.some(({ pattern }) => pattern.test(code)))
        findings.push(`${relative(sourceRoot, file)}:${index + 1}: ${releases.join(", ")}`);
    });
  }
  assert.deepEqual(findings, [], "Declare coding-agent releases in harnesses/provider-releases.ts");
});
