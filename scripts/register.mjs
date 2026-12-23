#!/usr/bin/env node
import path from "node:path";
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveHome, loadConfig } from "../src/config.mjs";
import { atomicWriteJson } from "../src/json-files.mjs";
import { buildAcpBackendDefinition, upsertAcpBackends } from "../src/happier-settings.mjs";

function execFilePromise(execFileImpl, bin, args) {
  return new Promise((resolve, reject) => {
    execFileImpl(bin, args, (err, stdout, stderr) => {
      if (err) reject(new Error(`${err.message}${stderr ? `: ${String(stderr).trim()}` : ""}`));
      else resolve(stdout);
    });
  });
}

function parseSessionId(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`Unable to parse session create output as JSON: ${String(stdout).slice(0, 200)}`);
  }
  const candidates = [
    parsed?.data?.sessionId,
    parsed?.data?.session?.id,
    parsed?.data?.id,
    parsed?.sessionId,
    parsed?.session?.id
  ];
  const id = candidates.find((v) => typeof v === "string" && v.trim() !== "");
  if (!id) throw new Error(`No session id in session create output: ${String(stdout).slice(0, 300)}`);
  return id;
}

export async function runRegister({ home, cwd = process.cwd(), env = process.env, deps = {} } = {}) {
  const root = home ?? resolveHome(env);
  const config = await loadConfig({ home: root, env });
  const bridgePath = path.resolve(fileURLToPath(new URL("../bin/worker-shell.mjs", import.meta.url)));
  const definitions = config.workers.map((w) => buildAcpBackendDefinition({ worker: w, bridgePath }));
  const upsert = deps.upsertAcpBackends ?? upsertAcpBackends;
  await upsert({ definitions, deps: deps.happierSettingsDeps });
  const execFileImpl = deps.execFileImpl ?? execFile;
  const created = [];
  let changed = false;
  for (const worker of config.workers) {
    if (worker.sessionId) continue;
    const args = ["session", "create", "--backend", `acpBackend:worker-${worker.id}`, "--title", worker.title, "--path", cwd, "--json"];
    const stdout = await execFilePromise(execFileImpl, config.happierBin, args);
    worker.sessionId = parseSessionId(stdout);
    created.push({ workerId: worker.id, sessionId: worker.sessionId });
    changed = true;
  }
  if (changed) {
    await atomicWriteJson(path.join(root, "config.json"), config);
  }
  return { config, created };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runRegister()
    .then(({ created }) => {
      if (created.length === 0) console.log("All workers already have sessions; backends updated.");
      else for (const c of created) console.log(`Created session ${c.sessionId} for ${c.workerId}`);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
