import test from "node:test";
import assert from "node:assert/strict";
import { buildAcpBackendDefinition, mergeBackends, upsertAcpBackends } from "../src/happier-settings.mjs";

test("buildAcpBackendDefinition shape", () => {
  const def = buildAcpBackendDefinition({ worker: { id: "w1", title: "Worker One" }, bridgePath: "/app/bin/worker-shell.mjs" });
  assert.equal(def.id, "worker-w1");
  assert.equal(def.name, "worker-w1");
  assert.equal(def.title, "Worker One");
  assert.equal(def.command, process.execPath);
  assert.deepEqual(def.args, ["/app/bin/worker-shell.mjs", "--worker", "w1"]);
  assert.equal(def.capabilities.supportsLoadSession, false);
  assert.equal(def.capabilities.supportsModes, "no");
});

test("mergeBackends preserves existing entries and other settings", () => {
  const old = { theme: "dark", acpCatalogSettingsV1: { v: 2, backends: [{ id: "worker-w1", name: "worker-w1", title: "Old", createdAt: 5, updatedAt: 5, command: "node", args: [] }, { id: "other", name: "other", title: "Other", createdAt: 7, updatedAt: 7, command: "x", args: [] }] } };
  const m = mergeBackends(old, [buildAcpBackendDefinition({ worker: { id: "w1", title: "New" }, bridgePath: "/b.mjs" })], 100);
  assert.equal(m.theme, "dark");
  assert.equal(m.acpCatalogSettingsV1.v, 2);
  const w1 = m.acpCatalogSettingsV1.backends.find((b) => b.id === "worker-w1");
  assert.equal(w1.title, "New");
  assert.equal(w1.createdAt, 5);
  assert.equal(w1.updatedAt, 100);
  assert.ok(m.acpCatalogSettingsV1.backends.find((b) => b.id === "other"));
});

test("upsertAcpBackends calls injected update with merged settings", async () => {
  let mutated;
  const res = await upsertAcpBackends({ definitions: [buildAcpBackendDefinition({ worker: { id: "w1", title: "W1" }, bridgePath: "/b.mjs" })], deps: {
    updateAccountSettings: async ({ mutate }) => { mutated = mutate({ theme: "x" }); }
  }});
  assert.deepEqual(res, { updated: true });
  assert.equal(mutated.theme, "x");
  assert.equal(mutated.acpCatalogSettingsV1.backends[0].id, "worker-w1");
});
