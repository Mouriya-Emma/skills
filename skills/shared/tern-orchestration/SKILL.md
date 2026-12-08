---
name: tern-orchestration
description: >-
  Use Tern's session daemon CLI to orchestrate work across DIFFERENT agent harnesses
  or external CLIs (e.g., launching Codex, Claude Code, Gemini CLI, or one-off omp
  sessions from another harness), wait reliably with `tern wait --until exit`,
  `tern events`, `scripts/tern-watch-pane.sh`, or `scripts/raft-wake-on-idle.sh`,
  and collect structured results back. ONLY for cross-harness orchestration: NEVER
  use this inside a single harness to replace its own subagents or swarm. When AGY
  acts as technical lead managing long-running omp teams in Tern, use `tern-omp-lead`.
  For Tern GUI testing, headless `tern serve`, Luau plugins, CSS, or `shot` evidence,
  use `tern`.
---

# Tern 跨 Harness 编排（Cross-Harness Orchestration）

用 Tern 真实窗口的 session daemon 跨 harness 启动外部 CLI agent、可靠等待完成并回收结果。

## 边界与路由

- **AGY 作为技术负责人在 Tern 中长程领导/看护 `omp` 团队**：直接加载 AGY 专属 skill **`tern-omp-lead`**（内含 AGY+OMP 四模式矩阵、长程治理铁律与 `scripts/tern-omp` 全生命周期控制工具）。
- **Tern GUI 测试、`tern serve`、`tern ctl --file`、截图/录屏采证、Luau 插件、CSS 热加载与 `tern browser`**：转用 **`tern`** skill。
- **本 skill 允许范围（仅跨 harness）**：在当前 harness（`omp` / `claude` / `agy` / Raft）中调度**异构外部 CLI**（如 `codex`、`claude`、`gemini`、交互式 REPL 或由非 AGY 宿主拉起的 `omp`），完成并行或独立任务并回收结论。
- **严禁同构套娃**：禁止在当前 harness 内用 `tern` 再拉起同款 harness 替代原生 subagent / swarm / 并行工具。

---

## 前置条件与隔离规则

1. **必须连通运行中的真实 Tern session daemon：**
   无头 `tern serve` 不连 session daemon，无法使用 `ls` / `new` / `inspect` / `process` / `events` / `wait` / `capture`。先用 `tern ls --json` 确认连通，并用 `tern inspect --json` 查看现有窗口与窗格。
2. **窗口定位：**
   所有会话命令默认作用于当前 `$TERN_PANE` 所在窗口（否则 `$TERN_WINDOW_KEY`，否则第一个窗口）。多窗口环境下显式传 `--window KEY`（`tern inspect` 会在窗口类型后显示窗口 key，第一个窗口为空串 `--window ""`）。
3. **只操作自己创建的对象：**
   `tern new session` 建出的会话默认 `shown: false`，不会切走用户当前窗口。只对自己新建的 `session` / `tab` / `block` 执行 `send`、`close`、`kill`，严禁碰用户原有的窗格。
4. **代码写隔离：**
   只读审查/分析可共用 `--cwd`；涉及改文件或并行多写手时，先建独立 `git worktree`，再将绝对路径传给 `--cwd DIR`。

---

## 核心原语一：启动与同名 Session 避坑

### 1. Spec 落盘与投递规范（禁止 `"$(cat ...)"` 拼 shell）

- 多行或复杂任务说明一律先用文件工具写入绝对路径（如 `/tmp/tern-orch-<id>.md`），**严禁使用 `<<` heredoc、`<<<` here-string 或 `"$(cat /tmp/spec.md)"` 拼接 shell 参数**（易触发转义损坏、`ARG_MAX` 或粘贴竞态）。
- 每个 Spec 必须自包含：目标、允许/禁止修改范围、验证要求、输出或落盘路径；若是交互式 `omp` worker，**必须显式禁止调用 `ask` 工具**（或通过 `--tools` 排除），防止弹出交互表单永久阻塞。
- **优先走 CLI 原生文件参数或短文件路径指令：**
  - `omp` 交互或单次模式均原生支持 `@/abs/path/spec.md`：
    ```bash
    tern new session "omp-task-1" --cwd /abs/path/to/work --keep-open --json -- \
      omp --no-title @/tmp/tern-orch-spec.md
    ```
  - 一次性退出型 CLI（如 `codex exec`、`claude -p`、`omp -p`）传短指令让其读取绝对路径文件：
    ```bash
    tern new session "codex-rev-1" --cwd /abs/path/to/work --keep-open --json -- \
      codex exec "Read and follow /tmp/tern-orch-spec.md completely."
    ```
    ```bash
    tern new tab --cwd /abs/path/to/work --keep-open --json -- \
      claude -p "Read and follow /tmp/tern-orch-spec.md completely."
    ```
- **向已运行的交互式 TUI 投递输入：**
  通过 `execve` 参数数组调用 `tern send`（避免经 shell 展开），粘贴后停顿 `0.4s` 再发回车；当文件内容超过 `4KB` 时，改为发送“读取并执行 `/abs/path/spec.md`”短指令，避免撑爆 PTY 粘贴缓冲：
  ```python
  import subprocess, time
  subprocess.run(["tern", "send", str(block), "paste", text, "--json"], check=True)
  time.sleep(0.4)
  subprocess.run(["tern", "send", str(block), "keys", "Return", "--json"], check=True)
  ```

### 2. `--keep-open` vs `--end-on-success` 与同名 Session 碰撞

- **`--keep-open`**：程序退出后保留 block 供读取 `capture` 与退出码；编排任务需要事后读终端屏幕时务必加 `--keep-open`（也可事后用 `tern keep-open <BLOCK> on|off` 切换）。
- **`--end-on-success`**：仅当程序以退出码 `0` 结束时自动关闭整个 session（非零退出码保留 block 供排障），适用于结果已约定写盘且无需事后读屏的退出型任务。
- **同名 Session 碰撞避坑**：`tern new session <NAME>` **允许创建重名 session**。每次启动必须加 `--json`，立即保存返回的精确数值 `.block` 与唯一 `.session` ID；后续操作全部引用精确 `BLOCK` ID，清理单窗格优先 `tern close <BLOCK>`，关闭整个临时会话使用精确 `tern kill session <SESSION_ID>`（不要依赖可能重名的标题或 session 名称）。
- **并行扇出**：多个独立 worker 在同一轮并发启动（建议每批不超过 4 个），各自保存精确 `block` 与 `session` ID。

---

## 核心原语二：按运行形态二分等待（严禁对交互式 Agent 用 `idle=MS`）

**绝对禁止对交互式 TUI agent（如 `omp`、交互式 `claude`/`codex`）使用 `tern wait --until idle=MS`**：`idle=MS` 只看 PTY 输出静默时长（`quiet_ms`），而 `omp` 在深度思考或执行无输出长命令时，`working` 仍为 `true` 却常静默 30–75 秒以上，`idle=MS` 会稳定误唤醒。

按目标进程的运行形态严格选用对应等待原语：

| 目标形态 | 等待原语 | 说明 |
|---|---|---|
| **单路退出型**（`codex exec`、`claude -p`、`omp -p`、脚本） | `tern wait <BLOCK> --until exit --timeout 300 --json` | 等进程真实退出；超时返回退出码 `124` |
| **多路退出型扇出** | 单进程 `tern events --filter pane_exited,pane_closed` | 逐行输出 NDJSON，一条命令同时监听多路 worker 退出，取代多路轮询 |
| **交互式 shell / REPL** | `tern wait <BLOCK> --until prompt --timeout 180 --json` | 仅适用于带 shell integration 的交互 shell |
| **交互式 `omp`（AGY / Claude / 脚本宿主）** | `scripts/tern-watch-pane.sh <BLOCK> ...` | 双权威源（`tern inspect` + `omp_session_file` JSONL）阻塞等待，结束输出单行 JSON |
| **交互式 `omp`（Raft 宿主）** | `raft proc start` + `scripts/raft-wake-on-idle.sh` | 内部调用 `tern-watch-pane.sh`，完成后发 Raft 提醒唤醒，详见 [references/raft-wake.md](references/raft-wake.md) |

### `tern events` 的精确边界（全部 10 种事件）

`tern events [--filter KIND,...]` 仅支持以下 **10 种**事件：
`client_connected`、`client_left`、`pane_spawned`、`pane_resized`、`pane_closed`、`pane_exited`、`layout_changed`、`title_changed`、`cwd_changed`、`bell`。

其中**不包含** `working` 状态变更或 agent turn 结束事件，因此 `tern events` 只能用于监听退出型 worker（`pane_exited,pane_closed`），不可用于判定交互式 `omp` 单轮完成。

### 通用双权威源等待器：`scripts/tern-watch-pane.sh`

路径：`~/.local/share/agent-skills/repo/skills/shared/tern-orchestration/scripts/tern-watch-pane.sh`

```bash
tern-watch-pane.sh <block> \
  [--mode auto|omp|exit] \
  [--since <unix_sec>] \
  [--baseline-users <int>] \
  [--interval <sec=3>] \
  [--settle <count=2>] \
  [--timeout <sec=1200>]
```

行为与四重判停逻辑：
- 每次轮询实时执行 `tern inspect --json` 读取当前窗格的 `working`、`quiet_ms`、`exited` 与 `omp_session_file`（兼容冷启动文件尚未落盘以及 `omp` 建 git worktree 后的路径迁移）。
- 对 `omp` 窗格解析 `omp_session_file` JSONL：
  - 排除 TTSR 纠偏产生的 `stopReason == "aborted"` 与工具间隙 `stopReason == "toolUse"`；
  - 追踪 `toolResult` 中 `details.async.state == "running"` 启动的后台异步作业，直到对应 `toolCallId` 收到 `type == "custom"` / `customType == "job_result"` 才清零（`pending_jobs` 非空时不判停）；
  - 检测到未决 `ask` 工具调用且 `quiet_ms >= 5000`（或 `working == false`）时立即早退返回 `blocked_ask`；
  - 检测到 `type == "custom"` / `customType == "provider_refusal"`，或 `toolResult` 中 `details.source == "assistant_stop_error"`，在 `working == false`、`pending_jobs` 为空且满足进度条件并连续稳定 `--settle` 次时立即早退返回 `provider_refusal` 或 `assistant_error` 并输出 `error_message` 与 `last_event_at`；
  - `working == false`、末尾有效消息为 `assistant`、`stopReason` 为 `stop`/`length`/`error`、`pending_jobs` 为空且越过 `baseline_users`（或见过 `working == true` / 越过 `--since`）并连续稳定 `--settle` 次后退出。
- stdout 始终输出单行 JSON：
  `{"status":..., "block":..., "exited":..., "working":..., "quiet_ms":..., "omp_session_file":..., "user_count":..., "last_stop_reason":..., "error_message":..., "last_event_at":..., "pending_jobs":..., "blocked_ask":..., "elapsed_sec":...}`
- `status` 取值与退出码：
  - `done` / `assistant_error` / `provider_refusal` / `blocked_ask` / `exited` / `gone` / `idle_after_work`：退出码 `0`（`provider_refusal` 与 `assistant_error` 一并早退并在 `error_message` 输出错误详情）
  - `timeout`：退出码 `124`
  - `inspect_failed`（`tern inspect` 连续 12 次失败或输出异常）：退出码 `2`

不同宿主的非阻塞接入方式：
- **AGY**：用 `run_command`（`WaitMsBeforeAsync: 500`，`NotificationTimeoutSeconds >= timeout`）在后台运行 `tern-watch-pane.sh`，无需轮询，脚本退出即由系统自动唤醒主会话；多路长程领导 `omp` 时直接改用 `tern-omp-lead`。
- **Claude Code**：用后台 Bash 运行 `tern-watch-pane.sh`，完成后读取其 JSON 输出。
- **Raft**：通过 `raft proc start` 启动 `scripts/raft-wake-on-idle.sh` 后立即结束本轮，详见 [references/raft-wake.md](references/raft-wake.md)。

---

## 核心原语三：观测、排障与 JSONL 优先回收

### 1. `tern inspect --json` 与 `tern process <BLOCK> --json`

- `tern inspect --json` **不接受位置参数**（传 block ID 会报参数错误），返回顶层 `sessions`、`detached`、`panes[]` 与 `clients[]`。每个 `panes[]` 条目包含：
  - `pane`：窗格 ID（字段名是 **`pane`**，不是 `block`）。
  - `working`（bool）：窗格内 agent 是否正在执行当前轮次。
  - `quiet_ms`（ms）：距离上次 PTY 输出的静默毫秒数（仅作参考与 `ask` 卡顿辅助，不可单独判停）。
  - `omp_session_file`（string | null）：`omp` 的 `.jsonl` 会话文件路径。注意两个真实行为：**冷启动首轮落盘前该路径可能已非空但磁盘文件尚未创建**；`omp` 在会话内创建 git worktree 时会经 OSC 1337 动态迁移该路径。每次检查必须从 `tern inspect --json` 实时重读并先检查文件是否存在。
  - `exited`（number | null）：非 null 表示进程已退出及其退出码。
  - `keep_open`（bool）、`followed`（bool）、`identity`。
- `tern process <BLOCK> --json`：查看目标窗格的 `child`、`group` 与当前 `foreground` 进程，是排查工具卡死、子命令挂起或确认进程是否仍在运行的首选命令。

### 2. 结果回收优先级

1. **约定落盘产物 + `omp_session_file` JSONL（`omp` 窗格首选）**：
   后台 detached pane 默认宽度仅 `cols=55` 或 `80`，直接截屏文本会被严重折行且混杂状态栏与折叠框。对 `omp` 优先从 `tern inspect --json` 拿到 `omp_session_file`，读取末尾 `type == "message"` 且 `message.role == "assistant"` 的正文与 `stopReason`，再核对工作区 `git status` / `git diff` 与约定产物文件。
2. **`tern capture`（非 `omp` 终端或异常排障）**：
   ```bash
   tern capture "$BLOCK" --scrollback --json
   tern capture "$BLOCK" --surfaces --scrollback --json
   ```
   对运行在 Tern 原生 TSP surface 上的程序（如 `omp`）必须加 `--surfaces` 才能抓到主界面正文；注意 `--ansi` 会忽略 `--surfaces`。
3. **超时或异常处置**：
   收到 `timeout`（退出码 `124`）不等于任务完成。先查 `tern inspect --json`（确认 `working`）、`tern process "$BLOCK" --json` 与 `tern capture "$BLOCK" --surfaces --scrollback --json`，再决定继续等待、发纠偏指令、发送中断（`tern send "$BLOCK" keys Ctrl-c`）或终止。

---

## 清理现场与常见禁令

结果回收并独立核验完成后立即清理临时资源：

```bash
tern close "$BLOCK"
tern kill session "$SESSION_ID"
```

1. **禁止 `tern kill <BLOCK>` 与 `tern session kill <NAME>`**：关闭整个会话必须是 `tern kill session <SESSION_ID>`，关闭单个 pane/block 必须用 `tern close <BLOCK>`；**`tern session kill <NAME>` 是静默无效命令**（`tern` 无 `session` 子命令，会把未知首参当作目录参数执行并 exit 0 静默成功，导致僵尸会话泄漏）。
2. **禁止对交互式 agent 使用 `tern wait --until idle=MS`**：必须改用 `scripts/tern-watch-pane.sh` 或 `scripts/raft-wake-on-idle.sh`。
3. **禁止用 `"$(cat /tmp/spec.md)"` 拼接 shell 命令**：优先 `@/abs/path/spec.md` 或短文件路径指令；向运行中 TUI 投递用数组 `execve` 调 `tern send paste` + `0.4s` + `keys Return`。
4. **禁止漏掉 `--keep-open` 或 `--surfaces`**：退出型命令需事后读屏时必加 `--keep-open`；抓取 `omp` surface 必加 `--surfaces`。
5. **禁止不传 `--json` 或按可能重名的 session 名盲杀**：必须保存启动时的精确 `block` 与 `session` ID。
6. **禁止越界操作用户窗格与同构套娃**：不碰非本次创建的窗格；单 harness 原生能力可完成的任务不走 Tern 编排。
