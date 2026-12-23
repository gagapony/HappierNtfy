import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { startWatcher } from "../scripts/watch-status.mjs";
import { validateConfig } from "../src/config.mjs";

test("startWatcher sends notices for workers with sessionId", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const config = validateConfig({ pollIntervalMs: 10, workers: [
    { id: "w1", title: "Worker One", sessionId: "s1" },
    { id: "w2", title: "Worker Two" }
  ] });
  const sent = [];
  const logs = [];
  const stop = startWatcher({ home, config, deps: { sendNotice: async (p) => sent.push(p), logger: (m) => logs.push(m) } });
  await fs.mkdir(path.join(home, "status"), { recursive: true });
  await fs.writeFile(path.join(home, "status/w1.json"), JSON.stringify({ version:1, workerId:"w1", state:"working", currentTask:"重构", seq:1, updatedAt:"2026-12-23T00:00:00.000Z" }));
  await new Promise((r) => setTimeout(r, 50));
  stop();
  assert.deepEqual(sent, [{ sessionId: "s1", from: "Worker One", text: "状态：working · 重构" }]);
  assert.ok(logs.some((l) => l.includes("w2")));
});
