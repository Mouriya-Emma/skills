# OMP JSONL 双权威源状态机与三级恢复速查

本文档配合 `skills/agy/tern-omp-lead/SKILL.md` 与 `scripts/tern-omp` 使用，详述双权威源判停机制、全部返回码处置动作及常见异常排障命令。

---

## 1. 双权威源状态机

`tern-omp` 同时读取 **Tern Session Daemon 实时状态** 与 **OMP 会话 JSONL 日志**，互为校核，避免单一信号误判。

### 1.1 权威源 A：`tern inspect --json`

`tern inspect --json` 不接受位置参数，其 `panes[]` 中每个 pane 包含以下核心字段：

| 字段 | 类型 | 含义与判停作用 |
|---|---|---|
| `pane` | integer | 唯一块 ID（后续 `send` / `capture` / `process` / `close` 均使用精确 ID） |
| `working` | boolean | OMP 当前是否处于活跃推理/工具执行轮次；`true` 时即便 `quiet_ms` 高达数十秒也绝不能判停 |
| `quiet_ms` | integer | PTY 距上次输出的静默毫秒数；仅用于辅助识别 `ask` 卡片挂起（`>= 5000`），绝不单独判停 |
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
| `{"type":"message","message":{"role":"assistant","stopReason":"toolUse","content":[...]}}` | 助手正在调用工具，轮次未结束 | `last_role = "assistant"`，`last_stop_reason = "toolUse"`；清空 `stop_error_kind` 与 `error_message`；记录 `type=="toolCall"` 的 `{name, id}` 到 `recent_tools`；若 `name == "ask"`，将该 `id` 加入未决 `open_asks` |
| `{"type":"message","message":{"role":"assistant","stopReason":"aborted",...}}` | TTSR 规则触发中断或用户手动中断 | `last_stop_reason = "aborted"`，清空 `stop_error_kind` 与 `error_message`。TTSR 触发后 OMP 会立即注入规则并继续下一轮，**绝不计入完成态**，也不归入 `idle_after_work` |
| `{"type":"message","message":{"role":"toolResult","toolCallId":...,"details":{"async":{"state":"running",...}}}}` | 工具结果落盘或以异步后台 job 方式挂起运行（如长 `bash`、`ghc-land`、`subagent_swarm`） | `last_role = "toolResult"`，**立即清空 `last_stop_reason = None`**（防上一条 `toolUse` 残留）；若匹配 `open_asks` 则消除 `ask` 阻塞；若 `details.async.state == "running"`，将 `toolCallId` 登记入 `pending_jobs` |
| `{"type":"message","message":{"role":"toolResult","details":{"source":"assistant_stop_error","upstreamError":...}}}` | 上游模型异常终止被 OMP 包装成 `toolResult` 回写 | 提取 `details.upstreamError`（缺失时回退取 `content` 文本）写入 `error_message`；若尚未标 `provider_refusal`，设 `stop_error_kind = "assistant_error"` |
| `{"type":"custom","customType":"provider_refusal","data":{"errorMessage":...,"recordedAt":...}}` | 上游供应商安全策略拒绝 | 设 `stop_error_kind = "provider_refusal"`，记录 `data.errorMessage`（缺省为 `"provider_refusal"`）到 `error_message` |
| `{"type":"custom","customType":"job_result","data":{"toolCallId":...}}` | 后台异步作业完结回传 | 按 `toolCallId`（或 `jobId`）从 `pending_jobs` 销账；OMP 随后继续下一轮汇总 |

解析每条 JSONL 记录时同步提取 `timestamp`（缺失时取 `data.recordedAt` 或 `message.timestamp`）更新 `last_event_at`，用于观测会话最近活跃时间。

### 1.3 四重判停与异常早退公式

当 `exited == null` 且未触发 `blocked_ask` 时：

- **异常早退（优先级高于 `done` / `idle`）**：若 `working == false`、`len(pending_jobs) == 0`、`stop_error_kind` 非空（`"provider_refusal"` 或 `"assistant_error"`）且满足 `user_count > baseline_users` 或 `seen_work`，连续稳定 `>= settle` 次立即以 `status = stop_error_kind` 早退（exit 0），输出附带 `error_message`、`last_event_at`、`recent_tools`、`surface_tail` 与 `foreground_process`，并将 `last_assistant_text` 强制置为 `""` 防止上一轮旧文本伪装成当前结果。
- **正常完成**：以下 **4 条全部成立** 且连续稳定 `>= settle`（默认 2）次后返回 `done`（若 `last_stop_reason == "error"` 则返回 `assistant_error`）：

1. `working == false`（连续稳定 `>= settle` 次）
2. `user_count > baseline_users`（本轮派发已真实进入会话）
3. `last_role == "assistant"` 且 `last_stop_reason in {"stop", "length", "error"}`（排除 `toolUse` 与 `aborted`）
4. `len(pending_jobs) == 0`（所有 `details.async.state == "running"` 均已收到 `job_result`）

### 1.4 通用观测字段

| 字段 | 出现子命令 | 含义与排障用途 |
|---|---|---|
| `error_message` | `wait` / `status` / `read` | 最近一次 `provider_refusal`、`assistant_stop_error` 或 `stopReason == "error"` 的上游错误信息，无错时为 `null` |
| `last_event_at` | `wait` / `status` / `read` | JSONL 最新一条带时间戳事件的时间（取 `timestamp` / `data.recordedAt`），区分刚有推进还是长时间停滞 |
| `state_file_found` | `wait` / `stop` | 布尔值，指示 `--state-dir/<block>.json` 是否存在；为 `false` 时通常意味着漏传了正确的 `--state-dir` |
| `recent_tools` | `read`；`wait`（非 `done` 或 `pending_jobs` 非空时） | 最近 5 次 `toolCall` 的 `{name, id}`，便于在 `timeout` 时一眼区分"等待已知后台 bash job"与"真卡死" |

---

## 2. `tern-omp` 返回状态与标准处置矩阵

### 2.1 `tern-omp wait` 的 9 个 `status` 返回值

| `status` | 退出码 | 自动附带诊断 | 含义 | 标准处置动作 |
|---|---|---|---|---|
| `done` | `0` | 仅在 `last_assistant_text` 为空时附带（`pending_jobs` 非空时附带 `recent_tools`） | 四重判停通过，OMP 正常结束本轮 | 读取 `last_assistant_text`，**亲自在目标 worktree/环境实跑独立验收**；通过后 `tern-omp stop <BLOCK> --kill-session` 并核验 `{"ok": true}` |
| `provider_refusal` | `0` | `surface_tail` + `foreground_process` + `error_message` + `last_event_at` + `recent_tools`（`last_assistant_text` 置 `""`） | 上游触发安全策略拒绝（`customType == "provider_refusal"`） | **禁止在旧会话上重复敏感词做 `send` steer，也禁止覆盖原 `-a.md` prompt**；先 `tern-omp stop <BLOCK> --kill-session` 关闭旧会话，去敏改写规格新建 `-b.md` 后重启干净会话 |
| `assistant_error` | `0` | `surface_tail` + `foreground_process` + `error_message` + `last_event_at` + `recent_tools`（`last_assistant_text` 置 `""`） | 模型接口报错或 `toolResult` 中 `details.source == "assistant_stop_error"` 中断 | 检查 `error_message` 与 `surface_tail`：属瞬时网络/配额错误时写续跑文件 `tern-omp send` 重试；若 `error_message` 含安全拒绝特征，按 `provider_refusal` 流程去敏新建 `-b.md` 重开干净会话 |
| `blocked_ask` | `0` | `surface_tail` + `foreground_process` + `recent_tools` | 检测到未决 `ask` toolCall 且 `not working` 或 `quiet_ms >= 5000` | 读取 `surface_tail` 确认提问内容；若可在既定边界内拍板，先发 `Escape` 或用 `tern-omp send` 回复明确决定并重申禁 `ask`；若涉重大架构决策，上报 `@coordinator` |
| `exited` | `0` | `surface_tail` + `foreground_process` + `recent_tools` | `omp` 进程已退出（含崩溃或意外退回 shell，`exited` 为退出码） | 结合 `exited` 退出码与 `surface_tail` 查因；保留原 worktree，使用三级恢复 `--restore <omp_session_file>` 断点续跑 |
| `gone` | `0` | `recent_tools`（`surface_tail` 为空） | 连续 2 次 `tern inspect` 未找到该 block（窗格或会话已被关闭） | 核实磁盘 worktree 产物与 `omp_session_file`（可从 state 文件查看）；必要时按三级恢复新开会话 |
| `idle_after_work` | `0` | `surface_tail` + `foreground_process` + `recent_tools` | 观测到 `working == true` 后长时间回归空闲，但无 JSONL 终态（如 `--no-session` 或空退出） | 执行 `tern-omp read <BLOCK>` 与检查磁盘改动；确认是否已停在待输入态或未收到本轮 prompt，按需 `send` 或验收 |
| `timeout` | `124` | `surface_tail` + `foreground_process` + `recent_tools` + `last_event_at` | 达到 `--timeout` 上限仍未满足判停条件（**绝不等于完成**） | 结合 `working`、`pending_jobs`、`recent_tools`、`last_event_at` 与 `foreground_process` 区分健康推进与真卡死：仍在健康推进则重新后台 `wait`；卡在长子代理或跑偏则写文件 `send` 纠偏；**严禁盲目 `stop`** |
| `inspect_failed` | `2` | `error` + `recent_tools` | 连续 3 次调用 `tern inspect --json` 失败（daemon 异常或不可达） | 手动执行 `tern ls --json` 与 `tern inspect --json` 核查 Tern daemon 状态，恢复后用 `tern-omp status` 复核 |

### 2.2 `tern-omp status` 的 10 个 `state` 综合态

| `state` | 判定条件 | 建议动作 |
|---|---|---|
| `working` | `working == true` 且未触发 `blocked_ask` | 正常运行中，继续异步 `wait` |
| `waiting_async` | `working == false` 但 `pending_jobs` 非空 | OMP 前台空闲但后台异步 job 仍在执行，保持等待或检查 `pending_jobs` 是否超时卡死 |
| `blocked_ask` | 存在未决 `ask` toolCall | 立即按 `blocked_ask` 流程解除阻塞 |
| `provider_refusal` | `working == false`、`pending_jobs` 为空且 `stop_error_kind == "provider_refusal"`（优先级高于 `idle`/`idle_done`） | 禁在原会话 steer；关闭旧会话，去敏新建 `-b.md` 重启干净会话 |
| `assistant_error` | `working == false`、`pending_jobs` 为空且 `stop_error_kind == "assistant_error"`（优先级高于 `idle`/`idle_done`） | 核查 `error_message`；瞬时错误可 `send` 重试，安全拒绝则按 `provider_refusal` 重开 |
| `idle_done` | `working == false`、`pending_jobs` 为空、无 `stop_error_kind`、越过 `baseline_users` 且末尾为终态 assistant 消息 | 可直接 `read` 并进入独立验收 |
| `idle_aborted` | `working == false` 且末尾 `stopReason == "aborted"` | 可能处于 TTSR 恢复间隙或被中断；观察数秒若仍静止，用 `send` 引导继续 |
| `idle` | 在线空闲且尚未越过 `baseline_users`（如 `--idle` 启动或冷启动） | 核对 prompt 是否已投递，必要时 `send` |
| `exited` | `exited != null` | 读取 `surface_tail` 并按需 `--restore` |
| `gone` | `present == false` | 窗格已不存在，核对磁盘现场 |

---

## 3. 三级恢复命令与常见故障排查

### 3.1 三级恢复标准操作

```bash
TERN_OMP="$HOME/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp"

# Level 1：Steer 纠偏（不打断上下文，优先使用）
# 先用 write_file 写入 /tmp/<run>/prompts/<task>-steer.md
"$TERN_OMP" send "$BLOCK" "/tmp/<run>/prompts/<task>-steer.md" --state-dir "/tmp/<run>/state"

# Level 2：Interrupt 中断卡死的前台工具或长子代理
tern process "$BLOCK" --json
tern send "$BLOCK" keys Escape --json
# 若 Escape 无法打断卡死子进程，改发 Ctrl-c
tern send "$BLOCK" keys Ctrl-c --json
# 确认 tern-omp status 回到 idle / idle_aborted 后再 send 续跑指令

# Level 3：Restore 断点恢复（omp 进程崩溃或退出后保留原 worktree 续跑）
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
| **嵌套后台 job 长时间运行**（`working: false` 但 `pending_jobs` 非空） | `tern-omp status <BLOCK>` 与 `tern-omp read <BLOCK>` | 查看 `pending_jobs` 中的 `toolName`/`jobId` 与 `surface_tail` 进度。正常长构建/测试继续 `wait`；若内部 `subagent_swarm` 久无进展，先写纠偏文件 `tern-omp send` 要求取消慢子代理并直接在本会话完成收口。 |
| **Worktree 切换导致会话文件路径变更** | `tern-omp status <BLOCK>` 核对最新 `omp_session_file` | `tern-omp` 每次自动从 `tern inspect --json` 重读最新路径，无需手动干预；手工排查时以最新 `omp_session_file` 为准，勿读启动时的旧路径。 |
| **进程疑似卡死或内存异常飙升** | `tern process <BLOCK> --json` 拿到 `foreground.pid`，再执行 `ps -o pid,ppid,rss,etime,state,command -p <PID>` | 核对前台进程是否为 `omp` 本身或卡死的测试子进程（如单测/编译器）；若子进程僵尸或内存超限，先执行二级中断（`Ctrl-c`）再令 OMP 限流重跑，不要直接强杀整个会话丢失上下文。 |
| **`stop` 被拒绝（`refusing to stop active omp pane`）** | `tern-omp status <BLOCK>` | 说明 `working == true` 或 `pending_jobs` 仍有后台作业在跑。先确认是否真需终止；仅在明确放弃或确认死锁时才加 `--force`。 |
| **冷启动刚 `start` 完立刻 `status` 显示 `session_file_exists: false`** | 正常现象，无需处理 | `omp` 尚未完成首轮 JSONL 落盘；直接启动后台 `tern-omp wait` 即可，等待器会自动容忍冷启动并在落盘后接管判停。 |
| **误用 `tern session kill` 导致僵尸会话泄漏** | `tern ls --json` 核对残留会话与 `tern-omp stop` 回执 | `tern session kill` 是静默无效命令（`tern` 按 `[DIR]` 处理并 exit 0）。一律用 `tern-omp stop <BLOCK> --kill-session --state-dir <dir>` 并核验返回 `{"ok": true}`；兜底命令为 `tern kill session <session_id>`。 |
| **`state_file_found: false`（漏传 `--state-dir`）** | 检查 `wait` / `stop` 输出 JSON 的 `state_file_found` | 若自定义了 `--state-dir` 却在后续 `wait` / `stop` 漏传，会导致 `baseline_users` 退化为 `0` 或无法解析 `session_id`。补齐一致的 `--state-dir` 参数即可。 |
| **Coordinator `schedule` 报 `conflicting early termination condition "any"`** | `manage_task{action: "list"}` | 同轮被 Stop Hook 唤醒时原 `TimerCondition: "any"` 兜底定时器可能仍在运行。重设新定时器前必须先用 `manage_task{action: "kill", TaskId: ...}` 取消旧定时器。 |
| **同名 Session 冲突导致清理误杀** | 始终使用 state 文件与 `--kill-session` | `tern new session` 允许重名，`tern-omp start` 已保存精确数值 `block` 与 `session_id`。清理时优先 `tern-omp stop <BLOCK>`（调 `tern close <BLOCK>`）或 `tern-omp stop <BLOCK> --kill-session`（按精确 `session_id` 调用 `tern kill session`），切勿手敲 `tern kill session <易重名标题>`。 |
