# OMP JSONL 双权威源状态机、ask Broker 与三级恢复速查

本文档配合 `skills/agy/tern-omp-lead/SKILL.md` 与 `scripts/tern-omp` 使用，详述双权威源判停机制、HTTP ask Broker 应答协议、全部返回码处置动作及常见异常排障命令。

`tern-omp start` 默认先轻量探测 `omp --help` 是否支持 `--afk-solver`：支持时为每个会话拉起专属 HTTP Broker 并以 `omp --no-title --afk-solver http://127.0.0.1:<port>` 启动 OMP（OMP 的 `ask` 经 `POST /v1/asks` 交给 Broker 排队，`tern-omp wait` 以 `status: "ask"` 唤醒，看护方用 `tern-omp answer <askId> --file <reply.md> --then-wait <BLOCK>` 作答并接着等）；若当前 `omp` 尚不支持 `--afk-solver`（如本机 `omp/19.4.9`），则自动回退到非 Broker 模式（不拉起 Broker、state 不记 `broker`、返回 JSON 标注 `broker_fallback_reason: "omp_missing_afk_solver"`）。挂载 Broker 的会话里，JSONL 中的未决 `ask` 只作诊断，不构成 `blocked_ask`，表单模式 `answer <BLOCK>` 也直接拒绝；`blocked_ask` 与 PTY 表单键位出现在无 Broker 会话，即 state 中没有 `broker` 记录的会话（自动回退或 `tern-omp start --no-broker` 启动的会话，第 4.2–4.4 节）。

---

## 1. 双权威源状态机

`tern-omp` 同时读取 **Tern Session Daemon 实时状态** 与 **OMP 会话 JSONL 日志**，互为校核，避免单一信号误判；挂载 Broker 时再叠加 Broker 待答队列（`GET /v1/pending`）判定 `ask` 与 `broker_down`。

### 1.1 权威源 A：`tern inspect --json`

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

### 1.2 权威源 B：`omp_session_file` JSONL 事件模型

每行一条 JSON 记录，判停器关心的核心事件如下：

| 事件结构 | 判定含义 | 状态机处理 |
|---|---|---|
| `{"type":"message","message":{"role":"user",...}}` | 新一轮用户输入已落盘 | `user_count += 1`，`last_role = "user"`，清空 `last_stop_reason`、`stop_error_kind`、`error_message` 与未决 `ask` |
| `{"type":"message","message":{"role":"assistant","stopReason":"stop"\|"length"\|"error","content":[...]}}` | 助手本轮正常收尾、达长度上限或模型接口报错 | `last_role = "assistant"`，`last_stop_reason` 记录终态；抽取 `content` 中 `type=="text"` 作为 `last_assistant_text`；`stopReason=="error"` 时记录 `errorMessage` 并在未标 `provider_refusal` 时置 `stop_error_kind = "assistant_error"`；非 `"error"` 时清空 `stop_error_kind` 与 `error_message` |
| `{"type":"message","message":{"role":"assistant","stopReason":"toolUse","content":[...]}}` | 助手正在调用工具，轮次未结束 | `last_role = "assistant"`，`last_stop_reason = "toolUse"`；清空 `stop_error_kind` 与 `error_message`；记录 `type=="toolCall"` 的 `{name, id}` 到 `recent_tools` 并缓存摘要（`subagent_swarm` 取 `goal`/`i`/`name`，`bash` 取 `i`/`command`）；若 `name == "ask"`，提取结构化问题（`questions[]` 或 `html`）加入未决 `open_asks`（无 Broker 会话据此判 `blocked_ask`；挂载 Broker 时只在 Broker 不可用时作诊断输出） |
| `{"type":"message","message":{"role":"assistant","stopReason":"aborted",...}}` | TTSR 规则触发中断或用户手动中断 | `last_stop_reason = "aborted"`，清空 `stop_error_kind` 与 `error_message`。TTSR 触发后 OMP 会立即注入规则并继续下一轮，**绝不计入完成态**，也不归入 `idle_after_work` |
| `{"type":"message","message":{"role":"toolResult","toolCallId":...,"details":{"async":{"state":"running",...}}}}` | 工具结果落盘或以异步后台 job 方式运行（如 `subagent_swarm`、`task`、`bash`、`eval`） | `last_role = "toolResult"`，**立即清空 `last_stop_reason = None`**（防上一条 `toolUse` 残留）；若匹配 `open_asks` 则消除该未决 `ask`；若 `details.async.state == "running"`，登记入 `pending_jobs`（附 `started_at`、`agent`、`summary`）；若 `details.jobs[]` / `details.proc.jobs[]` 含终态快照（`wait`/`proc` 工具），同步销账对应 `pending_jobs` |
| `{"type":"message","message":{"role":"toolResult","toolName":"bash"\|"write_stdin"\|"monitor"\|"set_on_exit"\|"kill_session"\|"list_sessions","details":{...}}}` | `omp-actual-terminal` PTY 终端后台运行、挂监视或结束（不携带 `details.async`） | `bash`/`write_stdin` 返回 `status=="running", running==true, job_id` 时缓存 PTY 元数据；仅当挂起 `monitor`（`status=="started"` 或 `bash` `details.monitor` 以 `"started "` 开头）、设 `on_exit=="wake"`/`wake_armed==true` 或 `wait` `toolCall` 正在途等待时纳入 `pending_jobs`（`type: "terminal"`，避免无监视 `on_exit:"none"` 终端永不发退出通知致假阻塞）；`exited`/`running==false`/`kill_session` `killed`、`monitor` `cancelled`/`monitor_cancelled` 或 `status=="error"` 且 `code` ∈ `{"unknown_job","job_not_running","not_running","exited"}`、`list_sessions` 快照与 `wait` 终态均同步销账 |
| `{"type":"custom_message","customType":"omp-actual-terminal-notice","details":{"notices":[{"job_id":...,"kind":"monitor_end"\|"monitor_match"\|"monitor_judge_match"\|"monitor_judge_failed"\|"exit_wake"\|"abnormal_return"\|"reclaimed"\|"unread"}]}}` | `omp-actual-terminal` PTY 终端监视结束、达返回次数上限或退出唤醒通知 | 命中终态 `kind`（`monitor_end`/`exit_wake`/`abnormal_return`/`reclaimed`/`unread`）时按 `job_id`/`terminal_url` 销账整个 PTY 终端；命中 `monitor_judge_failed` 或 `monitor_match`/`monitor_judge_match` 达上限（`body.monitor.returns + 1 >= maxReturns` 或文本含 `limit reached, monitor ended`）时清除对应 `job_id` 的 `monitored` 标志（无 `wake_armed` 即退出 `pending_jobs`）；若本次确实销账了活跃 `pending_jobs` 且为唤醒通知，置 `last_role = "terminal_notice"`、`last_stop_reason = None`，避免拿挂起前旧 `assistant stop` 误判完成 |
| `{"type":"message","message":{"role":"toolResult","details":{"source":"assistant_stop_error","upstreamError":...}}}` | 上游模型异常终止被 OMP 包装成 `toolResult` 回写 | 提取 `details.upstreamError`（缺失时回退取 `content` 文本）写入 `error_message`；若尚未标 `provider_refusal`，设 `stop_error_kind = "assistant_error"` |
| `{"type":"custom","customType":"provider_refusal","data":{"errorMessage":...,"recordedAt":...}}` | 上游供应商安全策略拒绝 | 设 `stop_error_kind = "provider_refusal"`，记录 `data.errorMessage`（缺省为 `"provider_refusal"`）到 `error_message` |
| `{"type":"custom","customType":"job_result","data":{"toolCallId":...,"result":{"details":{"async":{"jobId":...}}}}}` | 后台异步作业终态帧落盘 | 按 `toolCallId`、`data.jobId` 或 `data.result.details.async.jobId` 从 `pending_jobs` 销账 |
| `{"type":"custom_message","customType":"fleet-receipt","details":{"ref":...,"status":"done"\|"failed"\|"stopped"}}` | `subagent_swarm` 编排器/子代理完成、失败或停止回执 | `status` 属终态集合时按 `ref`/`name` 从 `pending_jobs` 销账 |
| `{"type":"custom_message","customType":"async-result","details":{"jobs":[{"jobId":...,"status":...}]}}` | 后台作业结果作为后续消息注入主代理（兼容 `message` `role=="custom"` 形态） | 按 `details.jobs[]` 销账 `pending_jobs`，并置 `last_role = "async_result"`、`last_stop_reason = None`，确保主代理完成后续 `assistant` 汇总轮次后才可判 `done`（避免拿派单前旧回复误判完成） |
| `{"type":"custom","customType":"session_exit"\|"session_activation"}` | 进程退出或重启/`--restore` 激活边界 | 清空前序进程遗留的 `pending_jobs` 与 `open_asks`，防止跨进程失效作业造成永久假阻塞 |
| `{"type":"custom","customType":"subagent_reactivation","data":"<agentId>"}` | `--restore` 恢复中断的后台子代理 | 仅将主代理直属顶层子代理（`agentId` 不含 `.`）以 `restored: true` 登记入 `pending_jobs`，待后续 `fleet-receipt` 或 `async-result` 销账 |

解析每条 JSONL 记录时同步提取 `timestamp`（缺失时取 `data.recordedAt` 或 `message.timestamp`）更新 `last_event_at`，用于观测会话最近活跃时间。

### 1.3 四重判停与异常早退公式

每轮轮询先判 `exited`（进程已退出立即返回 `exited`），再查 Broker：挂载 Broker 时每轮查询 Broker 待答队列，存在待答 `ask` 立即返回 `status: "ask"`（报最早到达者；待答队列不按会话过滤，多个会话共用一个 Broker 时会报出其它会话的 `ask`，须按 `cwd` 甄别：`ask` 里的 `session_id` 是 OMP 会话 id，不是 `start` 返回的 Tern 会话 id）；Broker 不可达且 JSONL 有在途 `ask` 时（OMP 的 `ask` 已送不到看护方），连续 2 次即返回 `broker_down`；Broker 不可达但 JSONL 没有在途 `ask` 时不打断判停，照常按下文收敛到 `done` 等状态，结果附 `broker_alive: false` 与 `broker_error`；轮询间隔内对 `GET /v1/pending?wait=<秒>` 长轮询，新 `ask` 到达即刻返回，不等下一个 `--interval`。无 Broker 会话改由 JSONL 未决 `ask` 判 `blocked_ask`。

当 `exited == null`、Broker 无待答 `ask`（无 Broker 会话为未触发 `blocked_ask`）时：

- **异常早退（优先级高于 `done` / `idle`）**：若 `working == false`、`len(pending_jobs) == 0`、`stop_error_kind` 非空（`"provider_refusal"` 或 `"assistant_error"`）且满足 `user_count > baseline_users` 或 `seen_work`，连续稳定 `>= settle` 次立即以 `status = stop_error_kind` 早退（exit 0），输出附带 `error_message`、`last_event_at`、`recent_tools`、`surface_tail` 与 `foreground_process`，并将 `last_assistant_text` 强制置为 `""` 防止上一轮旧文本伪装成当前结果。
- **正常完成**：以下 **4 条全部成立** 且连续稳定 `>= settle`（默认 2）次后返回 `done`（若 `last_stop_reason == "error"` 则返回 `assistant_error`）：

1. `working == false`（连续稳定 `>= settle` 次）
2. `user_count > baseline_users`（本轮派发已真实进入会话）
3. `last_role == "assistant"` 且 `last_stop_reason in {"stop", "length", "error"}`（排除 `toolUse`、`aborted` 以及刚收到 `async-result` 尚未产出后续回复的中间态）
4. `len(pending_jobs) == 0`（当前进程周期内所有 `details.async.state == "running"` 及顶层 `subagent_reactivation` 均已收到 `job_result` / `async-result` / `fleet-receipt` / 终态快照）

### 1.4 通用观测字段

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
| `last_event_at` | `wait` / `status` / `read` | JSONL 最新一条带时间戳事件的时间（取 `timestamp` / `data.recordedAt`），区分刚有推进还是长时间停滞 |
| `state_file_found` | `wait` / `stop` | 布尔值，指示 `--state-dir/<block>.json` 是否存在；为 `false` 时通常意味着漏传了正确的 `--state-dir`（挂载 Broker 的会话还会因此找不到 Broker） |
| `recent_tools` | `status` / `read`；`wait`（非 `done` 或 `pending_jobs` 非空时） | 最近 5 次 `toolCall` 的 `{name, id}`，便于一眼识别 OMP 正在运行的 `subagent_swarm`、构建或测试 |

---

## 2. `tern-omp` 返回状态与标准处置矩阵

### 2.1 `tern-omp wait` 的 11 个 `status` 返回值

挂载 Broker 时所有结果都带 `broker_url` 与 `broker_alive`。`tern-omp answer <askId> --file <reply.md> --then-wait <BLOCK>` 提交答复后进入同一等待循环，返回值、诊断字段与退出码与本表相同，另附 `answered_ask_id`。

| `status` | 退出码 | 自动附带诊断 | 含义 | 标准处置动作 |
|---|---|---|---|---|
| `done` | `0` | 仅在 `last_assistant_text` 为空时附带（`pending_jobs` 非空时附带 `recent_tools`） | 四重判停通过，OMP 正常结束本轮 | 读取 `last_assistant_text`，**亲自在目标 worktree/环境实跑独立验收**；通过后 `tern-omp stop <BLOCK> --kill-session` 并核验 `{"ok": true}` 与 `broker` 回执 |
| `ask` | `0` | `ask_id` + `session_id` + `cwd` + `objective` + `prompt` + `received_at` + `pending_count` + `recent_tools` | Broker 收到待答 `ask`（报最早到达者；共用 Broker 时先按 `cwd` 确认属于本会话） | 读 `prompt`（自然语言 Markdown，含内联证据），在既定范围边界内拍板后 `write_file` 写 `/tmp/<run>/replies/<askId>.md`，再用后台 `run_command` 跑 `tern-omp answer <askId> --file /tmp/<run>/replies/<askId>.md --then-wait <BLOCK> --timeout <1200\|1800> --state-dir /tmp/<run>/state`（见第 4.1 节），收到即醒、答完接着等；涉重大未决方向时先上报 `@coordinator` |
| `broker_down` | `2`（`ok: false`） | `broker_alive: false` + `broker_error` + `surface_tail` + `foreground_process` + `recent_tools`，JSONL 在途 `ask` 以 `pending_asks` 给出 | JSONL 有在途 `ask` 时连续 2 次 Broker 查询失败：OMP 卡在送不到的 `ask` 上。没有在途 `ask` 时 Broker 失联不产生本状态，其余 `status` 照常返回并附 `broker_alive: false` | 按第 3.2 节 `broker_down` 行处置 |
| `provider_refusal` | `0` | `surface_tail` + `foreground_process` + `error_message` + `last_event_at` + `recent_tools`（`last_assistant_text` 置 `""`） | 上游触发安全策略拒绝（`customType == "provider_refusal"`） | **禁止在旧会话上重复敏感词做 `send` steer，也禁止覆盖原 `-a.md` prompt**；先 `tern-omp stop <BLOCK> --kill-session` 关闭旧会话，去敏改写规格新建 `-b.md` 后重启干净会话 |
| `assistant_error` | `0` | `surface_tail` + `foreground_process` + `error_message` + `last_event_at` + `recent_tools`（`last_assistant_text` 置 `""`） | 模型接口报错或 `toolResult` 中 `details.source == "assistant_stop_error"` 中断 | 检查 `error_message` 与 `surface_tail`：属瞬时网络/配额错误时写续跑文件 `tern-omp send` 重试；若 `error_message` 含安全拒绝特征，按 `provider_refusal` 流程去敏新建 `-b.md` 重开干净会话 |
| `blocked_ask` | `0` | `pending_asks` + `surface_tail` + `foreground_process` + `recent_tools` | 仅无 Broker 会话：检测到未决 `ask` toolCall 且 `not working` 或 `quiet_ms >= 5000` | 按第 4.2–4.4 节无 Broker 会话专用流程，用 `tern-omp answer <BLOCK> ...` 表单应答并校验 `ask_cleared: true` 后继续 `wait`；涉重大未决方向时上报 `@coordinator` |
| `exited` | `0` | `surface_tail` + `foreground_process` + `recent_tools` | `omp` 进程已退出（含崩溃或意外退回 shell，`exited` 为退出码） | 结合 `exited` 退出码与 `surface_tail` 查因；保留原 worktree，使用三级恢复 `--restore <omp_session_file>` 断点续跑 |
| `gone` | `0` | `recent_tools`（`surface_tail` 为空） | 连续 2 次 `tern inspect` 未找到该 block（窗格或会话已被关闭） | 核实磁盘 worktree 产物与 `omp_session_file`（可从 state 文件查看）；必要时按三级恢复新开会话 |
| `idle_after_work` | `0` | `surface_tail` + `foreground_process` + `recent_tools` | 观测到 `working == true` 后长时间回归空闲，但无 JSONL 终态（如 `--no-session`、空退出或 `async-result` 后未继续） | 执行 `tern-omp read <BLOCK>` 与检查磁盘改动；确认是否已停在待输入态或未收到本轮 prompt，按需 `send` 或验收 |
| `timeout` | `124` | `surface_tail` + `foreground_process` + `recent_tools` + `last_event_at` | 达到 `--timeout` 上限仍未满足判停条件（**绝不等于完成**） | 结合 `working`、`pending_jobs`（含 `agent`/`started_at`/`summary`）、`recent_tools`、`last_event_at` 与 `foreground_process` 判断：OMP 正在运行 `subagent_swarm`、构建或测试等健康长任务时直接续跑异步 `wait`（不干涉其内部执行）；仅确认目标偏离或前台进程真僵死时按三级恢复处置；**严禁盲目 `stop`** |
| `inspect_failed` | `2` | `error` + `recent_tools` | 连续 3 次调用 `tern inspect --json` 失败（daemon 异常或不可达） | 手动执行 `tern ls --json` 与 `tern inspect --json` 核查 Tern daemon 状态，恢复后用 `tern-omp status` 复核 |

### 2.2 `tern-omp status` 的 12 个 `state` 综合态

判定顺序：`gone` → `exited` → `broker_down` / `ask`（仅挂载 Broker 时）→ 其余各态。

| `state` | 判定条件 | 建议动作 |
|---|---|---|
| `gone` | `present == false` | 窗格已不存在，核对磁盘现场 |
| `exited` | `exited != null` | 读取 `surface_tail` 并按需 `--restore` |
| `broker_down` | 挂载 Broker、本次 Broker 查询失败且 JSONL 有在途 `ask`（`broker_alive: false`，附 `broker_error`）；没有在途 `ask` 时按其余各态判定，同样附 `broker_alive: false` | 按第 3.2 节 `broker_down` 行处置 |
| `ask` | 挂载 Broker 且 `broker_pending_asks` 非空 | 按 `broker_pending_asks[0]` 的 `ask_id` / `prompt` 写回复文件，后台 `tern-omp answer <askId> --file <reply.md> --then-wait <BLOCK>` |
| `blocked_ask` | 仅无 Broker 会话：存在未决 `ask` toolCall | 按第 4.2–4.4 节表单应答流程解除阻塞 |
| `working` | `working == true`（Broker 无待答 `ask`；无 Broker 会话为未触发 `blocked_ask`） | 正常运行中，继续异步 `wait` |
| `waiting_async` | `working == false` 但 `pending_jobs` 非空 | OMP 前台空闲但后台异步 job 仍在执行，保持等待或检查 `pending_jobs` 是否超时卡死 |
| `provider_refusal` | `working == false`、`pending_jobs` 为空且 `stop_error_kind == "provider_refusal"`（优先级高于 `idle`/`idle_done`） | 禁在原会话 steer；关闭旧会话，去敏新建 `-b.md` 重启干净会话 |
| `assistant_error` | `working == false`、`pending_jobs` 为空且 `stop_error_kind == "assistant_error"`（优先级高于 `idle`/`idle_done`） | 核查 `error_message`；瞬时错误可 `send` 重试，安全拒绝则按 `provider_refusal` 重开 |
| `idle_aborted` | `working == false` 且末尾 `stopReason == "aborted"` | 可能处于 TTSR 恢复间隙或被中断；观察数秒若仍静止，用 `send` 引导继续 |
| `idle_done` | `working == false`、`pending_jobs` 为空、无 `stop_error_kind`、越过 `baseline_users` 且末尾为终态 assistant 消息 | 可直接 `read` 并进入独立验收 |
| `idle` | 在线空闲且尚未越过 `baseline_users`（如 `--idle` 启动或冷启动） | 核对 prompt 是否已投递，必要时 `send` |

---

## 3. 三级恢复命令与常见故障排查

### 3.1 三级恢复标准操作

```bash
TERN_OMP="$HOME/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp"

# Level 1：Steer 纠偏（不打断上下文，优先使用）
# 先用 write_file 写入 /tmp/<run>/prompts/<task>-steer.md
"$TERN_OMP" send "$BLOCK" "/tmp/<run>/prompts/<task>-steer.md" --state-dir "/tmp/<run>/state"

# Level 2：Interrupt 仅用于中断确认卡死的前台工具进程（严禁用于打断健康运行的 subagent_swarm）
tern process "$BLOCK" --json
tern send "$BLOCK" keys Escape --json
# 若 Escape 无法打断卡死子进程，改发 Ctrl-c
tern send "$BLOCK" keys Ctrl-c --json
# 确认 tern-omp status 回到 idle / idle_aborted 后再 send 续跑指令

# Level 3：Restore 断点恢复（omp 进程崩溃或退出后保留原 worktree 续跑；默认同样拉起新的专属 Broker）
"$TERN_OMP" start \
  --name "<run>-<task>-r2" \
  --cwd "/abs/path/to/original-worktree" \
  --prompt-file "/tmp/<run>/prompts/<task>-resume.md" \
  --state-dir "/tmp/<run>/state" \
  -- --restore "/abs/path/to/omp_session_file.jsonl"
```

### 3.2 常见故障速查

| 故障现象 | 核实命令 | 处置方式 |
|---|---|---|
| **`start` 返回 `broker_fallback_reason: "omp_missing_afk_solver"`，或显式 `--broker-url` 启动后立即 `exited`（`unknown flag: --afk-solver`，exit 2）** | `omp --help \| grep afk-solver` | 当前 `omp` 不带 Broker 客户端（如本机 `omp/19.4.9`）。默认 `start` 已自动探测并回退非 Broker 模式，直接保留 `blocked_ask` + `tern-omp answer <BLOCK>` 表单应答闭环；若系显式传 `--broker-url` 导致 exit 2，请升级含 oh-my-omp/omp-ask-ng#71 客户端的 `omp` 或去掉 `--broker-url`（改默认自动回退或 `--no-broker`）。 |
| **`start` 失败，stderr JSON 带 `broker_cleanup`（exit 1）** | 查看 stderr JSON 的 `error` 与 `broker_cleanup` | `tern new session` 未成功，脚本已终止本次专属 Broker 并删除其 token/元数据/日志文件；按 `error` 修正 `--cwd`、Tern daemon 或 `--window` 后重新 `start`。 |
| **`wait` 返回 `broker_down`（`ok: false`，exit 2）或 `status` 显示 `state: "broker_down"`** | `tern-omp status <BLOCK> --state-dir <dir>` 看 `broker_alive`/`broker_error`；`curl -s <broker_url>/v1/health`（外部 Broker 加 `-H "Authorization: Bearer $(cat <token-file>)"`）；`ps -p <broker_pid> -o pid,command` | `broker_down` 只在 Broker 失联且 JSONL 有在途 `ask` 时出现：OMP 卡在一个送不到看护方的 `ask` 上，专属 Broker 不会自动重启。读 `pending_asks`（在途 `ask` 的内容）、`surface_tail` 与 `foreground_process` 后，`tern-omp stop <BLOCK> --kill-session`（必要时 `--force`）并用新 `start`（续跑用 `-- --restore <omp_session_file>`）重开；外部 Broker 先恢复其进程、网络或 token，再 `tern-omp status` 复核；仍无法恢复时改用 `start --no-broker` 兜底。Broker 失联但没有在途 `ask` 时，`wait` 照常返回 `done` 等终态并附 `broker_alive: false`，收尾时按上述方式重开或 `stop`。 |
| **`stop` 后核对无孤儿 Broker 与 token 文件** | 检查 `stop` 回执 `broker`；`ls <state-dir>`；`ps -ax -o pid,command \| grep 'tern-omp broker'` | 专属 Broker 回执应为 `broker.action` ∈ `shutdown`/`killed`/`already_gone`、`alive: false` 且 `files_removed: true`；`<state-dir>` 中不再剩该会话的 `<name>-<hex>.token`、`<name>-<hex>.broker.json`、`<name>-<hex>.broker.log` 与 `<block>.json`，`ps` 无对应 `tern-omp broker` 进程。`files_removed: false` 或残留进程时，确认该 pid 的命令行含本会话的 `--state-file <name>-<hex>.broker.json` 后 `kill <pid>` 并删除残留文件。外部 Broker 回执为 `broker.action: "detached"`，按设计不停。 |
| **跨机/外部 Broker 返回 401** | `curl -s -H "Authorization: Bearer $(cat <token-file>)" <broker_url>/v1/health` | 启用 token 的 Broker 对全部端点校验 Bearer，token 不一致即 401（`start --broker-url` 探活失败不会启动 omp，`answer` 报错 exit 1，`wait` 计为 Broker 查询失败）。核对 `tern-omp broker --token-file`/`--token-env` 与 `start --broker-token-file`（注入 omp 的 `OMP_AFK_SOLVER_TOKEN_FILE`）、`answer --broker-token-file` 指向同一 token 内容，修正后重新 `start`。 |
| **`answer <askId>` 报错（exit 1）** | 查看 stderr JSON 的 `error`；定位或提交失败时另有 `ask_id`，Broker 拒绝或不可达时另有 `broker_url`、`http_status` | `404`：该 Broker 不认识此 `askId`（核对 `--block`/`--state-dir`/`--broker-url`）；`409`：该 `ask` 已答复或已取消，`tern-omp status <BLOCK>` 看 `broker_pending_asks` 取最新 `ask_id`；回复文件缺失、为空或不是 UTF-8，`--file` 与 `--reply` 同给，与 `--option`、`--verify-timeout` 等表单参数混用，均在联系 Broker 前直接拒绝，stderr 只有 `error`。 |
| **`answer <BLOCK> --option …` 报 `receives its asks through the HTTP broker`（exit 1）** | `tern-omp status <BLOCK>` 看 `broker_url` 与 `broker_pending_asks` | 该会话挂载了 Broker，`ask` 只经 Broker 应答，表单键位不会发出。取 `broker_pending_asks[0].ask_id` 写回复文件，后台 `tern-omp answer <askId> --file <reply.md> --then-wait <BLOCK>`。 |
| **后台 `subagent_swarm` 或异步作业长时间运行**（`working: true` 或 `waiting_async` 且 `pending_jobs` 非空） | `tern-omp status <BLOCK>` 与 `tern-omp read <BLOCK>` | 查看 `pending_jobs` 中的 `toolName`/`jobId`/`agent`/`started_at`/`summary` 与 `last_event_at`、`surface_tail`。`subagent_swarm` 编排器与长构建/测试运行十余分钟至数十分钟属常态，OMP 会在子代理完成后经 `async-result` 自动唤醒收口；直接继续后台 `tern-omp wait` 耐心观测，**不干涉、不打断、不要求 OMP 取消其内部子代理**。 |
| **`--restore` 恢复曾含后台作业的历史会话** | `tern-omp status <BLOCK>` | `tern-omp` 自动以 `session_exit` / `session_activation` 清空前序进程已失效的旧 `pending_jobs`，并追踪本次恢复产生的顶层 `subagent_reactivation`；待恢复的子代理以 `fleet-receipt` / `async-result` 结算且主代理产出终态回复后正常判 `done`。 |
| **Worktree 切换导致会话文件路径变更** | `tern-omp status <BLOCK>` 核对最新 `omp_session_file` | `tern-omp` 每次自动从 `tern inspect --json` 重读最新路径，无需手动干预；手工排查时以最新 `omp_session_file` 为准，勿读启动时的旧路径。 |
| **进程疑似卡死或内存异常飙升** | `tern process <BLOCK> --json` 拿到 `foreground.pid`，再执行 `ps -o pid,ppid,rss,etime,state,command -p <PID>` | 核对前台进程是否为 `omp` 本身或卡死的测试子进程（如单测/编译器）；若子进程僵尸或内存超限，先执行二级中断（`Ctrl-c`）再令 OMP 限流重跑，不要直接强杀整个会话丢失上下文。 |
| **`stop` 被拒绝（`refusing to stop active omp pane`）** | `tern-omp status <BLOCK>` | 说明 `working == true` 或 `pending_jobs` 仍有后台作业在跑。先确认是否真需终止；仅在明确放弃或确认死锁时才加 `--force`。 |
| **冷启动刚 `start` 完立刻 `status` 显示 `session_file_exists: false`** | 正常现象，无需处理 | `omp` 尚未完成首轮 JSONL 落盘；直接启动后台 `tern-omp wait` 即可，等待器会自动容忍冷启动并在落盘后接管判停。 |
| **误用 `tern session kill` 导致僵尸会话泄漏** | `tern ls --json` 核对残留会话与 `tern-omp stop` 回执 | `tern session kill` 是静默无效命令（`tern` 按 `[DIR]` 处理并 exit 0），也不会回收专属 Broker。一律用 `tern-omp stop <BLOCK> --kill-session --state-dir <dir>` 并核验返回 `{"ok": true}` 与 `broker` 回执；兜底命令为 `tern kill session <session_id>`，之后按上文核对无孤儿 Broker。 |
| **`state_file_found: false`（漏传 `--state-dir`）** | 检查 `wait` / `stop` 输出 JSON 的 `state_file_found` | 若自定义了 `--state-dir` 却在后续 `wait` / `answer` / `stop` 漏传，会导致 `baseline_users` 退化为 `0`、无法解析 `session_id`、找不到会话所挂 Broker，`stop` 也无法回收专属 Broker。补齐一致的 `--state-dir` 参数即可。 |
| **Coordinator `schedule` 报 `conflicting early termination condition "any"`** | `manage_task{action: "list"}` | 同轮被 Stop Hook 唤醒时原 `TimerCondition: "any"` 兜底定时器可能仍在运行。重设新定时器前必须先用 `manage_task{action: "kill", TaskId: ...}` 取消旧定时器。 |
| **同名 Session 冲突导致清理误杀** | 始终使用 state 文件与 `--kill-session` | `tern new session` 允许重名，`tern-omp start` 已保存精确数值 `block` 与 `session_id`。清理时优先 `tern-omp stop <BLOCK>`（调 `tern close <BLOCK>`）或 `tern-omp stop <BLOCK> --kill-session`（按精确 `session_id` 调用 `tern kill session`），切勿手敲 `tern kill session <易重名标题>`。 |

---

## 4. `ask` 应答协议

### 4.1 HTTP Broker 主流程

1. `tern-omp start` 默认先执行无副作用的 `omp --help` 能力探测：若包含 `--afk-solver`，在 `127.0.0.1:0` 拉起专属 Broker，token 写入 `<state-dir>/<name>-<8位hex>.token`（0600），元数据 `<name>-<hex>.broker.json`、日志 `<name>-<hex>.broker.log`；`GET /v1/health` 探活通过后执行 `tern new session <name> --cwd <dir> --keep-open --json -- env -u OMP_AFK_SOLVER_TOKEN OMP_AFK_SOLVER_TOKEN_FILE=<token-file> omp --no-title --afk-solver http://127.0.0.1:<port> [omp-args] [@<abs_prompt>]`（`env -u` 去掉窗格可能继承的 `OMP_AFK_SOLVER_TOKEN`：它优先于 token 文件，会让专属 Broker 返回 401）。`start` 在 Broker 拉起后失败、抛异常或被 `SIGINT`/`SIGTERM`/`SIGHUP` 中断时，终止该 Broker 并删除其 token/元数据/日志文件；成功时`<state-dir>/<block>.json` 记录 `broker:{url, owned, pid, token_file, state_file, log_file}`，返回 JSON 额外含 `broker_url`、`broker_pid`、`broker_owned`、`broker_token_file`。若当前 `omp --help` 尚不含 `--afk-solver`，则自动回退非 Broker 模式（不拉起 Broker、不传 `--afk-solver`、state 无 `broker`），返回 JSON 标注 `broker_fallback_reason: "omp_missing_afk_solver"`。
2. OMP 调用 `ask` 时向 Broker `POST /v1/asks` 提交 `{protocolVersion:1, sessionId, askId, cwd, objective?, prompt}` 并保持 SSE 连接等待答复。
3. 后台 `tern-omp wait` 在每个轮询间隔内长轮询 `GET /v1/pending?wait=`，有待答 `ask` 立即以 `status: "ask"` 返回 `ask_id`、`session_id`、`cwd`、`objective`、`prompt`、`received_at`、`pending_count`（`GET /v1/pending` 返回该 Broker 的全部待答，不按会话过滤）。
4. 看护方读 `prompt`，`write_file` 写 `/tmp/<run>/replies/<askId>.md`，再用后台 `run_command` 执行 `tern-omp answer <askId> --file <reply.md> --then-wait <BLOCK>`（`WaitMsBeforeAsync: 500`，`NotificationTimeoutSeconds` 与 `wait` 相同：`--timeout 1200` 配 `1500`，`--timeout 1800` 配 `2100`）。
5. Broker 把答复经 SSE `event: answer` 推回 OMP，OMP 继续工作；`answer --then-wait` 进入与 `wait` 相同的循环，下次唤醒时再按 `status` 分流，形成收到就醒、答完接着等的闭环。

外部或跨机 Broker：每个会话在远端独立常驻一个 `tern-omp broker --listen <host:port> --token-file <PATH>` 实例，再以 `tern-omp start ... --broker-url <url> --broker-token-file <file>` 挂载（先带 Bearer 探活 `GET /v1/health`，通过才启动 omp，token 文件经 `OMP_AFK_SOLVER_TOKEN_FILE` 注入；state 记 `owned: false`，`stop` 不停它）。若多个会话共用同一 Broker，`wait`/`status` 会报出其它会话的 `ask`，须按 `cwd` 甄别，只答本会话的 `ask`（`ask` 里的 `session_id` 是 OMP 会话 id，不是 `start` 返回的 Tern 会话 id）。

`--no-broker` 与 `--broker-url` 不可同时给出（`start` 直接报错）。`--no-broker` 以 `omp --no-title [omp-args] [@<abs_prompt>]` 启动，返回 JSON 不含 `broker_*` 字段，`ask` 走第 4.2–4.4 节表单流程。

`tern-omp stop` 先停 OMP（`tern close <block>` 或 `--kill-session`），再停专属 Broker（`POST /v1/shutdown`，进程未退出时按命令行中的 `--state-file` 确认 pid 是本会话的 Broker 后 `SIGTERM`/`SIGKILL`），并删除其 token/元数据/日志与 `<block>.json`；回执附 `broker: {action: "shutdown"|"killed"|"already_gone", url, pid, alive, files_removed}`，`files_removed` 表示这些 Broker 文件是否都已不存在。外部 Broker 回执为 `broker: {action: "detached", url}`，不停。

`tern-omp broker` 签名：`tern-omp broker --listen <host:port> [--token-env <VAR> | --token-file <PATH>] [--state-file <PATH>] [--keepalive 15]`。`--listen` 端口 `0` 自动选空闲端口，IPv6 写 `[ipv6]:port`；监听非回环地址（非 `127.0.0.1`/`localhost`/`::1`）且未给 token 时拒绝启动（exit 2）。启动后 stdout 打印 `{ok, broker:"tern-omp", protocolVersion:1, url, host, port, pid, auth, started_at}`，`--state-file` 写入同内容（0600）并在退出时删除；`SIGTERM`/`SIGINT` 或 `POST /v1/shutdown` 优雅停机。启用 token 时全部端点校验 `Authorization: Bearer <token>`，不符返回 401。

| 端点 | 调用方 | 行为 |
|---|---|---|
| `GET /v1/health` | `start` 探活、排障 | 返回 `{ok:true, protocolVersion:1, broker:"tern-omp"}` |
| `POST /v1/asks` | OMP（`--afk-solver`） | 请求体 `{protocolVersion:1, sessionId, askId, cwd, objective?, prompt}`，按 `askId` 幂等入队；返回 200 `text/event-stream`，每 `--keepalive` 秒发 `: keepalive`，答复到达发 `event: answer`（`{answer}`），取消发 `event: cancelled`（`{reason}`），Broker 停机发 `event: error`。同一 `askId` 重复提交：仍待答则附着到原条目，已答直接推 `answer`，已取消直接推 `cancelled` |
| `GET /v1/asks/:id` | 排障、`answer` 扫描定位 | 返回该 `ask` 状态 `pending`/`answered`/`cancelled`，未知 `askId` 返回 404 |
| `DELETE /v1/asks/:id` | OMP 撤回 | 幂等取消该 `ask` |
| `GET /v1/pending[?wait=<秒>]` | `wait` / `status` / `read` | 列出待答 `ask`；`wait` 参数（`<= 60` 秒）开启长轮询，新 `ask` 到达即返回 |
| `POST /v1/asks/:id/answer` | `tern-omp answer <askId>` | 请求体 `{answer}`；未知 `askId` 返回 404，已答复或已取消返回 409 |
| `POST /v1/shutdown` | `tern-omp stop`、运维 | 优雅停机 |

`tern-omp answer` 的 Broker 模式（出现 `--file` 或 `--reply` 即进入）：

```text
tern-omp answer <askId> (--file <reply.md> | --reply <text>) [--block <block> | --broker-url <url> [--broker-token-file <file>]] [--then-wait <block>] [--timeout 1200] [--interval 5] [--settle 2] [--max-chars 12000] [--surface-lines 80] [--state-dir /tmp/tern-omp-state] [--window <key>]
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
  --then-wait "$BLOCK" --timeout 1800 --state-dir /tmp/<run>/state
```

返回：无 `--then-wait` 时输出 `{ok:true, mode:"broker", ask_id, status:"answered", broker_url}`；有 `--then-wait` 时输出、诊断字段与退出码同 `wait`（第 2.1 节），另附 `answered_ask_id`。失败时向 stderr 输出 JSON 并 exit 1，处置见第 3.2 节：Broker 定位失败含 `ask_id`；Broker 拒绝（404、409、401）或不可达时另含 `broker_url`、`http_status`；回复文件缺失、为空或不是 UTF-8，`--file` 与 `--reply` 同给，混用 `--option`、`--verify-timeout` 等表单参数时只有 `error`。

### 4.2 `ask` 表单渲染（仅无 Broker 会话）

以下第 4.2–4.4 节仅适用于无 Broker 会话（state 中没有 `broker` 记录，如 `tern-omp start --no-broker` 启动的会话）：此时 `ask` 不经 Broker，而在 Tern 原生 surface 中渲染为 TUI 卡片，`wait` 以 `blocked_ask` 返回。挂载 Broker 的会话用表单模式会被直接拒绝。

OMP 在 Tern 原生 surface 中通过 `@oh-my-pi/pi-coding-agent` 的 `HtmlFormDialog` / `HtmlFormModel` 渲染 `ask` 表单（`omp-ask-more` 将 `questions[]` 编译为无预选 `<input type="radio">` 组，`<form>` 至少 2 个选项且未自带 `Other` 时自动追加 `Other…` 自由文本行；原生 `ask` 还支持 `<input type="checkbox">` 多选、`<select>` 下拉、`<input>`/`<textarea>` 文本框与多问题表单）。

### 4.3 `HtmlFormModel` 真实键位真相（Tern 原生 surface，仅无 Broker 会话）

- **焦点初始位置**：打开第 1 个可达字段；单选/多选若有预选（`checked`）落在首个预选项，否则落在第 1 项（索引 0；`omp-ask-more` 永远不预选，恒从第 1 项开始）。在 Tern 原生 surface 中箭头键不触发滚动，严格按行步进。
- **行内移动**：`Down` / `Up` 在启用的选项行 `[0 .. N-1]` 与末尾 `Other…` 行（索引 `N`）间逐行移动；单选 `<select>` 用 `Right` / `Left` 切项。
- **选择与提交**：
  - 单选（radio）：`Return` 选中当前高亮项并前推（单问题表单直接提交，多问题表单跳至下一题，最后一题后落到 `Submit` 行）；`Space` 仅选中不前推。
  - 多选（checkbox）：`Space` 切换当前高亮项勾选态（不前推）；至少勾选一项后按 `Return` 前推/提交。
  - `Other…` 自由文本行：移至索引 `N` 后内联输入框立即激活，通过 `tern send <BLOCK> paste "<text>"` 写入（绕过 Vim 模式且无编码/引号转义风险），随后 `Return` 确认并前推/提交。
  - 选项附注（Note）：在非 `Other` 选项行按 `n`（下拉 `<select>` 按 `Alt-n`）打开附注框 → `paste "<note>"` → `Return` 保存附注并停回原选项行，再按 `Return`（单选）或 `Space`（多选）确认该项。
  - 文本/多行输入框：焦点进入即激活，`paste "<text>"` 后 `Return` 前推/提交。
  - 多问题终审提交：回答完所有问题后焦点落在 `Submit` 行，再发 1 次 `Return` 完成整表提交（`Escape` 仅把焦点退回 composer，不直接提交）。

### 4.4 `tern-omp answer <BLOCK>` 表单模式（仅无 Broker 会话）

不带 `--file` / `--reply` 时 `answer` 为表单模式，签名：`tern-omp answer <block> [--option <1-based|label>]... [--other <text>] [--text <text>] [--note <text>] [--answers-json <json>|--answers-file <file>] [--tool-call-id <id>] [--verify-timeout 5] [--no-verify] [--dry-run] [--force] [--state-dir /tmp/tern-omp-state] [--window <key>]`。它内置 `blocked_ask` 与可读性评审门禁校验（`working == true` 且刚发起 `ask` 时可能处于 `omp-ask-more` 可读性评审阶段，未落稳态会被拦截，`--force` 放行）、1-based 序号或标签匹配、按上述协议生成确定性按键/粘贴序列，并在发送后轮询 JSONL 确认 `ask` `toolResult` 落盘（`--verify-timeout` 默认 5s）：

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
