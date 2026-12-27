#!/usr/bin/env node
// Checks an MCP server the way an HCP runner uses it. It calls only the tools you name. Copy this file into the server's project:
// it needs `@modelcontextprotocol/client` 2.6.0 there.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

import { Client, ProtocolError } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

const USAGE = `Usage: node check-local-server.mjs [options] -- <command> [args]

  --env <NAME>            Pass this variable on to the server. A runner passes only a few basic ones. Repeatable
  --cwd <folder>          Working folder of the server. Default: a new empty folder, because a runner has its own too
  --event <name>          Check this event. Needs --trigger
  --arguments <json>      Arguments of the subscription. Default: {}
  --trigger <command>     Shell command, run here, that makes this event happen once
  --no-history            The service keeps no history: expect a reported gap, not the event, after the server was off
  --switch-account <command>   Shell command, run here, that signs in to another account. Runs last; it is not undone
  --call <json>           Really call this tool: {"name": "...", "arguments": {...}}. Repeatable
  --timeout <seconds>     Longest wait for one event. Default: 30`;

const STATUS_URI = "hcp://local-server/status";
let failures = 0;
const ok = (text) => console.log(`ok       ${text}`);
const fail = (text) => { failures += 1; console.log(`FAIL     ${text}`); };
const notChecked = (text) => console.log(`not run  ${text}`);

/** One server process. The library's own stdio transport may start a second copy, which a single-login service dislikes. */
class ServerProcess {
  pid = null;
  stderr = null;
  strayOutput = [];
  #child;
  #ended;
  #buffer = "";

  constructor({ command, args, cwd, env }) { Object.assign(this, { command, args, cwd, env }); }

  async start() {
    this.#child = spawn(this.command, this.args, { cwd: this.cwd, env: this.env, stdio: ["pipe", "pipe", "inherit"] });
    this.#ended = new Promise((resolve) => this.#child.once("close", (code, signal) => { this.exit = signal ?? code; resolve(); this.onclose?.(); }));
    this.#child.stdin.on("error", (error) => this.onerror?.(error));
    this.#child.stdout.setEncoding("utf8").on("data", (text) => {
      const lines = (this.#buffer + text).split("\n");
      this.#buffer = lines.pop();
      for (const line of lines.filter((entry) => entry.trim())) this.#receive(line);
    });
    await new Promise((resolve, reject) => { this.#child.once("spawn", resolve); this.#child.once("error", reject); });
    this.pid = this.#child.pid;
  }

  #receive(line) {
    let message;
    try { message = JSON.parse(line); } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (message?.jsonrpc === "2.0") this.onmessage?.(message);
    else this.strayOutput.push(line);
  }

  async send(message) { this.#child.stdin.write(`${JSON.stringify(message)}\n`); }

  /** Closes standard input, as a runner does, and says whether the server then stopped by itself. */
  async close() {
    if (this.stoppedAlone !== undefined || !this.pid) return;
    this.stoppedAlone = false;
    this.#child.stdin.end();
    this.stoppedAlone = await Promise.race([this.#ended.then(() => true), delay(2_000, false, { ref: false })]);
    if (!this.stoppedAlone) { this.#child.kill("SIGKILL"); await this.#ended; }
  }
}

async function open(server) {
  const connect = async (mode) => {
    const transport = new ServerProcess(server), events = new EventsClientExtension();
    const client = new Client({ name: "check-local-server", version: "1.0.0" }, { versionNegotiation: { mode }, extensions: [events] });
    try { await client.connect(transport); } catch (error) {
      const exit = transport.exit;
      await transport.close();
      // A server too old for the version question may exit on it; a runner then starts it once more without the question.
      if (exit !== undefined && mode === "auto") return undefined;
      throw exit === undefined ? error : new Error(`The server stopped (${exit}). It must keep running, also without a login. Its paths must be absolute: a runner starts it in its own folder.`);
    }
    return { client, events, transport };
  };
  return await connect("auto") ?? connect("legacy");
}

async function readStatus({ client }) {
  if (!client.getServerCapabilities()?.resources) return undefined;
  try {
    const { contents } = await client.readResource({ uri: STATUS_URI }, { cacheMode: "bypass", timeout: 10_000 });
    return JSON.parse(contents[0]?.text ?? "");
  } catch (error) {
    if (error instanceof ProtocolError && (error.code === -32602 || error.code === -32002)) return undefined;
    throw new Error(`The status resource could not be read: ${error.message}`, { cause: error });
  }
}

function checkStatus(status, client) {
  if (!status) return ok("no status resource: apps treat the server as ready, without an account lock");
  const { state, message, account } = status;
  if (state !== "ready" && state !== "needs_setup") return fail(`status: state is ${JSON.stringify(state)}, not "ready" or "needs_setup"`);
  if (state === "needs_setup" && !message) fail("status: needs_setup has no message, so the owner does not know what to do");
  if (message && /https?:\/\//.test(message)) fail("status: the message has a link in it. Apps save it; show sign-in links on the computer only");
  if (state === "ready" && !account) ok("status: ready, but no account. Right only when the server has no login");
  if (account) {
    const valid = [account.id, account.label].every((value) => typeof value === "string" && value.length >= 1 && value.length <= 512);
    if (!valid) fail("status: account needs an id and a label of 1 to 512 characters");
    else if (/@|^\+?[\d\s()-]{7,}$/.test(account.id)) fail("status: account.id looks like an address or a phone number. Use an opaque ID");
    else ok(`status: ${state}, account "${account.label}"`);
  } else if (state === "needs_setup") ok(`status: needs_setup, "${message}"`);
  if (!client.getServerCapabilities()?.resources?.subscribe) fail("status: the resource cannot be subscribed to, so apps do not see a change");
}

/** The next event, with the cursor a runner would have saved after it. */
async function nextEvent(source, timeoutMs) {
  const events = source[Symbol.asyncIterator]();
  const step = await Promise.race([events.next(), delay(timeoutMs, undefined, { ref: false })]);
  if (!step || step.done) return undefined;
  // The cursor covers an event only once the next one is asked for.
  events.next().catch(() => undefined);
  await delay(0);
  return { event: step.value, cursor: source.cursor };
}

function shell(command) {
  return new Promise((resolve, reject) => spawn(command, { shell: true, stdio: ["ignore", "inherit", "inherit"] })
    .once("error", reject).once("close", (code) => code === 0 ? resolve() : reject(new Error(`This command ended with ${code}: ${command}`))));
}

async function checkEvent(server, first, { name, arguments: arguments_, trigger, noHistory, switchAccount, timeoutMs }) {
  const subscribe = async (session, cursor) => {
    const gaps = [];
    return { gaps, source: await session.events.subscribe({ name, arguments: arguments_, cursor, onGap: (at) => gaps.push(at) }) };
  };
  const skipped = () => {
    notChecked(`event ${name}: whether it survives a restart and keeps its ID, because of the failure above`);
    if (switchAccount) notChecked("another account, because of the failure above");
  };
  const live = await subscribe(first, null);
  await shell(trigger);
  const one = await nextEvent(live.source, timeoutMs);
  if (!one) { fail(`event ${name}: nothing arrived in ${timeoutMs / 1000} seconds after the trigger`); return skipped(); }
  if (Number.isNaN(Date.parse(one.event.timestamp))) fail(`event ${name}: the timestamp is not a date`);
  ok(`event ${name}: arrives, ${JSON.stringify(one.event.data).slice(0, 200)}`);
  if (one.cursor === null) { fail(`event ${name}: has no cursor, so events are lost while the server or the computer is off`); return skipped(); }

  const account = (await readStatus(first))?.account?.id;
  await first.client.close();
  await shell(trigger);
  const second = await open(server);
  try {
    if ((await readStatus(second))?.account?.id !== account) fail("the account ID is different after a restart");
    const resumed = await subscribe(second, one.cursor);
    const two = noHistory ? await afterGap(name, resumed, trigger, timeoutMs) : await afterRestart(name, resumed, one, timeoutMs);

    // Reading again from the older cursor must give the same event the same ID, or an app stores it twice.
    if (two) {
      const repeated = await subscribe(second, one.cursor);
      const again = await nextEvent(repeated.source, timeoutMs);
      if (again?.event.eventId === two.event.eventId) ok(`event ${name}: keeps its ID when it is read again`);
      else fail(`event ${name}: the same event has another ID when it is read again`);
      await repeated.source.cancel();
    } else notChecked(`event ${name}: whether it keeps its ID when it is read again, because of the failure above`);
    await resumed.source.cancel();

    if (!switchAccount) return notChecked("another account: add --switch-account to check it");
    await shell(switchAccount);
    const changed = await waitForAccount(second, account);
    if (!changed) return fail("the status still shows the first account after the switch");
    ok(`status: shows the new account "${changed.label}" without a restart`);
    try {
      const other = await subscribe(second, one.cursor);
      if (await nextEvent(other.source, 3_000)) return fail(`event ${name}: the cursor of the first account gives events to the second one`);
      fail(`event ${name}: the cursor of the first account is accepted. Refuse it while another account is signed in`);
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      ok(`event ${name}: refuses the cursor of the first account, "${error.message}"`);
    }
  } finally { await second.client.close(); }
}

/** The event that happened while the server was off. */
async function afterRestart(name, { source, gaps }, before, timeoutMs) {
  const next = await nextEvent(source, timeoutMs);
  if (!next || gaps.length) {
    fail(`event ${name}: one that happens while the server is off is lost${gaps.length ? ", and reported as a gap" : " without a word"}. If the service keeps no history, use --no-history and tell the owner`);
    return undefined;
  }
  if (next.event.eventId === before.event.eventId) {
    fail(`event ${name}: after a restart the cursor repeats the event before it, or two events share an ID`);
    return undefined;
  }
  ok(`event ${name}: one that happens while the server is off arrives after a restart`);
  return next;
}

/** The service forgot what happened while the server was off. The server has to say so, and then go on. */
async function afterGap(name, { source, gaps }, trigger, timeoutMs) {
  for (const deadline = Date.now() + timeoutMs; !gaps.length && Date.now() < deadline;) await delay(50);
  if (!gaps.length) {
    fail(`event ${name}: no gap is reported after the server was off, so nobody learns that events are missing`);
    return undefined;
  }
  ok(`event ${name}: reports a gap after the server was off. LIMIT to tell the owner: events are lost while the server is off`);
  await shell(trigger);
  const next = await nextEvent(source, timeoutMs);
  if (next) ok(`event ${name}: arrives again after the gap`);
  else fail(`event ${name}: nothing arrives after the gap`);
  return next;
}

async function callTool({ client }, { name, arguments: arguments_ = {} }) {
  const { isError, content } = await client.callTool({ name, arguments: arguments_ });
  const answer = content.map((part) => part.type === "text" ? part.text : `[${part.type}]`).join(" ").slice(0, 300);
  if (isError) fail(`call ${name}: answers with an error, "${answer}"`);
  else ok(`call ${name}: "${answer}"`);
}

async function waitForAccount(session, before) {
  for (const deadline = Date.now() + 5_000; Date.now() < deadline; await delay(100)) {
    const account = (await readStatus(session))?.account;
    if (account && account.id !== before) return account;
  }
  return undefined;
}

async function main() {
  const { values, positionals: [command, ...args] } = parseArgs({ allowPositionals: true, options: {
    env: { type: "string", multiple: true, default: [] }, cwd: { type: "string" }, event: { type: "string" }, arguments: { type: "string", default: "{}" },
    trigger: { type: "string" }, "no-history": { type: "boolean", default: false }, call: { type: "string", multiple: true, default: [] }, "switch-account": { type: "string" }, timeout: { type: "string", default: "30" } } });
  if (!command || Boolean(values.event) !== Boolean(values.trigger) || ((values["switch-account"] || values["no-history"]) && !values.event)) { console.error(USAGE); return 2; }
  const missing = values.env.filter((name) => process.env[name] === undefined);
  if (missing.length) { console.error(`Not set here: ${missing.join(", ")}`); return 2; }
  const folder = values.cwd ?? mkdtempSync(join(tmpdir(), "local-server-check-"));
  const server = { command, args, cwd: folder, env: { ...getDefaultEnvironment(), ...Object.fromEntries(values.env.map((name) => [name, process.env[name]])) } };
  try {
    const session = await open(server);
    try {
      ok("starts and speaks MCP");
      checkStatus(await readStatus(session), session.client);
      const { tools } = session.client.getServerCapabilities()?.tools ? await session.client.listTools() : { tools: [] };
      const silent = tools.filter((tool) => !tool.description).map((tool) => tool.name);
      if (silent.length) fail(`tools without a description: ${silent.join(", ")}`);
      else ok(`tools: ${tools.map((tool) => tool.name).join(", ") || "none"}`);
      const { events } = session.events.supported ? await session.events.list() : { events: [] };
      const undescribed = events.filter((event) => !event.description).map((event) => event.name);
      if (undescribed.length) fail(`events without a description: ${undescribed.join(", ")}`);
      else ok(`events: ${events.map((event) => event.name).join(", ") || "none"}`);
      for (const call of values.call) await callTool(session, JSON.parse(call));
      const uncalled = tools.map((tool) => tool.name).filter((name) => !values.call.some((call) => JSON.parse(call).name === name));
      if (uncalled.length) notChecked(`calling ${uncalled.join(", ")}: name a tool with --call. A call can have a real effect`);
      if (values.event && !events.some((event) => event.name === values.event)) fail(`event ${values.event}: the server does not list it`);
      else if (values.event) await checkEvent(server, session, { name: values.event, arguments: JSON.parse(values.arguments), trigger: values.trigger, noHistory: values["no-history"],
        switchAccount: values["switch-account"], timeoutMs: Number(values.timeout) * 1000 });
      else if (events.length) notChecked("events: add --event and --trigger to check that they arrive and survive a restart");
    } finally { await session.client.close(); }
    if (session.transport.strayOutput.length) fail(`standard output has text that is not MCP: ${session.transport.strayOutput[0].slice(0, 200)}`);
    if (session.transport.stoppedAlone) ok("stops when standard input closes");
    else fail("does not stop within 2 seconds after standard input closes");
  } catch (error) {
    fail(error.message);
  } finally { if (!values.cwd) rmSync(folder, { recursive: true, force: true }); }
  return failures ? 1 : 0;
}

process.exitCode = await main();
