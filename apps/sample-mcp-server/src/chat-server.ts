#!/usr/bin/env node
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unwatchFile, watchFile, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { McpServer } from "@modelcontextprotocol/server";
import { EventsError, EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

/**
 * A pretend chat service: no network and no real account. It shows what an MCP server needs so that a
 * runner can keep it running for an app: tools, a sign-in status and events that survive a restart.
 * See docs/local-servers.md.
 *
 *   chat-server                         serve MCP on stdin and stdout; a runner starts this
 *   chat-server signin <name>           sign in, or switch to another account
 *   chat-server signout
 *   chat-server receive <chat> <text>   pretend that somebody sent a message to the signed-in account
 *
 * All commands use the same folder: `--home <folder>`, else SAMPLE_CHAT_HOME, else the current folder.
 */

/** The resource a runner reads to learn whether this server is signed in, and to which account. */
export const STATUS_URI = "hcp://local-server/status";

const accountSchema = z.object({ id: z.string().min(1), label: z.string().min(1) }).strict();
const messageSchema = z.object({ id: z.string(), chat: z.string(), text: z.string(), sent_at: z.string() }).strict();
export type ChatAccount = z.infer<typeof accountSchema>;
export type ChatMessage = z.infer<typeof messageSchema>;
const receivedSchema = messageSchema.extend({ account: z.string() }).strict();

/** The service's saved data. The sign-in command and the running server meet only here. */
export class ChatHome {
  readonly #folder: string;

  constructor(folder: string) {
    this.#folder = folder;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }

  get loginPath(): string { return join(this.#folder, "login.json"); }

  account(): ChatAccount | undefined {
    return existsSync(this.loginPath) ? accountSchema.parse(JSON.parse(readFileSync(this.loginPath, "utf8"))) : undefined;
  }

  signIn(name: string): ChatAccount {
    // A real service has its own internal account ID. Never use a phone number or address, or a plain hash of one.
    const account = { id: `acct_${createHash("sha256").update(`${this.#secret()}:${name}`).digest("hex").slice(0, 16)}`, label: name };
    // Replaced in one step, so the running server never reads half a file.
    const temporary = `${this.loginPath}.tmp`;
    writeFileSync(temporary, JSON.stringify(account), { mode: 0o600 });
    renameSync(temporary, this.loginPath);
    return account;
  }

  signOut(): void { rmSync(this.loginPath, { force: true }); }

  /** Only the messages of this account: two people may use this computer in turn. */
  received(account: ChatAccount): ChatMessage[] { return this.#read("received", receivedSchema).filter((message) => message.account === account.id); }
  receive(account: ChatAccount, chat: string, text: string): void { this.#append("received", { ...newMessage(chat, text), account: account.id }); }
  sent(): ChatMessage[] { return this.#read("sent", messageSchema); }
  send(chat: string, text: string): ChatMessage {
    const message = newMessage(chat, text);
    this.#append("sent", message);
    return message;
  }

  #secret(): string {
    const path = join(this.#folder, "secret");
    if (!existsSync(path)) writeFileSync(path, crypto.randomUUID(), { mode: 0o600 });
    return readFileSync(path, "utf8");
  }

  #read<T>(list: "received" | "sent", schema: z.ZodType<T>): T[] {
    const path = join(this.#folder, `${list}.jsonl`);
    if (!existsSync(path)) return [];
    return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => schema.parse(JSON.parse(line)));
  }

  #append(list: "received" | "sent", message: ChatMessage | z.infer<typeof receivedSchema>): void {
    appendFileSync(join(this.#folder, `${list}.jsonl`), `${JSON.stringify(message)}\n`, { mode: 0o600 });
  }
}

function newMessage(chat: string, text: string): ChatMessage {
  return { id: crypto.randomUUID(), chat, text, sent_at: new Date().toISOString() };
}

const NOT_SIGNED_IN = "Not signed in. Run `chat-server signin <name>` on this computer.";

function createChatServer(home: ChatHome): McpServer {
  const events = new EventsExtension({ checkIntervalMs: 200 });
  events.registerEvent("message_received", {
    description: "Somebody sent a message to this account.",
    inputSchema: z.object({ chat: z.string().optional().describe("Only this chat. Leave out for all chats.") }),
    payloadSchema: z.object({ chat: z.string(), text: z.string() }),
    // The cursor is a position in the saved list of one account. Messages that arrive while the server is down are
    // not lost, and after somebody else was signed in the first account continues where it stopped.
    check: (context, { chat }, cursor) => {
      const account = home.account();
      if (!account) throw new EventsError("forbidden", NOT_SIGNED_IN);
      const all = home.received(account);
      const [owner, position] = cursor?.split(":") ?? [account.id, String(all.length)];
      if (owner !== account.id) throw new EventsError("forbidden", "Another account is signed in.");
      const start = Number(position);
      const end = Math.min(all.length, start + (context.maxEvents ?? 100));
      return {
        events: all.slice(start, end).filter((message) => chat === undefined || message.chat === chat)
          .map((message) => ({ eventId: message.id, timestamp: message.sent_at, data: { chat: message.chat, text: message.text } })),
        cursor: `${account.id}:${end}`,
        hasMore: end < all.length,
      };
    },
  });

  const server = new McpServer({ name: "sample-chat", version: "1.0.0" },
    { capabilities: { resources: { subscribe: true } }, extensions: [events] });

  server.registerResource("status", STATUS_URI, { mimeType: "application/json" }, (uri) => {
    const account = home.account();
    const status = account ? { state: "ready", account } : { state: "needs_setup", message: NOT_SIGNED_IN };
    return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(status) }] };
  });
  // Older MCP clients ask with this request; newer ones open one stream, which the library answers itself.
  server.server.setRequestHandler("resources/subscribe", () => ({}));
  server.server.setRequestHandler("resources/unsubscribe", () => ({}));

  server.registerTool("send_message", {
    description: "Send a message to a chat.",
    inputSchema: z.object({ chat: z.string().min(1), text: z.string().min(1), delay_ms: z.number().int().min(0).max(60_000).optional()
      .describe("Pretend the service is slow.") }),
  }, async ({ chat, text, delay_ms: delay }, context) => {
    if (!home.account()) return { isError: true, content: [{ type: "text", text: NOT_SIGNED_IN }] };
    if (delay) await new Promise((done) => {
      const timer = setTimeout(done, delay);
      context.mcpReq.signal.addEventListener("abort", () => { clearTimeout(timer); done(undefined); }, { once: true });
    });
    if (context.mcpReq.signal.aborted) return { isError: true, content: [{ type: "text", text: "Stopped before sending." }] };
    const message = home.send(chat, text);
    return { content: [{ type: "text", text: `Sent ${message.id}.` }], structuredContent: { message_id: message.id } };
  });

  server.registerTool("list_chats", { description: "List the chats of this account, and how many messages it has sent.", inputSchema: z.object({}) }, () => {
    const account = home.account();
    const chats = [...new Set([...(account ? home.received(account) : []), ...home.sent()].map((message) => message.chat))].sort();
    const structuredContent = { chats, sent_count: home.sent().length };
    return { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent };
  });

  // Sign-in happens in another process, which only writes the login file.
  const changed = (): void => { void server.server.sendResourceUpdated({ uri: STATUS_URI }); };
  watchFile(home.loginPath, { interval: 100 }, changed);
  server.server.onclose = () => unwatchFile(home.loginPath, changed);
  return server;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const flag = argv.indexOf("--home");
  const folder = flag === -1 ? process.env.SAMPLE_CHAT_HOME ?? process.cwd() : argv[flag + 1];
  const [command, ...values] = argv.filter((_, index) => flag === -1 || (index !== flag && index !== flag + 1));
  const usage = "Usage: chat-server [signin <name> | signout | receive <chat> <text>] [--home <folder>]";
  if (!folder) { console.error(usage); return 1; }
  const home = new ChatHome(resolve(folder));
  switch (command) {
    case undefined:
      serveStdio(() => createChatServer(home), { onerror: (error) => console.error(error.message) });
      return 0;
    case "signin":
      if (!values[0]) break;
      console.log(`Signed in as ${home.signIn(values[0]).label}.`);
      return 0;
    case "signout":
      home.signOut();
      console.log("Signed out.");
      return 0;
    case "receive": {
      if (!values[0] || !values[1]) break;
      const account = home.account();
      if (!account) { console.error(NOT_SIGNED_IN); return 1; }
      home.receive(account, values[0], values[1]);
      return 0;
    }
  }
  console.error(usage);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main();
