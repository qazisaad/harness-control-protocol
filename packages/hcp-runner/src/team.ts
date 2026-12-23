import { spawn, spawnSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative, isAbsolute, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { createServer, connect } from "node:net";
import { ProviderInstanceConfigSchema, RunnerConfigSchema, type RunnerConfig } from "./config/index.js";
import { PROVIDER_RELEASES } from "./harnesses/provider-releases.js";
import type { ConnectOptions } from "./connect.js";

const agents = [PROVIDER_RELEASES.codex, PROVIDER_RELEASES.claude] as const;
type Ask = (label: string, secret?: boolean) => Promise<string>;

export async function prompt(label: string, secret = false): Promise<string> {
  if (!process.stdin.isTTY) throw new Error("Run team setup in an interactive terminal.");
  process.stdout.write(label + " ");
  const output = secret
    ? new Writable({
        write(_chunk, _encoding, done) {
          done();
        },
      })
    : process.stdout;
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const controller = new AbortController();
  rl.once("SIGINT", () => controller.abort());
  try {
    return (await rl.question("", { signal: controller.signal })).trim();
  } finally {
    rl.close();
    if (secret) process.stdout.write("\n");
  }
}

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

export async function teamConfig(options: ConnectOptions, previous: RunnerConfig | undefined, ask: Ask = prompt) {
  if (!options.connection || !options.restrictedExport || (previous && !previous.restricted_export))
    throw new Error("Team setup requires a separate restricted connection.");
  if (previous)
    console.log(
      "Current projects:",
      previous.workspaces.map((w) => w.path).join(", "),
      "Agents:",
      previous.provider_instances.map((p) => p.driver_kind).join(", "),
    );
  if (previous && (await ask("Keep current folders and agents? [Y/n]")).toLowerCase() !== "n") return previous;
  const root = await realpath(options.connectionDirectory);
  const settings = await realpath(join(root, "../.."));
  const workspaces: RunnerConfig["workspaces"] = [];
  if (previous && (await ask("Keep existing project folders? [Y/n]")).toLowerCase() !== "n") {
    workspaces.push(...previous.workspaces);
  }
  while (!workspaces.length || (await ask("Add another folder? [y/N]")).toLowerCase() === "y") {
    const entry = await ask("Project folder (absolute path) or HTTPS Git URL to clone:");
    let path: string;
    if (entry.startsWith("https://")) {
      const url = new URL(entry);
      if (url.username || url.password || url.search || url.hash) throw new Error("Use a Git URL without credentials.");
      const target = join(root, "projects", createHash("sha256").update(url.href).digest("hex"));
      await mkdir(join(root, "projects"), { recursive: true });
      if (spawnSync("git", ["clone", "--", url.href, target], { stdio: "inherit" }).status !== 0)
        throw new Error("Clone failed. For an existing clone enter its folder path.");
      path = await realpath(target);
      console.log("Cloned to " + path);
    } else {
      if (!isAbsolute(entry)) throw new Error("Choose an absolute project path.");
      path = await realpath(entry);
    }
    if (
      !(await stat(path)).isDirectory() ||
      contains(path, root) ||
      (contains(settings, path) && !contains(join(root, "projects"), path)) ||
      workspaces.some((w) => w.path === path)
    )
      throw new Error("Choose a distinct project directory outside runner settings.");
    const id = createHash("sha256").update(path).digest("hex").slice(0, 16);
    workspaces.push({ id, path, display_name: basename(path) });
  }
  console.log(
    "Only use organization keys. Runner settings and credentials persist locally. Removing a profile does not revoke the key with its provider.",
  );
  const profiles: RunnerConfig["provider_instances"] = [];
  for (const agent of agents) {
    if (spawnSync(agent.binary, ["--version"], { stdio: "ignore", timeout: 10000 }).status !== 0) {
      console.log(agent.displayName + " unavailable. Install it in this environment before adding it.");
      continue;
    }
    if ((await ask("Use " + agent.displayName + " for team runs? [y/N]")).toLowerCase() !== "y") continue;
    const existing = previous?.provider_instances.find((p) => p.driver_kind === agent.agent);
    if (existing && (await ask("Keep its current API credentials? [Y/n]")).toLowerCase() !== "n") {
      profiles.push(existing);
      continue;
    }
    const home = join(root, "profiles", randomUUID());
    await mkdir(home, { recursive: true, mode: 0o700 });
    const env: Record<string, string> = {};
    if (agent.agent === "codex") {
      const project = await ask("OpenAI project ID:");
      if (!/^proj_[A-Za-z0-9_-]+$/.test(project)) throw new Error("Expected an OpenAI project ID starting with proj_.");
      env.OPENAI_PROJECT = project;
    }
    const key = await ask(agent.displayName + " organization API key (hidden):", true);
    if (!key || /\s/.test(key)) throw new Error("An organization API key is required.");
    if (agent.agent === "claude") env.ANTHROPIC_API_KEY = key;
    else if (
      spawnSync(agent.binary, ["login", "--with-api-key"], {
        cwd: home,
        env: { ...process.env, CODEX_HOME: home },
        input: key + "\n",
        stdio: ["pipe", "ignore", "ignore"],
        timeout: 30000,
      }).status !== 0
    )
      throw new Error("Codex API login failed.");
    profiles.push(
      ProviderInstanceConfigSchema.parse({
        id: agent.agent + "-team",
        driver_kind: agent.agent,
        display_name: agent.displayName,
        home,
        env,
        enabled: true,
      }),
    );
  }
  if (!profiles.length) throw new Error("Choose at least one installed API agent.");
  return RunnerConfigSchema.parse({
    runner_id: previous?.runner_id ?? "runner-" + randomUUID() + ".hcp-" + options.connection,
    host_id: previous?.host_id ?? "team-" + randomUUID(),
    restricted_export: true,
    control_plane_url: options.controlPlaneUrl,
    credentials_path: join(root, "credentials.json"),
    state_path: join(root, "state.json"),
    workspaces,
    provider_instances: profiles,
    local_capabilities: [],
  });
}

// Forward just the local development endpoint. Keep HCP's loopback URL and pairing checks intact.
export async function forwardDev(url: URL) {
  const port = Number(url.port || (url.protocol === "ws:" ? 80 : 443));
  const server = createServer((client) => {
    const upstream = connect(port, "host.docker.internal");
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.listen(port, url.hostname.replace(/[\[\]]/g, ""), ready);
  });
  return server;
}

export function dockerArgs(options: ConnectOptions, version: string) {
  if (!options.connection) throw new Error("A team connection key is required.");
  const name =
    "hcp-team-" +
    createHash("sha256")
      .update(options.controlPlaneUrl + options.connection)
      .digest("hex")
      .slice(0, 20);
  return [
    "run",
    "--rm",
    "--init",
    "-it",
    "--name",
    name,
    "--user",
    "node",
    "--workdir",
    "/home/node",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--add-host=host.docker.internal:host-gateway",
    "--volume",
    name + ":/home/node",
    "node:22-bookworm",
    "npx",
    "--yes",
    "--package=@harness-control/runner@" + version,
    ...agents.map((agent) => "--package=" + agent.npmPackage + "@" + agent.version),
    "hcp-runner",
    "team",
    options.controlPlaneUrl,
    "--connection",
    options.connection,
    "--inside-container",
  ];
}

export function launchContainer(options: ConnectOptions, version: string) {
  const args = dockerArgs(options, version);
  console.log("Team container and persistent volume:", args[args.indexOf("--name") + 1]);
  console.log(
    "Use an HTTPS Git URL to clone a project, or prepare a team-only folder inside this container from a second terminal.",
  );
  const child = spawn("docker", args, { stdio: "inherit" });
  return new Promise<number>((resolve, reject) => {
    child.once("error", () => reject(new Error("Install Docker and start it before connecting.")));
    child.once("exit", (code) => resolve(code ?? 1));
  });
}
