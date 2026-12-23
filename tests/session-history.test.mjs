import test from "node:test";
import assert from "node:assert/strict";
import { extractLatestUserMessage, createLatestUserMessageResolver } from "../src/session-history.mjs";

test("extractLatestUserMessage picks last user text", () => {
  const history = { data: { messages: [
    { role: "user", kind: "text", text: "first" },
    { role: "agent", kind: "acp", text: "reply" },
    { role: "user", kind: "text", text: "second" },
    { role: "agent", kind: "event", text: "notice" }
  ] } };
  assert.equal(extractLatestUserMessage(history), "second");
  assert.equal(extractLatestUserMessage({ data: { messages: [] } }), null);
});

test("resolver calls happier session history and extracts latest user message", async () => {
  const calls = [];
  const execFileImpl = (bin, args, cb) => {
    calls.push([bin, args]);
    cb(null, JSON.stringify({ data: { messages: [{ role: "user", kind: "text", text: "真实指令" }] } }), "");
  };
  const resolve = createLatestUserMessageResolver({ happierBin: "happier", execFileImpl });
  assert.equal(await resolve({ sessionId: "s1" }), "真实指令");
  assert.deepEqual(calls[0], ["happier", ["session", "history", "s1", "--limit", "10", "--format", "compact", "--json"]]);
  const failing = createLatestUserMessageResolver({ happierBin: "happier", execFileImpl: (b, a, cb) => cb(new Error("boom")) });
  assert.equal(await failing({ sessionId: "s1" }), null);
});
