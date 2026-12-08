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
| `{"type":"message","message":{"role":"user",...}}` | 新一轮用户输入已落盘 | `user_count += 1`，`last_role = "user"`，清空上一轮 `last_stop_reason` 与未决 `ask` |
| `{"type":"message","message":{"role":"assistant","stopReason":"stop"\|"length"\|"error","content":[...]}}` | 助手本轮正常收尾、达长度上限或模型接口报错 | `last_role = "assistant"`，`last_stop_reason` 记录终态；抽取 `content` 中 `type=="text"` 作为 `last_assistant_text`；`stopReason=="error"` 时同步记录 `errorMessage` |
| `{"type":"message","message":{"role":"assistant","stopReason":"toolUse","content":[...]}}` | 助手正在调用工具，轮次未结束 | `last_role = "assistant"`，`last_stop_reason = "toolUse"`；记录 `type=="toolCall"` 的 `{name, id}` 到 `recent_tools`；若 `name == "ask"`，将该 `id` 加入未决 `open_asks` |
| `{"type":"message","message":{"role":"assistant","stopReason":"aborted",...}}` | TTSR 规则触发中断或用户手动中断 | `last_stop_reason = "aborted"`。TTSR 触发后 OMP 会立即注入规则并继续下一轮，**绝不计入完成态**，也不归入 `idle_after_work` |
| `{"type":"message","message":{"role":"toolResult","toolCallId":...,"details":{"async":{"state":"running",...}}}}` | 工具以异步后台 job 方式挂起运行（如长 `bash`、`ghc-land`、`subagent_swarm`） | `last_role = "toolResult"`；若匹配 `open_asks` 则消除 `ask` 阻塞；若 `details.async.state == "running"`，将 `toolCallId` 登记入 `pending_jobs` |
| `{"type":"custom","customType":"job_result","data":{"toolCallId":...}}` | 后台异步作业完结回传 | 按 `toolCallId`（或 `jobId`）从 `pending_jobs` 销账；OMP 随后继续下一轮汇总 |

### 1.3 四重判停公式

当 `exited == null` 且未触发 `blocked_ask` 时，`tern-omp wait` 仅在以下 **4 条全部成立** 且连续稳定 `>= settle`（默认 2）次后返回 `done`（若 `last_stop_reason == "error"` 则返回 `assistant_error`）：

1. `working == false`（连续稳定 `>= settle` 次）
2. `user_count > baseline_users`（本轮派发已真实进入会话）
3. `last_role == "assistant"` 且 `last_stop_reason in {"stop", "length", "error"}`（排除 `toolUse` 与 `aborted`）
4. `len(pending_jobs) == 0`（所有 `details.async.state == "running"` 均已收到 `job_result`）

---

## 2. `tern-omp` 返回状态与标准处置矩阵

### 2.1 `tern-omp wait` 的 8 个 `status` 返回值

| `status` | 退出码 | 自动附带诊断 | 含义 | 标准处置动作 |
|---|---|---|---|---|
| `done` | `0` | 仅在 `last_assistant_text` 为空时附带 | 四重判停通过，OMP 正常结束本轮 | 读取 `last_assistant_text`，**亲自在目标 worktree/环境实跑独立验收**；通过后 `tern-omp stop <BLOCK> --kill-session` |
| `assistant_error` | `0` | `surface_tail` + `foreground_process` + `error_message` | 模型调用或上游接口报错中断（`stopReason == "error"`） | 检查 `error_message` 与 `surface_tail`；属瞬时网络/配额错误时，写续跑提示文件经 `tern-omp send` 重试 |
| `blocked_ask` | `0` | `surface_tail` + `foreground_process` | 检测到未决 `ask` toolCall 且 `not working` 或 `quiet_ms >= 5000` | 读取 `surface_tail` 确认提问内容；若可在既定边界内拍板，先发 `Escape` 或用 `tern-omp send` 回复明确决定并重申禁 `ask`；若涉重大架构决策，上报 `@coordinator` |
| `exited` | `0` | `surface_tail` + `foreground_process` | `omp` 进程已退出（含崩溃或意外退回 shell，`exited` 为退出码） | 结合 `exited` 退出码与 `surface_tail` 查因；保留原 worktree，使用三级恢复 `--restore <omp_session_file>` 断点续跑 |
| `gone` | `0` | 空 | 连续 2 次 `tern inspect` 未找到该 block（窗格或会话已被关闭） | 核实磁盘 worktree 产物与 `omp_session_file`（可从 state 文件查看）；必要时按三级恢复新开会话 |
| `idle_after_work` | `0` | `surface_tail` + `foreground_process` | 观测到 `working == true` 后长时间回归空闲，但无 JSONL 终态（如 `--no-session` 或空退出） | 执行 `tern-omp read <BLOCK>` 与检查磁盘改动；确认是否已停在待输入态或未收到本轮 prompt，按需 `send` 或验收 |
| `timeout` | `124` | `surface_tail` + `foreground_process` | 达到 `--timeout` 上限仍未满足判停条件（**绝不等于完成**） | 检查输出中的 `working`、`pending_jobs`、`last_stop_reason` 与 `foreground_process`：仍在健康推进则重新后台 `wait`；卡在长子代理或跑偏则写文件 `send` 纠偏；**严禁盲目 `stop`** |
| `inspect_failed` | `2` | `error` | 连续 3 次调用 `tern inspect --json` 失败（daemon 异常或不可达） | 手动执行 `tern ls --json` 与 `tern inspect --json` 核查 Tern daemon 状态，恢复后用 `tern-omp status` 复核 |

### 2.2 `tern-omp status` 的 8 个 `state` 综合态

| `state` | 判定条件 | 建议动作 |
|---|---|---|
| `working` | `working == true` 且未触发 `blocked_ask` | 正常运行中，继续异步 `wait` |
| `waiting_async` | `working == false` 但 `pending_jobs` 非空 | OMP 前台空闲但后台异步 job 仍在执行，保持等待或检查 `pending_jobs` 是否超时卡死 |
| `blocked_ask` | 存在未决 `ask` toolCall | 立即按 `blocked_ask` 流程解除阻塞 |
| `idle_done` | `working == false`、`pending_jobs` 为空、越过 `baseline_users` 且末尾为终态 assistant 消息 | 可直接 `read` 并进入独立验收 |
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
| **同名 Session 冲突导致清理误杀** | 始终使用 state 文件与 `--kill-session` | `tern new session` 允许重名，`tern-omp start` 已保存精确数值 `block` 与 `session_id`。清理时优先 `tern-omp stop <BLOCK>`（调 `tern close <BLOCK>`）或 `tern-omp stop <BLOCK> --kill-session`（按精确 `session_id` 调用 `tern kill session`），切勿手敲 `tern kill session <易重名标题>`。 |
