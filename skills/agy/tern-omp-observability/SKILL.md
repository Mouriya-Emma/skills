---
name: tern-omp-observability
description: >-
  tern-omp 双权威源状态机与观测字段协议：tern inspect --json 字段与冷启动/session-move 路径边界、omp_session_file JSONL 全量事件模型
  （TTSR aborted、subagent_swarm、omp-actual-terminal PTY、session_activation、subagent_reactivation）、四重判停与异常早退公式，以及全部通用观测字段定义。
disable-model-invocation: true
---

# tern-omp-observability：双权威源状态机与观测字段

本 skill 定义 `scripts/tern-omp` 内部如何联合 **Tern Session Daemon 实时状态**、**OMP 会话 JSONL 日志** 与 **HTTP Broker 待答队列** 判停，并列出全部观测字段的精确语义。日常命令操作见 `../tern-omp-session/SKILL.md`；状态处置与故障恢复见 `../tern-omp-recovery/SKILL.md`。

## 1. 权威源 A：`tern inspect --json`

`tern inspect --json` 不接受位置参数，其 `panes[]` 中每个 pane 包含以下核心字段：

| 字段 | 类型 | 含义与判停作用 |
|---|---|---|
| `pane` | integer | 唯一块 ID（后续 `send` / `capture` / `process` / `close` 均使用精确 ID） |
| `working` | boolean | OMP 当前是否处于活跃推理、工具执行或等待后台作业（`agent_pause` 经 OSC 7501 保持 `state=working`）；`true` 时即便 `quiet_ms` 高达数十分钟也绝不能判停 |
| `quiet_ms` | integer | PTY 距上次输出的静默毫秒数；仅用于无 Broker 会话辅助识别 `ask` 卡片挂起（`>= 5000`），绝不单独判停 |
| `exited` | integer \| null | 进程退出码；非 `null` 说明进程已退出，需立即结束等待并转入 `exited` 处置 |
| `keep_open` | boolean | 启动时传 `--keep-open` 为 `true`，保证进程异常退出后仍可 `capture` 与排查 |
| `omp_session_file` | string \| null | OMP 通过 `OSC 1337;SetUserVar=omp_session_file` 上报的当前会话 `.jsonl` 绝对路径 |
| `cols` / `rows` | integer | detached 后台 pane 默认常为 `55` 或 `80` 列，导致 `capture` 文本折行，故正文结果优先读 JSONL |

**两个路径边界必须每次动态处理：**

1. **冷启动延迟落盘**：`omp` 启动瞬间即通过 OSC 1337 填充 `omp_session_file`，但在首轮消息真正写入磁盘前该文件尚不存在。每次读取前必须先判文件存在，缺失时按空事件集继续等待。
2. **`session-move` 动态路径迁移**：当 `omp` 在任务中途创建并切入 `git worktree` 时，会话文件会迁往新目录并再次经 OSC 1337 更新 `omp_session_file`。每次轮询必须重新调用 `tern inspect --json` 读取最新路径，不可只读取一次后写死。

## 2. 权威源 B：`omp_session_file` JSONL 事件模型

每行一条 JSON 记录，判停器关心的核心事件如下：

| 事件结构 | 判定含义 | 状态机处理 |
|---|---|---|
| `{"type":"message","message":{"role":"user",...}}` | 新一轮用户输入已落盘 | `user_count += 1`，`last_role = "user"`，清空 `last_stop_reason`、`stop_error_kind`、`error_message` 与未决 `ask` |
| `{"type":"message","message":{"role":"assistant","stopReason":"stop"\|"length"\|"error","content":[...]}}` | 助手本轮正常收尾、达长度上限或模型接口报错 | `last_role = "assistant"`，`last_stop_reason` 记录终态；抽取 `content` 中 `type=="text"` 作为 `last_assistant_text`；`stopReason=="error"` 时记录 `errorMessage` 并在未标 `provider_refusal` 时置 `stop_error_kind = "assistant_error"`；非 `"error"` 时清空 `stop_error_kind` 与 `error_message` |
| `{"type":"message","message":{"role":"assistant","stopReason":"toolUse","content":[...]}}` | 助手正在调用工具，轮次未结束 | `last_role = "assistant"`，`last_stop_reason = "toolUse"`；清空 `stop_error_kind` 与 `error_message`；记录 `type=="toolCall"` 的 `{name, id}` 到 `recent_tools` 并缓存摘要（`subagent_swarm` 取 `goal`/`i`/`name`，`bash` 取 `i`/`command`）；若 `name == "ask"`，提取结构化问题（`questions[]` 或 `html`）加入未决 `open_asks`（无 Broker 会话据此判 `blocked_ask`；挂载 Broker 时只在 Broker 不可用时作诊断输出） |
| `{"type":"message","message":{"role":"assistant","stopReason":"aborted",...}}` | TTSR 规则触发中断或用户手动中断 | `last_stop_reason = "aborted"`，清空 `stop_error_kind` 与 `error_message`。TTSR 触发后 OMP 会立即注入规则并继续下一轮，**绝不计入完成态**，也不归入 `idle_after_work` |
| `{"type":"message","message":{"role":"toolResult","toolCallId":...,"details":{"async":{"state":"running",...}}}}` | 工具结果落盘或以异步后台 job 方式运行（如 `subagent_swarm`、`task`、`bash`、`eval`） | `last_role = "toolResult"`，**立即清空 `last_stop_reason = None`**（防上一条 `toolUse` 残留）；若匹配 `open_asks` 则消除该未决 `ask`；若 `details.async.state == "running"`，登记入 `pending_jobs`（附 `started_at`、`agent`、`summary`）；若 `details.jobs[]` / `details.proc.jobs[]` 含终态快照（`wait`/`proc` 工具），同步销账对应 `pending_jobs` |
| `{"type":"message","message":{"role":"toolResult","toolName":"bash"\|"write_stdin"\|"monitor"\|"set_on_exit"\|"kill_session"\|"list_sessions","details":{...}}}` | `omp-actual-terminal` PTY 终端后台运行、挂监视或结束（不携带 `details.async`） | `bash`/`write_stdin` 返回 `status=="running", running==true, job_id` 时缓存 PTY 元数据；仅当挂起 `monitor`（`status=="started"` 或 `bash` `details.monitor` 以 `"started "` 开头）、设 `on_exit=="wake"`/`wake_armed==true` 或 `wait` `toolCall` 正在途等待时纳入 `pending_jobs`（`type: "terminal"`，避免无监视 `on_exit:"none"` 终端永不发退出通知致假阻塞）；`exited`/`running==false`/`kill_session` `killed`、`monitor` `status=="error"` 且 `code` ∈ `{"unknown_job","job_not_running","not_running","exited"}`、`list_sessions` 中不再运行的作业与 `wait` 终态均同步销账；`monitor` `cancelled`/`monitor_cancelled` 仅清除监视，仍挂退出唤醒或有 `wait` 在途时作业仍可见 |
| `{"type":"custom_message","customType":"omp-actual-terminal-notice","details":{"notices":[{"job_id":...,"kind":"monitor_end"\|"monitor_match"\|"monitor_judge_match"\|"monitor_judge_failed"\|"exit_wake"\|"abnormal_return"\|"reclaimed"\|"unread"}]}}` | `omp-actual-terminal` PTY 终端监视结束、达返回次数上限或退出唤醒通知 | 命中终态 `kind`（`monitor_end`/`exit_wake`/`abnormal_return`/`reclaimed`/`unread`）时按 `job_id`/`terminal_url` 销账整个 PTY 终端；命中 `monitor_judge_failed` 或 `monitor_match`/`monitor_judge_match` 达上限（`body.monitor.returns + 1 >= maxReturns` 或文本含 `limit reached, monitor ended`）时清除对应 `job_id` 的 `monitored` 标志（无 `wake_armed` 且无 `wait` 在途才退出 `pending_jobs`）；若本次确实销账了活跃 `pending_jobs` 且为唤醒通知，置 `last_role = "terminal_notice"`、`last_stop_reason = None`，避免拿挂起前旧 `assistant stop` 误判完成 |
| `{"type":"message","message":{"role":"toolResult","details":{"source":"assistant_stop_error","upstreamError":...}}}` | 上游模型异常终止被 OMP 包装成 `toolResult` 回写 | 提取 `details.upstreamError`（缺失时回退取 `content` 文本）写入 `error_message`；若尚未标 `provider_refusal`，设 `stop_error_kind = "assistant_error"` |
| `{"type":"custom","customType":"provider_refusal","data":{"errorMessage":...,"recordedAt":...}}` | 上游供应商安全策略拒绝 | 设 `stop_error_kind = "provider_refusal"`，记录 `data.errorMessage`（缺省为 `"provider_refusal"`）到 `error_message` |
| `{"type":"custom","customType":"job_result","data":{"toolCallId":...,"result":{"details":{"async":{"jobId":...}}}}}` | 后台异步作业终态帧落盘 | 按 `toolCallId`、`data.jobId` 或 `data.result.details.async.jobId` 从 `pending_jobs` 销账 |
| `{"type":"custom_message","customType":"fleet-receipt","details":{"ref":...,"status":"done"\|"failed"\|"stopped"}}` | `subagent_swarm` 编排器/子代理完成、失败或停止回执 | `status` 属终态集合时按 `ref`/`name` 从 `pending_jobs` 销账 |
| `{"type":"custom_message","customType":"async-result","details":{"jobs":[{"jobId":...,"status":...}]}}` | 后台作业结果作为后续消息注入主代理（兼容 `message` `role=="custom"` 形态） | 按 `details.jobs[]` 销账 `pending_jobs`，并置 `last_role = "async_result"`、`last_stop_reason = None`，确保主代理完成后续 `assistant` 汇总轮次后才可判 `done`（避免拿派单前旧回复误判完成） |
| `{"type":"custom","customType":"session_exit"\|"session_activation"}` | 进程退出或重启/`--restore` 激活边界 | 清空前序进程遗留的 `pending_jobs` 与 `open_asks`，防止跨进程失效作业造成永久假阻塞 |
| `{"type":"custom","customType":"subagent_reactivation","data":"<agentId>"}` | `--restore` 恢复中断的后台子代理 | 仅将主代理直属顶层子代理（`agentId` 不含 `.`）以 `restored: true` 登记入 `pending_jobs`，待后续 `fleet-receipt` 或 `async-result` 销账 |

解析每条 JSONL 记录时同步提取 `timestamp`（缺失时取 `data.recordedAt` 或 `message.timestamp`）更新 `last_event_at`，用于观测会话最近活跃时间。

## 3. 四重判停与异常早退公式

每轮轮询先判 `exited`（进程已退出立即返回 `exited`），再查 Broker：挂载 Broker 时每轮查询 Broker 待答队列，存在待答 `ask` 立即返回 `status: "ask"`（报最早到达者；待答队列不按会话过滤，多个会话共用一个 Broker 时会报出其它会话的 `ask`，须按 `cwd` 甄别：`ask` 里的 `session_id` 是 OMP 会话 id，不是 `start` 返回的 Tern 会话 id）；Broker 不可达且 JSONL 有在途 `ask` 时（OMP 的 `ask` 已送不到看护方），连续 2 次即返回 `broker_down`；Broker 不可达但 JSONL 没有在途 `ask` 时不打断判停，照常按下文收敛到 `done` 等状态，结果附 `broker_alive: false` 与 `broker_error`；轮询间隔内对 `GET /v1/pending?wait=<秒>` 长轮询，新 `ask` 到达即刻返回，不等下一个 `--interval`。无 Broker 会话改由 JSONL 未决 `ask` 判 `blocked_ask`。

当 `exited == null`、Broker 无待答 `ask`（无 Broker 会话为未触发 `blocked_ask`）时：

- **异常早退（优先级高于 `done` / `idle`）**：若 `working == false`、`len(pending_jobs) == 0`、`stop_error_kind` 非空（`"provider_refusal"` 或 `"assistant_error"`）且满足 `user_count > baseline_users` 或 `seen_work`，连续稳定 `>= settle` 次立即以 `status = stop_error_kind` 早退（exit 0），输出附带 `error_message`、`last_event_at`、`recent_tools`、`surface_tail` 与 `foreground_process`，并将 `last_assistant_text` 强制置为 `""` 防止上一轮旧文本伪装成当前结果。
- **正常完成**：以下 **4 条全部成立** 且连续稳定 `>= settle`（默认 2）次后返回 `done`（若 `last_stop_reason == "error"` 则返回 `assistant_error`）：
  1. `working == false`（连续稳定 `>= settle` 次）
  2. `user_count > baseline_users`（本轮派发已真实进入会话）
  3. `last_role == "assistant"` 且 `last_stop_reason in {"stop", "length", "error"}`（排除 `toolUse`、`aborted` 以及刚收到 `async-result` / 唤醒类 `omp-actual-terminal-notice` 尚未产出后续回复的中间态）
  4. `len(pending_jobs) == 0`（当前进程周期内所有 `details.async.state == "running"`、已挂 `monitor`/`on_exit=wake`/`wait` 的 PTY 终端及顶层 `subagent_reactivation` 均已销账）

## 4. 通用观测字段

| 字段 | 出现子命令 | 含义与排障用途 |
|---|---|---|
| `pending_jobs` | `wait` / `status` / `read` | 活跃后台异步作业列表，每项含 `toolCallId`、`toolName`、`jobId`、`type`，并在 JSONL 可用时附 `started_at`、`agent`（如 `swarm:orchestrator`）、`summary`（`goal`/`i`/`command` 摘要）与 `restored` |
| `broker_url` | `wait` / `status` / `read` / `answer`（挂载 Broker 时） | 会话所挂 Broker 的地址（专属 Broker 为 `http://127.0.0.1:<port>`，外部 Broker 为 `start --broker-url` 的值） |
| `broker_alive` | `wait` / `status` / `read`（挂载 Broker 时） | 布尔值，最近一次 Broker 查询是否成功（`wait` 首轮即 `exited`/`gone` 时也会补查一次）；`false` 时同时给出 `broker_error` |
| `broker_pending_asks` | `status` / `read`（挂载 Broker 时） | Broker 当前待答队列，每项 `{ask_id, session_id, cwd, objective, prompt, received_at}`；`prompt` 为 OMP 提交的完整自然语言 Markdown（含内联证据） |
| `broker_error` | `wait` / `status` / `read`（Broker 不可用时） | Broker 查询失败原因（不可达、401、响应异常等） |
| `blocked_ask` | `wait` / `status` / `read` | 无 Broker 会话中 JSONL 存在未决 `ask` 卡片时为 `true`；挂载 Broker 时恒为 `false` |
| `pending_asks` | `status` / `read`；`wait`（`blocked_ask` 或存在诊断 `ask` 时） | 从未决 `ask` `toolCall.arguments` 直接提取的结构化提问（含 `toolCallId`、`intent`、`questions[]`（`id`/`header`/`question`/`options`）或 `html`）。无 Broker 会话用于 `answer <BLOCK>` 表单应答；挂载 Broker 时仅在 Broker 不可用时给出 JSONL 在途 `ask` 作诊断，否则为 `[]` |
| `ask_id` / `session_id` / `cwd` / `objective` / `prompt` / `received_at` / `pending_count` | `wait`（`status: "ask"` 时） | 最早到达的待答 `ask`：`ask_id` 供 `answer <askId>` 使用，`session_id` 为 OMP 会话 id，`prompt` 为完整提问，`received_at` 为 Broker 收到它的 UTC 时间，`pending_count` 为 Broker 当前待答总数 |
| `answered_ask_id` | `answer <askId> ... --then-wait`（输出同 `wait`） | 本次已提交答复的 `askId`，其余字段与退出码同 `wait` |
| `error_message` | `wait` / `status` / `read` | 最近一次 `provider_refusal`、`assistant_stop_error` 或 `stopReason == "error"` 的上游错误信息，无错时为 `null` |
| `last_event_at` | `wait` / `status` / `read` / `ls` | JSONL 最新一条带时间戳事件的时间（取 `timestamp` / `data.recordedAt`），区分刚有推进还是长时间停滞 |
| `healthy` / `stalled_sec` | `wait`（`status: "timeout"` 时） | `stalled_sec` 为当前时间距 `last_event_at` 的秒数（无时间戳时为 `null`）；`working == true` 且 `stalled_sec < 300` 时 `healthy: true`，此时省略 `surface_tail`/`foreground_process` 并将 `last_assistant_text` 置 `""`，作为极轻量 20 分钟缓存保活心跳 |
| `state_file_found` | `wait` / `stop` | 布尔值，指示 `--state-dir/<block>.json` 是否存在；为 `false` 时通常意味着漏传了正确的 `--state-dir`（挂载 Broker 的会话还会因此找不到 Broker） |
| `recent_tools` | `status` / `read`；`wait`（非 `done` 或 `pending_jobs` 非空时） | 最近 5 次 `toolCall` 的 `{name, id}`，便于一眼识别 OMP 正在运行的 `subagent_swarm`、构建或测试 |
| `active_count` / `gone_count` / `sessions` / `orphan_broker_files` / `untracked_omp_panes` | `ls`（别名 `list`） | 聚合 `--state-dir` 状态文件、`tern inspect --json` 与 Broker 探活的全局快照，用于核对活跃配额 `<= 4`、僵尸状态文件与孤儿 Broker 文件 |
