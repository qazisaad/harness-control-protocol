// Refusals of the real Codex app-server and the real OpenAI endpoint, in throwaway homes with a made-up key.
// It never reads a real login and sends no model request. Run: npx tsx scripts/check-codex-authentication-live.mjs
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ProviderInstanceConfigSchema} from "../packages/hcp-runner/src/config/index.ts";
import {observeCodexAuthentication} from "../packages/hcp-runner/src/harnesses/adapters/providers/codex-authentication.ts";

const KEY = "sk-svcacct-hcp-synthetic-not-a-key";
const project = {OPENAI_PROJECT: "proj_hcpsynthetic"};

async function check(name, expected, {env = {}, config = "", signIn = true}) {
  const home = await mkdtemp(join(tmpdir(), "hcp-codex-live-"));
  try {
    // A file store keeps the made-up key out of the system keychain.
    await writeFile(join(home, "config.toml"), `cli_auth_credentials_store = "file"\n${config}`);
    if (signIn) {
      const login = spawnSync("codex", ["login", "--with-api-key"], {env: {...process.env, CODEX_HOME: home}, input: KEY, encoding: "utf8"});
      assert.equal(login.status, 0, "codex login --with-api-key");
    }
    const provider = ProviderInstanceConfigSchema.parse({id: "live", driver_kind: "codex", home, env});
    const observed = await observeCodexAuthentication(provider, [], AbortSignal.timeout(20_000))
      // The runner's authority reports a Codex process that stopped as probe_failed.
      .catch(error => ({status: "unverified", reason: error.code, message: ""}));
    assert.equal(JSON.stringify(observed).includes(KEY), false);
    assert.deepEqual([observed.status, observed.reason], ["unverified", expected], name);
    console.log(JSON.stringify({check: name, reason: observed.reason}));
  } finally {await rm(home, {recursive: true, force: true});}
}

await Promise.all([
  check("OpenAI refuses the key Codex holds", "unauthenticated", {env: project}),
  check("API key without a project", "unsupported", {}),
  check("access token sent to another identity address", "conflicting_credentials", {env: {CODEX_AUTHAPI_BASE_URL: "http://127.0.0.1:9"}}),
  check("signed out", "unauthenticated", {env: project, signIn: false}),
  check("custom model address", "unsupported", {env: project, config: 'openai_base_url = "http://127.0.0.1:9/v1"\n'}),
  check("incomplete workload identity does not use the stored key", "codex_process_closed", {env: {OPENAI_FEDERATION_RULE_ID: "synthetic"}}),
  check("missing workload token does not use the stored key", "codex_process_closed",
    {env: {OPENAI_FEDERATION_RULE_ID: "synthetic", OPENAI_IDENTITY_TOKEN_FILE: "/nonexistent/hcp-token"}}),
]);
