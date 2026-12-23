# Happier Worker 状态壳 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现 Happier 侧的 worker 状态壳：每个 worker 一个 `customAcp` 会话，读取用户写出的 JSON 状态并写入会话，手机消息通过 JSON 指令/结果文件闭环并触发推送。

**Architecture:** 零第三方依赖的 Node.js ESM 项目。`bin/worker-shell.mjs` 是 ACP agent 入口（stdio 换行 JSON-RPC），核心逻辑在 `src/bridge.mjs`；状态轮询在 `src/status.mjs`，通过 `happier session send --kind notice` 写入当前会话；指令/结果协议在 `src/commands.mjs` 读写 `~/.happier-worker-shell` 下的 JSON 文件。注册脚本通过 Happier CLI 的内置导出更新账号设置中的 `acpCatalogSettingsV1.backends`，并调用 `happier session create` 建会话。

**Tech Stack:** Node.js 24 ESM、node:test、node:assert、node:fs/promises、node:child_process。无 npm 依赖。

**Spec:** `docs/superpowers/specs/2026-12-23-happier-worker-status-shell-design.md`

## Global Constraints

- Node.js ESM（`"type": "module"`），零第三方运行时依赖，只用 Node 内置模块。
- 默认工作目录 `~/.happier-worker-shell`，可用环境变量 `HAPPIER_WORKER_SHELL_HOME` 覆盖。
- JSON 文件默认原子写（临时文件 + rename）；所有文件接口约定见 spec。
- bridge 的 stdout 只输出 ACP JSON-RPC 协议行；日志写 `logs/<workerId>.log`。
- ACP 协议版本 `1`；`initialize` 返回 `agentCapabilities.loadSession: false`、`promptCapabilities: { image:false, audio:false, embeddedContext:false }`、`mcpCapabilities: { http:false, sse:false }`。
- 默认配置值：`timeoutMs: 1800000`、`pollIntervalMs: 500`、`happierBin: "happier"`。
- 会话 id 从环境变量 `HAPPIER_SESSION_ID` 读取，可用 config 中 worker 的 `sessionId` 覆盖。
- 不改 Happier 服务端/手机 App；不做 AI 摘要。

## Review Focus

- `status/<workerId>.json` 文件刚被清空/只写了一半时：watcher 不得崩溃或重复发 notice，应跳过本次并在下个轮询读到完整 JSON 后正常处理。
- 回复文件 `replies/...json` 在 bridge 读取瞬间仍是不完整 JSON：waitForReply 应视为未就绪继续轮询，而不是报错退出。
- 手机连发两条指令（或取消 `session/cancel` 后立刻再发）：bridge 必须串行处理，取消后不得把上一条的迟到回复当成下一条的结果。
- 超时后用户侧才写回 reply：不得被下一条指令误用（按 requestId 隔离），且超时指令文件保留。
- 注册脚本在找不到 Happier CLI 内部导出或账号设置结构变化时：必须给出可操作错误信息和非零退出码，不得静默损坏账号设置。

---

### Task 1: 项目骨架与配置模块

**Files:**
- Create: `package.json`
- Create: `.gitignore`
- Create: `src/config.mjs`
- Test: `tests/config.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces:
  - `resolveHome(env = process.env): string`（`HAPPIER_WORKER_SHELL_HOME` 非空则用它，否则 `path.join(os.homedir(), ".happier-worker-shell")`）
  - `DEFAULT_CONFIG = { version: 1, timeoutMs: 1800000, pollIntervalMs: 500, happierBin: "happier", workers: [] }`
  - `validateConfig(raw): Config`（校验失败抛 `Error`，信息含问题字段）
  - `loadConfig({ home, env }): Promise<Config>`（读 `<home>/config.json`；缺省项用 DEFAULT_CONFIG 补齐；workers 每项 `{id, title, sessionId?}`，`title` 缺省为 `id`）
  - `getWorker(config, workerId): WorkerConfig`（找不到抛 `Error("Unknown worker: <id>")`）

- [ ] **Step 1: 初始化 git 与 package.json**

运行：
```bash
cd /Users/gabriel/happier-worker-shell
git init
```
`package.json`：
```json
{
  "name": "happier-worker-shell",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "bin": { "worker-shell": "bin/worker-shell.mjs" },
  "scripts": { "test": "node --test" }
}
```
`.gitignore`：`node_modules/\nlogs/\ntmp/\n*.log`

- [ ] **Step 2: 写失败的测试** `tests/config.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { resolveHome, DEFAULT_CONFIG, validateConfig, loadConfig, getWorker } from "../src/config.mjs";

test("resolveHome uses env override or default", () => {
  assert.equal(resolveHome({ HAPPIER_WORKER_SHELL_HOME: "/tmp/x" }), "/tmp/x");
  assert.equal(resolveHome({}), path.join(os.homedir(), ".happier-worker-shell"));
});

test("validateConfig fills defaults and rejects bad worker", () => {
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  assert.equal(cfg.timeoutMs, DEFAULT_CONFIG.timeoutMs);
  assert.equal(cfg.pollIntervalMs, 500);
  assert.equal(cfg.happierBin, "happier");
  assert.deepEqual(cfg.workers[0], { id: "w1", title: "w1" });
  assert.throws(() => validateConfig({ workers: [{ title: "no-id" }] }), /id/);
  assert.throws(() => validateConfig({ workers: [{ id: "a" }, { id: "a" }] }), /duplicate/i);
});

test("loadConfig reads file and getWorker resolves", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ workers: [{ id: "w1", title: "Worker One" }] }));
  const cfg = await loadConfig({ home });
  assert.equal(getWorker(cfg, "w1").title, "Worker One");
  assert.throws(() => getWorker(cfg, "nope"), /Unknown worker: nope/);
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `node --test tests/config.test.mjs`
Expected: FAIL，`Cannot find module '../src/config.mjs'`。

- [ ] **Step 4: 实现 `src/config.mjs`**

导出上面 Interfaces 中的函数；`validateConfig` 要求：
- `version` 存在则必须是 `1`；
- `timeoutMs` / `pollIntervalMs` 为正整数；
- `workers` 为数组，每项 `id` 为非空字符串且不重复，可选 `title`（非空字符串，缺省 `id`）、`sessionId`（非空字符串）。
- `loadConfig` 遇到 `<home>/config.json` 不存在时返回 `validateConfig({})`。

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test tests/config.test.mjs`
Expected: PASS（3 tests）。

- [ ] **Step 6: 提交**

```bash
git add package.json .gitignore src/config.mjs tests/config.test.mjs
git commit -m "feat: project scaffold and config loader"
```

---

### Task 2: JSON 文件原子读写工具

**Files:**
- Create: `src/json-files.mjs`
- Test: `tests/json-files.test.mjs`

**Interfaces:**
- Consumes: `node:fs/promises`, `node:path`
- Produces:
  - `ensureDir(dir: string): Promise<void>`
  - `atomicWriteJson(file: string, value: unknown): Promise<void>`（写同目录 `${file}.${pid}.${random}.tmp` 后 rename）
  - `readJsonIfExists<T>(file: string): Promise<T | undefined>`（ENOENT 返回 `undefined`；文件存在但 JSON 不完整时抛 `SyntaxError`）

- [ ] **Step 1: 写失败的测试** `tests/json-files.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { ensureDir, atomicWriteJson, readJsonIfExists } from "../src/json-files.mjs";

test("atomicWriteJson + readJsonIfExists round trip; missing returns undefined", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const file = path.join(dir, "nested", "a.json");
  await ensureDir(path.dirname(file));
  await atomicWriteJson(file, { ok: true });
  assert.deepEqual(await readJsonIfExists(file), { ok: true });
  assert.equal(await readJsonIfExists(path.join(dir, "missing.json")), undefined);
  const leftovers = (await fs.readdir(path.dirname(file))).filter((n) => n.endsWith(".tmp"));
  assert.deepEqual(leftovers, []);
});

test("readJsonIfExists throws on partial json", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const file = path.join(dir, "partial.json");
  await fs.writeFile(file, '{"a":');
  await assert.rejects(() => readJsonIfExists(file), SyntaxError);
});
```

- [ ] **Step 2: 运行确认失败**：`node --test tests/json-files.test.mjs`，Expected FAIL（模块不存在）。

- [ ] **Step 3: 实现 `src/json-files.mjs`**

- [ ] **Step 4: 运行确认通过**：`node --test tests/json-files.test.mjs`，Expected PASS。

- [ ] **Step 5: 提交**

```bash
git add src/json-files.mjs tests/json-files.test.mjs
git commit -m "feat: atomic json file helpers"
```

---

### Task 3: 状态展示文本与状态文件监视

**Files:**
- Create: `src/status.mjs`
- Test: `tests/status.test.mjs`

**Interfaces:**
- Consumes: `readJsonIfExists` from `src/json-files.mjs`
- Produces:
  - `parseStatus(raw: unknown): Status | null`（校验 `version===1`、`workerId` 非空 string、`state` 属于 `idle|working|waiting_input|error|unknown`、`seq` 为整数；返回规范化对象 `{version, workerId, state, currentTask?, lastConclusion?, seq, updatedAt}`；无效返回 `null`）
  - `statusNoticeText(status: Status): string`（`lastConclusion` 非空 → `结论：<lastConclusion>`；否则 `状态：<state>` + 可选 ` · <currentTask>`）
  - `watchStatusFile({ file, pollIntervalMs, onNotice, onError }): () => void`：每 `pollIntervalMs` 读一次；首次读到有效状态或之后 `seq` 大于上次已处理值时调用 `onNotice(statusNoticeText(status), status)`；无效/不完整 JSON 调用 `onError(error)` 并继续；返回停止函数。

- [ ] **Step 1: 写失败的测试** `tests/status.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { parseStatus, statusNoticeText, watchStatusFile } from "../src/status.mjs";

const base = { version: 1, workerId: "w1", state: "working", seq: 1, updatedAt: "2026-12-23T00:00:00.000Z" };

test("parseStatus validates and statusNoticeText formats", () => {
  assert.equal(parseStatus({ ...base, state: "bogus" }), null);
  assert.equal(parseStatus({ ...base, version: 2 }), null);
  assert.equal(statusNoticeText(parseStatus({ ...base, currentTask: "做X" })), "状态：working · 做X");
  assert.equal(statusNoticeText(parseStatus({ ...base, lastConclusion: "完成Y" })), "结论：完成Y");
  assert.equal(statusNoticeText(parseStatus({ ...base, state: "error", lastConclusion: "" })), "状态：error");
});

test("watchStatusFile emits on first valid status and on seq increase, skips partial json", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const file = path.join(dir, "w1.json");
  const notices = []; const errors = [];
  const stop = watchStatusFile({ file, pollIntervalMs: 10, onNotice: (t) => notices.push(t), onError: (e) => errors.push(e) });
  await fs.writeFile(file, '{"version":');
  await new Promise((r) => setTimeout(r, 40));
  await fs.writeFile(file, JSON.stringify({ ...base, lastConclusion: "第一轮" }));
  await new Promise((r) => setTimeout(r, 40));
  await fs.writeFile(file, JSON.stringify({ ...base, lastConclusion: "第一轮" }));
  await new Promise((r) => setTimeout(r, 40));
  await fs.writeFile(file, JSON.stringify({ ...base, seq: 2, lastConclusion: "第二轮" }));
  await new Promise((r) => setTimeout(r, 40));
  stop();
  assert.ok(errors.length >= 1);
  assert.deepEqual(notices, ["结论：第一轮", "结论：第二轮"]);
});
```

- [ ] **Step 2: 运行确认失败**：`node --test tests/status.test.mjs`，Expected FAIL。

- [ ] **Step 3: 实现 `src/status.mjs`**

注意：`readJsonIfExists` 返回 `undefined`（文件不存在）或抛错（不完整）时都不更新 `lastSeq`；停止函数需清除定时器。

- [ ] **Step 4: 运行确认通过**：`node --test tests/status.test.mjs`，Expected PASS。

- [ ] **Step 5: 提交**

```bash
git add src/status.mjs tests/status.test.mjs
git commit -m "feat: worker status watcher"
```

---

### Task 4: Happier notice 发送器

**Files:**
- Create: `src/notifier.mjs`
- Test: `tests/notifier.test.mjs`

**Interfaces:**
- Consumes: `node:child_process` 的 `execFile`
- Produces:
  - `noticeArgs({ sessionId, from, text }): string[]` → `["session","send",sessionId,"--kind","notice","--from",from,text]`
  - `createNoticeSender({ happierBin, execFileImpl = execFile }): (params: { sessionId: string, from: string, text: string }) => Promise<void>`（用 promisify 后的 `execFileImpl(happierBin, noticeArgs(params))`；`sessionId` 为空时 reject `Error("Missing Happier session id")`）

- [ ] **Step 1: 写失败的测试** `tests/notifier.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import { noticeArgs, createNoticeSender } from "../src/notifier.mjs";

test("noticeArgs builds CLI args", () => {
  assert.deepEqual(noticeArgs({ sessionId: "s1", from: "worker-1", text: "结论：好" }),
    ["session", "send", "s1", "--kind", "notice", "--from", "worker-1", "结论：好"]);
});

test("sendNotice calls execFile with happierBin and args; rejects without sessionId", async () => {
  const calls = [];
  const execFileImpl = (bin, args, cb) => { calls.push([bin, args]); cb(null, "", ""); };
  const send = createNoticeSender({ happierBin: "happier", execFileImpl });
  await send({ sessionId: "s1", from: "w1", text: "hi" });
  assert.deepEqual(calls, [["happier", ["session", "send", "s1", "--kind", "notice", "--from", "w1", "hi"]]]);
  await assert.rejects(() => send({ sessionId: "", from: "w1", text: "hi" }), /Missing Happier session id/);
});
```

- [ ] **Step 2: 运行确认失败**：`node --test tests/notifier.test.mjs`，Expected FAIL。

- [ ] **Step 3: 实现 `src/notifier.mjs`**（用 `promisify` 包装 callback 风格 `execFileImpl`，传 `{ maxBuffer: 10 * 1024 * 1024 }`）。

- [ ] **Step 4: 运行确认通过**：`node --test tests/notifier.test.mjs`，Expected PASS。

- [ ] **Step 5: 提交**

```bash
git add src/notifier.mjs tests/notifier.test.mjs
git commit -m "feat: happier notice sender"
```

---

### Task 5: 指令/结果文件协议

**Files:**
- Create: `src/commands.mjs`
- Test: `tests/commands.test.mjs`

**Interfaces:**
- Consumes: `ensureDir`, `atomicWriteJson`, `readJsonIfExists` from `src/json-files.mjs`; `node:crypto` 的 `randomUUID`
- Produces:
  - `commandPath(home, workerId, requestId)` → `<home>/commands/<workerId>/<requestId>.json`
  - `replyPath(home, workerId, requestId)` → `<home>/replies/<workerId>/<requestId>.json`
  - `historyPath(home, workerId, requestId)` → `<home>/history/<workerId>/<requestId>.json`
  - `writeCommand({ home, workerId, message, timeoutMs, requestId = randomUUID(), now = () => new Date() }): Promise<{ command: Command, file: string }>`，命令对象 `{ version:1, requestId, workerId, message, createdAt: ISO, timeoutMs }`
  - `waitForReply({ home, workerId, requestId, timeoutMs, pollIntervalMs, signal, now = () => Date.now() }): Promise<WaitResult>`，`WaitResult = { kind:"reply", reply } | { kind:"timeout" } | { kind:"cancelled" }`；遇不完整/无效 JSON 继续轮询；`signal.aborted` 返回 cancelled；超过 `timeoutMs` 返回 timeout
  - `conclusionFromReply(reply): string`：`ok===true` 返回 `reply.conclusion`（空则 `"（无结论）"`）；否则返回 `执行失败：${reply.error || reply.conclusion || "未知错误"}`
  - `archiveExchange({ home, workerId, requestId, command, reply, timedOut = false }): Promise<void>`：写 history 对象 `{ command, reply, archivedAt: ISO, timedOut }`，随后删除 command 与 reply 文件（不存在忽略）

- [ ] **Step 1: 写失败的测试** `tests/commands.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { writeCommand, waitForReply, conclusionFromReply, archiveExchange, replyPath, historyPath, commandPath } from "../src/commands.mjs";

test("writeCommand then waitForReply resolves reply and archive removes files", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const { command, file } = await writeCommand({ home, workerId: "w1", message: "继续", timeoutMs: 5000, requestId: "r1" });
  assert.equal(file, commandPath(home, "w1", "r1"));
  assert.equal(command.message, "继续");
  const waiting = waitForReply({ home, workerId: "w1", requestId: "r1", timeoutMs: 2000, pollIntervalMs: 10 });
  await fs.mkdir(path.dirname(replyPath(home, "w1", "r1")), { recursive: true });
  await fs.writeFile(replyPath(home, "w1", "r1"), '{"version":1,');
  await new Promise((r) => setTimeout(r, 30));
  const reply = { version: 1, requestId: "r1", workerId: "w1", ok: true, conclusion: "完成", error: null, completedAt: "2026-12-23T01:00:00.000Z" };
  await fs.writeFile(replyPath(home, "w1", "r1"), JSON.stringify(reply));
  const res = await waiting;
  assert.equal(res.kind, "reply");
  assert.equal(conclusionFromReply(res.reply), "完成");
  await archiveExchange({ home, workerId: "w1", requestId: "r1", command, reply });
  await assert.rejects(() => fs.access(file));
  await assert.rejects(() => fs.access(replyPath(home, "w1", "r1")));
  const hist = JSON.parse(await fs.readFile(historyPath(home, "w1", "r1"), "utf8"));
  assert.deepEqual(hist.reply, reply);
});

test("waitForReply timeout and cancel; conclusionFromReply failure text", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const t = await waitForReply({ home, workerId: "w1", requestId: "r2", timeoutMs: 30, pollIntervalMs: 10 });
  assert.equal(t.kind, "timeout");
  const ac = new AbortController();
  const p = waitForReply({ home, workerId: "w1", requestId: "r3", timeoutMs: 5000, pollIntervalMs: 10, signal: ac.signal });
  ac.abort();
  assert.equal((await p).kind, "cancelled");
  assert.equal(conclusionFromReply({ ok: false, error: "炸了" }), "执行失败：炸了");
  assert.equal(conclusionFromReply({ ok: true, conclusion: "" }), "（无结论）");
});
```

- [ ] **Step 2: 运行确认失败**：`node --test tests/commands.test.mjs`，Expected FAIL。

- [ ] **Step 3: 实现 `src/commands.mjs`**

注意：`waitForReply` 读到 reply 后要校验 `reply.requestId === requestId` 且 `typeof reply.ok === "boolean"`，无效则继续轮询；使用 `setTimeout` 轮询并响应 `signal` 的 `abort` 事件唤醒。

- [ ] **Step 4: 运行确认通过**：`node --test tests/commands.test.mjs`，Expected PASS。

- [ ] **Step 5: 提交**

```bash
git add src/commands.mjs tests/commands.test.mjs
git commit -m "feat: command and reply json protocol"
```

---

### Task 6: ACP bridge 与 stdio 入口

**Files:**
- Create: `src/rpc.mjs`
- Create: `src/bridge.mjs`
- Create: `bin/worker-shell.mjs`
- Test: `tests/bridge.test.mjs`

**Interfaces:**
- Consumes: `commands.mjs`、`notifier.mjs`、`status.mjs`、`config.mjs`、`json-files.mjs`
- Produces:
  - `src/rpc.mjs`:
    - `createLineReader(stream): { onLine(handler): void }`（缓冲 `data`，按 `\n` 切分，忽略空行，`handler(line)`）
    - `writeJsonLine(stream, obj): void`（写 `JSON.stringify(obj) + "\n"`）
  - `src/bridge.mjs`:
    - `extractPromptText(promptBlocks): string`（拼接所有 `{type:"text", text}` 的 text，用 `"\n"` 连接；无文本返回 `""`）
    - `createBridge({ workerId, config, home, deps }): Bridge`
      - `deps` 可注入：`{ sendNotice?, now?, requestId?, pollIntervalMs? }`（默认用真实实现；`sendNotice` 为 `createNoticeSender` 结果）
      - `Bridge` 提供：
        - `getSessionId(): string`（`session/new` 返回并用于 `session/update` 的 ACP sessionId）
        - `async handleRequest(method, params): Promise<unknown>`（支持 `initialize`、`session/new`、`session/prompt`；未知方法抛 `Error("Method not found: <method>")`，由入口转成 JSON-RPC -32601）
        - `handleNotification(method, params): void`（支持 `session/cancel`：abort 当前 prompt 的 AbortController）
        - `async start(): Promise<void>` / `stop(): Promise<void>`（启动/停止状态监视器；监视器只在存在 session id 时启用：`worker.sessionId ?? process.env.HAPPIER_SESSION_ID`；notice 发送失败写日志不崩溃）
        - `setLogger(fn: (msg: string) => void)`
      - 行为：
        - `initialize` 返回 `{ protocolVersion: 1, agentCapabilities: { loadSession:false, promptCapabilities:{image:false,audio:false,embeddedContext:false}, mcpCapabilities:{http:false,sse:false} }, authMethods: [], agentInfo: { name: "worker-shell", version: "0.1.0" } }`
        - `session/new` 返回 `{ sessionId: <uuid> }`（进程内固定）
        - `session/prompt`：`extractPromptText` 为空返回错误；否则写 command → `waitForReply`；`reply` 时 `conclusionFromReply`、归档 exchange、返回 `{ stopReason: "end_turn" }` 且调用 `deps.onMessageText?.(text)`；`timeout` 返回 `⚠️ 等待超时（${Math.round(timeoutMs/1000)}s），任务可能仍在运行，请检查 worker 状态`、保留 command、`stopReason: "end_turn"`；`cancelled` 返回 `{ stopReason: "cancelled" }` 不归档；串行：若同时有 prompt 在跑，等待前一个结束再开始。
  - `bin/worker-shell.mjs`：解析 `--worker <id>`；加载配置（`resolveHome()`）；创建 bridge 与 stdio RPC 循环；`session/update` 通过 `deps.onMessageText` 回调写成 `{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":..., "update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":...}}}}`；对请求回 `{jsonrpc:"2.0", id, result}` 或 `{jsonrpc:"2.0", id, error:{code:-32601,message}}`；stdout 只写协议；日志追加到 `<home>/logs/<workerId>.log`；stdin 结束时 stop 并退出 0；SIGTERM 同样退出。

- [ ] **Step 1: 写失败的测试** `tests/bridge.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { createBridge, extractPromptText } from "../src/bridge.mjs";
import { validateConfig } from "../src/config.mjs";
import { replyPath } from "../src/commands.mjs";

test("extractPromptText joins text blocks", () => {
  assert.equal(extractPromptText([{ type: "text", text: "a" }, { type: "text", text: "b" }]), "a\nb");
  assert.equal(extractPromptText([]), "");
});

test("initialize and session/new", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: { sendNotice: async () => {} } });
  const init = await bridge.handleRequest("initialize", { protocolVersion: 1, clientCapabilities: {} });
  assert.equal(init.protocolVersion, 1);
  assert.equal(init.agentCapabilities.loadSession, false);
  const ns = await bridge.handleRequest("session/new", { cwd: "/tmp", mcpServers: [] });
  assert.equal(typeof ns.sessionId, "string");
});

test("session/prompt writes command, waits for reply, emits conclusion", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  const texts = [];
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: {
    sendNotice: async () => {},
    pollIntervalMs: 10,
    onMessageText: (t) => texts.push(t),
    requestId: () => "r1"
  }});
  const p = bridge.handleRequest("session/prompt", { sessionId: "s", prompt: [{ type: "text", text: "继续" }] });
  await fs.mkdir(path.dirname(replyPath(home, "w1", "r1")), { recursive: true });
  const cmd = JSON.parse(await fs.readFile(path.join(home, "commands/w1/r1.json"), "utf8"));
  assert.equal(cmd.message, "继续");
  await new Promise((r) => setTimeout(r, 30));
  await fs.writeFile(replyPath(home, "w1", "r1"), JSON.stringify({ version:1, requestId:"r1", workerId:"w1", ok:true, conclusion:"搞定", error:null, completedAt:"2026-12-23T00:00:00.000Z" }));
  const res = await p;
  assert.deepEqual(res, { stopReason: "end_turn" });
  assert.deepEqual(texts, ["搞定"]);
});

test("session/cancel aborts waiting prompt", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1" }] });
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: { sendNotice: async () => {}, pollIntervalMs: 10, requestId: () => "r9" } });
  const p = bridge.handleRequest("session/prompt", { sessionId: "s", prompt: [{ type: "text", text: "x" }] });
  await new Promise((r) => setTimeout(r, 30));
  bridge.handleNotification("session/cancel", { sessionId: "s" });
  assert.deepEqual(await p, { stopReason: "cancelled" });
});

test("status notice emitted via sendNotice on new seq", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  const cfg = validateConfig({ workers: [{ id: "w1", title: "Worker One", sessionId: "sess-1" }] });
  const sent = [];
  const bridge = createBridge({ workerId: "w1", config: cfg, home, deps: { sendNotice: async (p) => sent.push(p), pollIntervalMs: 10 } });
  await bridge.start();
  await fs.mkdir(path.join(home, "status"), { recursive: true });
  await fs.writeFile(path.join(home, "status/w1.json"), JSON.stringify({ version:1, workerId:"w1", state:"working", currentTask:"重构", seq:1, updatedAt:"2026-12-23T00:00:00.000Z" }));
  await new Promise((r) => setTimeout(r, 50));
  await bridge.stop();
  assert.deepEqual(sent, [{ sessionId: "sess-1", from: "Worker One", text: "状态：working · 重构" }]);
});
```

- [ ] **Step 2: 运行确认失败**：`node --test tests/bridge.test.mjs`，Expected FAIL。

- [ ] **Step 3: 实现 `src/rpc.mjs`、`src/bridge.mjs`、`bin/worker-shell.mjs`**

bridge 内部维护：`sessionId`（`randomUUID()`）、`currentAbort`、`queue`（promise 链）、`watcherStop`。`session/prompt` 使用 `getWorker(config, workerId)` 获取 `title` 作为 notice 的 `from`。`status` 文件路径为 `<home>/status/<workerId>.json`。

- [ ] **Step 4: 运行确认通过**：`node --test tests/bridge.test.mjs`，Expected PASS。

- [ ] **Step 5: 增加真实子进程冒烟测试** `tests/bin-smoke.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";

test("bin/worker-shell.mjs speaks ndjson ACP over stdio", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ws-"));
  await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ workers: [{ id: "w1" }], pollIntervalMs: 10 }));
  const child = spawn(process.execPath, ["bin/worker-shell.mjs", "--worker", "w1"], {
    cwd: process.cwd(), env: { ...process.env, HAPPIER_WORKER_SHELL_HOME: home, HAPPIER_SESSION_ID: "" }, stdio: ["pipe", "pipe", "inherit"]
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d.toString(); });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } }) + "\n");
  await new Promise((r) => setTimeout(r, 200));
  child.kill();
  const lines = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].id, 1);
  assert.equal(lines[0].result.protocolVersion, 1);
});
```

Run: `node --test tests/bin-smoke.test.mjs`，Expected PASS。

- [ ] **Step 6: 提交**

```bash
git add src/rpc.mjs src/bridge.mjs bin/worker-shell.mjs tests/bridge.test.mjs tests/bin-smoke.test.mjs
git commit -m "feat: custom ACP bridge and stdio entrypoint"
```

---

### Task 7: 注册后端与创建会话脚本

**Files:**
- Create: `src/happier-settings.mjs`
- Create: `scripts/register.mjs`
- Test: `tests/happier-settings.test.mjs`
- Test: `tests/register.test.mjs`

**Interfaces:**
- Consumes: `config.mjs`, `json-files.mjs`；Node `child_process.execFile`、`module`、`path`
- Produces:
  - `buildAcpBackendDefinition({ worker, bridgePath }): AcpBackend`：
    ```js
    {
      id: `worker-${worker.id}`,
      name: `worker-${worker.id}`,
      title: worker.title,
      command: process.execPath,
      args: [bridgePath, "--worker", worker.id],
      env: {},
      capabilities: { supportsLoadSession:false, supportsModes:"no", supportsModels:"no", supportsConfigOptions:"no", promptImageSupport:"no" },
      transportProfile: "generic",
      createdAt: <ms>, updatedAt: <ms>
    }
    ```
  - `mergeBackends(rawSettings: object, definitions: AcpBackend[], nowMs = Date.now()): object`：返回合并后的 raw settings 对象，保留原 `acpCatalogSettingsV1` 其他字段和其他设置键，按 `id` 覆盖同名后端、其余追加；`v: 2`；后端 `createdAt` 若已存在保留旧值，`updatedAt` 设为 `nowMs`。
  - `upsertAcpBackends({ definitions, deps }): Promise<{ updated: true }>`：默认 `deps` 动态加载已安装 Happier CLI 内部模块并调用 `updateAccountSettingsV2WithRetry({ credentials, mutate: (raw) => mergeBackends(raw, definitions) })`；测试注入 `deps.updateAccountSettings`。
  - `scripts/register.mjs`：加载 config；为每个 worker 构造定义并调用 `upsertAcpBackends`；然后对每个 worker 若 config 中无 `sessionId`，运行 `happier session create --backend acpBackend:worker-<id> --title <title> --path <process.cwd()> --json`，解析返回的 `data.session.id`（或 `sessionId`，按实际 CLI 输出，实现时用 `happier session create ... --json` 实测确认字段），写回 config.json；已有 `sessionId` 则跳过；打印每个 worker 结果。

- [ ] **Step 1: 写失败的测试** `tests/happier-settings.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import { buildAcpBackendDefinition, mergeBackends } from "../src/happier-settings.mjs";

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
```

- [ ] **Step 2: 运行确认失败**：`node --test tests/happier-settings.test.mjs`，Expected FAIL。

- [ ] **Step 3: 实现 `src/happier-settings.mjs`**

动态加载 Happier CLI 内部模块的默认实现（在 `upsertAcpBackends` 中，仅当未注入 `deps.updateAccountSettings` 时）：
1. 在 `~/.happier/cli/current/package-dist`（或 `HAPPIER_CLI_DIST_DIR`）中找出 `api-*.mjs`。
2. 读该文件源码，从最后一个 `export {` 开始的文本里用正则 `${localName} as ([A-Za-z0-9_$]+)` 找到 `updateAccountSettingsV2WithRetry` 的导出名；若找不到抛错 `Unable to locate updateAccountSettingsV2WithRetry export in Happier CLI at <dir>; add backends manually in Happier settings (see README)`。
3. `import(pathToFileURL(apiFile))` 取该导出；凭据从同 dist 目录模块中导出的 `readCredentials` 获取（同样按导出名查找；找不到时尝试从 `windowsCommandInvocation-*.mjs` 中查找导出 `readCredentials`）。拿不到 credentials 或调用失败时抛出包含原始错误的 `Error`。
4. 调 `updateAccountSettingsV2WithRetry({ credentials, mutate: (raw) => mergeBackends(raw, definitions) })`，返回 `{ updated: true }`。

实现者需在本机实际执行一次只读/幂等验证（可先用测试账号或先跑 `mergeBackends` 逻辑；真正写账号设置的操作在 Task 9 手工验证时执行）。若实测发现内部函数签名不同，调整默认实现并保持对外接口与测试不变。

- [ ] **Step 4: 运行确认通过**：`node --test tests/happier-settings.test.mjs`，Expected PASS。

- [ ] **Step 5: 写 `tests/register.test.mjs` 并实现 `scripts/register.mjs`**

`scripts/register.mjs` 导出 `runRegister({ home, cwd, deps })` 便于测试：`deps = { upsertAcpBackends, execFileImpl }`，行为：
- 读 config；对每个 worker `sessionId` 缺失时调用 `execFileImpl(config.happierBin, ["session","create","--backend",`acpBackend:worker-${w.id}`,"--title",w.title,"--path",cwd,"--json"])`；从 stdout JSON 解析 session id：依次尝试 `parsed.data?.sessionId`、`parsed.data?.session?.id`、`parsed.data?.id`（实现时用真实 CLI 验证具体字段并固定）；写回 config。
- 测试用假 `upsertAcpBackends` 与假 `execFileImpl`（回调 `(null, JSON.stringify({ data: { sessionId: "s1" } }), "")`）验证 sessionId 写回 config.json、已存在 sessionId 时不再 create。
- 仅当直接运行（`import.meta.url === pathToFileURL(process.argv[1]).href`）时执行并打印结果。

Run: `node --test tests/register.test.mjs`，Expected PASS。

- [ ] **Step 6: 提交**

```bash
git add src/happier-settings.mjs scripts/register.mjs tests/happier-settings.test.mjs tests/register.test.mjs
git commit -m "feat: register ACP backends and create shell sessions"
```

---

### Task 8: README 与端到端手工验证

**Files:**
- Create: `README.md`
- Create: `tests/README-snippets.test.mjs`（读取 README 中的 JSON 示例并断言可被 `parseStatus` 验证，防止文档与实现漂移）

**Interfaces:**
- Consumes: `parseStatus` from `src/status.mjs`
- Produces: 文档说明（安装/配置、3 个 JSON 格式示例、注册步骤、启动/运行、故障排查、手动验证流程）。

- [ ] **Step 1: 写 `README.md`** 包含：
  - 目录结构、`config.json` 示例（3 个 worker）。
  - 从 spec 抄写的 3 种 JSON 示例（状态 / 指令 / 结果）与字段说明。
  - 使用步骤：`node scripts/register.mjs` → 手机/CLI 确认 3 个会话 → 写 `status/w1.json` 观察 notice → 手机发消息观察 `commands/` 文件 → 写 reply 观察手机推送。
  - 手动验证用真实 CLI 命令列表。
- [ ] **Step 2: 写测试**：读取 `README.md`，正则抽取第一个 ```json 代码块中带 `"workerId"` 且含 `"state"` 的状态示例，`JSON.parse` 后用 `parseStatus` 断言不为 null。
- [ ] **Step 3: 运行 `node --test`**，Expected 全部 PASS。
- [ ] **Step 4: 真实环境手工验证**（在本机运行并记录结果在最终回复中，不改 README 中的示例）：
  1. `node scripts/register.mjs` 确认账号设置里出现 `worker-<id>` 后端并创建会话；
  2. `happier session list --json` 确认会话存在；
  3. 写 `status/<id>.json` 并确认 `happier session history <sid> --limit 2 --json` 出现 notice；
  4. `happier session send <sid> "测试指令" --kind user --json` 后确认 `commands/<id>/<requestId>.json` 出现，写 reply 后确认会话出现结论且 `happier session history` 更新（推送经手机验证可选）。
- [ ] **Step 5: 提交**

```bash
git add README.md tests/README-snippets.test.mjs
git commit -m "docs: README and json format examples"
```
