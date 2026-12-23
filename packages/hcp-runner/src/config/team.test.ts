import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, rm, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseConnectOptions } from "../connect.js";
import { dockerArgs, teamConfig } from "../team.js";

const args = ["ws://localhost:8000/hcp/runner", "--connection", "c".repeat(32), "--restricted-export"];
test("Docker team setup persists only the named volume and never maps a host path", () => {
  const cmd = dockerArgs(parseConnectOptions(args), "0.15.2");
  assert.match(cmd[cmd.indexOf("--volume") + 1]!, /^hcp-team-[a-f0-9]{20}:\/home\/node$/);
  assert.equal(cmd.filter((arg) => arg === "--volume").length, 1);
  assert.ok(cmd.includes("--cap-drop=ALL") && cmd.includes("--package=@harness-control/runner@0.15.2"));
  assert.ok(!cmd.includes("--privileged") && !cmd.includes("--mount"));
  assert.throws(() => parseConnectOptions([...args.slice(0, 2), "invalid"]));
});
test(
  "a team setup selects two dedicated profiles, keeps the installation and never exports personal settings",
  { skip: process.platform === "win32" },
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "hcp-team-")));
    const path = process.env.PATH;
    try {
      const options = parseConnectOptions(args, root);
      await mkdir(options.connectionDirectory, { recursive: true });
      const project = join(root, "project");
      await mkdir(project);
      for (const bin of ["codex", "claude"])
        await writeFile(join(root, bin), '#!/bin/sh\nif [ "$1" = login ]; then read key; test "$key" = dummy; fi\n', {
          mode: 0o700,
        });
      process.env.PATH = root;
      const answers = [project, "n", "y", "proj_example", "dummy", "y", "dummy"];
      const first = await teamConfig(options, undefined, async () => answers.shift()!);
      assert.equal(first.restricted_export, true);
      assert.equal(first.workspace_management, undefined);
      assert.equal(first.provider_setup, undefined);
      assert.deepEqual(first.local_capabilities, []);
      assert.deepEqual(
        first.provider_instances.map((p) => p.driver_kind),
        ["codex", "claude"],
      );
      assert.notEqual(first.provider_instances[0]?.home, first.provider_instances[1]?.home);
      assert.equal(first.provider_instances[0]?.env.OPENAI_PROJECT, "proj_example");
      assert.equal(first.provider_instances[1]?.env.ANTHROPIC_API_KEY, "dummy");
      assert.equal(await teamConfig(options, first, async () => ""), first);
      const edit = ["n", "n", project, "n", "n", "y", "y"];
      const changed = await teamConfig(options, first, async () => edit.shift()!);
      assert.equal(changed.runner_id, first.runner_id);
      assert.deepEqual(changed.provider_instances, [first.provider_instances[1]]);
      await assert.rejects(
        teamConfig(options, undefined, async () => root),
        /outside runner/,
      );
    } finally {
      process.env.PATH = path;
      await rm(root, { recursive: true, force: true });
    }
  },
);
