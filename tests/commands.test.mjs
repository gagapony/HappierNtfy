import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { writeCommand, waitForReply, conclusionFromReply, archiveExchange, replyPath, historyPath, commandPath } from "../src/commands.mjs";

test("writeCommand then waitForReply resolves reply and archive removes files", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const { command, file } = await writeCommand({ home, workerId: "w1", message: "继续", timeoutMs: 5000, requestId: "r1" });
  assert.equal(file, commandPath(home, "w1", "r1"));
  assert.equal(command.message, "继续");
  const waiting = waitForReply({ home, workerId: "w1", requestId: "r1", timeoutMs: 2000, pollIntervalMs: 10 });
  await fs.mkdir(path.dirname(replyPath(home, "w1", "r1")), { recursive: true });
  await fs.writeFile(replyPath(home, "w1", "r1"), '{"version":1,');
  await new Promise((r) => setTimeout(r, 30));
  const reply = { version: 1, requestId: "r1", workerId: "w1", ok: true, conclusion: "完成", error: null, completedAt: "2026-12-23T01:00:00.000Z" };
  await fs.writeFile(replyPath(home, "w1", "r1"), JSON.stringify(reply));
  const res = await waiting;
  assert.equal(res.kind, "reply");
  assert.equal(conclusionFromReply(res.reply), "完成");
  await archiveExchange({ home, workerId: "w1", requestId: "r1", command, reply });
  await assert.rejects(() => fs.access(file));
  await assert.rejects(() => fs.access(replyPath(home, "w1", "r1")));
  const hist = JSON.parse(await fs.readFile(historyPath(home, "w1", "r1"), "utf8"));
  assert.deepEqual(hist.reply, reply);
});

test("waitForReply timeout and cancel; conclusionFromReply failure text", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const t = await waitForReply({ home, workerId: "w1", requestId: "r2", timeoutMs: 30, pollIntervalMs: 10 });
  assert.equal(t.kind, "timeout");
  const ac = new AbortController();
  const p = waitForReply({ home, workerId: "w1", requestId: "r3", timeoutMs: 5000, pollIntervalMs: 10, signal: ac.signal });
  ac.abort();
  assert.equal((await p).kind, "cancelled");
  assert.equal(conclusionFromReply({ ok: false, error: "炸了" }), "执行失败：炸了");
  assert.equal(conclusionFromReply({ ok: true, conclusion: "" }), "（无结论）");
});
