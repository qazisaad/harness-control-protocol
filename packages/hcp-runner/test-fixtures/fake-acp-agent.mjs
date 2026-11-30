#!/usr/bin/env node
// A scripted Agent Client Protocol v1 agent over stdio, for HCP's generic ACP driver tests.
// The prompt text selects the scenario; FAKE_ACP_RECORD receives every client frame as JSON lines.
import {appendFileSync} from "node:fs";
import {createInterface} from "node:readline";

const env = process.env;
const record = frame => {if (env.FAKE_ACP_RECORD) appendFileSync(env.FAKE_ACP_RECORD, `${JSON.stringify(frame)}\n`);};
const send = frame => process.stdout.write(`${JSON.stringify({jsonrpc: "2.0", ...frame})}\n`);
const update = (sessionId, value) => send({method: "session/update", params: {sessionId, update: value}});
const text = (sessionId, value, kind = "agent_message_chunk") => update(sessionId, {sessionUpdate: kind, content: {type: "text", text: value}});

let nextId = 1000;
const waiting = new Map();
const ask = (method, params) => new Promise(resolve => {const id = nextId++; waiting.set(id, resolve); send({id, method, params});});
let activePrompt;

const models = env.FAKE_ACP_MODELS ? {currentModelId: "m1", availableModels: [{modelId: "m1", name: "One"}, {modelId: "m2", name: "Two"}]} : undefined;

async function prompt(id, {sessionId, prompt: blocks}) {
  const scenario = blocks.find(block => block.type === "text")?.text ?? "";
  const finish = (stopReason, extra = {}) => {if (activePrompt?.id === id) {activePrompt = undefined; send({id, result: {stopReason, ...extra}});}};
  activePrompt = {id, finish};
  if (scenario.includes("SCENARIO:tool")) {
    update(sessionId, {sessionUpdate: "tool_call", toolCallId: "call-1", title: "Run ls", kind: "execute", status: "pending", rawInput: {command: "ls"}});
    const reply = await ask("session/request_permission", {sessionId, toolCall: {toolCallId: "call-1", title: "Run ls", kind: "execute", rawInput: {command: "ls"}},
      options: [{optionId: "allow", name: "Allow", kind: "allow_once"}, {optionId: "always", name: "Always", kind: "allow_always"}, {optionId: "deny", name: "Deny", kind: "reject_once"}]});
    if (reply.outcome.outcome === "cancelled") return finish("cancelled");
    const allowed = reply.outcome.optionId === "allow";
    update(sessionId, {sessionUpdate: "tool_call_update", toolCallId: "call-1", status: allowed ? "completed" : "failed", rawOutput: allowed ? {stdout: "a.txt"} : {error: "denied"}});
    text(sessionId, allowed ? "approved" : "rejected");
    return finish("end_turn");
  }
  if (scenario.includes("SCENARIO:usage")) {
    // ACP v1 unstable usage reporting: context occupancy and cumulative cost, then per-turn token usage.
    const currency = scenario.includes("SCENARIO:usage-eur") ? "EUR" : "USD";
    update(sessionId, {sessionUpdate: "usage_update", used: 1200, size: scenario.includes("unknown-window") ? 0 : 200000,
      cost: {amount: 0.012, currency}});
    text(sessionId, "counted");
    return finish("end_turn", {usage: {totalTokens: 1500, inputTokens: 1000, outputTokens: 500, thoughtTokens: 120, cachedReadTokens: 200}});
  }
  if (scenario.includes("SCENARIO:hang")) {text(sessionId, "working"); return;}
  if (scenario.includes("SCENARIO:silent")) return;
  if (scenario.includes("SCENARIO:crash")) {text(sessionId, "partial"); setTimeout(() => process.exit(3), 20); return;}
  if (scenario.includes("SCENARIO:refuse")) return finish("refusal");
  if (scenario.includes("SCENARIO:garbage")) {process.stdout.write("not json\n"); return;}
  text(sessionId, "thinking", "agent_thought_chunk");
  update(sessionId, {sessionUpdate: "plan", entries: [{content: "Say hello", priority: "high", status: "in_progress"}, {content: "Stop", priority: "low", status: "pending"}]});
  update(sessionId, {sessionUpdate: "available_commands_update", availableCommands: []});
  text(sessionId, "Hello ");
  text(sessionId, `world:${scenario.slice(-40)}`);
  finish("end_turn");
}

createInterface({input: process.stdin}).on("line", line => {
  if (!line.trim()) return;
  const frame = JSON.parse(line);
  record(frame);
  if (frame.method === undefined) {waiting.get(frame.id)?.(frame.result); waiting.delete(frame.id); return;}
  const {id, method, params} = frame;
  switch (method) {
    case "initialize":
      return send({id, result: {protocolVersion: Number(env.FAKE_ACP_PROTOCOL ?? 1), agentInfo: {name: "fake-acp", version: "1.0.0"},
        agentCapabilities: {loadSession: env.FAKE_ACP_LOAD === "1", mcpCapabilities: {http: false, sse: false}}, authMethods: []}});
    case "session/new":
      if (env.FAKE_ACP_AUTH === "1") return send({id, error: {code: -32000, message: "Authentication required"}});
      return send({id, result: {sessionId: "sess-1", ...(models ? {models} : {})}});
    case "session/load":
      // Replays history before answering, as ACP requires.
      text(params.sessionId, "old question", "user_message_chunk");
      text(params.sessionId, "old answer");
      return send({id, result: {}});
    case "session/set_model":
      if (env.FAKE_ACP_HOLD_MODEL === "1") return;
      return send({id, result: {}});
    case "session/prompt":
      return void prompt(id, params);
    case "session/cancel":
      if (env.FAKE_ACP_IGNORE_CANCEL !== "1") activePrompt?.finish("cancelled");
      return;
    default:
      if (id !== undefined) send({id, error: {code: -32601, message: `Unknown method ${method}`}});
  }
});
