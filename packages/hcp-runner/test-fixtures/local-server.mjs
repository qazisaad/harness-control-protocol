// A scripted local server. Its behaviour comes from control.json in its folder, which a test may rewrite while it runs.
// It records its life in processes.log and every call it receives in calls.log.
import {appendFileSync, existsSync, readFileSync, watchFile} from "node:fs";
import {McpServer} from "@modelcontextprotocol/server";
import {serveStdio} from "@modelcontextprotocol/server/stdio";
import {z} from "zod";

const control = () => existsSync("control.json") ? JSON.parse(readFileSync("control.json", "utf8")) : {};
appendFileSync("processes.log", `start ${process.pid}\n`);
process.on("exit", () => appendFileSync("processes.log", `end ${process.pid}\n`));
// A server may need a moment to save its work after its runner is gone.
if (control().linger_ms) process.stdin.on("end", () => setTimeout(() => undefined, control().linger_ms));
process.stderr.write("one-time code 123-456\n");

const mode = process.argv[2] ?? "modern";
if (mode === "crash") setTimeout(() => process.exit(3), 20);
else if (mode === "old") {
  // Like servers on early libraries: anything before `initialize` ends the process.
  let started = false, text = "";
  const reply = (id, result) => process.stdout.write(`${JSON.stringify({jsonrpc: "2.0", id, result})}\n`);
  process.stdin.on("data", chunk => {
    text += chunk;
    for (let end; (end = text.indexOf("\n")) >= 0; text = text.slice(end + 1)) {
      const {id, method, params} = JSON.parse(text.slice(0, end));
      if (method === "initialize") {
        started = true;
        reply(id, {protocolVersion: "2025-06-18", serverInfo: {name: "old", version: "1"}, capabilities: {tools: {}, resources: {subscribe: true}}});
      } else if (!started) process.exit(1);
      else if (method === "tools/list") reply(id, {tools: [{name: "act", inputSchema: {type: "object"}}]});
      else if (method === "tools/call") reply(id, {content: [{type: "text", text: "old"}]});
      else if (method === "resources/subscribe") reply(id, {});
      else if (method === "resources/read") reply(id, {contents: [{uri: params.uri, text: JSON.stringify(control().status ?? {state: "ready"})}]});
    }
  });
  process.stdin.on("end", () => process.exit(0));
} else {
  serveStdio(() => {
    const server = new McpServer({name: "scripted", version: "1"}, {capabilities: {resources: {subscribe: true}}});
    const uri = "hcp://local-server/status";
    if (mode !== "no-status") server.registerResource("status", uri, {}, () => {
      const {status = {state: "ready"}} = control();
      if (status === "broken") throw new Error("disk problem");
      return {contents: [{uri, text: JSON.stringify(status)}]};
    });
    const tool = server.registerTool("act", {description: control().description ?? "Act once.", inputSchema: z.object({}).passthrough()}, async (input, context) => {
      appendFileSync("calls.log", `${JSON.stringify(input)}\n`);
      const {hold_ms: hold = 0, result_bytes: bytes = 0, crash} = control();
      if (crash) process.exit(4);
      if (hold) await new Promise(resolve => {const timer = setTimeout(resolve, hold);
        context.mcpReq.signal.addEventListener("abort", () => {clearTimeout(timer); appendFileSync("calls.log", "stopped\n"); resolve();});});
      return {content: [{type: "text", text: "x".repeat(bytes) || "done"}]};
    });
    server.registerTool("other", {description: "x".repeat(control().catalog_bytes ?? 1), inputSchema: z.object({})}, () => ({content: []}));
    watchFile("control.json", {interval: 20}, () => {
      const {description} = control();
      if (description) tool.update({description});
      void server.server.sendResourceUpdated({uri});
    }).unref();
    return server;
  });
}
