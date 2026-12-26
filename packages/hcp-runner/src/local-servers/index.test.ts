import assert from "node:assert/strict";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {after, describe, test} from "node:test";
import {fileURLToPath} from "node:url";
import {hcpLocalServersUpdatedPayloadSchema, type HcpLocalToolCallPayload, type LocalServer, type LocalToolCallOutcome} from "@harness-control/protocol";
import {LocalServerConfigSchema} from "../config/index.js";
import {JsonRunnerStateStore, MemoryRunnerStateStore, type RunnerStateStore} from "../state/index.js";
import {LocalCallMismatchError, LocalServers} from "./index.js";

const fixture = fileURLToPath(new URL("../../test-fixtures/local-server.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "hcp-local-servers-"));
after(() => rmSync(root, {recursive: true, force: true}));

type Control = {status?: unknown; description?: string; hold_ms?: number; result_bytes?: number; catalog_bytes?: number; crash?: boolean};
type Setup = {modes?: Record<string, string>; control?: Control; store?: RunnerStateStore; credentialId?: string; directory?: string; allowed_tools?: string[]};

/** Runs scripted servers; the first one is "one" unless `modes` names others. */
async function running(setup: Setup, body: (host: ReturnType<typeof create>) => Promise<void>): Promise<void> {
  const host = create(setup);
  host.local.start();
  try {await body(host);} finally {await host.local.close();}
}

function create({modes = {one: "modern"}, control = {}, store = new MemoryRunnerStateStore(), credentialId = "credential", directory = mkdtempSync(join(root, "run-")), allowed_tools}: Setup) {
  const folder = (id: string) => join(directory, id);
  const set = (next: Control, id = "one") => {
    mkdirSync(folder(id), {recursive: true});
    writeFileSync(join(folder(id), "control.tmp"), JSON.stringify(next));
    renameSync(join(folder(id), "control.tmp"), join(folder(id), "control.json"));
  };
  for (const id of Object.keys(modes)) if (!existsSync(join(folder(id), "control.json"))) set(control, id);
  const local = new LocalServers({store, credentialId, directory, runnerVersion: "test", onLog: () => undefined,
    timing: {minRestartMs: 20, maxRestartMs: 200, stableMs: 60_000},
    servers: Object.entries(modes).map(([id, mode]) => LocalServerConfigSchema.parse({id, label: id, command: process.execPath, args: [fixture, mode],
      env: {API_KEY: "configured-secret-value"}, ...(allowed_tools ? {allowed_tools} : {})}))});
  const reports: LocalServer[][] = [];
  local.subscribe(() => {reports.push(hcpLocalServersUpdatedPayloadSchema.parse(local.report()).servers);});
  const lines = (name: string, id = "one") => existsSync(join(folder(id), name)) ? readFileSync(join(folder(id), name), "utf8").trim().split("\n").filter(Boolean) : [];
  const server = (id = "one") => local.report().servers.find(candidate => candidate.id === id)!;
  const until = async (check: () => boolean, what: string) => {
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 10))) if (check()) return;
    throw new Error(`Did not happen: ${what}. Last state: ${JSON.stringify(local.report().servers.map(({tools, ...rest}) => rest))}`);
  };
  const ready = (id = "one") => until(() => server(id).state === "ready", `${id} ready`);
  let calls = 0;
  const payload = (change: Partial<HcpLocalToolCallPayload> = {}): HcpLocalToolCallPayload => ({call_id: `call-${++calls}`, server_id: "one", tool: "act",
    tool_revision: server().tools.find(tool => tool.name === "act")?.revision ?? "0".repeat(64), arguments: {}, not_after: new Date(Date.now() + 60_000).toISOString(), timeout_ms: 20_000,
    ...(server().account ? {account_id: server().account!.id} : {}), ...change});
  return {local, store, directory, reports, set, lines, server, until, ready, payload};
}

const refused = (reason_code: Extract<LocalToolCallOutcome, {outcome: "not_sent"}>["reason_code"]): LocalToolCallOutcome => ({outcome: "not_sent", reason_code});
const account = (id: string) => ({state: "ready", account: {id, label: id}});

/** The number of processes alive at the same time must never pass one. */
function assertNeverTwo(log: string[]): void {
  let alive = 0;
  for (const line of log) {
    alive += line.startsWith("start") ? 1 : -1;
    assert.ok(alive <= 1, `Two copies ran at once:\n${log.join("\n")}`);
  }
}

describe("local tool calls", {concurrency: 2}, () => {
  test("a call runs once; a repeat gets the saved outcome and other content is refused", () => running({}, async ({local, ready, payload, lines}) => {
    await ready();
    const call = payload({arguments: {text: "hello"}});
    const first = await local.call(call);
    assert.deepEqual(first.outcome === "completed" && [first.is_error, first.result?.content], [false, [{type: "text", text: "done"}]]);
    assert.deepEqual(await local.call({...call}), first);
    assert.deepEqual(await local.cancel(call.call_id), first);
    await assert.rejects(local.call({...call, arguments: {text: "other"}}), LocalCallMismatchError);
    assert.deepEqual(lines("calls.log"), ['{"text":"hello"}']);
  }));

  test("a repeat while the call runs waits for the same outcome", () => running({control: {hold_ms: 300}}, async ({local, ready, payload, lines}) => {
    await ready();
    const call = payload();
    const [first, second] = await Promise.all([local.call(call), local.call(call)]);
    assert.equal(first.outcome, "completed");
    assert.deepEqual(second, first);
    assert.equal(lines("calls.log").length, 1);
  }));

  test("cancel before arrival prevents the call; cancel while it runs stops it", () => running({control: {hold_ms: 30_000}}, async ({local, ready, payload, lines, until}) => {
    await ready();
    const never = payload();
    assert.deepEqual(await local.cancel(never.call_id), refused("cancelled"));
    assert.deepEqual(await local.call(never), refused("cancelled"));
    assert.deepEqual(lines("calls.log"), []);
    const call = payload();
    const outcome = local.call(call);
    await until(() => lines("calls.log").length === 1, "the call reached the server");
    assert.equal((await local.cancel(call.call_id)).outcome, "unknown");
    assert.equal((await outcome).outcome, "unknown");
    await until(() => lines("calls.log")[1] === "stopped", "the server was asked to stop");
  }));

  test("checks for a new call: permission, tool, arguments, start time and answer time", () => running({allowed_tools: ["act"], control: {hold_ms: 1_000}}, async ({local, ready, payload, server, lines}) => {
    await ready();
    assert.deepEqual(server().tools.map(tool => tool.name), ["act"]);
    assert.deepEqual(await local.call(payload({tool: "other"})), refused("not_allowed"));
    assert.deepEqual(await local.call(payload({server_id: "removed"})), refused("not_allowed"));
    assert.deepEqual(await local.call(payload({tool_revision: "0".repeat(64)})), refused("tool_changed"));
    assert.deepEqual(await local.call(payload({arguments: {text: "x".repeat(256 * 1024)}})), refused("invalid_arguments"));
    assert.deepEqual(await local.call(payload({not_after: new Date(Date.now() - 1).toISOString()})), refused("too_late"));
    assert.deepEqual(lines("calls.log"), []);
    assert.deepEqual(await local.call(payload({timeout_ms: 50})), {outcome: "unknown", message: "The server did not answer in time."});
  }));

  test("a changed tool is reported, and a call made for the old one is not sent", () => running({}, async ({local, ready, payload, set, server, until, lines}) => {
    await ready();
    const old = payload(), before = server().tools[0]!.revision;
    set({description: "Act twice."});
    await until(() => server().tools[0]!.revision !== before, "the new tool was reported");
    assert.deepEqual(await local.call(old), refused("tool_changed"));
    assert.equal((await local.call(payload())).outcome, "completed");
    assert.equal(lines("calls.log").length, 1);
  }));

  test("every row of the account table", () => running({}, async ({local, ready, payload, set, server, until}) => {
    await ready();
    const rows: [sent: string | undefined, reported: {state: string; account?: {id: string; label: string}}, expected: LocalToolCallOutcome | "allowed"][] = [
      ["A", account("A"), "allowed"],
      ["A", account("B"), refused("account_changed")],
      ["A", {state: "needs_setup"}, refused("not_ready")],
      ["A", {state: "ready"}, refused("account_changed")],
      [undefined, {state: "ready"}, "allowed"],
      [undefined, account("A"), refused("account_changed")],
    ];
    for (const [sent, status, expected] of rows) {
      set({status});
      await until(() => server().state === status.state && server().account?.id === status.account?.id, JSON.stringify(status));
      const {account_id: _reported, ...call} = payload();
      const outcome = await local.call({...call, ...(sent ? {account_id: sent} : {})});
      if (expected === "allowed") assert.equal(outcome.outcome, "completed", JSON.stringify([sent, status]));
      else assert.deepEqual(outcome, expected, JSON.stringify([sent, status]));
    }
  }));

  test("the account is read right before a call, so a switch the server has not announced yet is caught", () => running({control: {status: account("A")}}, async ({local, ready, payload, set, server}) => {
    await ready();
    const call = payload();
    set({status: account("B")});
    assert.equal(server().account?.id, "A");
    assert.deepEqual(await local.call(call), refused("account_changed"));
  }));

  test("a server that stops during a call leaves it unknown, and runs again", () => running({control: {crash: true}}, async ({local, ready, payload, set, server, until, lines}) => {
    await ready();
    const outcome = await local.call(payload());
    assert.deepEqual(outcome, {outcome: "unknown", message: "The server stopped before it answered."});
    set({});
    await until(() => server().state === "failed" || lines("processes.log").filter(line => line.startsWith("start")).length > 1, "the stop was noticed");
    await ready();
    assert.equal(lines("calls.log").length, 1);
    assertNeverTwo(lines("processes.log"));
  }));

  test("a result that is too large is dropped, and the call still counts as done", () => running({control: {result_bytes: 600 * 1024}}, async ({local, ready, payload}) => {
    await ready();
    assert.deepEqual(await local.call(payload()), {outcome: "completed", is_error: false, result: null});
  }));

  test("a call interrupted by a killed runner stays unknown, whatever changed since", async () => {
    const path = join(mkdtempSync(join(root, "state-")), "state.json");
    const directory = mkdtempSync(join(root, "run-"));
    const call: HcpLocalToolCallPayload = {call_id: "interrupted", server_id: "one", tool: "act", tool_revision: "a".repeat(64), account_id: "A", arguments: {},
      not_after: new Date(Date.now() + 60_000).toISOString(), timeout_ms: 1_000};
    await running({store: new JsonRunnerStateStore(path), directory, control: {status: account("A"), hold_ms: 30_000}}, async ({local, ready, payload, lines, until}) => {
      await ready();
      Object.assign(call, {tool_revision: payload().tool_revision, not_after: new Date(Date.now() + 500).toISOString(), timeout_ms: 30_000});
      void local.call(call);
      await until(() => lines("calls.log").length === 1, "the call reached the server");
      // What a killed runner leaves behind: the state file as it is now. No close, no final outcome.
      const killed = new JsonRunnerStateStore(path);
      assert.equal(killed.getLocalCall("interrupted")?.outcome.outcome, "unknown");
      const next = create({store: killed, directory: mkdtempSync(join(root, "run-")), control: {status: account("B")}});
      assert.equal(next.local.report().state_id, local.report().state_id);
      next.local.start();
      try {
        assert.equal(next.server().state, "starting");
        assert.equal((await next.local.call(call)).outcome, "unknown");
        await next.ready();
        await until(() => Date.now() > Date.parse(call.not_after), "the start time passed");
        assert.equal((await next.local.call(call)).outcome, "unknown");
        assert.equal((await next.local.cancel("interrupted")).outcome, "unknown");
        assert.deepEqual(next.lines("calls.log"), []);
      } finally {await next.local.close();}
    });
  });

  test("a call that arrives while its server starts waits for it, and can still be cancelled or run out of time", async () => {
    let revision = "";
    await running({}, async ({ready, server}) => {await ready(); revision = server().tools.find(tool => tool.name === "act")!.revision;});
    await running({}, async ({local, server, payload, lines}) => {
      assert.equal(server().state, "starting");
      const call = local.call(payload({tool_revision: revision}));
      const cancelled = payload({tool_revision: revision}), stopped = local.call(cancelled);
      assert.deepEqual(await local.cancel(cancelled.call_id), refused("cancelled"));
      assert.deepEqual(await stopped, refused("cancelled"));
      assert.deepEqual(await local.call(payload({tool_revision: revision, not_after: new Date(Date.now() + 1).toISOString()})), refused("not_ready"));
      assert.equal(server().state, "starting");
      assert.equal((await call).outcome, "completed");
      assert.equal(lines("calls.log").length, 1);
    });
  });

  test("stopping the runner while a call waits for its server leaves the call open for the next runner", async () => {
    const store = new MemoryRunnerStateStore();
    let call!: HcpLocalToolCallPayload;
    await running({}, async ({ready, payload}) => {await ready(); call = payload({call_id: "waits"});});
    const first = create({store});
    first.local.start();
    const outcome = first.local.call(call);
    await first.local.close();
    assert.deepEqual(await outcome, refused("not_ready"));
    await running({store}, async ({local, lines}) => {
      assert.equal((await local.call(call)).outcome, "completed");
      assert.equal(lines("calls.log").length, 1);
    });
  });

  test("another app connection gets a new state and none of the earlier outcomes", async () => {
    const store = new MemoryRunnerStateStore();
    let state = "";
    await running({store, credentialId: "first"}, async ({local, ready, payload}) => {
      await ready();
      assert.equal((await local.call(payload({call_id: "shared"}))).outcome, "completed");
      state = local.report().state_id;
    });
    assert.equal(create({store, credentialId: "first"}).local.report().state_id, state);
    const next = create({store, credentialId: "second"});
    assert.notEqual(next.local.report().state_id, state);
    assert.equal(store.getLocalCall("shared"), undefined);
  });
});

describe("keeping local servers running", {concurrency: 2}, () => {
  test("sign-in and sign-out are reported without a restart, and nothing repeats", () => running({control: {status: {state: "needs_setup", message: "Run `chat signin`."}}},
    async ({local, server, set, until, lines, payload, reports}) => {
      await until(() => server().state === "needs_setup", "setup is needed");
      assert.equal(server().message, "Run `chat signin`.");
      assert.deepEqual(await local.call(payload()), refused("not_ready"));
      set({status: account("A")});
      await until(() => server().state === "ready", "signed in");
      assert.deepEqual([server().account, server().message], [{id: "A", label: "A"}, undefined]);
      set({status: {state: "needs_setup"}});
      await until(() => server().state === "needs_setup", "signed out");
      assert.equal(server().account, undefined);
      assert.equal(lines("processes.log").length, 1);
      for (const [index, report] of reports.entries()) if (index) assert.notDeepEqual(report, reports[index - 1]);
    }));

  test("a server that exits on the version question is started once more and works, one process at a time", () => running({modes: {one: "old"}, control: {status: account("A")}},
    async ({local, ready, payload, server, lines}) => {
      await ready();
      assert.equal(server().account?.id, "A");
      assert.equal((await local.call(payload())).outcome, "completed");
      const log = lines("processes.log");
      assert.deepEqual(log.map(line => line.split(" ")[0]), ["start", "end", "start"]);
      assertNeverTwo(log);
    }));

  test("a server that keeps stopping is one report, and does not touch the others", () => running({modes: {one: "crash", two: "modern"}}, async ({local, ready, until, server, lines, reports, payload}) => {
    await ready("two");
    await until(() => lines("processes.log").filter(line => line.startsWith("start")).length >= 6, "several restarts");
    assert.equal(server().state, "failed");
    assert.match(server().message ?? "", /^The server stopped \(exit code 3\)/);
    assert.equal(reports.filter((report, index) => report[0]!.state !== (reports[index - 1]?.[0]?.state ?? "starting")).length, 1);
    assertNeverTwo(lines("processes.log"));
    const revision = server("two").tools.find(tool => tool.name === "act")!.revision;
    assert.equal((await local.call(payload({server_id: "two", tool_revision: revision}))).outcome, "completed");
  }));

  test("a server without the status resource is ready and has no account", () => running({modes: {one: "no-status"}}, async ({local, ready, payload, server}) => {
    await ready();
    assert.equal(server().account, undefined);
    assert.equal((await local.call(payload())).outcome, "completed");
  }));

  test("a status that cannot be read is a failure, not a server without an account; the last tools stay", () => running({control: {status: account("A")}}, async ({ready, set, until, server}) => {
    await ready();
    set({status: "broken"});
    await until(() => server().state === "failed", "the failure was reported");
    assert.equal(server().account, undefined);
    assert.equal(server().tools.length, 2);
    set({status: account("A")});
    await ready();
  }));

  test("the server's own output and configured values stay on the computer", () => running({control: {status: {state: "needs_setup", message: "Key configured-secret-value is wrong."}}},
    async ({until, server, local, lines}) => {
      await until(() => server().state === "needs_setup", "setup is needed");
      assert.equal(server().message, "Key [redacted] is wrong.");
      assert.doesNotMatch(JSON.stringify(local.report()), /123-456|configured-secret-value/);
      assert.deepEqual(lines("server.log"), ["one-time code 123-456"]);
    }));

  test("a tool list that is too large fails only its own server", () => running({modes: {one: "modern", two: "modern"}}, async ({set, ready, until, server, lines}) => {
    await ready(); await ready("two");
    set({catalog_bytes: 600 * 1024}, "two");
    process.kill(Number(lines("processes.log", "two")[0]!.split(" ")[1]), "SIGTERM");
    await until(() => /too large/.test(server("two").message ?? ""), "the size was refused");
    assert.equal(server().state, "ready");
  }));

  test("a command that does not exist says so", async () => {
    const local = new LocalServers({store: new MemoryRunnerStateStore(), credentialId: undefined, directory: mkdtempSync(join(root, "run-")), runnerVersion: "test", onLog: () => undefined,
      servers: [LocalServerConfigSchema.parse({id: "missing", label: "Missing", command: "hcp-no-such-command"})]});
    const failed = new Promise<void>(resolve => {local.subscribe(() => {if (local.report().servers[0]!.state === "failed") resolve();});});
    local.start();
    await failed;
    assert.match(local.report().servers[0]!.message ?? "", /'hcp-no-such-command' could not be started/);
    await local.close();
  });

  test("a runner without local servers saves nothing new, so an earlier runner can read its state", () => {
    const path = join(mkdtempSync(join(root, "state-")), "state.json");
    const store = new JsonRunnerStateStore(path);
    const {local} = create({modes: {}, store});
    assert.deepEqual(local.report().servers, []);
    store.appendEvent({session_id: "s", sequence: 1, event_type: "session.started", occurred_at: new Date().toISOString(), data: {}} as never);
    store.close();
    assert.doesNotMatch(readFileSync(path, "utf8"), /localCalls|localServerState/);
  });
});
