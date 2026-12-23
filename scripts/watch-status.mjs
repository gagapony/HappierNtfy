#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveHome, loadConfig } from "../src/config.mjs";
import { createNoticeSender } from "../src/notifier.mjs";
import { watchStatusFile } from "../src/status.mjs";

export function startWatcher({ home, config, deps = {} }) {
  const sendNotice = deps.sendNotice ?? createNoticeSender({ happierBin: config.happierBin });
  const log = deps.logger ?? (() => {});
  const stops = [];
  for (const worker of config.workers) {
    if (!worker.sessionId) {
      log(`Skipping ${worker.id}: no sessionId in config (run scripts/register.mjs)`);
      continue;
    }
    const stop = watchStatusFile({
      file: path.join(home, "status", `${worker.id}.json`),
      pollIntervalMs: config.pollIntervalMs,
      onNotice: (text) => {
        void Promise.resolve()
          .then(() => sendNotice({ sessionId: worker.sessionId, from: worker.title, text }))
          .catch((err) => log(`Failed to send notice for ${worker.id}: ${err instanceof Error ? err.message : String(err)}`));
      },
      onError: (err) => log(`Failed to read status for ${worker.id}: ${err instanceof Error ? err.message : String(err)}`)
    });
    stops.push(stop);
  }
  return () => {
    for (const stop of stops) stop();
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const home = resolveHome();
  const config = await loadConfig({ home });
  const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`);
  const stop = startWatcher({ home, config, deps: { logger: log } });
  log(`Watching ${config.workers.length} worker status file(s) in ${home}`);
  const shutdown = () => { stop(); process.exit(0); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
