#!/usr/bin/env node
// A scripted fake `agy` CLI (`models` and `acp`) for AntigravityHarnessAdapter tests.
import {appendFileSync} from "node:fs";
import {createInterface} from "node:readline";

const env = process.env;
const args = process.argv.slice(2);
const record = frame => {if (env.FAKE_AGY_RECORD) appendFileSync(env.FAKE_AGY_RECORD, `${JSON.stringify(frame)}\n`);};

// Like `agy`: a Google Cloud profile fails without its credentials instead of using the machine's Google sign-in.
const signIn = env.AGY_ADC_AUTH === "true" ? env.GOOGLE_APPLICATION_CREDENTIALS : "machine-google-account";

if (args[0] === "models") {
  record({type: "models", signIn});
  if (!signIn) {
    process.stderr.write("Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n");
    process.exit(1);
  }
  if (env.FAKE_AGY_MODELS_AUTH === "1") {
    process.stderr.write("Error: authentication required; run agy acp --login\n");
    process.exit(1);
  }
  if (env.FAKE_AGY_MODELS_EMPTY === "1") {
    process.stdout.write("Fetching available models...\n");
    process.exit(0);
  }
  process.stdout.write([
    "Fetching available models...",
    "gemini-4-neon-high\tGemini 4 Neon (High)",
    "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
    "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
    "gemini-4-neon-low\tGemini 4 Neon (Low)",
    "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
  ].join("\n") + "\n");
  process.exit(0);
}

if (args[0] !== "acp") {
  process.stderr.write(`Unknown subcommand: ${args[0] ?? ""}\n`);
  process.exit(2);
}

record({type: "launch", args, signIn});
const send = frame => process.stdout.write(`${JSON.stringify({jsonrpc: "2.0", ...frame})}\n`);
const update = (sessionId, value) => send({method: "session/update", params: {sessionId, update: value}});
const text = (sessionId, value, kind = "agent_message_chunk") => update(sessionId, {sessionUpdate: kind, content: {type: "text", text: value}});

const models = {
  currentModelId: "gemini-4-neon-high",
  availableModels: [
    {modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)"},
    {modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)"},
    {modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)"},
    {modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)"},
    {modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)"},
  ],
};
const modes = {
  currentModeId: "default",
  availableModes: [
    {id: "default", name: "Default"},
    {id: "accept-edits", name: "Accept edits"},
    {id: "auto", name: "Auto"},
    {id: "plan", name: "Plan"},
  ],
};

let activePrompt;

createInterface({input: process.stdin}).on("line", line => {
  if (!line.trim()) return;
  const frame = JSON.parse(line);
  record(frame);
  const {id, method, params} = frame;
  switch (method) {
    case "initialize":
      if (env.FAKE_AGY_INIT_AUTH === "1") return send({id, error: {code: -32000, message: "Authentication required"}});
      return send({
        id,
        result: {
          protocolVersion: Number(env.FAKE_AGY_PROTOCOL ?? 1),
          agentInfo: {name: "Antigravity ACP Server", version: "1.5.27"},
          agentCapabilities: {
            loadSession: env.FAKE_AGY_LOAD !== "0",
            mcpCapabilities: {http: env.FAKE_AGY_MCP_HTTP !== "0"},
          },
          authMethods: [{id: "oauth-personal", name: "Log in with Google"}],
        },
      });
    case "session/new":
      return send({id, result: {sessionId: "agy-sess-1", models, modes}});
    case "session/load":
      return send({id, result: {models, modes}});
    case "session/set_model":
      return send({id, result: {}});
    case "session/set_mode":
      return send({id, result: {}});
    case "session/prompt": {
      const scenario = params.prompt.find(block => block.type === "text")?.text ?? "";
      const finish = stopReason => {
        if (activePrompt?.id === id) {
          activePrompt = undefined;
          send({id, result: {stopReason}});
        }
      };
      activePrompt = {id, finish};
      text(params.sessionId, "plan-thought", "agent_thought_chunk");
      text(params.sessionId, `agy:${scenario}`);
      return finish("end_turn");
    }
    case "session/cancel":
      activePrompt?.finish("cancelled");
      return;
    default:
      if (id !== undefined) send({id, error: {code: -32601, message: `Unknown method ${method}`}});
  }
});
