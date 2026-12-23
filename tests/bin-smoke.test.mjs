import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";

test("bin/worker-shell.mjs speaks ndjson ACP over stdio", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ workers: [{ id: "w1" }], pollIntervalMs: 10 }));
  const child = spawn(process.execPath, ["bin/worker-shell.mjs", "--worker", "w1"], {
    cwd: process.cwd(), env: { ...process.env, HAPPIER_WORKER_SHELL_HOME: home, HAPPIER_SESSION_ID: "" }, stdio: ["pipe", "pipe", "inherit"]
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d.toString(); });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } }) + "\n");
  await new Promise((r) => setTimeout(r, 200));
  child.kill();
  const lines = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].id, 1);
  assert.equal(lines[0].result.protocolVersion, 1);
});
