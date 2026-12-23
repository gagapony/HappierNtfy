import { execFile } from "node:child_process";

export function noticeArgs({ sessionId, from, text }) {
  return ["session", "send", sessionId, "--kind", "notice", "--from", from, text];
}

export function createNoticeSender({ happierBin, execFileImpl = execFile }) {
  return (params) => {
    if (!params || typeof params.sessionId !== "string" || params.sessionId.trim() === "") {
      return Promise.reject(new Error("Missing Happier session id"));
    }
    const args = noticeArgs(params);
    return new Promise((resolve, reject) => {
      execFileImpl(happierBin, args, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  };
}
