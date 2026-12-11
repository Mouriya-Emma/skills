---
name: tern-omp-recovery
description: >-
  tern-omp 异常状态处置、最小破坏三级恢复与常见故障排查：wait 全部 11 个 status 返回值矩阵、status 全部 12 个 state 综合态表、
  Steer → Interrupt → --restore 三级恢复、provider_refusal/assistant_stop_error 去敏重开，以及 Broker/孤儿进程/子代理/卡死等常见故障速查。
disable-model-invocation: true
---

# tern-omp-recovery：状态处置矩阵、三级恢复与故障速查

当 `tern-omp wait` / `status` 返回非 `done` 异常态、会话中断需要断点续跑，或排查 `tern-omp` 各类故障时使用本 skill。`ask`/`blocked_ask` 应答协议见 `../tern-omp-ask/SKILL.md`；底层 JSONL 判停机理与字段定义见 `../tern-omp-observability/SKILL.md`。

## 1. `tern-omp` 返回状态与标准处置矩阵

### 1.1 `tern-omp wait` 的 11 个 `status` 返回值

挂载 Broker 时所有结果都带 `broker_url` 与 `broker_alive`。`tern-omp answer <askId> --file <reply.md> --then-wait <BLOCK>` 提交答复后进入同一等待循环，返回值、诊断字段与退出码与本表相同，另附 `answered_ask_id`。

| `status` | 退出码 | 自动附带诊断 | 含义 | 标准处置动作 |
|---|---|---|---|---|
| `done` | `0` | 仅在 `last_assistant_text` 为空时附带（`pending_jobs` 非空时附带 `recent_tools`） | 四重判停通过，OMP 正常结束本轮 | 读取 `last_assistant_text`，**亲自在目标 worktree/环境实跑独立验收**；通过后 `tern-omp stop <BLOCK> --kill-session` 并核验 `{"ok": true}` 与 `broker` 回执 |
| `ask` | `0` | `ask_id` + `session_id` + `cwd` + `objective` + `prompt` + `received_at` + `pending_count` + `recent_tools` | Broker 收到待答 `ask`（报最早到达者；共用 Broker 时先按 `cwd` 确认属于本会话） | 按 `../tern-omp-ask/SKILL.md` 三级分流后 `write_file` 写 `/tmp/<run>/replies/<askId>.md`，再用后台 `run_command` 跑 `tern-omp answer <askId> --file /tmp/<run>/replies/<askId>.md --then-wait <BLOCK> --timeout 1200 --state-dir /tmp/<run>/state`，收到即醒、答完接着等 |
| `broker_down` | `2`（`ok: false`） | `broker_alive: false` + `broker_error` + `surface_tail` + `foreground_process` + `recent_tools`，JSONL 在途 `ask` 以 `pending_asks` 给出 | JSONL 有在途 `ask` 时连续 2 次 Broker 查询失败：OMP 卡在送不到的 `ask` 上。没有在途 `ask` 时 Broker 失联不产生本状态，其余 `status` 照常返回并附 `broker_alive: false` | 按第 3 节 `broker_down` 行处置 |
| `provider_refusal` | `0` | `surface_tail` + `foreground_process` + `error_message` + `last_event_at` + `recent_tools`（`last_assistant_text` 置 `""`） | 上游触发安全策略拒绝（`customType == "provider_refusal"`） | **禁止在旧会话上重复敏感词做 `send` steer，也禁止覆盖原 `-a.md` prompt**；先 `tern-omp stop <BLOCK> --kill-session` 关闭旧会话，去敏改写规格新建 `-b.md` 后重启干净会话 |
| `assistant_error` | `0` | `surface_tail` + `foreground_process` + `error_message` + `last_event_at` + `recent_tools`（`last_assistant_text` 置 `""`） | 模型接口报错或 `toolResult` 中 `details.source == "assistant_stop_error"` 中断 | 检查 `error_message` 与 `surface_tail`：属瞬时网络/配额错误时写续跑文件 `tern-omp send` 重试；若 `error_message` 含安全拒绝特征，按 `provider_refusal` 流程去敏新建 `-b.md` 重开干净会话 |
| `blocked_ask` | `0` | `pending_asks` + `surface_tail` + `foreground_process` + `recent_tools` | 仅无 Broker 会话：检测到未决 `ask` toolCall 且 `not working` 或 `quiet_ms >= 5000` | 按 `../tern-omp-ask/SKILL.md` 三级分流与第 3 节表单流程，用 `tern-omp answer <BLOCK> ...` 应答并校验 `ask_cleared: true` 后继续 `wait` |
| `exited` | `0` | `surface_tail` + `foreground_process` + `recent_tools` | `omp` 进程已退出（含崩溃或意外退回 shell，`exited` 为退出码） | 结合 `exited` 退出码与 `surface_tail` 查因；保留原 worktree，使用第 2 节三级恢复 `--restore <omp_session_file>` 断点续跑 |
| `gone` | `0` | `recent_tools`（`surface_tail` 为空） | 连续 2 次 `tern inspect` 未找到该 block（窗格或会话已被关闭） | 核实磁盘 worktree 产物与 `omp_session_file`（可从 state 文件查看）；必要时按第 2 节三级恢复新开会话 |
| `idle_after_work` | `0` | `surface_tail` + `foreground_process` + `recent_tools` | 观测到 `working == true` 后长时间回归空闲，但无 JSONL 终态（如 `--no-session`、空退出或 `async-result` 后未继续） | 执行 `tern-omp read <BLOCK>` 与检查磁盘改动；确认是否已停在待输入态或未收到本轮 prompt，按需 `send` 或验收 |
| `timeout` | `124` | 始终含 `healthy` + `stalled_sec` + `recent_tools` + `last_event_at`；仅 `healthy: false` 时另附 `surface_tail` + `foreground_process` | 达到 `--timeout`（统一 `1200s` 作 20m AGY 缓存保活心跳）上限仍未满足判停条件（**绝不等于完成**） | **`healthy: true` 时严禁补调 `status`/`read`，当轮一步直接续挂后台 `wait`**；`healthy: false` 时结合自带的 `working`、`pending_jobs`、`recent_tools`、`last_event_at`、`surface_tail` 与 `foreground_process` 排查：健康长任务继续续挂 `wait`（不干涉内部执行），仅确认目标偏离或前台进程真僵死时按第 2 节三级恢复处置；**严禁盲目 `stop`** |
| `inspect_failed` | `2` | `error` + `recent_tools` | 连续 3 次调用 `tern inspect --json` 失败（daemon 异常或不可达） | 手动执行 `tern ls --json` 与 `tern inspect --json` 核查 Tern daemon 状态，恢复后用 `tern-omp status` 复核 |

### 1.2 `tern-omp status` 的 12 个 `state` 综合态

判定顺序：`gone` → `exited` → `broker_down` / `ask`（仅挂载 Broker 时）→ 其余各态。

| `state` | 判定条件 | 建议动作 |
|---|---|---|
| `gone` | `present == false` | 窗格已不存在，核对磁盘现场 |
| `exited` | `exited != null` | 读取 `surface_tail` 并按需 `--restore` |
| `broker_down` | 挂载 Broker、本次 Broker 查询失败且 JSONL 有在途 `ask`（`broker_alive: false`，附 `broker_error`）；没有在途 `ask` 时按其余各态判定，同样附 `broker_alive: false` | 按第 3 节 `broker_down` 行处置 |
| `ask` | 挂载 Broker 且 `broker_pending_asks` 非空 | 按 `broker_pending_asks[0]` 的 `ask_id` / `prompt` 写回复文件，后台 `tern-omp answer <askId> --file <reply.md> --then-wait <BLOCK>` |
| `blocked_ask` | 仅无 Broker 会话：存在未决 `ask` toolCall 且（`working == false` 或 `quiet_ms >= 5000`） | 按 `../tern-omp-ask/SKILL.md` 第 3 节表单应答流程解除阻塞 |
| `working` | `working == true`（Broker 无待答 `ask`；无 Broker 会话为未触发 `blocked_ask`） | 正常运行中，继续异步 `wait` |
| `waiting_async` | `working == false` 但 `pending_jobs` 非空 | OMP 前台空闲但后台异步 job 仍在执行，保持等待或检查 `pending_jobs` 是否超时卡死 |
| `provider_refusal` | `working == false`、`pending_jobs` 为空且 `stop_error_kind == "provider_refusal"`（优先级高于 `idle`/`idle_done`） | 禁在原会话 steer；关闭旧会话，去敏新建 `-b.md` 重启干净会话 |
| `assistant_error` | `working == false`、`pending_jobs` 为空且 `stop_error_kind == "assistant_error"`（优先级高于 `idle`/`idle_done`） | 核查 `error_message`；瞬时错误可 `send` 重试，安全拒绝则按 `provider_refusal` 重开 |
| `idle_aborted` | `working == false` 且末尾 `stopReason == "aborted"` | 可能处于 TTSR 恢复间隙或被中断；观察数秒若仍静止，用 `send` 引导继续 |
| `idle_done` | `working == false`、`pending_jobs` 为空、无 `stop_error_kind`、越过 `baseline_users` 且末尾为终态 assistant 消息 | 可直接 `read` 并进入独立验收 |
| `idle` | 在线空闲且尚未越过 `baseline_users`（如 `--idle` 启动或冷启动） | 核对 prompt 是否已投递，必要时 `send` |

## 2. 最小破坏三级恢复与安全拒绝处置

遵循 **Steer → Interrupt → `--restore`** 由轻到重原则：

- **一级回复 / Steer**：`ask` 按 `../tern-omp-ask/SKILL.md` 应答；仅在确认 OMP 偏离目标或越出边界时，写简短消息文件经 `tern-omp send <BLOCK> <file>` 注入。
- **二级 Interrupt**：仅用于确认卡死的前台工具进程（先用 `tern process <BLOCK> --json` 核实，**严禁用于打断健康运行的 `subagent_swarm`**），发送 `Escape` 或 `Ctrl-c`，回稳后补发文件继续。
- **三级 Restore**：`omp` 异常退出或 `broker_down` 无法恢复时，保留原 worktree，用 `tern-omp start … -- --restore <omp_session_file>` 断点续跑（默认自带新专属 Broker）。
- **`provider_refusal` / `assistant_stop_error`**：严禁在已触发安全拒绝的旧会话上重复敏感词做 `send` steer，也不要覆盖原 `-a.md`；关闭旧会话，改写去敏规格新建 `-b.md` 后重启干净会话。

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

## 3. 常见故障速查

| 故障现象 | 核实命令 | 处置方式 |
|---|---|---|
| **`start` 后 `omp` 立即 `exited`（`unknown flag: --afk-solver`，exit 2）** | `omp plugin list` 与 `tern-omp read <BLOCK>` | 当前环境未安装或未更新支持 `--afk-solver` 的 `omp-ask-ng` 插件（注意：`--afk-solver` 由插件动态注册，不出现在 `omp --help`）。更新 `omp-ask-ng` 插件（`omp plugin upgrade omp-ask-ng`），或在旧环境显式传 `tern-omp start --no-broker` 回到 `blocked_ask` 表单模式。 |
| **`start` 失败，stderr JSON 带 `broker_cleanup`（exit 1）** | 查看 stderr JSON 的 `error` 与 `broker_cleanup` | `tern new session` 未成功，脚本已终止本次专属 Broker 并删除其 token/元数据/日志文件；按 `error` 修正 `--cwd`、Tern daemon 或 `--window` 后重新 `start`。 |
| **`wait` 返回 `broker_down`（`ok: false`，exit 2）或 `status` 显示 `state: "broker_down"`** | `tern-omp status <BLOCK> --state-dir <dir>` 看 `broker_alive`/`broker_error`；`curl -s <broker_url>/v1/health`（启用 token 的 Broker 均加 `-H "Authorization: Bearer $(cat <token-file>)"`）；`ps -p <broker_pid> -o pid,command` | `broker_down` 只在 Broker 失联且 JSONL 有在途 `ask` 时出现：OMP 卡在一个送不到看护方的 `ask` 上，专属 Broker 不会自动重启。读 `pending_asks`（在途 `ask` 的内容）、`surface_tail` 与 `foreground_process` 后，`tern-omp stop <BLOCK> --kill-session`（必要时 `--force`）并用新 `start`（续跑用 `-- --restore <omp_session_file>`）重开；外部 Broker 先恢复其进程、网络或 token，再 `tern-omp status` 复核；仍无法恢复时改用 `start --no-broker` 兜底。Broker 失联但没有在途 `ask` 时，`wait` 照常返回 `done` 等终态并附 `broker_alive: false`，收尾时按上述方式重开或 `stop`。 |
| **`stop` 后核对无孤儿 Broker 与 token 文件** | `tern-omp ls --state-dir <dir>` 与 `stop` 回执 `broker`；必要时 `ps -ax -o pid,command \| grep 'tern-omp broker'` | 专属 Broker 回执应为 `broker.action` ∈ `shutdown`/`killed`/`already_gone`、`alive: false` 且 `files_removed: true`；`tern-omp ls` 的 `orphan_broker_files` 为空且无残留 `gone` 项，`<state-dir>` 中不再剩该会话的 `<name>-<hex>.token`、`<name>-<hex>.broker.json`、`<name>-<hex>.broker.log` 与 `<block>.json`，`ps` 无对应 `tern-omp broker` 进程。`files_removed: false` 或残留进程时，确认该 pid 的命令行含本会话的 `--state-file <name>-<hex>.broker.json` 后 `kill <pid>` 并删除残留文件。外部 Broker 回执为 `broker.action: "detached"`，按设计不停。 |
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
