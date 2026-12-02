import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ProviderInstanceConfigSchema } from "../../../config/index.js";
import { codexModels } from "./codex-models.js";

test("Codex model discovery reports a deadline when the app-server is silent", { skip: process.platform === "win32" }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "hcp-codex-models-"));
  try {
    const executable = join(directory, "codex");
    await writeFile(executable, "#!/bin/sh\nexec /bin/cat >/dev/null\n", { mode: 0o700 });
    const provider = ProviderInstanceConfigSchema.parse({ id: "fixture", driver_kind: "codex", executable_path: executable });
    await assert.rejects(codexModels(provider, 50), { name: "TimeoutError" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
