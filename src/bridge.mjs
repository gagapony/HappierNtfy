import path from "node:path";
import { randomUUID } from "node:crypto";
import { getWorker } from "./config.mjs";
import { writeCommand, waitForReply, conclusionFromReply, archiveExchange } from "./commands.mjs";
import { createNoticeSender } from "./notifier.mjs";
import { watchStatusFile } from "./status.mjs";
import { createLatestUserMessageResolver } from "./session-history.mjs";

export function extractPromptText(promptBlocks) {
  if (!Array.isArray(promptBlocks)) return "";
  return promptBlocks
    .filter((b) => b && typeof b === "object" && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

export function createBridge({ workerId, config, home, deps = {} }) {
  const worker = getWorker(config, workerId);
  const sessionId = randomUUID();
  const logger = deps.logger ?? (() => {});
  const pollIntervalMs = deps.pollIntervalMs ?? config.pollIntervalMs;
  const sendNotice = deps.sendNotice ?? createNoticeSender({ happierBin: config.happierBin });
  const onMessageText = deps.onMessageText ?? (() => {});

  let queue = Promise.resolve();
  let currentAbort = null;
  let watcherStop = null;

  async function runPrompt(params, abortController) {
    const text = extractPromptText(params?.prompt);
    if (!text.trim()) {
      const err = new Error("Empty prompt: only text content is supported");
      err.code = -32602;
      throw err;
    }
    const requestId = deps.requestId ? deps.requestId() : randomUUID();
    const timeoutMs = config.timeoutMs;
    const env = deps.env ?? process.env;
    const happierSessionId = worker.sessionId ?? (typeof env.HAPPIER_SESSION_ID === "string" ? env.HAPPIER_SESSION_ID.trim() : "");
    let message = text;
    if (typeof deps.resolveMessage === "function") {
      const resolved = await deps.resolveMessage({ promptText: text, happierSessionId });
      if (typeof resolved === "string" && resolved.trim() !== "") message = resolved;
    } else if (happierSessionId) {
      const resolver = deps.latestUserMessageResolver ?? createLatestUserMessageResolver({ happierBin: config.happierBin });
      const resolved = await resolver({ sessionId: happierSessionId });
      if (typeof resolved === "string" && resolved.trim() !== "") message = resolved;
    }
    const { command } = await writeCommand({ home, workerId, message, timeoutMs, requestId, now: deps.now });
    const result = await waitForReply({ home, workerId, requestId, timeoutMs, pollIntervalMs, signal: abortController.signal, now: deps.nowNow });
    if (result.kind === "cancelled") return { stopReason: "cancelled" };
    if (result.kind === "timeout") {
      const notice = `⚠️ 等待超时（${Math.round(timeoutMs / 1000)}s），任务可能仍在运行，请检查 worker 状态`;
      onMessageText(notice, sessionId, requestId);
      return { stopReason: "end_turn" };
    }
    const conclusion = conclusionFromReply(result.reply);
    await archiveExchange({ home, workerId, requestId, command, reply: result.reply });
    onMessageText(conclusion, sessionId, requestId);
    return { stopReason: "end_turn" };
  }

  async function handleRequest(method, params) {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { image: false, audio: false, embeddedContext: false },
            mcpCapabilities: { http: false, sse: false }
          },
          authMethods: [],
          agentInfo: { name: "worker-shell", version: "0.1.0" }
        };
      case "session/new":
        return { sessionId };
      case "session/set_model":
      case "session/set_mode":
      case "session/set_config_option":
        return {};
      case "session/prompt": {
        const previous = queue;
        let release;
        queue = new Promise((resolve) => { release = resolve; });
        await previous;
        const abortController = new AbortController();
        currentAbort = abortController;
        try {
          return await runPrompt(params, abortController);
        } finally {
          if (currentAbort === abortController) currentAbort = null;
          release();
        }
      }
      default: {
        const err = new Error(`Method not found: ${method}`);
        err.code = -32601;
        throw err;
      }
    }
  }

  function handleNotification(method, params) {
    if (method === "session/cancel") {
      currentAbort?.abort();
    }
  }

  async function start() {
    if (watcherStop) return;
    const env = deps.env ?? process.env;
    const sid = worker.sessionId ?? (typeof env.HAPPIER_SESSION_ID === "string" ? env.HAPPIER_SESSION_ID.trim() : "");
    if (!sid) {
      logger("No Happier session id available; status notices disabled");
      return;
    }
    watcherStop = watchStatusFile({
      file: path.join(home, "status", `${workerId}.json`),
      pollIntervalMs,
      onNotice: (text) => {
        void Promise.resolve()
          .then(() => sendNotice({ sessionId: sid, from: worker.title, text }))
          .catch((err) => logger(`Failed to send status notice: ${err instanceof Error ? err.message : String(err)}`));
      },
      onError: (err) => logger(`Failed to read status file: ${err instanceof Error ? err.message : String(err)}`)
    });
  }

  async function stop() {
    if (watcherStop) {
      watcherStop();
      watcherStop = null;
    }
  }

  return {
    getSessionId: () => sessionId,
    handleRequest,
    handleNotification,
    start,
    stop,
    setLogger: (fn) => { if (typeof fn === "function") { /* logger fixed at creation for simplicity */ } }
  };
}
