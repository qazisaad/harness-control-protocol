import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Options, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  HARNESS_OUTPUT_SCHEMA_MAX_BYTES,
  harnessOutputSchemaSchema,
  hcpSessionStartPayloadSchema,
  hcpTurnSendPayloadSchema,
  type HarnessOutputSchema,
  type HcpSessionStartPayload,
} from "@harness-control/protocol";
import { ProviderInstanceConfigSchema, RunnerConfigSchema } from "../config/index.js";
import { ClaudeHarnessAdapter } from "./adapters.js";
import { createClaudeTurn, type ClaudeQueryFactory } from "./adapters/providers/claude-runtime.js";
import { codexOutputSchema, decodeCodexOutput } from "./adapters/providers/codex-output.js";
import type { CodexRpc } from "./adapters/providers/codex-rpc.js";
import { runRetainedCodexTurn, type CodexRuntimeLease } from "./adapters/providers/codex-runtime.js";
import { NATIVE_TURN_LIMITS, NativeTurnMonitor } from "./adapters/providers/native-turn-monitor.js";
import {
  HarnessAdapterRegistry,
  HarnessSessionManager,
  type HarnessAdapter,
  type HarnessAdapterTurnInput,
} from "./index.js";

const SAMPLE_SCHEMA: HarnessOutputSchema = {
  type: "object",
  properties: {
    summary: { type: "string" },
    score: { type: "integer" },
  },
  required: ["summary", "score"],
  additionalProperties: false,
};

test("output_schema enforces object root, bounded size, and forbids plan/compact/resume combinations", () => {
  assert.equal(harnessOutputSchemaSchema.safeParse(SAMPLE_SCHEMA).success, true);
  assert.equal(harnessOutputSchemaSchema.safeParse({ type: "string" }).success, false);
  assert.equal(harnessOutputSchemaSchema.safeParse({ type: "array", items: { type: "string" } }).success, false);
  assert.equal(
    harnessOutputSchemaSchema.safeParse({
      type: "object",
      description: "x".repeat(HARNESS_OUTPUT_SCHEMA_MAX_BYTES + 1),
    }).success,
    false,
  );
  assert.equal(
    hcpTurnSendPayloadSchema.safeParse({
      session_id: "s",
      turn_id: "t",
      input: "Analyze",
      mode: "plan",
      output_schema: SAMPLE_SCHEMA,
    }).success,
    false,
  );
  assert.equal(
    hcpTurnSendPayloadSchema.safeParse({
      session_id: "s",
      turn_id: "t",
      input: "",
      action: "compact",
      output_schema: SAMPLE_SCHEMA,
    }).success,
    false,
  );
  assert.equal(
    hcpSessionStartPayloadSchema.safeParse({
      session_id: "s",
      workspace_id: "w",
      provider_instance_id: "p",
      driver_kind: "codex",
      cwd: "/tmp/workspace",
      sandbox_mode: "read_only",
      approval_policy: "ask",
      continue_session: false,
      model_selection: { model: "gpt-5" },
      mcp_servers: [],
      first_turn: {
        turn_id: "t1",
        input: "Plan",
        not_after: "2026-01-01T00:05:00Z",
        mode: "plan",
        output_schema: SAMPLE_SCHEMA,
      },
    }).success,
    false,
  );
});

test("manager forwards output_schema from first_turn and sendTurn, and rejects unsupported adapters", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "hcp-output-schema-mgr-"));
  const calls: HarnessAdapterTurnInput[] = [];
  const adapter: HarnessAdapter = {
    driverKind: "example.structured",
    structuredOutput: true,
    async probe() {
      return { driver_kind: "example.structured", installed: true, available: true, models: [] };
    },
    async validateStart() {},
    async startSession() {
      return { adapter_session_id: "native" };
    },
    async sendTurn(input) {
      calls.push(input);
      return [
        {
          event_type: "turn.completed",
          turn_id: input.payload.turn_id,
          data: {
            status: "completed",
            final_output: {
              final_text: '{"summary":"ok","score":10}',
              structured_output: { summary: "ok", score: 10 },
            },
          },
        },
      ];
    },
    async cancelTurn() {
      return [];
    },
    async stopSession() {
      return [];
    },
  };
  const config = RunnerConfigSchema.parse({
    runner_id: "structured",
    control_plane_url: "ws://localhost:1",
    workspaces: [{ id: "workspace", path: cwd }],
    provider_instances: [{ id: "provider", driver_kind: adapter.driverKind }],
  });
  const manager = new HarnessSessionManager(config, { adapterRegistry: new HarnessAdapterRegistry([adapter]) });
  try {
    const startPayload: HcpSessionStartPayload = {
      session_id: "session-1",
      workspace_id: "workspace",
      provider_instance_id: "provider",
      driver_kind: adapter.driverKind,
      cwd,
      sandbox_mode: "read_only",
      approval_policy: "ask",
      continue_session: false,
      model_selection: { model: "model" },
      mcp_servers: [],
      first_turn: {
        turn_id: "turn-1",
        input: "Check health",
        not_after: new Date(Date.now() + 60_000).toISOString(),
        output_schema: SAMPLE_SCHEMA,
      },
    };
    hcpSessionStartPayloadSchema.parse(startPayload);
    await manager.startSession(startPayload);
    const firstTurnEvents: unknown[] = [];
    await manager.sendFirstTurn(startPayload, event => firstTurnEvents.push(event));
    assert.deepEqual(calls[0]?.payload.output_schema, SAMPLE_SCHEMA);

    const secondEvents = await manager.sendTurn({
      session_id: "session-1",
      turn_id: "turn-2",
      input: "Check again",
      output_schema: SAMPLE_SCHEMA,
    });
    assert.deepEqual(calls[1]?.payload.output_schema, SAMPLE_SCHEMA);
    const completed = secondEvents.find(event => event.event_type === "turn.completed");
    assert.deepEqual((completed?.data as { final_output?: { structured_output?: unknown } })?.final_output?.structured_output, {
      summary: "ok",
      score: 10,
    });

    delete (adapter as { structuredOutput?: true }).structuredOutput;
    await assert.rejects(
      manager.sendTurn({
        session_id: "session-1",
        turn_id: "turn-3",
        input: "No capability",
        output_schema: SAMPLE_SCHEMA,
      }),
      /does not declare native structured output/,
    );
    await manager.stopSession("session-1", "test");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("Codex restores optional fields in list items and preserves explicit nullable values", () => {
  const item = { type: "object", additionalProperties: false, required: ["id"],
    properties: { id: { type: "integer" }, body: { type: "string" },
      note: { anyOf: [{type: "string"}, {type: "null"}] } } };
  const schema: HarnessOutputSchema = { type: "object", additionalProperties: false,
    properties: { issues: { type: "array", items: item } }, required: ["issues"] };
  assert.partialDeepStrictEqual(codexOutputSchema(schema), { properties: { issues: { items: {
    required: ["id", "body", "note"], properties: { body: {anyOf: [{type: "string"}, {type: "null"}]},
      note: item.properties.note }
  } } } });
  assert.deepEqual(decodeCodexOutput(schema, '{"issues":[{"id":1,"body":null,"note":null},{"id":2,"body":"","note":"ok"}]}'),
    {issues: [{id: 1, note: null}, {id: 2, body: "", note: "ok"}]});
  assert.deepEqual(item.required, ["id"]);
});

test("Codex forwards outputSchema on turn/start, parses structured_output, and fails closed on non-JSON", async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "hcp-codex-output-schema-")));
  const makeRpc = (replyText: string) => {
    const calls: { method: string; params: unknown }[] = [];
    const rpc: Record<string, unknown> = {
      onNotification: undefined as ((message: { method?: string; params?: unknown }) => void) | undefined,
      onClose: undefined as ((error?: Error) => void) | undefined,
      notify() {},
      setRequestHandler() {},
      removeRequestHandler() {},
      observeNotifications() {
        return () => {};
      },
      process: { stop: async () => {} },
      async request(method: string, params: unknown) {
        calls.push({ method, params });
        if (method === "initialize") return {};
        if (method === "config/read") return { config: {} };
        if (method === "mcpServerStatus/list") return { data: [], nextCursor: null };
        if (method === "thread/start") {
          return {
            thread: { id: "thread-1" },
            approvalPolicy: "never",
            approvalsReviewer: "user",
            sandbox: { type: "readOnly" },
          };
        }
        if (method === "turn/start") {
          queueMicrotask(() => {
            const notify = rpc.onNotification as (message: { method?: string; params?: unknown }) => void;
            notify({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "codex-turn-1" } } });
            notify({
              method: "item/completed",
              params: {
                threadId: "thread-1",
                turnId: "codex-turn-1",
                item: { id: "msg-1", type: "agentMessage", text: replyText },
              },
            });
            notify({
              method: "turn/completed",
              params: { threadId: "thread-1", turn: { id: "codex-turn-1", status: "completed", error: null } },
            });
          });
          return { turn: { id: "codex-turn-1" } };
        }
        throw new Error(`Unexpected RPC method: ${method}`);
      },
    };
    return { rpc: rpc as unknown as CodexRpc, calls };
  };

  const cachedSettings = {
    threadId: "thread-1",
    threadSettings: {
      model: "gpt-5.3-codex",
      effort: null,
      serviceTier: null,
      summary: "auto",
      collaborationMode: {
        mode: "default" as const,
        settings: { model: "gpt-5.3-codex", reasoning_effort: null, developer_instructions: null },
      },
      cwd,
      approvalPolicy: "never",
      approvalsReviewer: "user" as const,
      sandboxPolicy: { type: "readOnly" as const },
    },
  };

  try {
    const optional: HarnessOutputSchema = { type: "object", additionalProperties: false,
      properties: {issue: {...SAMPLE_SCHEMA, required: ["summary"]}}, required: ["issue"] };
    const valid = makeRpc('{"issue":{"summary":"green","score":null}}');
    const lease: CodexRuntimeLease = {
      rpc: valid.rpc,
      settings: cachedSettings,
      usageFresh: true,
    } as unknown as CodexRuntimeLease;
    const monitor = new NativeTurnMonitor(NATIVE_TURN_LIMITS, () => {});
    let output;
    try {
      output = await runRetainedCodexTurn(
        {
          startPayload: {
            session_id: "session-1",
            workspace_id: "workspace",
            cwd,
            provider_instance_id: "provider",
            driver_kind: "codex",
            sandbox_mode: "read_only",
            approval_policy: "full_access",
            continue_session: false,
            model_selection: { model: "gpt-5.3-codex" },
            mcp_servers: [],
          },
          payload: {
            session_id: "session-1",
            turn_id: "turn-1",
            input: "Return JSON",
            output_schema: optional,
          },
          provider: ProviderInstanceConfigSchema.parse({ id: "provider", driver_kind: "codex" }),
          session: { adapter_session_id: "session-1" },
          mcpServers: [],
        },
        new AbortController().signal,
        () => {},
        monitor,
        lease,
      );
    } finally {
      monitor.close();
    }
    const turnStart = valid.calls.find(call => call.method === "turn/start");
    assert.deepEqual((turnStart?.params as { outputSchema?: unknown })?.outputSchema, {
      ...optional, properties: {issue: {...SAMPLE_SCHEMA, properties: {
        summary: {type: "string"}, score: {anyOf: [{type: "integer"}, {type: "null"}]},
      }}},
    });
    assert.deepEqual(output.structured_output, { issue: {summary: "green"} });
    assert.equal(output.final_text, '{"issue":{"summary":"green","score":null}}');

    const invalid = makeRpc("not json at all");
    const invalidLease: CodexRuntimeLease = {
      rpc: invalid.rpc,
      settings: cachedSettings,
      usageFresh: true,
    } as unknown as CodexRuntimeLease;
    const monitor2 = new NativeTurnMonitor(NATIVE_TURN_LIMITS, () => {});
    try {
      await assert.rejects(
        runRetainedCodexTurn(
          {
            startPayload: {
              session_id: "session-2",
              workspace_id: "workspace",
              cwd,
              provider_instance_id: "provider",
              driver_kind: "codex",
              sandbox_mode: "read_only",
              approval_policy: "full_access",
              continue_session: false,
              model_selection: { model: "gpt-5.3-codex" },
              mcp_servers: [],
            },
            payload: {
              session_id: "session-2",
              turn_id: "turn-2",
              input: "Return JSON",
              output_schema: SAMPLE_SCHEMA,
            },
            provider: ProviderInstanceConfigSchema.parse({ id: "provider", driver_kind: "codex" }),
            session: { adapter_session_id: "session-2" },
            mcpServers: [],
          },
          new AbortController().signal,
          () => {},
          monitor2,
          invalidLease,
        ),
        /non-JSON output/,
      );
    } finally {
      monitor2.close();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("isolated Claude forwards outputFormat and returns structured_output or fails closed", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "hcp-claude-isolated-output-schema-"));
  const seenOptions: Options[] = [];

  function makeFactory(resultMessage: Record<string, unknown>): ClaudeQueryFactory {
    return ({ prompt, options }) => {
      seenOptions.push(options!);
      const sessionId = options!.resume ?? options!.sessionId!;
      async function* stream(): AsyncGenerator<SDKMessage, void> {
        for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
          yield {
            type: "system",
            subtype: "init",
            session_id: sessionId,
            tools: ["Read"],
            cwd: options!.cwd,
            permissionMode: options!.permissionMode,
            mcp_servers: [],
            plugins: [],
          } as unknown as SDKMessage;
          yield {
            session_id: sessionId,
            user_message_uuid: message.uuid,
            ...resultMessage,
          } as unknown as SDKMessage;
          break;
        }
      }
      return Object.assign(stream(), {
        close() {},
        async initializationResult() {
          return {};
        },
      }) as unknown as Query;
    };
  }

  const baseInput = () => ({
    startPayload: {
      session_id: "session-1",
      workspace_id: "workspace",
      cwd,
      provider_instance_id: "provider",
      driver_kind: "claude",
      sandbox_mode: "danger_full_access" as const,
      approval_policy: "full_access" as const,
      continue_session: false,
      model_selection: { model: "sonnet" },
      mcp_servers: [],
    },
    payload: {
      session_id: "session-1",
      turn_id: "turn-1",
      input: "Analyze",
      output_schema: SAMPLE_SCHEMA,
    },
    provider: ProviderInstanceConfigSchema.parse({ id: "provider", driver_kind: "claude" }),
    session: { adapter_session_id: "session-1" },
    mcpServers: [],
  });

  try {
    const okTurn = createClaudeTurn(
      makeFactory({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "",
        structured_output: { summary: "healthy", score: 95 },
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        modelUsage: { sonnet: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
      }),
    );
    const monitor1 = new NativeTurnMonitor(NATIVE_TURN_LIMITS, () => {});
    const out = await okTurn(baseInput(), new AbortController().signal, () => {}, monitor1);
    monitor1.close();
    assert.deepEqual(seenOptions[0]?.outputFormat, { type: "json_schema", schema: SAMPLE_SCHEMA });
    assert.deepEqual(out.structured_output, { summary: "healthy", score: 95 });

    const retryFailTurn = createClaudeTurn(
      makeFactory({
        type: "result",
        subtype: "error_max_structured_output_retries",
        is_error: true,
      }),
    );
    const monitor2 = new NativeTurnMonitor(NATIVE_TURN_LIMITS, () => {});
    await assert.rejects(
      retryFailTurn(baseInput(), new AbortController().signal, () => {}, monitor2),
      /exhausted structured output retries/,
    );
    monitor2.close();

    const missingTurn = createClaudeTurn(
      makeFactory({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "plain text",
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        modelUsage: { sonnet: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
      }),
    );
    const monitor3 = new NativeTurnMonitor(NATIVE_TURN_LIMITS, () => {});
    await assert.rejects(
      missingTurn(baseInput(), new AbortController().signal, () => {}, monitor3),
      /without returning structured_output/,
    );
    monitor3.close();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("interactive Claude binds outputFormat at open, allows identical schema on later turns, and rejects schema changes", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "hcp-claude-interactive-output-schema-"));
  const seenOptions: Options[] = [];

  class Queue implements AsyncIterable<SDKMessage> {
    items: SDKMessage[] = [];
    wake: (() => void) | undefined;
    closed = false;
    offer(value: unknown) {
      this.items.push(value as SDKMessage);
      this.wake?.();
      this.wake = undefined;
    }
    close() {
      this.closed = true;
      this.wake?.();
      this.wake = undefined;
    }
    async *[Symbol.asyncIterator]() {
      while (!this.closed || this.items.length) {
        const next = this.items.shift();
        if (next) yield next;
        else await new Promise<void>(resolve => {
          this.wake = resolve;
        });
      }
    }
  }

  const factory: ClaudeQueryFactory = ({ prompt, options }) => {
    seenOptions.push(options!);
    const nativeId = options!.resume ?? options!.sessionId!;
    const queue = new Queue();
    void (async () => {
      let initialized = false;
      let count = 0;
      for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
        count++;
        queue.offer({ session_id: nativeId, type: "command_lifecycle", command_uuid: message.uuid, state: "queued" });
        queue.offer({ session_id: nativeId, type: "command_lifecycle", command_uuid: message.uuid, state: "started" });
        if (!initialized) {
          initialized = true;
          queue.offer({
            session_id: nativeId,
            type: "system",
            subtype: "init",
            tools: ["Read"],
            cwd: options!.cwd,
            permissionMode: options!.permissionMode,
            mcp_servers: [],
            plugins: [],
          });
        }
        queue.offer({
          session_id: nativeId,
          type: "result",
          subtype: "success",
          is_error: false,
          user_message_uuid: message.uuid,
          result: "",
          structured_output: { summary: `turn-${count}`, score: count },
          usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          modelUsage: {
            sonnet: {
              inputTokens: count * 10,
              outputTokens: count * 4,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
            },
          },
        });
      }
    })().catch(() => queue.close());
    return Object.assign(queue[Symbol.asyncIterator](), {
      close() {
        queue.close();
      },
      async initializationResult() {
        return {};
      },
      async mcpServerStatus() {
        return [];
      },
    }) as unknown as Query;
  };

  const adapter = new ClaudeHarnessAdapter({ queryFactory: factory });
  const config = RunnerConfigSchema.parse({
    runner_id: "claude-structured",
    control_plane_url: "ws://localhost:1",
    workspaces: [{ id: "workspace", path: cwd }],
    provider_instances: [{ id: "provider", driver_kind: "claude" }],
  });
  const manager = new HarnessSessionManager(config, { adapterRegistry: new HarnessAdapterRegistry([adapter]) });
  try {
    await manager.startSession({
      session_id: "session-1",
      workspace_id: "workspace",
      provider_instance_id: "provider",
      driver_kind: "claude",
      cwd,
      sandbox_mode: "danger_full_access",
      approval_policy: "full_access",
      execution_profile: "interactive",
      continue_session: false,
      model_selection: { model: "sonnet" },
      mcp_servers: [],
    });

    const turn1 = await manager.sendTurn({
      session_id: "session-1",
      turn_id: "turn-1",
      input: "First",
      output_schema: SAMPLE_SCHEMA,
    });
    assert.deepEqual(seenOptions[0]?.outputFormat, { type: "json_schema", schema: SAMPLE_SCHEMA });
    assert.deepEqual(
      (turn1.find(e => e.event_type === "turn.completed")?.data as { final_output?: { structured_output?: unknown } })
        ?.final_output?.structured_output,
      { summary: "turn-1", score: 1 },
    );

    const turn2 = await manager.sendTurn({
      session_id: "session-1",
      turn_id: "turn-2",
      input: "Second",
      output_schema: SAMPLE_SCHEMA,
    });
    assert.deepEqual(
      (turn2.find(e => e.event_type === "turn.completed")?.data as { final_output?: { structured_output?: unknown } })
        ?.final_output?.structured_output,
      { summary: "turn-2", score: 2 },
    );

    const turn3 = await manager.sendTurn({
      session_id: "session-1",
      turn_id: "turn-3",
      input: "Different schema",
      output_schema: { type: "object", properties: { other: { type: "boolean" } }, required: ["other"] },
    });
    const failed = turn3.find(e => e.event_type === "turn.failed");
    assert.ok(failed, "expected turn.failed when output_schema changes on an open interactive Claude session");
    assert.equal((failed.data as { error?: { code?: string } }).error?.code, "output_schema_change_unsupported");

    await manager.stopSession("session-1", "test");
  } finally {
    await adapter.close();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("Codex preserves thread/start default reasoningEffort when caller omits reasoningEffort option", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "hcp-codex-default-effort-"));
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let onNotification: ((message: Record<string, unknown>) => void) | undefined;
  const observers = new Set<(message: Record<string, unknown>) => void>();
  const notify = (message: Record<string, unknown>) => {
    onNotification?.(message);
    for (const observer of [...observers]) observer(message);
  };
  const rpc = {
    process: { stop: async () => {}, stderr: "" },
    set onNotification(fn: ((message: Record<string, unknown>) => void) | undefined) { onNotification = fn; },
    get onNotification() { return onNotification; },
    set onFailure(_fn: ((error: Error) => void) | undefined) {},
    setRequestHandler() {},
    removeRequestHandler() {},
    observeNotifications(fn: (message: Record<string, unknown>) => void) {
      observers.add(fn);
      return () => { observers.delete(fn); };
    },
    notify() {},
    async request(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      if (method === "initialize") return {};
      if (method === "config/read") return { config: {} };
      if (method === "mcpServerStatus/list") return { data: [] };
      if (method === "thread/start") {
        return {
          thread: { id: "thread-1" },
          sandbox: { type: "readOnly" },
          approvalPolicy: "never",
          approvalsReviewer: "user",
          reasoningEffort: "medium",
        };
      }
      if (method === "thread/settings/update") {
        queueMicrotask(() => notify({
          method: "thread/settings/updated",
          params: {
            threadId: "thread-1",
            threadSettings: {
              model: params.model,
              effort: params.effort,
              serviceTier: null,
              summary: params.summary,
              collaborationMode: params.collaborationMode,
              cwd,
              approvalPolicy: "never",
              approvalsReviewer: "user",
              sandboxPolicy: { type: "readOnly" },
            },
          },
        }));
        return {};
      }
      if (method === "turn/start") {
        queueMicrotask(() => {
          notify({
            method: "item/completed",
            params: { threadId: "thread-1", turnId: "codex-turn-1", item: { id: "msg-1", type: "agentMessage", text: "ok" } },
          });
          notify({
            method: "turn/completed",
            params: { threadId: "thread-1", turn: { id: "codex-turn-1", status: "completed", error: null } },
          });
        });
        return { turn: { id: "codex-turn-1" } };
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    },
  };
  const lease: CodexRuntimeLease = {
    rpc: rpc as unknown as CodexRpc,
    initialized: false,
    usageFresh: true,
  } as unknown as CodexRuntimeLease;
  const monitor = new NativeTurnMonitor(NATIVE_TURN_LIMITS, () => {});
  try {
    await runRetainedCodexTurn(
      {
        startPayload: {
          session_id: "session-1",
          workspace_id: "workspace",
          cwd,
          driver_kind: "codex",
          provider_instance_id: "codex-local",
          sandbox_mode: "read_only",
          approval_policy: "full_access",
          model_selection: { model: "gpt-6.1-sol", options: [{ id: "reasoningSummary", value: "detailed" }] },
          mcp_servers: [],
        },
        payload: {
          session_id: "session-1",
          turn_id: "turn-1",
          input: "Explain this repo",
        },
        provider: { id: "codex-local", driver_kind: "codex" },
        session: { session_id: "session-1" },
        publishContent: true,
      } as unknown as Parameters<typeof runRetainedCodexTurn>[0],
      new AbortController().signal,
      () => {},
      monitor,
      lease,
    );
    const settingsCall = calls.find(c => c.method === "thread/settings/update");
    assert.equal(settingsCall?.params.effort, "medium");
    assert.equal(
      (settingsCall?.params.collaborationMode as { settings: { reasoning_effort: unknown } }).settings.reasoning_effort,
      "medium",
    );
    const turnCall = calls.find(c => c.method === "turn/start");
    assert.equal(turnCall?.params.effort, "medium");
    assert.equal(
      (turnCall?.params.collaborationMode as { settings: { reasoning_effort: unknown } }).settings.reasoning_effort,
      "medium",
    );
  } finally {
    monitor.close();
    await rm(cwd, { recursive: true, force: true });
  }
});
