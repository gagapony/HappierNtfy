import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { parseStatus, statusNoticeText, watchStatusFile } from "../src/status.mjs";

const base = { version: 1, workerId: "w1", state: "working", seq: 1, updatedAt: "2026-12-23T00:00:00.000Z" };

test("parseStatus validates and statusNoticeText formats", () => {
  assert.equal(parseStatus({ ...base, state: "bogus" }), null);
  assert.equal(parseStatus({ ...base, version: 2 }), null);
  assert.equal(statusNoticeText(parseStatus({ ...base, currentTask: "做X" })), "状态：working · 做X");
  assert.equal(statusNoticeText(parseStatus({ ...base, lastConclusion: "完成Y" })), "结论：完成Y");
  assert.equal(statusNoticeText(parseStatus({ ...base, state: "error", lastConclusion: "" })), "状态：error");
});

test("watchStatusFile emits on first valid status and on seq increase, skips partial json", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const file = path.join(dir, "w1.json");
  const notices = []; const errors = [];
  const stop = watchStatusFile({ file, pollIntervalMs: 10, onNotice: (t) => notices.push(t), onError: (e) => errors.push(e) });
  await fs.writeFile(file, '{"version":');
  await new Promise((r) => setTimeout(r, 40));
  await fs.writeFile(file, JSON.stringify({ ...base, lastConclusion: "第一轮" }));
  await new Promise((r) => setTimeout(r, 40));
  await fs.writeFile(file, JSON.stringify({ ...base, lastConclusion: "第一轮" }));
  await new Promise((r) => setTimeout(r, 40));
  await fs.writeFile(file, JSON.stringify({ ...base, seq: 2, lastConclusion: "第二轮" }));
  await new Promise((r) => setTimeout(r, 40));
  stop();
  assert.ok(errors.length >= 1);
  assert.deepEqual(notices, ["结论：第一轮", "结论：第二轮"]);
});
