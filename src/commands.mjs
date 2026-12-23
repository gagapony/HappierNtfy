import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { atomicWriteJson, readJsonIfExists } from "./json-files.mjs";

export function commandPath(home, workerId, requestId) {
  return path.join(home, "commands", workerId, `${requestId}.json`);
}
export function replyPath(home, workerId, requestId) {
  return path.join(home, "replies", workerId, `${requestId}.json`);
}
export function historyPath(home, workerId, requestId) {
  return path.join(home, "history", workerId, `${requestId}.json`);
}

export async function writeCommand({ home, workerId, message, timeoutMs, requestId = randomUUID(), now = () => new Date() }) {
  const command = {
    version: 1,
    requestId,
    workerId,
    message,
    createdAt: now().toISOString(),
    timeoutMs
  };
  const file = commandPath(home, workerId, requestId);
  await atomicWriteJson(file, command);
  return { command, file };
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export async function waitForReply({ home, workerId, requestId, timeoutMs, pollIntervalMs = 500, signal, now = () => Date.now() }) {
  const file = replyPath(home, workerId, requestId);
  const deadline = now() + timeoutMs;
  while (true) {
    if (signal?.aborted) return { kind: "cancelled" };
    try {
      const reply = await readJsonIfExists(file);
      if (reply && typeof reply === "object" && reply.requestId === requestId && typeof reply.ok === "boolean") {
        return { kind: "reply", reply };
      }
    } catch {
      // partial/invalid json: keep polling
    }
    if (signal?.aborted) return { kind: "cancelled" };
    const remaining = deadline - now();
    if (remaining <= 0) return { kind: "timeout" };
    await sleep(Math.min(pollIntervalMs, remaining), signal);
  }
}

export function conclusionFromReply(reply) {
  if (reply && reply.ok === true) {
    const text = typeof reply.conclusion === "string" ? reply.conclusion.trim() : "";
    return text || "（无结论）";
  }
  const error = reply && typeof reply.error === "string" && reply.error.trim() ? reply.error.trim() : "";
  const conclusion = reply && typeof reply.conclusion === "string" && reply.conclusion.trim() ? reply.conclusion.trim() : "";
  return `执行失败：${error || conclusion || "未知错误"}`;
}

export async function archiveExchange({ home, workerId, requestId, command, reply, timedOut = false }) {
  const file = historyPath(home, workerId, requestId);
  await atomicWriteJson(file, { command, reply, archivedAt: new Date().toISOString(), timedOut });
  for (const target of [commandPath(home, workerId, requestId), replyPath(home, workerId, requestId)]) {
    try {
      await fs.unlink(target);
    } catch (err) {
      if (!err || err.code !== "ENOENT") throw err;
    }
  }
}
