import {Client, ProtocolError, type CallToolResult} from "@modelcontextprotocol/client";
import {EventsClientExtension} from "@modelcontextprotocol/client/ext/events";
import {localToolSchema, type LocalAccount, type LocalTool} from "@harness-control/protocol";
import {z} from "zod";
import {canonicalHash} from "./canonical.js";
import {LocalServerTransport, type LocalServerTransportOptions} from "./stdio-transport.js";

export const LOCAL_SERVER_STATUS_URI = "hcp://local-server/status";
const STATUS_READ_TIMEOUT_MS = 10_000;

const statusSchema = z.object({
  state: z.enum(["ready", "needs_setup"]),
  message: z.string().optional(),
  account: z.object({id: z.string().min(1).max(512), label: z.string().min(1).max(512)}).optional(),
});
export type LocalServerStatus = {state: "ready" | "needs_setup"; message?: string; account?: LocalAccount};

/** One running server process and its MCP connection. It is not reused after the process ends. */
export class LocalServerSession {
  readonly #client: Client;
  readonly #transport: LocalServerTransport;
  readonly events: EventsClientExtension;
  /** Settles when the process has ended. */
  readonly ended: Promise<void>;

  private constructor(client: Client, transport: LocalServerTransport, events: EventsClientExtension) {
    this.events = events;
    this.#client = client;
    this.#transport = transport;
    this.ended = new Promise(resolve => {client.onclose = resolve;});
    if (transport.exit) client.onclose?.();
  }

  /**
   * Starts the server. A server too old to know the version question may exit on it. The process has ended by then,
   * so it is started once more without the question.
   */
  static async open(options: LocalServerTransportOptions, runnerVersion: string, stop: AbortSignal): Promise<LocalServerSession> {
    const connect = async (mode: "auto" | "legacy") => {
      stop.throwIfAborted();
      const transport = new LocalServerTransport(options);
      stop.addEventListener("abort", () => {void transport.close();}, {once: true});
      const events = new EventsClientExtension();
      const client = new Client({name: "hcp-runner", version: runnerVersion}, {versionNegotiation: {mode}, inputRequired: {autoFulfill: false}, extensions: [events]});
      try {await client.connect(transport);} catch (error) {
        await transport.close();
        const exited = transport.exit;
        if (mode === "auto" && exited) return undefined;
        throw exited ? new Error(describeExit(exited)) : error;
      }
      return new LocalServerSession(client, transport, events);
    };
    const session = await connect("auto") ?? await connect("legacy");
    if (!session) throw new Error("The server stopped.");
    return session;
  }

  get exitMessage(): string {return this.#transport.exit ? describeExit(this.#transport.exit) : "The server stopped.";}

  /** Asks the server to announce changes. `lost` is called when it can no longer do so. */
  async watch(changed: {tools: () => void; status: () => void; lost: () => void}): Promise<void> {
    const capabilities = this.#client.getServerCapabilities();
    this.#client.setNotificationHandler("notifications/tools/list_changed", () => changed.tools());
    this.#client.setNotificationHandler("notifications/resources/updated", ({params}) => {
      if (params.uri === LOCAL_SERVER_STATUS_URI) changed.status();
    });
    const tools = capabilities?.tools?.listChanged === true, status = capabilities?.resources?.subscribe === true;
    try {
      if (this.#client.getProtocolEra() === "modern") {
        if (!tools && !status) return;
        const subscription = await this.#client.listen({...(tools ? {toolsListChanged: true} : {}),
          ...(status ? {resourceSubscriptions: [LOCAL_SERVER_STATUS_URI]} : {})});
        void subscription.closed.then(reason => {if (reason !== "local") changed.lost();});
      } else if (status) await this.#client.subscribeResource({uri: LOCAL_SERVER_STATUS_URI});
    } catch (error) {
      // The server refused. It still works; the status is also read before every call.
      if (!(error instanceof ProtocolError)) throw error;
    }
  }

  async tools(allowed: ReadonlySet<string> | undefined): Promise<LocalTool[]> {
    const {tools} = await this.#client.listTools(undefined, {cacheMode: "bypass"});
    return tools.filter(tool => !allowed || allowed.has(tool.name)).map(tool => {
      const description = tool.description ?? "";
      const parsed = localToolSchema.safeParse({name: tool.name, description, input_schema: tool.inputSchema,
        ...(tool.outputSchema ? {output_schema: tool.outputSchema} : {}),
        revision: canonicalHash([tool.name, description, tool.inputSchema])});
      if (!parsed.success) throw new Error("The server lists a tool whose name is empty or too long.", {cause: parsed.error});
      return parsed.data;
    });
  }

  /** A server without the status resource is ready and has no account. Any other failed read is an error. */
  async status(): Promise<LocalServerStatus> {
    if (!this.#client.getServerCapabilities()?.resources) return {state: "ready"};
    let contents;
    try {
      ({contents} = await this.#client.readResource({uri: LOCAL_SERVER_STATUS_URI}, {cacheMode: "bypass", timeout: STATUS_READ_TIMEOUT_MS}));
    } catch (error) {
      if (error instanceof ProtocolError && (error.code === -32602 || error.code === -32002)) return {state: "ready"};
      throw new Error("The server's sign-in status could not be read.", {cause: error});
    }
    const text = contents[0] && "text" in contents[0] ? contents[0].text : undefined;
    const {state, message, account} = parseStatus(text);
    return {state, ...(message ? {message} : {}), ...(account ? {account} : {})};
  }

  async call(tool: string, arguments_: Record<string, unknown>, options: {signal: AbortSignal; timeoutMs: number}): Promise<CallToolResult> {
    return this.#client.callTool({name: tool, arguments: arguments_},
      {signal: options.signal, timeout: options.timeoutMs, maxTotalTimeout: options.timeoutMs});
  }

  /** Resolves when the process has ended. */
  async close(): Promise<void> {
    await this.#transport.close();
    await this.#client.close();
  }
}

function parseStatus(text: string | undefined): z.infer<typeof statusSchema> {
  try {return statusSchema.parse(JSON.parse(text ?? ""));} catch (error) {
    if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
    throw new Error("The server's sign-in status is not in the documented form.", {cause: error});
  }
}

function describeExit(exit: {code: number | null; signal: NodeJS.Signals | null}): string {
  return `The server stopped (${exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`}).`;
}
