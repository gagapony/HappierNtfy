import { execFile } from "node:child_process";

export function extractLatestUserMessage(history) {
  const messages = history?.data?.messages;
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === "user" && (m.kind === "text" || m.kind === "message") && typeof m.text === "string" && m.text.trim() !== "") {
      return m.text;
    }
  }
  return null;
}

export function createLatestUserMessageResolver({ happierBin, execFileImpl = execFile }) {
  return ({ sessionId }) => {
    if (!sessionId) return Promise.resolve(null);
    const args = ["session", "history", sessionId, "--limit", "10", "--format", "compact", "--json"];
    return new Promise((resolve) => {
      execFileImpl(happierBin, args, (err, stdout) => {
        if (err) return resolve(null);
        try {
          resolve(extractLatestUserMessage(JSON.parse(stdout)));
        } catch {
          resolve(null);
        }
      });
    });
  };
}
