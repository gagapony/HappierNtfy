import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { createBridge, extractPromptText } from "../src/bridge.mjs";
import { validateConfig } from "../src/config.mjs";
import { replyPath } from "../src/commands.mjs";

test("extractPromptText joins text blocks", () => {
  assert.equal(extractPromptText([{ type: "text", text: "a" }, { type: "text", text: "b" }]), "a\nb");
  assert.equal(extractPromptText([]), "");
});

test("initialize and session/new", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: { sendNotice: async () => {} } });
  const init = await bridge.handleRequest("initialize", { protocolVersion: 1, clientCapabilities: {} });
  assert.equal(init.protocolVersion, 1);
  assert.equal(init.agentCapabilities.loadSession, false);
  const ns = await bridge.handleRequest("session/new", { cwd: "/tmp", mcpServers: [] });
  assert.equal(typeof ns.sessionId, "string");
});

test("session/prompt writes command, waits for reply, emits conclusion", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  const texts = [];
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: {
    sendNotice: async () => {},
    pollIntervalMs: 10,
    onMessageText: (t) => texts.push(t),
    requestId: () => "r1",
    env: {}
  }});
  const p = bridge.handleRequest("session/prompt", { sessionId: "s", prompt: [{ type: "text", text: "继续" }] });
  await fs.mkdir(path.dirname(replyPath(home, "w1", "r1")), { recursive: true });
  let cmd;
  for (let i = 0; i < 50 && !cmd; i++) {
    try { cmd = JSON.parse(await fs.readFile(path.join(home, "commands/w1/r1.json"), "utf8")); } catch { await new Promise((r) => setTimeout(r, 10)); }
  }
  assert.equal(cmd.message, "继续");
  await new Promise((r) => setTimeout(r, 30));
  await fs.writeFile(replyPath(home, "w1", "r1"), JSON.stringify({ version:1, requestId:"r1", workerId:"w1", ok:true, conclusion:"搞定", error:null, completedAt:"2026-12-23T00:00:00.000Z" }));
  const res = await p;
  assert.deepEqual(res, { stopReason: "end_turn" });
  assert.deepEqual(texts, ["搞定"]);
});

test("session/cancel aborts waiting prompt", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: { sendNotice: async () => {}, pollIntervalMs: 10, requestId: () => "r9", env: {} } });
  const p = bridge.handleRequest("session/prompt", { sessionId: "s", prompt: [{ type: "text", text: "x" }] });
  await new Promise((r) => setTimeout(r, 30));
  bridge.handleNotification("session/cancel", { sessionId: "s" });
  assert.deepEqual(await p, { stopReason: "cancelled" });
});

test("status notice emitted via sendNotice on new seq", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1", title: "Worker One", sessionId: "sess-1" }] });
  const sent = [];
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: { sendNotice: async (p) => sent.push(p), pollIntervalMs: 10 } });
  await bridge.start();
  await fs.mkdir(path.join(home, "status"), { recursive: true });
  await fs.writeFile(path.join(home, "status/w1.json"), JSON.stringify({ version:1, workerId:"w1", state:"working", currentTask:"重构", seq:1, updatedAt:"2026-12-23T00:00:00.000Z" }));
  await new Promise((r) => setTimeout(r, 50));
  await bridge.stop();
  assert.deepEqual(sent, [{ sessionId: "sess-1", from: "Worker One", text: "状态：working · 重构" }]);
});

test("session/set_model, session/set_mode and session/set_config_option are accepted as no-ops", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: { sendNotice: async () => {} } });
  assert.deepEqual(await bridge.handleRequest("session/set_model", { sessionId: "s", modelId: "x" }), {});
  assert.deepEqual(await bridge.handleRequest("session/set_mode", { sessionId: "s", modeId: "x" }), {});
  assert.deepEqual(await bridge.handleRequest("session/set_config_option", { sessionId: "s", configId: "x", value: "y" }), {});
});

test("session/prompt forwards resolved user message instead of system-prompt-wrapped text", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1", sessionId: "sid-1" }] });
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: {
    sendNotice: async () => {},
    pollIntervalMs: 10,
    requestId: () => "r5",
    env: {},
    resolveMessage: async ({ promptText, happierSessionId }) => {
      assert.equal(happierSessionId, "sid-1");
      assert.ok(promptText.includes("真实指令"));
      return "真实指令";
    }
  }});
  const p = bridge.handleRequest("session/prompt", { sessionId: "s", prompt: [{ type: "text", text: "# system prompt\n\n真实指令" }] });
  await fs.mkdir(path.dirname(replyPath(home, "w1", "r5")), { recursive: true });
  let cmd;
  for (let i = 0; i < 50 && !cmd; i++) {
    try { cmd = JSON.parse(await fs.readFile(path.join(home, "commands/w1/r5.json"), "utf8")); } catch { await new Promise((r) => setTimeout(r, 10)); }
  }
  assert.equal(cmd.message, "真实指令");
  await fs.writeFile(replyPath(home, "w1", "r5"), JSON.stringify({ version:1, requestId:"r5", workerId:"w1", ok:true, conclusion:"好", error:null, completedAt:"2026-12-23T00:00:00.000Z" }));
  assert.deepEqual(await p, { stopReason: "end_turn" });
});

test("two session/prompt requests are processed serially", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  const ids = ["r1", "r2"];
  const texts = [];
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: {
    sendNotice: async () => {}, pollIntervalMs: 5, env: {}, onMessageText: (t) => texts.push(t), requestId: () => ids.shift()
  }});
  const p1 = bridge.handleRequest("session/prompt", { sessionId: "s", prompt: [{ type: "text", text: "one" }] });
  const p2 = bridge.handleRequest("session/prompt", { sessionId: "s", prompt: [{ type: "text", text: "two" }] });
  await fs.mkdir(path.dirname(replyPath(home, "w1", "r1")), { recursive: true });
  for (let i = 0; i < 50; i++) { try { await fs.access(path.join(home, "commands/w1/r1.json")); break; } catch { await new Promise((r) => setTimeout(r, 10)); } }
  assert.equal(await fs.access(path.join(home, "commands/w1/r2.json")).then(() => true, () => false), false);
  await fs.writeFile(replyPath(home, "w1", "r1"), JSON.stringify({ version:1, requestId:"r1", workerId:"w1", ok:true, conclusion:"c1", error:null, completedAt:"2026-12-23T00:00:00.000Z" }));
  await p1;
  for (let i = 0; i < 50; i++) { try { await fs.access(path.join(home, "commands/w1/r2.json")); break; } catch { await new Promise((r) => setTimeout(r, 10)); } }
  await fs.writeFile(replyPath(home, "w1", "r2"), JSON.stringify({ version:1, requestId:"r2", workerId:"w1", ok:true, conclusion:"c2", error:null, completedAt:"2026-12-23T00:00:00.000Z" }));
  await p2;
  assert.deepEqual(texts, ["c1", "c2"]);
});
