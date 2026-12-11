---
name: tern-omp-ask
description: >-
  OMP ask 应答闭环与 HTTP Broker 协议：ask/blocked_ask 三级分流准则、专属与跨机 HTTP v1 ask Broker 主流程与端点、
  tern-omp answer <askId> --file --then-wait 闭环、以及旧环境 --no-broker 表单渲染、HtmlFormModel 键位真相与表单模式 answer <BLOCK>。
disable-model-invocation: true
---

# tern-omp-ask：`ask` 三级分流与 HTTP Broker 应答协议

当 `tern-omp wait` / `status` 返回 `ask`（Broker 模式）或 `blocked_ask`（无 Broker 历史/旧环境会话），或需要配置跨机/外部 Broker 时使用本 skill。`broker_down`、跨机 `401` 或 `answer` 报错的完整排障速查见 `../tern-omp-recovery/SKILL.md`。

`tern-omp start` 默认为每个会话拉起专属 HTTP Broker 并以 `omp --no-title --afk-solver http://127.0.0.1:<port>` 启动 OMP（`--afk-solver` 由 `omp-ask-ng` 插件注册，不出现在 `omp --help`）。挂载 Broker 的会话里，JSONL 中的未决 `ask` 只作诊断，不构成 `blocked_ask`，表单模式 `answer <BLOCK>` 也直接拒绝；`blocked_ask` 与 PTY 表单键位仅出现在 state 中没有 `broker` 记录的无 Broker 会话（`--no-broker` **仅限确认旧环境报 `unknown flag: --afk-solver` 时兜底**，正常禁止传入）。

## 1. `ask` / `blocked_ask` 三级分流准则

收到待答 `ask` 后，先按以下三级判定是否可直接作答，再决定答复内容：

1. **① 已批架构 / 全局规则有唯一解** → 立即应答，并在消息板或回复文件中留痕，不打断流水线。
2. **② 本波次新写代码自身告警 / 瑕疵** → 明确要求 OMP 在当前波次修干净，不留空挂工单或临时绕过。
3. **③ 超出已批边界、不可逆删除或真实业务取舍** → **严禁自拍**，先上报 `@coordinator`（或用户）裁决后再应答。

## 2. HTTP Broker 主流程与端点协议

### 2.1 专属 Broker 生命周期与答复闭环

1. `tern-omp start` 默认在 `127.0.0.1:0` 拉起专属 Broker，token 写入 `<state-dir>/<name>-<8位hex>.token`（0600），元数据 `<name>-<hex>.broker.json`、日志 `<name>-<hex>.broker.log`；`GET /v1/health` 探活通过后执行 `tern new session <name> --cwd <dir> --keep-open --json -- env -u OMP_AFK_SOLVER_TOKEN OMP_AFK_SOLVER_TOKEN_FILE=<token-file> omp --no-title --afk-solver http://127.0.0.1:<port> [omp-args] [@<abs_prompt>]`（`env -u` 去掉窗格可能继承的 `OMP_AFK_SOLVER_TOKEN`：它优先于 token 文件，会让专属 Broker 返回 401）。`start` 在 Broker 拉起后失败、抛异常或被 `SIGINT`/`SIGTERM`/`SIGHUP` 中断时，终止该 Broker 并删除其 token/元数据/日志文件；成功时 `<state-dir>/<block>.json` 记录 `broker:{url, owned, pid, token_file, state_file, log_file}`，返回 JSON 额外含 `broker_url`、`broker_pid`、`broker_owned`、`broker_token_file`。
2. OMP 调用 `ask` 时向 Broker `POST /v1/asks` 提交 `{protocolVersion:1, sessionId, askId, cwd, objective?, prompt}` 并保持 SSE 连接等待答复。
3. 后台 `tern-omp wait` 在每个轮询间隔内长轮询 `GET /v1/pending?wait=`，有待答 `ask` 立即以 `status: "ask"` 返回 `ask_id`、`session_id`、`cwd`、`objective`、`prompt`、`received_at`、`pending_count`（`GET /v1/pending` 返回该 Broker 的全部待答，不按会话过滤）。
4. 看护方读 `prompt`（自然语言 Markdown，含内联证据），经第 1 节三级分流后 `write_file` 写 `/tmp/<run>/replies/<askId>.md`，再用后台 `run_command` 执行 `tern-omp answer <askId> --file <reply.md> --then-wait <BLOCK> --timeout 1200 --interval 5 --settle 2 --state-dir /tmp/<run>/state`（`WaitMsBeforeAsync: 500`，`NotificationTimeoutSeconds: 1500`）并结束本轮。
5. Broker 把答复经 SSE `event: answer` 推回 OMP，OMP 继续工作；`answer --then-wait` 进入与 `wait` 相同的循环，下次唤醒时再按 `status` 分流，形成收到即醒、答完接着等的闭环。

`tern-omp stop` 先停 OMP（`tern close <block>` 或 `--kill-session`），再停专属 Broker（`POST /v1/shutdown`，进程未退出时按命令行中的 `--state-file` 确认 pid 是本会话的 Broker 后 `SIGTERM`/`SIGKILL`），并删除其 token/元数据/日志与 `<block>.json`；回执附 `broker: {action: "shutdown"|"killed"|"already_gone", url, pid, alive, files_removed}`，`files_removed` 表示这些 Broker 文件是否都已不存在。外部 Broker 回执为 `broker: {action: "detached", url}`，不停。

### 2.2 外部或跨机 Broker

- 每个会话在远端独立常驻一个 `tern-omp broker --listen <host:port> --token-file <PATH>` 实例，再以 `tern-omp start ... --broker-url <url> --broker-token-file <file>` 挂载（先带 Bearer 探活 `GET /v1/health`，通过才启动 omp，token 文件经 `OMP_AFK_SOLVER_TOKEN_FILE` 注入；state 记 `owned: false`，`stop` 不停它）。
- 若多个会话共用同一 Broker，`wait`/`status` 会报出其它会话的 `ask`，**须按 `cwd` 甄别**，只答本会话的 `ask`（`ask` 里的 `session_id` 是 OMP 会话 id，不是 `start` 返回的 Tern 会话 id）。
- `--no-broker` 与 `--broker-url` 不可同时给出（`start` 直接报错）。`--no-broker` 以 `omp --no-title [omp-args] [@<abs_prompt>]` 启动，返回 JSON 不含 `broker_*` 字段，`ask` 走第 3 节表单流程。
- `tern-omp broker` 签名：`tern-omp broker --listen <host:port> [--token-env <VAR> | --token-file <PATH>] [--state-file <PATH>] [--keepalive 15]`。`--listen` 端口 `0` 自动选空闲端口，IPv6 写 `[ipv6]:port`；监听非回环地址（非 `127.0.0.1`/`localhost`/`::1`）且未给 token 时拒绝启动（exit 2）。启动后 stdout 打印 `{ok, broker:"tern-omp", protocolVersion:1, url, host, port, pid, auth, started_at}`，`--state-file` 写入同内容（0600）并在退出时删除；`SIGTERM`/`SIGINT` 或 `POST /v1/shutdown` 优雅停机。启用 token 时全部端点校验 `Authorization: Bearer <token>`，不符返回 `401`。

### 2.3 HTTP v1 端点表

| 端点 | 调用方 | 行为 |
|---|---|---|
| `GET /v1/health` | `start` 探活、排障 | 返回 `{ok:true, protocolVersion:1, broker:"tern-omp"}` |
| `POST /v1/asks` | OMP（`--afk-solver`） | 请求体 `{protocolVersion:1, sessionId, askId, cwd, objective?, prompt}`，按 `askId` 幂等入队；返回 200 `text/event-stream`，每 `--keepalive` 秒发 `: keepalive`，答复到达发 `event: answer`（`{answer}`），取消发 `event: cancelled`（`{reason}`），Broker 停机发 `event: error`。同一 `askId` 重复提交：仍待答则附着到原条目，已答直接推 `answer`，已取消直接推 `cancelled` |
| `GET /v1/asks/:id` | 排障、`answer` 扫描定位 | 返回该 `ask` 状态 `pending`/`answered`/`cancelled`，未知 `askId` 返回 404 |
| `DELETE /v1/asks/:id` | OMP 撤回 | 幂等取消该 `ask` |
| `GET /v1/pending[?wait=<秒>]` | `wait` / `status` / `read` | 列出待答 `ask`；`wait` 参数（`<= 60` 秒）开启长轮询，新 `ask` 到达即返回 |
| `POST /v1/asks/:id/answer` | `tern-omp answer <askId>` | 请求体 `{answer}`；未知 `askId` 返回 404，已答复或已取消返回 409 |
| `POST /v1/shutdown` | `tern-omp stop`、运维 | 优雅停机 |

### 2.4 `tern-omp answer` 的 Broker 模式

出现 `--file` 或 `--reply` 即进入 Broker 模式：

```text
tern-omp answer <askId> (--file <reply.md> | --reply <text>) [--block <block> | --broker-url <url> [--broker-token-file <file>]] [--then-wait <block>] [--timeout 1200] [--interval 5] [--settle 2] [--max-chars 12000] [--surface-lines|--lines 80] [--state-dir /tmp/tern-omp-state] [--window <key>]
```

Broker 定位顺序：`--broker-url` > `--block` 对应 state 记录的 Broker > `--then-wait` 对应 state 记录的 Broker > 扫描 `--state-dir` 中各会话的 Broker 并以 `GET /v1/asks/<askId>` 确认归属。

```bash
TERN_OMP="$HOME/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp"

# 1. 标准闭环：先用 write_file 写 /tmp/<run>/replies/<askId>.md，再后台运行（run_command，WaitMsBeforeAsync 500，NotificationTimeoutSeconds 1500）
"$TERN_OMP" answer "<askId>" --file "/tmp/<run>/replies/<askId>.md" \
  --then-wait "$BLOCK" --timeout 1200 --interval 5 --settle 2 \
  --state-dir /tmp/<run>/state

# 2. 简短答复，显式指定会话所挂 Broker，不接着等待
"$TERN_OMP" answer "<askId>" --reply "按方案 B 执行，保留现有迁移" \
  --block "$BLOCK" --state-dir /tmp/<run>/state
# => {"ok": true, "mode": "broker", "ask_id": "<askId>", "status": "answered", "broker_url": "http://127.0.0.1:<port>"}

# 3. 跨机/外部 Broker
"$TERN_OMP" answer "<askId>" --file "/tmp/<run>/replies/<askId>.md" \
  --broker-url "http://<host>:<port>" --broker-token-file /path/to/broker.token \
  --then-wait "$BLOCK" --timeout 1200 --state-dir /tmp/<run>/state
```

返回：无 `--then-wait` 时输出 `{ok:true, mode:"broker", ask_id, status:"answered", broker_url}`；有 `--then-wait` 时输出、诊断字段与退出码同 `wait`（见 `../tern-omp-recovery/SKILL.md`），另附 `answered_ask_id`。失败时向 stderr 输出 JSON 并 exit 1：Broker 定位失败含 `ask_id`；Broker 拒绝（`404`/`409`/`401`）或不可达时另含 `broker_url`、`http_status`；回复文件缺失、为空或不是 UTF-8，`--file` 与 `--reply` 同给，或混用 `--option`、`--verify-timeout` 等表单参数时在联系 Broker 前直接拒绝，stderr 只有 `error`。

## 3. 无 Broker 会话表单兜底（仅 `--no-broker` 或历史无 Broker 会话）

本节仅适用于 state 中没有 `broker` 记录的会话：此时 `ask` 不经 Broker，而在 Tern 原生 surface 中渲染为 TUI 卡片，`wait` 以 `blocked_ask` 返回。挂载 Broker 的会话用表单模式会被直接拒绝。

### 3.1 `ask` 表单渲染与 `HtmlFormModel` 真实键位真相

OMP 在 Tern 原生 surface 中通过 `@oh-my-pi/pi-coding-agent` 的 `HtmlFormDialog` / `HtmlFormModel` 渲染 `ask` 表单（`omp-ask-more` 将 `questions[]` 编译为无预选 `<input type="radio">` 组，`<form>` 至少 2 个选项且未自带 `Other` 时自动追加 `Other…` 自由文本行；原生 `ask` 还支持 `<input type="checkbox">` 多选、`<select>` 下拉、`<input>`/`<textarea>` 文本框与多问题表单）：

- **焦点初始位置**：打开第 1 个可达字段；单选/多选若有预选（`checked`）落在首个预选项，否则落在第 1 项（索引 0；`omp-ask-more` 永远不预选，恒从第 1 项开始）。在 Tern 原生 surface 中箭头键不触发滚动，严格按行步进。
- **行内移动**：`Down` / `Up` 在启用的选项行 `[0 .. N-1]` 与末尾 `Other…` 行（索引 `N`）间逐行移动；单选 `<select>` 用 `Right` / `Left` 切项。
- **选择与提交**：
  - 单选（radio）：`Return` 选中当前高亮项并前推（单问题表单直接提交，多问题表单跳至下一题，最后一题后落到 `Submit` 行）；`Space` 仅选中不前推。
  - 多选（checkbox）：`Space` 切换当前高亮项勾选态（不前推）；至少勾选一项后按 `Return` 前推/提交。
  - `Other…` 自由文本行：移至索引 `N` 后内联输入框立即激活，通过 `tern send <BLOCK> paste "<text>"` 写入（绕过 Vim 模式且无编码/引号转义风险），随后 `Return` 确认并前推/提交。
  - 选项附注（Note）：在非 `Other` 选项行按 `n`（下拉 `<select>` 按 `Alt-n`）打开附注框 → `paste "<note>"` → `Return` 保存附注并停回原选项行，再按 `Return`（单选）或 `Space`（多选）确认该项。
  - 文本/多行输入框：焦点进入即激活，`paste "<text>"` 后 `Return` 前推/提交。
  - 多问题终审提交：回答完所有问题后焦点落在 `Submit` 行，再发 1 次 `Return` 完成整表提交（`Escape` 仅把焦点退回 composer，不直接提交）。

### 3.2 `tern-omp answer <BLOCK>` 表单模式

严禁手搓 `tern send keys`；不带 `--file` / `--reply` 时 `answer` 为表单模式，签名：`tern-omp answer <block> [--option <1-based|label>]... [--other <text>] [--text <text>] [--note <text>] [--answers-json <json>|--answers-file <file>] [--tool-call-id <id>] [--verify-timeout 5] [--no-verify] [--dry-run] [--force] [--state-dir /tmp/tern-omp-state] [--window <key>]`。它内置 `blocked_ask` 与可读性评审门禁校验（`working == true` 且刚发起 `ask` 时可能处于 `omp-ask-more` 可读性评审阶段，未落稳态会被拦截，`--force` 放行）、1-based 序号或标签匹配、按上述协议生成确定性按键/粘贴序列，并在发送后轮询 JSONL 确认 `ask` `toolResult` 落盘（`--verify-timeout` 默认 5s）：

```bash
TERN_OMP="$HOME/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp"

# 1. 单问题单选：按 1-based 序号或唯一标签子串，可选附注
"$TERN_OMP" answer "$BLOCK" --option 1 --state-dir /tmp/<run>/state
"$TERN_OMP" answer "$BLOCK" --option 2 --note "保留 pigsty -1000" --state-dir /tmp/<run>/state

# 2. 单问题填 Other… 自由文本，或文本框填 --text
"$TERN_OMP" answer "$BLOCK" --other "使用自定义值 -950" --state-dir /tmp/<run>/state
"$TERN_OMP" answer "$BLOCK" --text "staging-cluster" --state-dir /tmp/<run>/state

# 3. 多选 checkbox（重复 --option，可叠加 --other）
"$TERN_OMP" answer "$BLOCK" --option 1 --option 3 --state-dir /tmp/<run>/state

# 4. 多问题表单（支持按顺序 JSON 数组或按问题 id 映射的 JSON 对象，复杂内容用 --answers-file）
"$TERN_OMP" answer "$BLOCK" \
  --answers-json '{"etcd-oom-adjust":{"option":1,"note":"不降级保护"},"rollout":{"other":"仅限 staging"}}' \
  --state-dir /tmp/<run>/state

# 5. 先预演检查按键序列（不发任何按键）
"$TERN_OMP" answer "$BLOCK" --option 2 --dry-run --state-dir /tmp/<run>/state
```

返回 `{ok, toolCallId, answered, steps, verified, ask_cleared, ask_result_summary?}`。收到 `{"ok": true, "ask_cleared": true, ...}` 后立即重新启动后台 `tern-omp wait` 继续异步看护；若 `ask_cleared: false`（exit 1），先检查返回的 `surface_tail` 再处置。
