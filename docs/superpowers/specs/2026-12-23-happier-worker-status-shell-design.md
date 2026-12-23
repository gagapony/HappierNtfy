# Happier Worker 状态壳设计（Happier 侧 + JSON 文件接口）

日期：2026-12-23（v3，收敛范围）
状态：待批准

## 意图与原因

办公电脑上运行多个真实 agent 会话（具体什么 agent、如何采集由用户在公司环境自行负责）。用户希望手机的 Happier 里每个 worker 一个轻量入口：

- 显示该 worker 最后的工作状态 / 每轮结论，而不是完整对话与工具输出；
- 从手机发指令，指令被外部采集/执行端取走并交给真实 agent，执行完后把结论写回，手机收到推送；
- 用户侧只要按约定格式产出/消费 JSON 文件，Happier 侧的实现全部由本项目提供。

本方案只实现 **Happier 侧**（状态壳、状态展示、指令/答复文件协议、注册与启动脚本），不实现公司环境里的状态采集与 agent 驱动。

## 目标（v1）

1. 提供 `worker-shell` bridge（Node.js ESM）：作为 Happier `customAcp` 自定义 ACP 后端的 agent 进程，
   实现最小 ACP（`initialize`、`session/new`、`session/prompt`、`session/cancel`、`session/update`）。
2. 状态展示：bridge 监视用户写出的状态 JSON；当有新的状态/结论序号时，用 Happier CLI 向**自己所在的会话**写入一条 notice，使手机会话窗口能看到最新工作状态（不需要用户先发消息）。
3. 指令闭环：手机 `session/prompt` → bridge 写出指令 JSON 文件 → 外部执行端处理后写回结果 JSON 文件 → bridge 读取结论并作为 ACP 回复返回；Happier 原生触发 ready 推送。
4. 提供注册/创建脚本：把每个 worker 注册为 Happier 的 ACP 后端，并创建对应会话（`happier session create --backend acpBackend:<id>`）。
5. 至少支持 3 个 worker 并存；文件协议对 worker 数量无限制。

## 非目标（v1）

- 不实现公司环境的状态采集、真实 agent 适配器、tmux 采集等（由用户侧负责）。
- 不修改 Happier 服务端、手机 App 或协议。
- 不展示真实 agent 完整 transcript / 工具调用过程。
- 不做 AI 摘要（结论由用户侧直接给出）。
- 不做结构化进度条；状态主要以文本 notice + 结论消息呈现。
- 不做自动发现 worker（用户在 config 中显式声明）。

## 约束与已知事实

- Happier 自定义 ACP 后端定义在账号设置 `acpCatalogSettingsV1.backends` 中；会话通过 `--backend acpBackend:<id>` 创建。
- 自定义 ACP 后端子进程由 Happier daemon 启动，stdio 走 ACP（换行分隔 JSON-RPC 2.0）；daemon 会向子进程注入 `HAPPIER_SESSION_ID` 环境变量（已从源码确认 `withCurrentHappierSessionId` 用于 standard ACP provider）。
- `happier session send <sessionId> --kind notice --from <name> <text>` 会在会话历史写入一条 `role: event` 的 notice（实测可用），不触发推送——适合作为「自动状态更新」的展示通道。
- 手机在会话里发普通消息（`--kind user`）会走 `session/prompt`；bridge 返回后 Happier 进入 ready 并推送（推送链路已实测可用）。
- 推送只在特定事件触发（ready、权限请求、用户提问等）；notice 不会推送。
- 运行环境：Node.js 24；实现放在 `/Users/gabriel/happier-worker-shell`。

## 设计

### 组成（全部在 Happier 侧）

```
手机 Happier
   │  会话消息 + 推送
   ▼
Happier 服务 / daemon
   │  stdio ACP (JSON-RPC)
   ▼
worker-shell bridge（每个 worker 一个进程，由 Happier 启动）
   ├─ ACP 层：接收 prompt / 返回结论 / 取消
   ├─ 状态监视器：轮询 status/<workerId>.json，发现新 seq → 调 happier session send --kind notice 写入本会话
   └─ 指令文件协议：写 commands/<workerId>/<requestId>.json，等 replies/<workerId>/<requestId>.json
```

用户侧（公司环境，不在本项目实现范围）需要：
- 按约定写 `status/<workerId>.json`；
- 轮询/监视 `commands/<workerId>/`，取走指令交给真实 agent；
- 执行完把结果写到 `replies/<workerId>/<requestId>.json`。

### 文件目录

默认根目录：`~/.happier-worker-shell/`，可用环境变量 `HAPPIER_WORKER_SHELL_HOME` 覆盖。

```
~/.happier-worker-shell/
  config.json                          # 本项目配置：workers、超时、轮询间隔等
  status/<workerId>.json               # 用户侧写入：当前状态/最后结论
  commands/<workerId>/<requestId>.json # 本项目写入：待执行指令（用户侧读取）
  replies/<workerId>/<requestId>.json  # 用户侧写入：指令执行结果
  history/<workerId>/<requestId>.json  # 本项目归档：指令+结果（可选）
  logs/<workerId>.log                  # 本项目日志
```

所有 JSON 文件建议**原子写**（写临时文件后 rename）。bridge 读取 replies 时若解析失败按「尚未写好」处理并重试。

### JSON 格式

#### 1) 状态文件（用户侧 → Happier 侧）

路径：`status/<workerId>.json`，用户侧在有新状态/结论时覆盖写入。

```json
{
  "version": 1,
  "workerId": "worker-1",
  "state": "working",
  "currentTask": "重构登录模块",
  "lastConclusion": "已完成登录模块重构，测试通过。",
  "seq": 12,
  "updatedAt": "2026-12-23T12:00:00.000Z"
}
```

- `workerId`（必填，string）：与 config 中 worker 的 `id` 一致。
- `state`（必填，enum）：`"idle" | "working" | "waiting_input" | "error" | "unknown"`。
- `currentTask`（可选，string）：当前正在做什么的短语。
- `lastConclusion`（可选，string）：最近一轮的最终结论。
- `seq`（必填，number，单调递增整数）：每次需要向 Happier 展示的新消息（新一轮结论或状态变化）就 +1。bridge 只对 `seq` 变化做出展示，避免重复写。
- `updatedAt`（必填，ISO 8601 字符串）。

bridge 展示规则（当检测到 `seq` 大于上次展示值，或进程首次启动）：
- 若 `lastConclusion` 非空：notice 文本为 `结论：<lastConclusion>`；
- 否则：`状态：<state>` +（`currentTask` 存在时追加 ` · <currentTask>`）；
- notice 以 `--from <worker title>` 发送，会话窗口中显示如 `worker-1: 结论：已完成登录模块重构，测试通过。`。

#### 2) 指令文件（Happier 侧 → 用户侧）

路径：`commands/<workerId>/<requestId>.json`，bridge 在收到手机 `session/prompt` 时写入。

```json
{
  "version": 1,
  "requestId": "5f0c2a4e-8f9b-4a7e-9c31-1a2b3c4d5e6f",
  "workerId": "worker-1",
  "message": "继续做 X，注意 Y",
  "createdAt": "2026-12-23T12:03:00.000Z",
  "timeoutMs": 1800000
}
```

- `requestId`（必填，UUID）：bridge 生成，唯一。
- `workerId`、`message`（必填，string）：手机发来的原文。
- `createdAt`（必填，ISO 8601）。
- `timeoutMs`（必填，number）：本次等待上限（默认 1800000 = 30 分钟，可在 config 覆盖）。

用户侧处理完应写回对应的 reply 文件（见下），并最好将 command 文件删除或移走；不删也不影响 bridge，bridge 拿到 reply 后会归档两者。

#### 3) 结果文件（用户侧 → Happier 侧）

路径：`replies/<workerId>/<requestId>.json`。

```json
{
  "version": 1,
  "requestId": "5f0c2a4e-8f9b-4a7e-9c31-1a2b3c4d5e6f",
  "workerId": "worker-1",
  "ok": true,
  "conclusion": "已完成 X，结果如下：……",
  "error": null,
  "completedAt": "2026-12-23T12:05:00.000Z"
}
```

- `ok`（必填，boolean）。`true` 表示成功，`conclusion` 为最终结论；`false` 时 `conclusion` 可为空、`error` 给出原因（非必填 string）。
- `conclusion`（string）：最终结论文本，直接作为 ACP 回复显示在手机并成为推送预览。
- `completedAt`（必填，ISO 8601）。

bridge 行为：轮询该文件（默认 500ms），读到后：
- 先归档 `history/<workerId>/<requestId>.json`（包含 command 与 reply），删除 command 与 reply 文件；
- `ok: true` → 返回 `conclusion` 作为 ACP 回复；`ok: false` → 返回 `执行失败：<error 或 conclusion 或 未知错误>`；
- 超时未读到 → 返回 `⚠️ 等待超时（<超时秒数>s），任务可能仍在运行，请检查 worker 状态`；保留 command 文件，不删；之后若 reply 迟到，留在 replies 里不被下一次 prompt 误用（requestId 不同）。

### config.json（Happier 侧配置）

```json
{
  "version": 1,
  "timeoutMs": 1800000,
  "pollIntervalMs": 500,
  "happierBin": "happier",
  "workers": [
    { "id": "worker-1", "title": "worker-1" },
    { "id": "worker-2", "title": "worker-2" },
    { "id": "worker-3", "title": "worker-3" }
  ]
}
```

- 每个 worker 对应一个 Happier 会话和一个 ACP 后端定义 `worker-<id>`。
- bridge 通过 `--worker <id>` 参数知道自己是哪个 worker；会话 id 取自 `HAPPIER_SESSION_ID` 环境变量（可用 config 中 `sessionId` 覆盖，主要用于调试）。

### 一轮交互时序

1. 用户侧更新 `status/worker-1.json`（`seq++`）。bridge 监视器发现 → `happier session send $HAPPIER_SESSION_ID --kind notice --from "worker-1" "结论：..."` → 手机会话窗口出现最新状态（无推送）。
2. 用户在手机该会话发消息 → Happier 调 bridge `session/prompt`。
3. bridge 写 `commands/worker-1/<requestId>.json` 并等待 `replies/worker-1/<requestId>.json`。
4. 用户侧处理指令并写 reply。
5. bridge 归档文件、返回 `conclusion` → Happier 记录助手消息、置 ready、触发手机推送（正文预览 conclusion）。
6. 用户侧同步更新 `status/worker-1.json` 的话，桥的监视器也会写入一条 notice（注意避免与 prompt 结论重复展示；用户侧可选择只在自主轮次时增加 seq）。

### ACP 最小实现要点

- stdio 使用换行分隔 JSON-RPC 2.0；stdout 只输出协议，日志写 `logs/<workerId>.log`。
- 处理：`initialize`（返回协议版本、agentCapabilities，loadSession 等均为 false/no）、`session/new`（返回本进程固定/生成的 sessionId）、`session/prompt`（执行上述流程并返回 `{ stopReason: "end_turn" }`）、`session/cancel` 通知（设置 AbortSignal，停止等待 reply；不杀外部真实 agent）。
- 发送 `session/update` 的 `agent_message_chunk` 输出结论文本（如 Happier 当前版本对 prompt 返回文本的接受方式需要 chunk，则按协议先 chunk 再 end_turn；实现时以真实 Happier 行为为准并加集成测试）。
- 并发：同一 bridge 同时只处理一个 prompt（Happier 侧也可能串行调用）；如果再收到 prompt 则排队或拒绝（计划阶段定，倾向于返回一条「上一条指令处理中」）。

### 注册与启动

提供脚本（如 `scripts/register.mjs` 或文档步骤）：
1. 生成/校验 `~/.happier-worker-shell/config.json`。
2. 在每个 worker 的 Happier 账号设置 `acpCatalogSettingsV1.backends` 中加入 ACP 后端定义（`command: node`，`args: [<bridge 入口>, "--worker", "<id>"]`，能力声明为不支持 loadSession/modes/models/configOptions/image）；实现方式在计划阶段确定（优先复用 Happier CLI 凭据调用账号设置接口；若不可行则给出手动在 App 设置中添加的明确步骤）。
3. 创建会话：`happier session create --backend acpBackend:worker-<id> --title "<title>" --path <目录>`（3 条）。

## 未决/计划阶段确定

- ACP `session/prompt` 结论是以 chunk 方式发还是作为结果返回，需以 Happier 的实际处理为准（实现时先写一个最小 ACP 回显测试验证）。
- 注册 ACP 后端的具体调用路径（账号设置 API 或手动步骤）。
- notice 重复展示的取舍：若用户侧同时写 status 和 reply，可能会在窗口里看到两次相同结论；文档建议用户侧仅在自主轮次增加 seq（或允许可选字段 `emitNotice: false`）。计划阶段定最终规则。

## 工作量判断

小型项目：ACP bridge + 文件协议 + 状态监视 + 注册/创建脚本 + 测试。完整设计即本文档；批准后进入实现计划（writing-plans）。
