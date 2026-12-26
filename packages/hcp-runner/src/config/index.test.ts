import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { RunnerConfigSchema } from "./index.js";

describe("RunnerConfigSchema", () => {
  it("accepts local servers, and refuses ids that share a folder, relative folders and restricted exports", () => {
    const base = { runner_id: "runner", control_plane_url: "ws://localhost" };
    const server = { id: "chat", label: "My chat", command: "my-chat-mcp" };
    assert.deepEqual(RunnerConfigSchema.parse({ ...base, local_servers: [server] }).local_servers, [{ ...server, args: [], env: {}, allowed_events: [] }]);
    assert.deepEqual(RunnerConfigSchema.parse(base).local_servers, []);
    for (const local_servers of [[server, { ...server, id: "Chat" }], [{ ...server, id: "../chat" }], [{ ...server, id: ".." }], [{ ...server, cwd: "chat" }], [{ ...server, denied_tools: [] }]])
      assert.equal(RunnerConfigSchema.safeParse({ ...base, local_servers }).success, false, JSON.stringify(local_servers));
    const restricted = { ...base, restricted_export: true, local_capabilities: [], workspaces: [{ id: "w", path: "/tmp/w" }], provider_instances: [{ id: "p", driver_kind: "mock", home: "/tmp/p" }] };
    assert.equal(RunnerConfigSchema.safeParse(restricted).success, true);
    assert.equal(RunnerConfigSchema.safeParse({ ...restricted, local_servers: [server] }).success, false);
  });

  it("parses local runner config with workspace and provider defaults", () => {
    const config = RunnerConfigSchema.parse({
      runner_id: "runner-local",
      control_plane_url: "ws://localhost:8787/hcp",
      workspaces: [{ id: "workspace-main", path: "/tmp/workspace" }],
      provider_instances: [
        {
          id: "provider-main",
          driver_kind: "example-driver",
          display_name: "Example Driver",
          models: [{ id: "default", label: "Default" }],
        },
      ],
    });

    assert.equal(config.provider_instances[0]?.enabled, true);
    assert.deepEqual(config.provider_instances[0]?.models[0]?.capabilities, {
      option_descriptors: [],
    });
    assert.deepEqual(config.provider_instances[0]?.hidden_models, []);
    assert.deepEqual(config.mcp_stdio_profiles, []);
  });

  it("parses runner-owned stdio profiles and rejects absolute cwd or unknown providers", () => {
    const base = {
      runner_id: "runner-local",
      control_plane_url: "ws://localhost:8787/hcp",
      provider_instances: [{ id: "provider-main", driver_kind: "opencode" }],
    };
    const parsed = RunnerConfigSchema.parse({
      ...base,
      local_servers: [],
      mcp_stdio_profiles: [
        {
          id: "sample-tools",
          command: "node",
          args: ["server.js"],
          provider_instance_ids: ["provider-main"],
        },
      ],
    });
    assert.equal(parsed.mcp_stdio_profiles[0]?.workspace_relative_cwd, ".");
    assert.throws(() =>
      RunnerConfigSchema.parse({
        ...base,
        local_servers: [],
        mcp_stdio_profiles: [{ id: "bad-cwd", command: "node", workspace_relative_cwd: "/tmp" }],
      }),
    );
    assert.throws(() =>
      RunnerConfigSchema.parse({
        ...base,
        local_servers: [],
        mcp_stdio_profiles: [{ id: "bad-provider", command: "node", provider_instance_ids: ["missing"] }],
      }),
    );
  });

  it("rejects control plane URLs with unsupported protocols", () => {
    assert.throws(
      () =>
        RunnerConfigSchema.parse({
          runner_id: "runner-local",
          control_plane_url: "file:///tmp/control-plane.sock",
        }),
      /Control plane URL/,
    );
  });

  it("rejects provider instances without a driver kind", () => {
    assert.throws(
      () =>
        RunnerConfigSchema.parse({
          runner_id: "runner-local",
          control_plane_url: "https://control.example.test",
          provider_instances: [{ id: "provider-main" }],
        }),
      /driver_kind/,
    );
  });
});

it("restricts exports to locally selected folders and profiles", () => {
  const fixed = { runner_id:"export", control_plane_url:"ws://localhost", restricted_export:true,
    local_capabilities:[], workspaces:[{id:"repo", path:"/repo"}],
    provider_instances:[{id:"work",driver_kind:"codex",home:"/api-home"}] };
  assert.ok(RunnerConfigSchema.safeParse(fixed).success);
  for (const extra of [{workspace_management:{allowed_roots:["/"]}}, {provider_setup:{remote_agents:["codex"]}},
    {local_capabilities:undefined}, {provider_instances:[]}, {workspaces:[]}])
    assert.equal(RunnerConfigSchema.safeParse({...fixed,...extra}).success,false);
});
