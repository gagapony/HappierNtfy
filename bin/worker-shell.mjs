#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { resolveHome, loadConfig } from "../src/config.mjs";
import { createBridge } from "../src/bridge.mjs";
import { createNoticeSender } from "../src/notifier.mjs";
import { createLineReader, writeJsonLine } from "../src/rpc.mjs";

function parseArgs(argv) {
  let workerId = "";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--worker") workerId = argv[i + 1] ?? "";
  }
  return { workerId };
}

const { workerId } = parseArgs(process.argv.slice(2));
if (!workerId) {
  process.stderr.write("Usage: worker-shell --worker <worker-id>\n");
  process.exit(2);
}

const home = resolveHome();
const config = await loadConfig({ home });
const logFile = path.join(home, "logs", `${workerId}.log`);
const log = async (msg) => {
  try {
    await fs.mkdir(path.dirname(logFile), { recursive: true });
    await fs.appendFile(logFile, `${new Date().toISOString()} ${msg}\n`, "utf8");
  } catch {}
};

const bridge = createBridge({
  workerId,
  config,
  home,
  deps: {
    logger: (msg) => { void log(msg); },
    sendNotice: createNoticeSender({ happierBin: config.happierBin }),
    onMessageText: (text, sessionId) => {
      writeJsonLine(process.stdout, {
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text }
          }
        }
      });
    }
  }
});

await bridge.start().catch((err) => { void log(`start failed: ${err?.message ?? err}`); });

const reader = createLineReader(process.stdin);
reader.onLine((line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (err) {
    void log(`invalid json line: ${err?.message ?? err}`);
    return;
  }
  const hasId = msg && Object.prototype.hasOwnProperty.call(msg, "id");
  if (msg && typeof msg.method === "string") void log(`<= ${msg.method}${hasId ? " (request)" : " (notification)"}`);
  if (msg && typeof msg.method === "string") {
    if (!hasId) {
      bridge.handleNotification(msg.method, msg.params);
      return;
    }
    Promise.resolve()
      .then(() => bridge.handleRequest(msg.method, msg.params))
      .then((result) => {
        writeJsonLine(process.stdout, { jsonrpc: "2.0", id: msg.id, result });
      })
      .catch((err) => {
        void log(`request ${msg.method} failed: ${err?.message ?? err}`);
        const code = typeof err?.code === "number" ? err.code : -32603;
        writeJsonLine(process.stdout, {
          jsonrpc: "2.0",
          id: msg.id,
          error: { code, message: err instanceof Error ? err.message : String(err) }
        });
      });
  }
});

let exiting = false;
async function shutdown() {
  if (exiting) return;
  exiting = true;
  try { await bridge.stop(); } catch {}
  process.exit(0);
}
process.stdin.on("end", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
