import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { resolveHome, DEFAULT_CONFIG, validateConfig, loadConfig, getWorker } from "../src/config.mjs";

test("resolveHome uses env override or default", () => {
  assert.equal(resolveHome({ HAPPIER_WORKER_SHELL_HOME: "/tmp/x" }), "/tmp/x");
  assert.equal(resolveHome({}), path.join(os.homedir(), ".happier-worker-shell"));
});

test("validateConfig fills defaults and rejects bad worker", () => {
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  assert.equal(cfg.timeoutMs, DEFAULT_CONFIG.timeoutMs);
  assert.equal(cfg.pollIntervalMs, 500);
  assert.equal(cfg.happierBin, "happier");
  assert.deepEqual(cfg.workers[0], { id: "w1", title: "w1" });
  assert.throws(() => validateConfig({ workers: [{ title: "no-id" }] }), /id/);
  assert.throws(() => validateConfig({ workers: [{ id: "a" }, { id: "a" }] }), /duplicate/i);
});

test("loadConfig reads file and getWorker resolves", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ workers: [{ id: "w1", title: "Worker One" }] }));
  const cfg = await loadConfig({ home });
  assert.equal(getWorker(cfg, "w1").title, "Worker One");
  assert.throws(() => getWorker(cfg, "nope"), /Unknown worker: nope/);
});
