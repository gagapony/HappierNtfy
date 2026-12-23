import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { parseStatus } from "../src/status.mjs";

test("README status json example is valid per parseStatus", async () => {
  const readme = await fs.readFile(new URL("../README.md", import.meta.url), "utf8");
  const blocks = [...readme.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);
  const statusBlock = blocks.find((b) => b.includes('"workerId"') && b.includes('"state"'));
  assert.ok(statusBlock, "status example block must exist in README");
  const parsed = parseStatus(JSON.parse(statusBlock));
  assert.ok(parsed, "README status example must validate");
  assert.equal(parsed.workerId, "worker-1");
});
