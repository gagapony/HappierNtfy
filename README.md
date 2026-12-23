# HappierNtfy（Happier Worker 状态壳）

每个 worker 在 Happier 中对应一个 `customAcp` 会话：会话里只显示 worker 每轮的工作结论/状态；手机发来的指令写成 JSON 文件交给外部执行端，执行端写回结果 JSON，Happier 侧把它作为回复显示并触发推送。

外部采集/执行端需按下面 3 种 JSON 约定读写 `~/.happier-worker-shell/`（可用 `HAPPIER_WORKER_SHELL_HOME` 改根目录）。

## 目录结构

```
~/.happier-worker-shell/
  config.json                          # 本工具配置
  status/<workerId>.json               # 你写：状态/结论
  commands/<workerId>/<requestId>.json # 本工具写：待执行指令
  replies/<workerId>/<requestId>.json  # 你写：执行结果
  history/<workerId>/<requestId>.json  # 本工具归档
  logs/<workerId>.log
```

## config.json 示例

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

`scripts/register.mjs` 会自动为缺少 `sessionId` 的 worker 创建会话并写回 `sessionId`。

## 状态文件（你写 → Happier 读）：`status/<workerId>.json`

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

- `state`：`idle | working | waiting_input | error | unknown`
- `seq`：单调递增整数；每次 +1 触发一条会话 notice（有 `lastConclusion` 显示「结论：…」，否则「状态：state · currentTask」）。
- 请原子写（写临时文件再 rename），避免桥读到不完整 JSON。

## 指令文件（Happier 写 → 你读）：`commands/<workerId>/<requestId>.json`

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

## 结果文件（你写 → Happier 读）：`replies/<workerId>/<requestId>.json`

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

`ok: true` 时 `conclusion` 直接作为回复显示并触发推送；`ok: false` 显示 `执行失败：<error>`。超时未写 reply 会显示超时提示并保留指令文件。

## 使用步骤

1. 写 `~/.happier-worker-shell/config.json`（按上面示例配置 3 个 worker）。
2. 运行 `node scripts/register.mjs`：注册 Happier ACP 后端并创建会话。
3. 启动状态监视器并保持运行：`node scripts/watch-status.mjs`（负责把 `status/*.json` 的变化写入对应会话；可配合 `nohup`/launchd 常驻）。
4. 外部程序按约定写 `status/<workerId>.json`，会话窗口出现 notice。
5. 手机在该会话发消息 → `commands/` 出现指令文件 → 外部写 `replies/` 结果文件 → 手机收到结论与推送。

## 手动验证命令

```bash
# 注册并创建会话
node scripts/register.mjs
happier session list --json

# 常驻状态监视器（另开终端或后台）
node scripts/watch-status.mjs &

# 触发状态 notice（把 worker-1 换成你的 workerId）
cat > ~/.happier-worker-shell/status/worker-1.json <<'JSON'
{"version":1,"workerId":"worker-1","state":"working","currentTask":"测试","seq":1,"updatedAt":"2026-12-23T12:00:00.000Z"}
JSON
happier session history <sessionId> --limit 2 --json

# 触发指令闭环
happier session send <sessionId> "测试指令" --kind user --json
# 观察 commands/worker-1/ 出现文件后写 replies/worker-1/<requestId>.json
```

## 故障排查

- 状态文件不完整/无效 JSON：桥会跳过并写入 `logs/<workerId>.log`，下次轮询读取完整文件后正常处理。
- reply 不完整：桥继续轮询直到完整或超时。
- 注册失败（Happier CLI 内部导出找不到）：按错误提示在 Happier 设置中手动添加 ACP 后端（id `worker-<id>`，command 为本机 node 路径，args 为 `<项目>/bin/worker-shell.mjs --worker <id>`）。
