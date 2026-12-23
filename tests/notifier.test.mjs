import test from "node:test";
import assert from "node:assert/strict";
import { noticeArgs, createNoticeSender } from "../src/notifier.mjs";

test("noticeArgs builds CLI args", () => {
  assert.deepEqual(noticeArgs({ sessionId: "s1", from: "worker-1", text: "结论：好" }),
    ["session", "send", "s1", "--kind", "notice", "--from", "worker-1", "结论：好"]);
});

test("sendNotice calls execFile with happierBin and args; rejects without sessionId", async () => {
  const calls = [];
  const execFileImpl = (bin, args, cb) => { calls.push([bin, args]); cb(null, "", ""); };
  const send = createNoticeSender({ happierBin: "happier", execFileImpl });
  await send({ sessionId: "s1", from: "w1", text: "hi" });
  assert.deepEqual(calls, [["happier", ["session", "send", "s1", "--kind", "notice", "--from", "w1", "hi"]]]);
  await assert.rejects(() => send({ sessionId: "", from: "w1", text: "hi" }), /Missing Happier session id/);
});
