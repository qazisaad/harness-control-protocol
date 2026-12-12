import { connectMachine, parseConnectOptions } from "./connect.js";
import { createServiceContext, withServiceOperation, type ServiceCliDependencies } from "./service/cli.js";
import { setupService } from "./service/index.js";

type RunMachine = (path: string, directory: string) => Promise<number>;

/** One public entry point: saved setup, browser approval, pinned update, and verified background startup. */
export async function setupMachine(args: string[], home: string, version: string, run: RunMachine, dependencies: ServiceCliDependencies = {}): Promise<number> {
  const foreground = args.includes("--foreground");
  const replace = args.includes("--replace");
  const options = parseConnectOptions(args.filter(arg => arg !== "--foreground" && arg !== "--replace"), home);
  const platform = dependencies.platform ?? process.platform;
  if (foreground || (platform !== "darwin" && platform !== "linux")) {
    console.log("Running in this terminal. Keep it open; press Ctrl+C to stop. Run the same setup command to reconnect.");
    return connectMachine(options, run);
  }
  console.log("Setting up a background runner. Updating restarts installed HCP services and interrupts active turns.");
  const context = createServiceContext(home, version, dependencies);
  await withServiceOperation(home, () => setupService(context, options.controlPlaneUrl, () => connectMachine(options, async () => 0), { replace, connection: options.connection }));
  console.log("Setup complete. You can close this terminal. Run the same command to update or reconnect.");
  return 0;
}
