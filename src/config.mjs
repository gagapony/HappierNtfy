import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";

export const DEFAULT_CONFIG = {
  version: 1,
  timeoutMs: 1800000,
  pollIntervalMs: 500,
  happierBin: "happier",
  workers: []
};

export function resolveHome(env = process.env) {
  const override = typeof env.HAPPIER_WORKER_SHELL_HOME === "string" ? env.HAPPIER_WORKER_SHELL_HOME.trim() : "";
  if (override) return override;
  return path.join(os.homedir(), ".happier-worker-shell");
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v > 0;
}

export function validateConfig(raw) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const version = input.version ?? DEFAULT_CONFIG.version;
  if (version !== 1) throw new Error("Invalid config: version must be 1");
  const timeoutMs = input.timeoutMs ?? DEFAULT_CONFIG.timeoutMs;
  if (!isPositiveInt(timeoutMs)) throw new Error("Invalid config: timeoutMs must be a positive integer");
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_CONFIG.pollIntervalMs;
  if (!isPositiveInt(pollIntervalMs)) throw new Error("Invalid config: pollIntervalMs must be a positive integer");
  const happierBin = input.happierBin ?? DEFAULT_CONFIG.happierBin;
  if (typeof happierBin !== "string" || happierBin.trim() === "") throw new Error("Invalid config: happierBin must be a non-empty string");
  const rawWorkers = input.workers ?? DEFAULT_CONFIG.workers;
  if (!Array.isArray(rawWorkers)) throw new Error("Invalid config: workers must be an array");
  const seen = new Set();
  const workers = rawWorkers.map((w, i) => {
    if (!w || typeof w !== "object" || Array.isArray(w)) throw new Error(`Invalid config: workers[${i}] must be an object`);
    if (typeof w.id !== "string" || w.id.trim() === "") throw new Error(`Invalid config: workers[${i}].id is required`);
    const id = w.id.trim();
    if (seen.has(id)) throw new Error(`Invalid config: duplicate worker id: ${id}`);
    seen.add(id);
    const title = w.title === undefined ? id : w.title;
    if (typeof title !== "string" || title.trim() === "") throw new Error(`Invalid config: workers[${i}].title must be a non-empty string`);
    const out = { id, title: title.trim() };
    if (w.sessionId !== undefined) {
      if (typeof w.sessionId !== "string" || w.sessionId.trim() === "") throw new Error(`Invalid config: workers[${i}].sessionId must be a non-empty string`);
      out.sessionId = w.sessionId.trim();
    }
    return out;
  });
  return { version, timeoutMs, pollIntervalMs, happierBin: happierBin.trim(), workers };
}

export async function loadConfig({ home, env = process.env } = {}) {
  const root = home ?? resolveHome(env);
  const file = path.join(root, "config.json");
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (err) {
    if (err && err.code === "ENOENT") raw = {};
    else throw new Error(`Failed to read config at ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return validateConfig(raw);
}

export function getWorker(config, workerId) {
  const worker = config.workers.find((w) => w.id === workerId);
  if (!worker) throw new Error(`Unknown worker: ${workerId}`);
  return worker;
}
