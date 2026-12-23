import { readJsonIfExists } from "./json-files.mjs";

const STATES = new Set(["idle", "working", "waiting_input", "error", "unknown"]);

export function parseStatus(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.version !== 1) return null;
  if (typeof raw.workerId !== "string" || raw.workerId.trim() === "") return null;
  if (!STATES.has(raw.state)) return null;
  if (!Number.isInteger(raw.seq)) return null;
  if (typeof raw.updatedAt !== "string" || raw.updatedAt.trim() === "") return null;
  const out = { version: 1, workerId: raw.workerId, state: raw.state, seq: raw.seq, updatedAt: raw.updatedAt };
  if (typeof raw.currentTask === "string" && raw.currentTask.trim() !== "") out.currentTask = raw.currentTask.trim();
  if (typeof raw.lastConclusion === "string" && raw.lastConclusion.trim() !== "") out.lastConclusion = raw.lastConclusion;
  return out;
}

export function statusNoticeText(status) {
  if (status.lastConclusion && status.lastConclusion.trim() !== "") {
    return `结论：${status.lastConclusion}`;
  }
  let text = `状态：${status.state}`;
  if (status.currentTask) text += ` · ${status.currentTask}`;
  return text;
}

export function watchStatusFile({ file, pollIntervalMs, onNotice, onError }) {
  let stopped = false;
  let lastSeq;
  let ticking = false;
  const tick = async () => {
    if (stopped || ticking) return;
    ticking = true;
    try {
      const raw = await readJsonIfExists(file);
      if (stopped) return;
      if (raw === undefined) return;
      const status = parseStatus(raw);
      if (!status) return;
      if (lastSeq !== undefined && status.seq <= lastSeq) return;
      lastSeq = status.seq;
      onNotice?.(statusNoticeText(status), status);
    } catch (err) {
      if (!stopped) onError?.(err);
    } finally {
      ticking = false;
    }
  };
  const timer = setInterval(() => { void tick(); }, pollIntervalMs);
  if (typeof timer.unref === "function") timer.unref();
  void tick();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
