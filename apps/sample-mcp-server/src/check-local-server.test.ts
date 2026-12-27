import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

/** The skill's check, used as its instructions say: copied into the project of the server. */
const project = fileURLToPath(new URL("../", import.meta.url));
const script = fileURLToPath(new URL("../../../skills/hcp-local-server/scripts/check-local-server.mjs", import.meta.url));

/** Not `spawnSync`: these tests mostly wait, so they run side by side. */
function run(command: string, args: string[], shell = false): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => { stdout += text; });
    child.stderr.setEncoding("utf8").on("data", (text: string) => { stderr += text; });
    child.once("error", reject).once("close", (status) => resolve({ status, stdout, stderr }));
  });
}

async function check({ change = (source) => source, signedIn = true, events = true, extra = [] }: { change?: (source: string) => string; signedIn?: boolean; events?: boolean; extra?: string[] }) {
  const copy = mkdtempSync(join(project, ".check-")), home = mkdtempSync(join(tmpdir(), "check-home-"));
  try {
    const tool = join(copy, "check-local-server.mjs"), server = join(copy, "server.ts");
    copyFileSync(script, tool);
    writeFileSync(server, change(readFileSync(join(project, "src/chat-server.ts"), "utf8")));
    const command = ["--import", import.meta.resolve("tsx"), server], shell = (words: string) => `"${process.execPath}" ${command.map((part) => `"${part}"`).join(" ")} ${words} --home "${home}"`;
    if (signedIn) assert.equal((await run(shell("signin work"), [], true)).status, 0);
    const options = events ? ["--event", "message_received", "--trigger", shell("receive family hello"), "--switch-account", shell("signin home"), "--timeout", "5", ...extra] : [];
    const { status, stdout, stderr } = await run(process.execPath, [tool, ...options, "--", process.execPath, ...command, "--home", home]);
    return { status, failures: stdout.split("\n").filter((line) => line.startsWith("FAIL")).map((line) => line.slice(9)), output: stdout + stderr };
  } finally {
    rmSync(copy, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

const replace = (from: string, to: string) => (source: string) => {
  assert.ok(source.includes(from), `The sample server no longer has: ${from}`);
  return source.replace(from, to);
};

describe("the check for local servers", { concurrency: 4 }, () => {
  it("accepts the sample chat server, signed in or not", async () => {
    for (const signedIn of [true, false]) {
      const { status, output } = await check({ signedIn, events: signedIn });
      assert.equal(status, 0, output);
    }
  });

  const sends = JSON.stringify({ name: "send_message", arguments: { chat: "family", text: "Hello" } });
  it("calls a tool only when it is named", async () => {
    const { status, output } = await check({ signedIn: false, events: false });
    assert.equal(status, 0, output);
    assert.match(output, /not run {2}calling send_message, list_chats/);
    const called = await check({ extra: ["--call", sends] });
    assert.match(called.output, /ok {7}call send_message: "Sent /);
  });

  // A service without a history: what happened before this process started is unknown.
  const forgets = (reportsGap: boolean) => (source: string) => replace("hasMore: end < all.length,", `hasMore: end < all.length, truncated: ${reportsGap} && start < seen,`)(
    replace("const start = Number(position);", "const seen = (seenAtStart[account.id] ??= all.length), start = Number(position);")(
      replace("function createChatServer", "const seenAtStart: Record<string, number> = {};\nfunction createChatServer")(
        replace("const end = Math.min(all.length, start + (context.maxEvents ?? 100));", "const end = Math.min(all.length, Math.max(start, seen) + (context.maxEvents ?? 100));")(
          replace("events: all.slice(start, end)", "events: all.slice(Math.max(start, seen), end)")(source)))));
  it("accepts a service without a history only when the gap is reported", async () => {
    const honest = await check({ change: forgets(true), extra: ["--no-history"] });
    assert.equal(honest.status, 0, honest.output);
    assert.match(honest.output, /LIMIT to tell the owner/);
    assert.match((await check({ change: forgets(true) })).failures.join(), /is lost, and reported as a gap/);
    const silent = await check({ change: forgets(false), extra: ["--no-history"] });
    assert.match(silent.failures.join(), /no gap is reported/);
    // A failure does not hide the steps that do not depend on it.
    assert.match(silent.output, /refuses the cursor of the first account/);
  });

  const mistakes: Array<[string, (source: string) => string, RegExp]> = [
    ["a cursor that another account may use", replace('if (owner !== account.id) throw new EventsError("forbidden", "Another account is signed in.");', ""), /cursor of the first account/],
    ["an event ID that changes", replace("eventId: message.id", "eventId: crypto.randomUUID()"), /another ID when it is read again/],
    ["events that are lost while the server is off", replace("const start = Number(position);", "const start = cursor?.endsWith(\"!\") ? Number(position.slice(0, -1)) : all.length;"), /nothing arrived/],
    ["a phone number as the account ID", replace("const account = { id: `acct_", "const account = { id: `+4915112345678` || `"), /phone number/],
    ["other text on standard output", replace("switch (command) {", "if (!command) console.log(\"started\"); switch (command) {"), /not MCP: started/],
    ["a server that stops without a login", replace("    case undefined:", "    case undefined:\n      if (!home.account()) return 1;"), /must keep running/],
  ];
  for (const [name, change, expected] of mistakes) it(`finds ${name}`, async () => {
    const { status, failures, output } = await check({ change, signedIn: !name.includes("without a login") });
    assert.equal(status, 1, output);
    assert.match(failures.join("\n"), expected);
  });
});
