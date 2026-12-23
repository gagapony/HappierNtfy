import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { ensureDir, atomicWriteJson, readJsonIfExists } from "../src/json-files.mjs";

test("atomicWriteJson + readJsonIfExists round trip; missing returns undefined", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const file = path.join(dir, "nested", "a.json");
  await ensureDir(path.dirname(file));
  await atomicWriteJson(file, { ok: true });
  assert.deepEqual(await readJsonIfExists(file), { ok: true });
  assert.equal(await readJsonIfExists(path.join(dir, "missing.json")), undefined);
  const leftovers = (await fs.readdir(path.dirname(file))).filter((n) => n.endsWith(".tmp"));
  assert.deepEqual(leftovers, []);
});

test("readJsonIfExists throws on partial json", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const file = path.join(dir, "partial.json");
  await fs.writeFile(file, '{"a":');
  await assert.rejects(() => readJsonIfExists(file), SyntaxError);
});
