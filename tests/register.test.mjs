import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { runRegister } from "../scripts/register.mjs";

test("register creates missing sessions and writes sessionId back", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ workers: [{ id: "w1", title: "W1" }, { id: "w2", title: "W2", sessionId: "already" }] }));
  const calls = [];
  const upserted = [];
  const execFileImpl = (bin, args, cb) => { calls.push([bin, args]); cb(null, JSON.stringify({ data: { sessionId: "sess-new" } }), ""); };
  await runRegister({ home, cwd: "/work", deps: {
    upsertAcpBackends: async ({ definitions }) => { upserted.push(...definitions); return { updated: true }; },
    execFileImpl
  }});
  assert.equal(upserted.length, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1].slice(0, 4), ["session", "create", "--backend", "acpBackend:worker-w1"]);
  const cfg = JSON.parse(await fs.readFile(path.join(home, "config.json"), "utf8"));
  assert.equal(cfg.workers[0].sessionId, "sess-new");
  assert.equal(cfg.workers[1].sessionId, "already");
});
