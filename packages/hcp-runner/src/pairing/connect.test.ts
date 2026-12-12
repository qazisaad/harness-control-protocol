import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setupMachine } from "../setup.js";
import { connectMachine, openApprovalBrowser, parseConnectOptions } from "../connect.js";
import { loadRunnerConfig } from "../config/index.js";

test("guided setup exchanges once, saves private config, starts immediately, and reconnects without changing folders", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hcp-connect-"));
  const priorPath = process.env.PATH;
  const ttyDescriptors = [process.stdin, process.stdout].map(stream => Object.getOwnPropertyDescriptor(stream, "isTTY"));
  for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, "isTTY", {value: true, configurable: true});
  let pairingCount = 0;
  let cancelPairing = false;
  let revoked = false;
  let unavailable = false;
  let identity: {runner_id: string; host_id: string} = {runner_id:"",host_id:""};
  const server = createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += String(chunk);
    res.setHeader("content-type", "application/json");
    if (req.url === "/runner-connection-token") {
      res.statusCode = unavailable ? 503 : revoked ? 403 : 200;
      res.end(JSON.stringify(unavailable || revoked ? {error:"Unavailable"} : {connection_token:"token",expires_at:new Date(Date.now()+30000).toISOString()}));
    } else if (req.url === "/pairing-codes") {
      revoked = false;
      const parsed = JSON.parse(body) as typeof identity; identity = {runner_id:parsed.runner_id,host_id:parsed.host_id}; pairingCount++;
      if (cancelPairing) setImmediate(()=>process.emit("SIGINT"));
      res.end(JSON.stringify({request_id:"request",pairing_code:"ABCDEF123456",pairing_url:`${base.replace("ws:","http:")}/approve`,expires_at:new Date(Date.now()+10000).toISOString(),poll_interval_seconds:1}));
    } else { const endpoint = `ws://${req.headers.host}/hcp/runner`; res.end(JSON.stringify({status:"approved",control_plane_url:endpoint,credential:{...identity,credential_id:"credential",credential_secret:"secret",mcp_proof_secret:"proof",issued_at:new Date().toISOString(),control_plane_url:endpoint}})); }
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const base = `ws://127.0.0.1:${address.port}/hcp/runner`;
  try {
    for (const name of ["codex","claude","opencode","open","xdg-open"]) {
      await writeFile(join(dir,name), `#!${process.execPath}\n${name === "codex" ? 'if(process.argv.includes("--version")) console.log("codex-test"); else process.exitCode=1;' : 'process.exitCode=1;'}`, {mode:0o700});
    }
    process.env.PATH = dir;
    assert.equal(await openApprovalBrowser("http://localhost/approve"),false);
    const options = parseConnectOptions([base,"--providers","codex","--no-browser"],dir);
    await connectMachine({...options, providers: undefined}, async path => {
      const config = await loadRunnerConfig(path);
      assert.equal(config.provider_instances[0]?.driver_kind,"codex");
      assert.equal(config.workspaces.length,0);
      assert.equal((await stat(path)).mode & 0o777,0o600);
      assert.equal((await stat(config.credentials_path!)).mode & 0o777,0o600);
      assert.ok(config.workspace_management?.allowed_roots.length);
      await assert.rejects(connectMachine(options,async()=>0),/already in use/);
      await assert.rejects(connectMachine({...options,configPath:join(dir,"other.json")},async()=>0),/already in use/);
      await writeFile(path,JSON.stringify({...config,workspaces:[{id:"chosen",path:dir}],workspace_management:{allowed_roots:[dir]}}));
      return 0;
    });
    let foregroundRuns = 0;
    for (const platform of ["win32", "darwin"] as const) {
      await setupMachine([base, "--no-browser", ...(platform === "darwin" ? ["--foreground"] : [])], dir, "0.8.1", async () => { foregroundRuns++; return 0; }, { platform });
    }
    assert.equal(foregroundRuns, 2, "Windows and explicit foreground setup reuse the saved pairing and run in the terminal");
    const before = await readFile(options.configPath,"utf8");
    await connectMachine(options, async path => {
      assert.equal(await readFile(path,"utf8"),before); return 0;
    });
    assert.equal(pairingCount,1);
    revoked = true;
    await connectMachine(parseConnectOptions([base,"--no-browser"],dir), async () => 0);
    assert.equal(pairingCount, 2, "normal reconnect must request approval for revoked credentials");
    unavailable = true;
    await assert.rejects(connectMachine(options, async () => 0), /Unavailable/);
    assert.equal(pairingCount, 2, "storage or network failures must not replace credentials");
    unavailable = false;
    const firstIdentity = JSON.parse(await readFile(options.identityPath,"utf8")) as {runner_id:string};
    assert.equal(firstIdentity.runner_id,identity.runner_id);
    await assert.rejects(connectMachine({...options,configPath:join(dir,"other.json")},async()=>0),/already has a configuration/);
    await rm(options.identityPath);
    await connectMachine(options,async()=>0);
    assert.deepEqual(JSON.parse(await readFile(options.identityPath,"utf8")),firstIdentity);
    assert.equal(pairingCount,2);
    const legacyConfig = await readFile(options.configPath, "utf8");
    const scoped = (key: string) => parseConnectOptions([base, "--connection", key.repeat(32), "--no-browser"], dir);
    assert.throws(() => scoped("!"), /hex key/);
    await connectMachine(scoped("a"), async first => {
      const a = await loadRunnerConfig(first);
      assert.equal(a.runner_id, firstIdentity.runner_id + ".hcp-" + "a".repeat(32));
      await connectMachine(scoped("b"), async second => {
        const b = await loadRunnerConfig(second);
        assert.notEqual(a.credentials_path, b.credentials_path);
        assert.notEqual(a.state_path, b.state_path);
        assert.deepEqual(b.workspaces, []);
        return 0;
      });
      return 0;
    });
    const paired = pairingCount;
    await connectMachine(scoped("a"), async () => 0);
    assert.equal(pairingCount, paired);
    assert.equal(await readFile(options.configPath, "utf8"), legacyConfig);
    const anotherEndpoint = parseConnectOptions([base.replace("127.0.0.1","localhost"),"--providers","codex","--no-browser","--config",join(dir,"custom.json")],dir);
    await connectMachine(anotherEndpoint, async path => {
      assert.equal((await loadRunnerConfig(path)).runner_id,firstIdentity.runner_id);
      return 0;
    });
    const afterCustomPairing = pairingCount;
    await connectMachine(parseConnectOptions([anotherEndpoint.controlPlaneUrl,"--no-browser"],dir), async path => {
      assert.equal(path,anotherEndpoint.configPath);
      assert.equal((await loadRunnerConfig(path)).runner_id,firstIdentity.runner_id);
      return 0;
    });
    assert.equal(pairingCount,afterCustomPairing);
    await assert.rejects(connectMachine({...parseConnectOptions([base,"--no-browser"],dir),controlPlaneUrl:"wss://other.example/hcp/runner"},async()=>0),/another control plane/);
    cancelPairing = true;
    await assert.rejects(connectMachine({...options,pair:true},async()=>0),/Setup cancelled/);
    assert.deepEqual(JSON.parse(await readFile(options.configPath,"utf8")),JSON.parse(before));
    await assert.rejects(stat(`${options.configPath}.lock`),{code:"ENOENT"});
    await rm(join(dir, "codex"));
    await connectMachine({...options, providers: undefined}, async path => {
      assert.ok((await loadRunnerConfig(path)).provider_instances.every(provider => !provider.enabled));
      return 0;
    });
  } finally {
    process.env.PATH = priorPath;
    [process.stdin, process.stdout].forEach((stream, index) => {
      const descriptor = ttyDescriptors[index];
      if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
      else Reflect.deleteProperty(stream, "isTTY");
    });
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(dir,{recursive:true,force:true});
  }
});

test("connect validates arguments and approval URLs before doing work", async () => {
  assert.throws(()=>parseConnectOptions([]),/Usage/);
  assert.throws(()=>parseConnectOptions(["ws://remote.example/hcp/runner"]),/HTTPS|WSS|secure|localhost|loopback/i);
  assert.throws(()=>parseConnectOptions(["wss://example.com/hcp/runner","--providers","codex,codex"]),/duplicates/);
  assert.throws(()=>parseConnectOptions(["wss://example.com/hcp/runner","--providers","--pair"]),/requires a value/);
  assert.throws(()=>parseConnectOptions(["wss://example.com/hcp/runner","--bad"]),/Unknown/);
  await assert.rejects(openApprovalBrowser("file:///tmp/approve"),/Invalid/);
});
