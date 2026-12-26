import assert from "node:assert/strict";
import { chmod, copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server as HttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { WebSocket, WebSocketServer } from "ws";

import {
  HCP_VERSION,
  HCP_COMMITTED_EVENT_CURSOR_CAPABILITY,
  createHcpEnvelope,
  parseHcpMessage,
  type HcpHarnessEventPayload,
  type HcpMessage,
  type HcpSessionStartPayload,
  type HcpTurnSendPayload,
  type LocalGitStatusRequestPayload,
  type LocalActionRequestPayload,
  type LocalCapabilityLease,
} from "@harness-control/protocol";

import { RunnerConnection } from "./runner-connection.js";
import type { RunnerConfig } from "../config/index.js";
import { HarnessSessionManager } from "../harnesses/index.js";
import {
  HarnessAdapterRegistry,
  MockHarnessAdapter,
  type HarnessAdapter,
  type HarnessAdapterEvent,
  type HarnessAdapterSession,
  type HarnessAdapterTurnInput,
} from "../harnesses/adapters.js";
import { JsonRunnerStateStore } from "../state/index.js";

type TestWorkspace = {
  root: string;
  project: string;
  cleanup(): Promise<void>;
};

class BlockingTurnSessionManager extends HarnessSessionManager {
  turnCalls = 0;
  readonly turnStarted: Promise<void>;
  readonly #resolveTurnStarted: () => void;
  #releaseTurn: (() => void) | undefined;

  constructor(config: RunnerConfig) {
    super(config);
    let resolveTurnStarted: () => void = () => undefined;
    this.turnStarted = new Promise<void>((resolve) => {
      resolveTurnStarted = resolve;
    });
    this.#resolveTurnStarted = resolveTurnStarted;
  }

  override async sendTurn(_payload: HcpTurnSendPayload): Promise<HcpHarnessEventPayload[]> {
    this.turnCalls += 1;
    this.#resolveTurnStarted();
    await new Promise<void>((resolve) => {
      this.#releaseTurn = resolve;
    });
    return [];
  }

  releaseTurn(): void {
    this.#releaseTurn?.();
  }
}

class StreamingReconnectAdapter implements HarnessAdapter {
  readonly driverKind = "mock";
  #release: (() => void) | undefined;

  async probe() {
    return {
      provider_instance_id: "mock-provider",
      driver_kind: "mock",
      installed: true,
      available: true,
      status: "ready" as const,
      models: [],
    };
  }

  async validateStart(): Promise<void> {}

  async startSession(input: { payload: HcpSessionStartPayload }): Promise<HarnessAdapterSession> {
    return { adapter_session_id: input.payload.session_id };
  }

  async sendTurn(input: HarnessAdapterTurnInput): Promise<HarnessAdapterEvent[]> {
    input.emitEvent?.({ event_type: "content.delta", turn_id: input.payload.turn_id, data: { delta: "partial" } });
    await new Promise<void>((resolve) => {
      this.#release = resolve;
    });
    return [
      {
        event_type: "turn.completed",
        turn_id: input.payload.turn_id,
        data: { status: "completed", final_output: { final_text: "partial final" } },
      },
    ];
  }

  async cancelTurn(): Promise<HarnessAdapterEvent[]> {
    return [];
  }

  async stopSession(): Promise<HarnessAdapterEvent[]> {
    return [];
  }

  release(): void {
    this.#release?.();
  }
}

async function createWorkspace(): Promise<TestWorkspace> {
  const root: string = await mkdtemp(join(tmpdir(), "hcp-runner-connection-"));
  const project: string = join(root, "project");
  await mkdir(project);
  return {
    root,
    project,
    cleanup: async (): Promise<void> => {
      await rm(root, { recursive: true, force: true });
    },
  };
}

function createConfigBase(workspaceRoot: string): Omit<RunnerConfig, "control_plane_url"> {
  return {
    runner_id: "runner-test",
    local_servers: [],
    mcp_stdio_profiles: [],
    workspaces: [{ id: "repo", path: workspaceRoot }],
    local_capabilities: [
      { id: "filesystem", status: "available", scopes: ["workspace_read", "workspace_write"], approval_required: false },
      { id: "git", status: "available", scopes: ["workspace_read"], approval_required: false },
      { id: "shell", status: "available", scopes: ["workspace"], approval_required: true },
    ],
    provider_instances: [
      {
        id: "mock-provider",
        driver_kind: "mock",
        enabled: true,
        launch_args: [],
        env: {},
        models: [],
        hidden_models: [],
        model_order: [],
        favorite_models: [],
        local_capabilities: ["filesystem", "git", "shell"],
      },
    ],
  };
}

function createSessionStartPayload(cwd: string): HcpSessionStartPayload {
  return {
    session_id: "session-1",
    workspace_id: "repo",
    provider_instance_id: "mock-provider",
    driver_kind: "mock",
    cwd,
    sandbox_mode: "workspace_write",
    approval_policy: "ask",
    continue_session: false,
    model_selection: { model: "mock-model" },
    mcp_servers: [],
  };
}

function createLocalCapabilityLease(overrides: Partial<LocalCapabilityLease> = {}): LocalCapabilityLease {
  return {
    lease_id: "lease-1",
    hcp_session_id: "session-1",
    execution_host_id: "runner-test",
    provider_instance_id: "mock-provider",
    workspace_id: "repo",
    issued_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2999-01-01T00:00:00.000Z",
    policy_version: "policy-1",
    capabilities: [{ id: "filesystem", scopes: ["workspace_read", "workspace_write"], max_calls: 1 }],
    ...overrides,
  };
}

function createFilesystemReadRequest(workspace: TestWorkspace, path = "project/notes.txt"): LocalActionRequestPayload {
  return {
    request_id: "local-read-1",
    action: "local.filesystem.read",
    issued_at: "2026-01-01T00:00:00.000Z",
    attribution: {
      session_id: "session-1",
      turn_id: "turn-1",
      workspace_id: "repo",
      provider_instance_id: "mock-provider",
    },
    lease: {
      lease_id: "lease-1",
      capability_id: "filesystem",
      scope: "workspace_read",
      hcp_session_id: "session-1",
      execution_host_id: "runner-test",
      provider_instance_id: "mock-provider",
      workspace_id: "repo",
      expires_at: "2999-01-01T00:00:00.000Z",
    },
    sandbox: {
      mode: "workspace_write",
      workspace_root: workspace.root,
      cwd: workspace.project,
      requires_workspace_containment: true,
    },
    approval: { status: "not_required" },
    output_limits: { content_bytes: 65_536 },
    cancellation: { cancellable: false },
    audit: {
      started_event_type: "local_capability.action.started",
      completed_event_type: "local_capability.action.completed",
      failed_event_type: "local_capability.action.failed",
    },
    input: { path, encoding: "utf8" },
  };
}

describe("RunnerConnection", () => {
  it("nacks unsupported controls and approvals without a pending review", async () => {
    const workspace = await createWorkspace();
    const commands = [
      createHcpEnvelope("harness.approval.respond", { request_id: "r", session_id: "s", turn_id: "t", action_hash: "hash", decision: "accept", actor_id: "actor" }),
      createHcpEnvelope("harness.input.respond", { request_id: "r", session_id: "s", turn_id: "t", actor_id: "actor", value: "answer" }),
      createHcpEnvelope("tool_servers.detach", { session_id: "s", names: ["server"] }),
    ];
    const server = await startServer(async (socket, messages) => {
      await waitForMessage(messages, "host.hello");
      socket.send(JSON.stringify(createHcpEnvelope("host.accepted", { protocol_version: HCP_VERSION, heartbeat_interval_seconds: 60 })));
      for (const command of commands) socket.send(JSON.stringify(command));
    });
    const connection = new RunnerConnection({ config: { ...createConfigBase(workspace.root), control_plane_url: server.url }, runnerVersion: "test" });
    try {
      await connection.connect();
      for (const command of commands) assert.equal((await waitForNack(server.messages, command.id)).payload.error.code,
        command.type === "harness.approval.respond" ? "mcp_review_unavailable"
          : command.type === "harness.input.respond" ? "mcp_input_unavailable" : "session_not_found");
      assert.equal(server.messages.some(message => message.type === "hcp.command.ack"), false);
    } finally { await connection.close(); await server.close(); await workspace.cleanup(); }
  });
  it("handles accepted, harness.session.start, and harness.turn.send with events and command acks", async () => {
    const workspace = await createWorkspace();
    const sessionStartPayload: HcpSessionStartPayload = createSessionStartPayload(workspace.project);
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
          }),
        ),
      );
      const sessionStart = createHcpEnvelope("harness.session.start", sessionStartPayload);
      socket.send(JSON.stringify(sessionStart));
      await waitForAck(messages, sessionStart.id);
      const turnSend = createHcpEnvelope("harness.turn.send", {
        session_id: "session-1",
        turn_id: "turn-1",
        input: "hello",
      });
      socket.send(JSON.stringify(turnSend));
    });
    const connection = new RunnerConnection({
      config: { ...createConfigBase(workspace.root), control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
    });

    try {
      await connection.connect();
      const ack = await waitForAckCount(server.messages, 2);
      await waitForEventCount(server.messages, 5);
      const events = server.messages.filter((message) => message.type === "harness.event");

      assert.equal(ack.payload.duplicate, false);
      assert.deepEqual(
        events.map((event) => event.payload.event_type),
        ["session.started", "workspace.preflight.completed", "session.configured", "turn.started", "turn.completed"],
      );
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  for (const failure of ["mcp", "adapter"] as const) {
  it(`sends cleanup evidence when ${failure} initialization rejects a session start`, async () => {
    const workspace = await createWorkspace();
    const payload = createSessionStartPayload(workspace.project);
    payload.mcp_servers = [{name: "tools", transport: "streamable_http", url: "https://example.com/mcp",
      headers: {}, lease_id: "lease", proof_of_possession: {scheme: "runner_signed_request",
        key_id: "key", required_headers: ["x-hcp-proof-signature"]}}];
    const command = createHcpEnvelope("harness.session.start", payload);
    const server = await startServer(async (socket, messages) => {
      await waitForMessage(messages, "host.hello");
      socket.send(JSON.stringify(command));
    });
    const config = {...createConfigBase(workspace.root), control_plane_url: server.url};
    class FailingStartAdapter extends MockHarnessAdapter {
      override async startSession(): Promise<HarnessAdapterSession> {
        throw new Error("Adapter initialization rejected");
      }
    }
    const connection = new RunnerConnection({config, runnerVersion: "test",
      harnessSessions: new HarnessSessionManager(config, {
        adapterRegistry: new HarnessAdapterRegistry([new FailingStartAdapter()]),
        mcpClientFactory: () => ({
        async connect() { if (failure === "mcp") throw new Error("MCP initialization rejected"); }, async close() {},
      })}),
    });
    try {
      await connection.connect();
      const exited = await waitForHarnessEvent(server.messages, "session.exited");
      assert.equal(exited.payload.session_id, payload.session_id);
      assert.deepEqual(exited.payload.data, {
        provider_instance_id: payload.provider_instance_id, reason: `${failure}_start_failed`,
      });
      await waitForNack(server.messages, command.id);
      assert.equal(server.messages.some(message => message.type === "harness.event" &&
        message.payload.event_type === "session.started"), false);
    } finally { await connection.close(); await server.close(); await workspace.cleanup(); }
  });
  }

  it("nacks invalid messages and invalid session starts", async () => {
    const workspace = await createWorkspace();
    const outside = await createWorkspace();
    const sessionStartPayload: HcpSessionStartPayload = createSessionStartPayload(workspace.project);
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(JSON.stringify({ id: "bad-message", type: "harness.turn.send", version: HCP_VERSION, sent_at: new Date().toISOString(), payload: {} }));
      await waitForNack(messages, "bad-message");
      const sessionStart = createHcpEnvelope("harness.session.start", {
        ...sessionStartPayload,
        session_id: "session-bad",
        cwd: outside.root,
      });
      socket.send(JSON.stringify(sessionStart));
    });
    const connection = new RunnerConnection({
      config: { ...createConfigBase(workspace.root), control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
    });

    try {
      await connection.connect();
      const workspaceNack = await waitForNackCode(server.messages, "workspace_not_allowed");
      assert.equal(workspaceNack.payload.error.code, "workspace_not_allowed");
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
      await outside.cleanup();
    }
  });

  it("acknowledges duplicate commands and nacks payload mismatches", async () => {
    const workspace = await createWorkspace();
    const changedProject = join(workspace.root, "changed");
    await mkdir(changedProject);
    const sessionStartPayload: HcpSessionStartPayload = createSessionStartPayload(workspace.project);
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
          }),
        ),
      );

      const command = createHcpEnvelope("harness.session.start", sessionStartPayload);
      socket.send(JSON.stringify(command));
      await waitForAck(messages, command.id);
      socket.send(JSON.stringify(command));
      await waitForDuplicateAck(messages, command.id);
      socket.send(
        JSON.stringify({
          ...command,
          payload: {
            ...sessionStartPayload,
            cwd: changedProject,
          },
        }),
      );
    });
    const connection = new RunnerConnection({
      config: { ...createConfigBase(workspace.root), control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
    });

    try {
      await connection.connect();
      const mismatch = await waitForNackCode(server.messages, "duplicate_command_payload_mismatch");
      assert.equal(mismatch.payload.command_id.startsWith("message-"), false);
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("replays nacks for duplicate rejected commands instead of executing later", async () => {
    const workspace = await createWorkspace();
    const outside = await createWorkspace();
    const badPayload: HcpSessionStartPayload = createSessionStartPayload(outside.root);
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
          }),
        ),
      );

      const command = createHcpEnvelope("harness.session.start", badPayload);
      socket.send(JSON.stringify(command));
      await waitForNack(messages, command.id);
      socket.send(JSON.stringify(command));
    });
    const connection = new RunnerConnection({
      config: { ...createConfigBase(workspace.root), control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
    });

    try {
      await connection.connect();
      await waitForNackCount(server.messages, "workspace_not_allowed", 2);
      assert.equal(server.messages.some((message) => message.type === "harness.event"), false);
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
      await outside.cleanup();
    }
  });

  it("does not execute duplicate in-flight commands twice", async () => {
    const workspace = await createWorkspace();
    const config: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: "ws://placeholder.invalid" };
    const harnessSessions = new BlockingTurnSessionManager(config);
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
          }),
        ),
      );

      const command = createHcpEnvelope("harness.turn.send", {
        session_id: "session-1",
        turn_id: "turn-1",
        input: "hello",
      });
      socket.send(JSON.stringify(command));
      await harnessSessions.turnStarted;
      await waitForAck(messages, command.id);
      socket.send(JSON.stringify(command));
      await waitForDuplicateAck(messages, command.id);
      harnessSessions.releaseTurn();
    });
    const connection = new RunnerConnection({
      config: { ...config, control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
      harnessSessions,
    });

    try {
      await connection.connect();
      await waitForAckCount(server.messages, 2);
      assert.equal(harnessSessions.turnCalls, 1);
      assert.equal(server.messages.filter((message) => message.type === "hcp.command.ack" && message.payload.duplicate).length, 1);
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("handles local action requests with response replay and payload mismatch errors", async () => {
    const workspace = await createWorkspace();
    await writeFile(join(workspace.project, "notes.txt"), "hello", "utf8");
    const sessionStartPayload: HcpSessionStartPayload = {
      ...createSessionStartPayload(workspace.project),
      local_capability_lease: createLocalCapabilityLease(),
    };
    const readRequest: LocalActionRequestPayload = createFilesystemReadRequest(workspace);
    const mismatchRequest: LocalGitStatusRequestPayload = {
      ...readRequest,
      action: "local.git.status",
      lease: {
        ...readRequest.lease,
        lease_id: "lease-mismatch",
        capability_id: "git",
        scope: "workspace_read",
      },
      output_limits: { status_bytes: 65_536 },
      input: { porcelain_version: "v1", include_branch: true },
    };
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
          }),
        ),
      );

      const sessionStart = createHcpEnvelope("harness.session.start", sessionStartPayload);
      socket.send(JSON.stringify(sessionStart));
      await waitForAck(messages, sessionStart.id);

      const localAction = createHcpEnvelope("local.action.request", readRequest);
      socket.send(JSON.stringify(localAction));
      await waitForLocalActionResponseCount(messages, "local-read-1", 1);
      socket.send(JSON.stringify(localAction));
      await waitForLocalActionResponseCount(messages, "local-read-1", 2);
      socket.send(JSON.stringify(createHcpEnvelope("local.action.request", mismatchRequest)));
      await waitForLocalActionErrorCount(messages, "local-read-1", "local_capability_action_failed", 1);
      socket.send(JSON.stringify(createHcpEnvelope("local.action.request", mismatchRequest)));
    });
    const connection = new RunnerConnection({
      config: { ...createConfigBase(workspace.root), control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
    });

    try {
      await connection.connect();
      const response = await waitForLocalActionResponseCount(server.messages, "local-read-1", 2);
      const mismatch = await waitForLocalActionErrorCount(server.messages, "local-read-1", "local_capability_action_failed", 2);
      const localActionEvents: Array<Extract<HcpMessage, { type: "harness.event" }>> = server.messages.filter(
        (message): message is Extract<HcpMessage, { type: "harness.event" }> =>
          message.type === "harness.event" &&
          (message.payload.event_type === "local_capability.action.started" ||
            message.payload.event_type === "local_capability.action.completed"),
      );
      const mismatchEvents: Array<Extract<HcpMessage, { type: "harness.event" }>> = server.messages.filter(
        (message): message is Extract<HcpMessage, { type: "harness.event" }> =>
          message.type === "harness.event" &&
          message.payload.event_type === "local_capability.action.failed" &&
          "action" in message.payload.data &&
          message.payload.data.action === "local.git.status",
      );

      if (response.payload.action !== "local.filesystem.read") {
        throw new Error("Expected local.filesystem.read response.");
      }
      assert.equal(response.payload.output.content, "hello");
      assert.equal(response.payload.audit_events.completed.event_type, "local_capability.action.completed");
      assert.equal(mismatch.payload.status, "failed");
      assert.equal(mismatch.payload.action, "local.git.status");
      if (!mismatch.payload.lease) {
        throw new Error("Expected mismatch error payload to include lease attribution.");
      }
      assert.equal(mismatch.payload.lease.lease_id, "lease-mismatch");
      assert.equal(mismatch.payload.lease.capability_id, "git");
      assert.equal(localActionEvents.length, 2);
      assert.equal(mismatchEvents.length, 1);
      const mismatchEvent = mismatchEvents[0];
      if (!mismatchEvent || !("lease_id" in mismatchEvent.payload.data)) {
        throw new Error("Expected mismatch failed event to include lease attribution.");
      }
      assert.equal(mismatchEvent.payload.data.lease_id, "lease-mismatch");
      assert.equal(
        server.messages.some(
          (message) => message.type === "hcp.command.ack" && message.payload.command_id === "local-read-1",
        ),
        false,
      );
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("returns protocol local action errors for denied filesystem paths", async () => {
    const workspace = await createWorkspace();
    const sessionStartPayload: HcpSessionStartPayload = {
      ...createSessionStartPayload(workspace.project),
      local_capability_lease: createLocalCapabilityLease({
        capabilities: [{ id: "filesystem", scopes: ["workspace_read", "workspace_write"] }],
      }),
    };
    const deniedRequest: LocalActionRequestPayload = {
      ...createFilesystemReadRequest(workspace, "../secret.txt"),
      request_id: "local-read-denied",
    };
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
          }),
        ),
      );

      const sessionStart = createHcpEnvelope("harness.session.start", sessionStartPayload);
      socket.send(JSON.stringify(sessionStart));
      await waitForAck(messages, sessionStart.id);
      socket.send(JSON.stringify(createHcpEnvelope("local.action.request", deniedRequest)));
    });
    const connection = new RunnerConnection({
      config: { ...createConfigBase(workspace.root), control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
    });

    try {
      await connection.connect();
      const error = await waitForLocalActionError(server.messages, "local-read-denied", "local_capability_path_denied");
      const failedEvent = await waitForHarnessEvent(server.messages, "local_capability.action.failed");

      assert.equal(error.payload.audit_events.failed.sequence, failedEvent.payload.sequence);
      assert.equal(error.payload.error.retryable, false);
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("reconnects and sends host hello after a dropped socket", async () => {
    const workspace = await createWorkspace();
    let connectionCount = 0;
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      connectionCount += 1;
      if (connectionCount === 1) {
        await waitForMessageCount(messages, "host.hello", 1);
        socket.close();
        return;
      }

      await waitForMessageCount(messages, "host.hello", 2);
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
          }),
        ),
      );
    });
    const connection = new RunnerConnection({
      config: { ...createConfigBase(workspace.root), control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
      reconnect: { initialDelayMs: 10, maxDelayMs: 10 },
    });

    try {
      await connection.connect();
      await waitForMessageCount(server.messages, "host.hello", 2);
      assert.equal(connectionCount, 2);
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("persists an active streamed turn across disconnect and replays its terminal event after reconnect", async () => {
    const workspace = await createWorkspace();
    const config: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: "ws://placeholder.invalid" };
    const adapter = new StreamingReconnectAdapter();
    const harnessSessions = new HarnessSessionManager(config, {
      adapterRegistry: new HarnessAdapterRegistry([adapter]),
    });
    let connectionCount = 0;
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      connectionCount += 1;
      if (connectionCount === 1) {
        await waitForMessageCount(messages, "host.hello", 1);
        socket.send(
          JSON.stringify(
            createHcpEnvelope("host.accepted", {
              protocol_version: HCP_VERSION,
              heartbeat_interval_seconds: 60,
            }),
          ),
        );
        const sessionStart = createHcpEnvelope("harness.session.start", createSessionStartPayload(workspace.project));
        socket.send(JSON.stringify(sessionStart));
        await waitForAck(messages, sessionStart.id);
        const turnSend = createHcpEnvelope("harness.turn.send", {
          session_id: "session-1",
          turn_id: "turn-reconnect",
          input: "stream then reconnect",
        });
        socket.send(JSON.stringify(turnSend));
        await waitForHarnessEvent(messages, "content.delta");
        await waitForAck(messages, turnSend.id);
        socket.terminate();
        adapter.release();
        await waitForRetainedSequence(harnessSessions, "session-1", 6);
        return;
      }

      const hello = await waitForMessageCountAndGet(messages, "host.hello", 2);
      assert.deepEqual(hello.payload.retained_events?.sessions, [
        { session_id: "session-1", first_event_sequence: 1, last_event_sequence: 6 },
      ]);
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
            resume: { sessions: [{ session_id: "session-1", last_event_sequence: 5 }] },
          }),
        ),
      );
    });
    const connection = new RunnerConnection({
      config: { ...config, control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
      harnessSessions,
      reconnect: { initialDelayMs: 50, maxDelayMs: 50 },
    });

    try {
      await connection.connect();
      const completed = await waitForHarnessEvent(server.messages, "turn.completed");
      assert.equal(connectionCount, 2);
      assert.equal(completed.payload.sequence, 6);
      assert.equal(completed.payload.turn_id, "turn-reconnect");
      assert.equal(
        server.messages.filter(
          (message) => message.type === "harness.event" && message.payload.event_type === "turn.completed",
        ).length,
        1,
      );
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("replays retained session events after an accepted resume cursor", async () => {
    const workspace = await createWorkspace();
    const config: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: "ws://placeholder.invalid" };
    const harnessSessions = new HarnessSessionManager(config);
    await harnessSessions.startSession(createSessionStartPayload(workspace.project));
    await harnessSessions.sendTurn({
      session_id: "session-1",
      turn_id: "turn-1",
      input: "hello",
    });
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      const hello = await waitForMessage(messages, "host.hello");
      assert.deepEqual(hello.payload.retained_events?.sessions, [
        { session_id: "session-1", first_event_sequence: 1, last_event_sequence: 5 },
      ]);
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
            resume: { sessions: [{ session_id: "session-1", last_event_sequence: 3 }] },
          }),
        ),
      );
    });
    const connection = new RunnerConnection({
      config: { ...config, control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
      harnessSessions,
    });

    try {
      await connection.connect();
      await waitForEventCount(server.messages, 2);
      const events = server.messages.filter((message) => message.type === "harness.event");
      assert.deepEqual(
        events.map((event) => event.payload.event_type),
        ["turn.started", "turn.completed"],
      );
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("retains events after the committed cursor a control plane sends", async () => {
    const workspace = await createWorkspace();
    const config: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: "ws://placeholder.invalid" };
    const harnessSessions = new HarnessSessionManager(config, { replayRetentionEventsPerSession: 2 });
    await harnessSessions.startSession(createSessionStartPayload(workspace.project));
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      const hello = await waitForMessage(messages, "host.hello");
      assert.ok(hello.payload.capabilities.includes(HCP_COMMITTED_EVENT_CURSOR_CAPABILITY));
      socket.send(JSON.stringify(createHcpEnvelope("host.accepted", { protocol_version: HCP_VERSION, heartbeat_interval_seconds: 60 })));
      socket.send(JSON.stringify(createHcpEnvelope("host.events.committed", {
        sessions: [{ session_id: "session-1", last_event_sequence: 3 }],
      })));
    });
    const connection = new RunnerConnection({
      config: { ...config, control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
      harnessSessions,
    });

    try {
      await connection.connect();
      await waitForMessage(server.messages, "host.capabilities.updated");
      await new Promise(resolve => setTimeout(resolve, 50));
      await harnessSessions.sendTurn({ session_id: "session-1", turn_id: "turn-1", input: "one" });
      await harnessSessions.sendTurn({ session_id: "session-1", turn_id: "turn-2", input: "two" });
      // Four uncommitted turn events outlive the two-event window, so a reconnect at 3 replays all of them.
      assert.deepEqual(
        harnessSessions.replayEventsAfter({ sessions: [{ session_id: "session-1", last_event_sequence: 3 }] })
          .events.map(event => event.sequence),
        [4, 5, 6, 7],
      );
      assert.equal(server.messages.some(message => message.type === "hcp.command.nack"), false);
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("reports unavailable replay out of band without inventing a regressing session sequence", async () => {
    const workspace = await createWorkspace();
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
            resume: { sessions: [{ session_id: "missing-session", last_event_sequence: 42 }] },
          }),
        ),
      );
    });
    const connection = new RunnerConnection({
      config: { ...createConfigBase(workspace.root), control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
    });

    try {
      await connection.connect();
      const unavailable = await waitForMessage(server.messages, "host.replay.unavailable");
      assert.equal(unavailable.payload.session_id, "missing-session");
      assert.equal(unavailable.payload.requested_after_sequence, 42);
      assert.equal(unavailable.payload.reason, "no_retained_events");
      assert.equal(server.messages.some((message) => message.type === "harness.event"), false);
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("returns replayable complete session snapshots and replays the same snapshot for duplicate requests", async () => {
    const workspace = await createWorkspace();
    const config: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: "ws://placeholder.invalid" };
    const harnessSessions = new HarnessSessionManager(config);
    await harnessSessions.startSession(createSessionStartPayload(workspace.project));
    const snapshotRequest = createHcpEnvelope("harness.session.snapshot.request", { session_id: "session-1" });
    const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(
        JSON.stringify(
          createHcpEnvelope("host.accepted", {
            protocol_version: HCP_VERSION,
            heartbeat_interval_seconds: 60,
          }),
        ),
      );
      socket.send(JSON.stringify(snapshotRequest));
      await waitForSnapshotCount(messages, snapshotRequest.id, 1);
      socket.send(JSON.stringify(snapshotRequest));
    });
    const connection = new RunnerConnection({
      config: { ...config, control_plane_url: server.url },
      runnerVersion: "0.0.0-test",
      harnessSessions,
    });

    try {
      await connection.connect();
      const secondSnapshot = await waitForSnapshotCount(server.messages, snapshotRequest.id, 2);
      await waitForDuplicateAck(server.messages, snapshotRequest.id);
      const snapshots = server.messages.filter((message) => message.type === "harness.session.snapshot");
      assert.equal(secondSnapshot.payload.completeness, "complete");
      assert.equal(secondSnapshot.payload.omission_semantics, "replace");
      assert.equal(secondSnapshot.payload.from_sequence, 1);
      assert.equal(secondSnapshot.payload.through_sequence, 3);
      assert.deepEqual(snapshots[0]?.payload, snapshots[1]?.payload);
    } finally {
      await connection.close();
      await server.close();
      await workspace.cleanup();
    }
  });

  it("does not re-execute settled commands or local actions after a runner restart", async () => {
    const workspace = await createWorkspace();
    await writeFile(join(workspace.project, "notes.txt"), "persisted response", "utf8");
    const statePath: string = join(workspace.root, "runner-state.json");
    const sessionStart = createHcpEnvelope("harness.session.start", {
      ...createSessionStartPayload(workspace.project),
      local_capability_lease: createLocalCapabilityLease(),
    });
    const localAction = createHcpEnvelope("local.action.request", createFilesystemReadRequest(workspace));
    let firstResponse!: Extract<HcpMessage, { type: "local.action.response" }>;

    const firstServer = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(JSON.stringify(createHcpEnvelope("host.accepted", {
        protocol_version: HCP_VERSION,
        heartbeat_interval_seconds: 60,
      })));
      socket.send(JSON.stringify(sessionStart));
      await waitForAck(messages, sessionStart.id);
      socket.send(JSON.stringify(localAction));
    });
    const firstConfig: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: firstServer.url };
    const firstConnection = new RunnerConnection({
      config: firstConfig,
      runnerVersion: "0.0.0-test",
      harnessSessions: new HarnessSessionManager(firstConfig, {
        stateStore: new JsonRunnerStateStore(statePath),
      }),
    });

    try {
      await firstConnection.connect();
      firstResponse = await waitForLocalActionResponseCount(firstServer.messages, localAction.payload.request_id, 1);
    } finally {
      await firstConnection.close();
      await firstServer.close();
    }

    const secondServer = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
      await waitForMessage(messages, "host.hello");
      socket.send(JSON.stringify(createHcpEnvelope("host.accepted", {
        protocol_version: HCP_VERSION,
        heartbeat_interval_seconds: 60,
      })));
      socket.send(JSON.stringify(sessionStart));
      await waitForDuplicateAck(messages, sessionStart.id);
      socket.send(JSON.stringify(localAction));
    });
    const secondConfig: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: secondServer.url };
    const secondConnection = new RunnerConnection({
      config: secondConfig,
      runnerVersion: "0.0.0-test",
      harnessSessions: new HarnessSessionManager(secondConfig, {
        stateStore: new JsonRunnerStateStore(statePath),
      }),
    });

    try {
      await secondConnection.connect();
      const replayedResponse = await waitForLocalActionResponseCount(
        secondServer.messages,
        localAction.payload.request_id,
        1,
      );
      assert.deepEqual(replayedResponse.payload, firstResponse.payload);
      assert.equal(
        secondServer.messages.some(
          (message) =>
            message.type === "harness.event" && message.payload.event_type === "local_capability.action.started",
        ),
        false,
      );
    } finally {
      await secondConnection.close();
      await secondServer.close();
      await workspace.cleanup();
    }
  });

  it("reports an unknown outcome instead of repeating an action the runner crashed in", async () => {
    const workspace = await createWorkspace();
    const statePath: string = join(workspace.root, "runner-state.json");
    const crashedStatePath: string = join(workspace.root, "crashed-state.json");
    const effects: string = join(workspace.project, "effects.txt");
    const release: string = join(workspace.project, "release");
    const sessionStart = createHcpEnvelope("harness.session.start", {
      ...createSessionStartPayload(workspace.project),
      local_capability_lease: createLocalCapabilityLease({
        capabilities: [{
          id: "shell",
          scopes: ["workspace"],
          approval_policy: "full_access",
          command_policy: {
            allowed_executables: [process.execPath],
            argv_patterns: ["^-e "],
            cwd_policy: "selected_workspace_only",
            env_policy: "minimal",
            allow_shell: false,
            timeout_seconds: 20,
            network_policy: "inherit",
          },
        }],
      }),
    });
    const { input: _input, ...read } = createFilesystemReadRequest(workspace);
    const shellAction = createHcpEnvelope("local.action.request", {
      ...read,
      request_id: "local-shell-1",
      action: "local.shell.exec",
      lease: { ...read.lease, capability_id: "shell", scope: "workspace" },
      approval: {
        status: "approved", request_id: "approval-1", action_hash: "sha256:test", decision: "accept",
        actor_id: "user-1", approved_at: "2026-01-01T00:00:01.000Z",
      },
      output_limits: { stdout_bytes: 1024, stderr_bytes: 1024 },
      cancellation: { cancellable: true, timeout_ms: 20_000 },
      input: {
        executable: process.execPath,
        // Takes effect at once, then stays unfinished until the test lets it go.
        argv: ["-e", `const fs = require("node:fs"); fs.appendFileSync(${JSON.stringify(effects)}, "ran\\n");
          const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) clearInterval(timer); }, 10);`],
        cwd: workspace.project,
        use_shell: false,
      },
    } as LocalActionRequestPayload);
    const connect = async (path: string) => {
      const server = await startServer(async (socket: WebSocket, messages: HcpMessage[]) => {
        await waitForMessage(messages, "host.hello");
        socket.send(JSON.stringify(createHcpEnvelope("host.accepted", { protocol_version: HCP_VERSION, heartbeat_interval_seconds: 60 })));
        socket.send(JSON.stringify(sessionStart));
        await waitFor(messages, (message): message is Extract<HcpMessage, { type: "hcp.command.ack" }> =>
          message.type === "hcp.command.ack" && message.payload.command_id === sessionStart.id);
        socket.send(JSON.stringify(shellAction));
      });
      const config: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: server.url };
      const connection = new RunnerConnection({
        config,
        runnerVersion: "0.0.0-test",
        harnessSessions: new HarnessSessionManager(config, { stateStore: new JsonRunnerStateStore(path) }),
      });
      await connection.connect();
      return { server, connection };
    };

    const first = await connect(statePath);
    try {
      const deadline = Date.now() + 10_000;
      while (await readFile(effects, "utf8").catch(() => "") !== "ran\n") {
        assert.ok(Date.now() < deadline, "The first runner never started the action.");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      // What a runner killed at this moment leaves on disk.
      await copyFile(statePath, crashedStatePath);
      await copyFile(`${statePath}.journal`, `${crashedStatePath}.journal`);
      const second = await connect(crashedStatePath);
      try {
        const error = await waitForLocalActionError(second.server.messages, "local-shell-1", "local_capability_action_failed");
        assert.deepEqual(error.payload.error.details, { outcome: "unknown" });
        assert.equal(error.payload.error.retryable, false);
        assert.equal(await readFile(effects, "utf8"), "ran\n");
      } finally {
        await second.connection.close();
        await second.server.close();
      }
      // The runner that did not crash still replaces the saved answer with the real result.
      await writeFile(release, "");
      const response = await waitForLocalActionResponseCount(first.server.messages, "local-shell-1", 1);
      assert.equal(response.payload.action, "local.shell.exec");
    } finally {
      await writeFile(release, "");
      await first.connection.close();
      await first.server.close();
    }
    try {
      const settled = new JsonRunnerStateStore(statePath).getLocalActionReceipt("local-shell-1");
      assert.equal(settled?.outcome, "response");
    } finally {
      await workspace.cleanup();
    }
  });
});

type TestServer = {
  url: string;
  messages: HcpMessage[];
  close(): Promise<void>;
};

async function startServer(onConnection: (socket: WebSocket, messages: HcpMessage[]) => Promise<void>): Promise<TestServer> {
  const httpServer: HttpServer = createServer();
  const webSocketServer = new WebSocketServer({ server: httpServer });
  const messages: HcpMessage[] = [];

  webSocketServer.on("connection", (socket: WebSocket) => {
    socket.on("message", (data: WebSocket.RawData) => {
      const parsed: HcpMessage = parseHcpMessage(JSON.parse(data.toString("utf8")));
      messages.push(parsed);
    });
    onConnection(socket, messages).catch((error: unknown) => {
      socket.close(1011, error instanceof Error ? error.message : "test server failed");
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", () => {
      const address = httpServer.address();
      resolve(typeof address === "object" && address !== null ? address.port : 0);
    });
  });

  return {
    url: `ws://127.0.0.1:${port}`,
    messages,
    close: async (): Promise<void> => {
      await new Promise<void>((resolve, reject) => {
        webSocketServer.close((socketError?: Error) => {
          if (socketError) {
            reject(socketError);
            return;
          }
          httpServer.close((serverError?: Error) => {
            if (serverError) {
              reject(serverError);
              return;
            }
            resolve();
          });
        });
      });
    },
  };
}

async function waitForMessage<TType extends HcpMessage["type"]>(
  messages: HcpMessage[],
  type: TType,
): Promise<Extract<HcpMessage, { type: TType }>> {
  return waitFor(messages, (message): message is Extract<HcpMessage, { type: TType }> => message.type === type);
}

async function waitForMessageCount<TType extends HcpMessage["type"]>(
  messages: HcpMessage[],
  type: TType,
  count: number,
): Promise<void> {
  await waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: TType }> =>
      message.type === type && messages.filter((candidate) => candidate.type === type).length >= count,
  );
}

async function waitForMessageCountAndGet<TType extends HcpMessage["type"]>(
  messages: HcpMessage[],
  type: TType,
  count: number,
): Promise<Extract<HcpMessage, { type: TType }>> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const candidates: Array<Extract<HcpMessage, { type: TType }>> = messages.filter(
      (message): message is Extract<HcpMessage, { type: TType }> => message.type === type,
    );
    const candidate: Extract<HcpMessage, { type: TType }> | undefined = candidates[count - 1];
    if (candidate) return candidate;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${count} '${type}' messages.`);
}

async function waitForRetainedSequence(
  manager: HarnessSessionManager,
  sessionId: string,
  sequence: number,
): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const retained = manager
      .retainedEventRanges()
      ?.sessions.find((candidate): boolean => candidate.session_id === sessionId);
    if (retained?.last_event_sequence === sequence) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for retained sequence ${sequence} in session '${sessionId}'.`);
}

async function waitForAck(messages: HcpMessage[], receivedMessageId: string) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "hcp.command.ack" }> =>
      message.type === "hcp.command.ack" && message.payload.command_id === receivedMessageId,
  );
}

async function waitForAckCount(messages: HcpMessage[], count: number) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "hcp.command.ack" }> =>
      message.type === "hcp.command.ack" &&
      messages.filter((candidate) => candidate.type === "hcp.command.ack").length >= count,
  );
}

async function waitForDuplicateAck(messages: HcpMessage[], commandId: string) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "hcp.command.ack" }> =>
      message.type === "hcp.command.ack" && message.payload.command_id === commandId && message.payload.duplicate,
  );
}

async function waitForEventCount(messages: HcpMessage[], count: number) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "harness.event" }> =>
      message.type === "harness.event" &&
      messages.filter((candidate) => candidate.type === "harness.event").length >= count,
  );
}

async function waitForSnapshotCount(messages: HcpMessage[], commandId: string, count: number) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "harness.session.snapshot" }> =>
      message.type === "harness.session.snapshot" &&
      message.payload.command_id === commandId &&
      messages.filter(
        (candidate) => candidate.type === "harness.session.snapshot" && candidate.payload.command_id === commandId,
      ).length >= count,
  );
}

async function waitForHarnessEvent(messages: HcpMessage[], eventType: HcpHarnessEventPayload["event_type"]) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "harness.event" }> =>
      message.type === "harness.event" && message.payload.event_type === eventType,
  );
}

async function waitForLocalActionResponseCount(messages: HcpMessage[], requestId: string, count: number) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "local.action.response" }> =>
      message.type === "local.action.response" &&
      message.payload.request_id === requestId &&
      messages.filter(
        (candidate) => candidate.type === "local.action.response" && candidate.payload.request_id === requestId,
      ).length >= count,
  );
}

async function waitForLocalActionError(messages: HcpMessage[], requestId: string, code: string) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "local.action.error" }> =>
      message.type === "local.action.error" &&
      message.payload.request_id === requestId &&
      message.payload.error.code === code,
  );
}

async function waitForLocalActionErrorCount(messages: HcpMessage[], requestId: string, code: string, count: number) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "local.action.error" }> =>
      message.type === "local.action.error" &&
      message.payload.request_id === requestId &&
      message.payload.error.code === code &&
      messages.filter(
        (candidate) =>
          candidate.type === "local.action.error" &&
          candidate.payload.request_id === requestId &&
          candidate.payload.error.code === code,
      ).length >= count,
  );
}

async function waitForNack(messages: HcpMessage[], receivedIdPrefix: string) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "hcp.command.nack" }> =>
      message.type === "hcp.command.nack" && message.payload.command_id.startsWith(receivedIdPrefix),
  );
}

async function waitForNackCode(messages: HcpMessage[], code: string) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "hcp.command.nack" }> =>
      message.type === "hcp.command.nack" && message.payload.error.code === code,
  );
}

async function waitForNackCount(messages: HcpMessage[], code: string, count: number) {
  return waitFor(
    messages,
    (message): message is Extract<HcpMessage, { type: "hcp.command.nack" }> =>
      message.type === "hcp.command.nack" &&
      messages.filter((candidate) => candidate.type === "hcp.command.nack" && candidate.payload.error.code === code)
        .length >= count,
  );
}

async function waitFor<T extends HcpMessage>(
  messages: HcpMessage[],
  predicate: (message: HcpMessage) => message is T,
): Promise<T> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const found: T | undefined = messages.find(predicate);
    if (found) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error(`Timed out waiting for runner message. Received: ${messages.map((message) => message.type).join(", ")}`);
}

it("manages folders over HCP and republishes the saved catalog", async () => {
  const workspace = await createWorkspace();
  const configPath = join(workspace.root, "runner.json");
  const server = await startServer(async (socket, messages) => {
    await waitForMessage(messages, "host.hello");
    socket.send(JSON.stringify(createHcpEnvelope("host.accepted", { protocol_version: HCP_VERSION, heartbeat_interval_seconds: 60 })));
    const capabilities = await waitForMessage(messages, "host.capabilities.updated");
    socket.send(JSON.stringify(createHcpEnvelope("host.workspaces.request", {
      expected_revision: capabilities.payload.workspace_management!.revision,
      expires_at: new Date(Date.now() + 30_000).toISOString(),
      operation: { kind: "add", path: workspace.project, display_name: "Project" },
    })));
  });
  const config: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: server.url, workspaces: [], workspace_management: { allowed_roots: [workspace.root] } };
  await writeFile(configPath, JSON.stringify(config));
  const connection = new RunnerConnection({ config, configPath, runnerVersion: "test" });
  try {
    await connection.connect();
    const result = await waitForMessage(server.messages, "host.workspaces.result");
    assert.equal(result.payload.outcome.kind, "success");
    assert.equal(result.payload.workspaces[0]!.display_name, "Project");
    const capabilities = await waitForMessageCountAndGet(server.messages, "host.capabilities.updated", 2);
    assert.deepEqual(capabilities.payload.workspaces, result.payload.workspaces);
    assert.equal((await (await import("../config/index.js")).loadRunnerConfig(configPath)).workspaces[0]!.id, result.payload.workspaces[0]!.id);
  } finally { await connection.close(); await server.close(); await workspace.cleanup(); }
});


it("installs an allowed agent on request, answers a repeated id from its receipt and republishes capabilities", async () => {
  const workspace = await createWorkspace();
  const configPath = join(workspace.root, "runner.json");
  const installRoot = join(workspace.root, "providers");
  const installs: string[] = [];
  const request = { agent: "codex" as const, action: "install" as const, expires_at: new Date(Date.now() + 60_000).toISOString() };
  const server = await startServer(async (socket, messages) => {
    await waitForMessage(messages, "host.hello");
    socket.send(JSON.stringify(createHcpEnvelope("host.accepted", { protocol_version: HCP_VERSION, heartbeat_interval_seconds: 60 })));
    await waitForMessage(messages, "host.capabilities.updated");
    socket.send(JSON.stringify({ ...createHcpEnvelope("host.providers.setup.request", request), id: "setup-1" }));
    await waitForMessage(messages, "host.providers.setup.result");
    socket.send(JSON.stringify({ ...createHcpEnvelope("host.providers.setup.request", request), id: "setup-1" }));
  });
  const config: RunnerConfig = { ...createConfigBase(workspace.root), control_plane_url: server.url, provider_setup: { remote_agents: ["codex"] } };
  await writeFile(configPath, JSON.stringify(config));
  const connection = new RunnerConnection({ config, configPath, runnerVersion: "test", providerSetup: { installRoot, installer: async ({ packageSpec, prefix }) => {
    installs.push(packageSpec);
    const binary = join(prefix, "node_modules", ".bin", "codex");
    await mkdir(join(prefix, "node_modules", ".bin"), { recursive: true });
    await writeFile(binary, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo \"codex-cli 0.161.0\"; exit 0; fi\nexit 1\n");
    await chmod(binary, 0o755);
  } } });
  try {
    await connection.connect();
    const initial = await waitForMessage(server.messages, "host.capabilities.updated");
    assert.deepEqual(initial.payload.provider_setup, { agents: [{ agent: "codex", version: "0.161.0" }] });
    const result = await waitForMessage(server.messages, "host.providers.setup.result");
    const executable = join(installRoot, "codex", "0.161.0", "node_modules", ".bin", "codex");
    assert.deepEqual(result.payload, { request_id: "setup-1", agent: "codex", action: "install",
      outcome: { kind: "installed", version: "0.161.0", changed: true, status: "unauthenticated", login_command: `${executable} login` } });
    const updated = await waitForMessageCountAndGet(server.messages, "host.capabilities.updated", 2);
    const codex = updated.payload.providers.find(provider => provider.driver_kind === "codex");
    assert.equal(codex?.status, "unauthenticated");
    assert.equal(codex?.auth?.login_command, `${executable} login`);
    await waitForMessageCount(server.messages, "host.providers.setup.result", 2);
    const repeated = server.messages.filter(message => message.type === "host.providers.setup.result")[1]!;
    assert.deepEqual(repeated.payload, result.payload);
    assert.deepEqual(installs, ["@openai/codex@0.161.0"]);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(server.messages.filter(message => message.type === "host.capabilities.updated").length, 2, "a replayed result changes nothing");
  } finally { await connection.close(); await server.close(); await workspace.cleanup(); }
});

it("browses directories without probing or publishing another capability snapshot", async () => {
  const workspace = await createWorkspace();
  const configPath = join(workspace.root, "runner.json");
  const server = await startServer(async (socket, messages) => {
    await waitForMessage(messages, "host.hello");
    socket.send(JSON.stringify(createHcpEnvelope("host.accepted", {protocol_version: HCP_VERSION, heartbeat_interval_seconds: 60})));
    const capabilities = await waitForMessage(messages, "host.capabilities.updated");
    socket.send(JSON.stringify(createHcpEnvelope("host.workspaces.request", {
      expected_revision: capabilities.payload.workspace_management!.revision,
      expires_at: new Date(Date.now()+10000).toISOString(), operation: {kind: "browse", path: workspace.root},
    })));
  });
  const config: RunnerConfig = {...createConfigBase(workspace.root), control_plane_url: server.url, workspaces: [], workspace_management: {allowed_roots: [workspace.root]}};
  await writeFile(configPath, JSON.stringify(config));
  const connection = new RunnerConnection({config, configPath, runnerVersion: "test"});
  try {
    await connection.connect();
    const result = await waitForMessage(server.messages, "host.workspaces.result");
    assert.equal(result.payload.outcome.kind, "directory");
    assert.equal(server.messages.filter(message => message.type === "host.capabilities.updated").length, 1);
    assert.equal(typeof result.metadata?.duration_ms, "number");
  } finally { await connection.close(); await server.close(); await workspace.cleanup(); }
});

it("sleeps warm transport without reconnect churn and wakes once on demand", async () => {
  const workspace = await createWorkspace();
  let connections = 0;
  const closes: number[] = [];
  const server = await startServer(async (socket, messages) => {
    connections++;
    socket.on("close", code => closes.push(code));
    await waitForMessage(messages, "host.hello");
    socket.send(JSON.stringify(createHcpEnvelope("host.accepted", {protocol_version: HCP_VERSION, heartbeat_interval_seconds: 60})));
  });
  let update: (state: {generation: number; pending: boolean}) => void = () => undefined;
  let unavailable = () => {};
  let disposed = false;
  const config: RunnerConfig = {...createConfigBase(workspace.root), control_plane_url: server.url};
  const sessions = new HarnessSessionManager(config);
  let busy = false;
  sessions.hasActiveWork = () => busy;
  sessions.activeSessionCount = () => 1; // An idle warm session must not pin the socket.
  const connection = new RunnerConnection({config, runnerVersion: "test", harnessSessions: sessions, idleMs: 50,
    reconnect: {initialDelayMs: 10, maxDelayMs: 10}, demandSource: {subscribe(onUpdate, onUnavailable) {
      update = onUpdate; unavailable = onUnavailable;
      update({generation: 0, pending: false});
      return () => {disposed = true;};
    }}});
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  try {
    busy = true;
    await connection.connect();
    await waitForMessage(server.messages, "host.capabilities.updated");
    await pause(150);
    assert.deepEqual(closes, []);
    busy = false;
    await pause(150);
    assert.deepEqual(closes, [4001]);
    assert.equal(connections, 1);
    update({generation: 1, pending: true});
    await waitForMessageCountAndGet(server.messages, "host.capabilities.updated", 2);
    await pause(150);
    assert.equal(connections, 2);
    assert.deepEqual(closes, [4001]);
    update({generation: 1, pending: false});
    await pause(150);
    assert.deepEqual(closes, [4001, 4001]);
    unavailable(); // Fail safe: reconnect if the independent wake path is lost.
    await waitForMessageCountAndGet(server.messages, "host.capabilities.updated", 3);
    await pause(150);
    assert.equal(connections, 3);
    assert.deepEqual(closes, [4001, 4001]);
  } finally {await connection.close(); await server.close(); await workspace.cleanup();}
  assert.equal(disposed, true);
});

it("a woken runner reports its last observed agents at once, then only what changed", async () => {
  const workspace = await createWorkspace();
  const server = await startServer(async (socket, messages) => {
    await waitForMessage(messages, "host.hello");
    socket.send(JSON.stringify(createHcpEnvelope("host.accepted", {protocol_version: HCP_VERSION, heartbeat_interval_seconds: 60})));
  });
  let update: (state: {generation: number; pending: boolean}) => void = () => undefined;
  const config: RunnerConfig = {...createConfigBase(workspace.root), control_plane_url: server.url};
  const sessions = new HarnessSessionManager(config);
  const observed = await sessions.providerDriverStatuses();
  const probes: ((statuses: typeof observed) => void)[] = [];
  sessions.providerDriverStatuses = () => new Promise(resolve => {probes.push(resolve);});
  const connection = new RunnerConnection({config, runnerVersion: "test", harnessSessions: sessions, idleMs: 50,
    demandSource: {subscribe(onUpdate) {update = onUpdate; update({generation: 0, pending: false}); return () => undefined;}}});
  const probe = async (count: number) => {while (probes.length < count) await new Promise(resolve => setTimeout(resolve, 5)); return probes[count - 1]!;};
  const statusesOf = (message: {payload: unknown}) => (message.payload as {providers: {status: string}[]}).providers.map(provider => provider.status);
  try {
    await connection.connect();
    (await probe(1))(observed);
    const first = await waitForMessage(server.messages, "host.capabilities.updated");
    await waitForMessageCountAndGet(server.messages, "host.hello", 1);
    // Sleep, then wake: the second report arrives while the new probe is still unanswered.
    await new Promise(resolve => setTimeout(resolve, 150));
    update({generation: 1, pending: true});
    const woken = await waitForMessageCountAndGet(server.messages, "host.capabilities.updated", 2);
    assert.deepEqual(statusesOf(woken), statusesOf(first));
    (await probe(2))(observed.map(status => ({...status, available: false, status: "unauthenticated" as const})));
    const changed = await waitForMessageCountAndGet(server.messages, "host.capabilities.updated", 3);
    assert.ok(statusesOf(changed).every(status => status === "unauthenticated"));
  } finally {await connection.close(); await server.close(); await workspace.cleanup();}
});
