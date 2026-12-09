---
name: tern-omp-lead
description: >-
  AGY 作为技术负责人（Leader / Coordinator）在 Tern 中编排、领导和看护一个或多个 omp 会话完成长程工程任务时必读。
  涵盖 AGY 原生 swarm 与外部 Tern omp 的选型矩阵（纯 AGY swarm vs Issue 树契约交接 vs 单 AGY 直驱单 omp vs
  AGY Coordinator + Swarm Worker 看护多路独立 Tern omp）、OMP 自治与零内部干涉原则、专用 `scripts/tern-omp`
  控制脚本（免手搓轮询、双权威源判停、排除 TTSR aborted 与未完结后台 `subagent_swarm`/异步 job、实时提取 `blocked_ask`
  结构化问题）、状态外化与 AGENTS.md 缓存保鲜、非阻塞异步看护、独立实跑验收与异常恢复。凡用户在 AGY 中提及用 tern 跑 omp、领导 omp 团队、盯紧 omp、
  长程多波次交付或过夜无人值守驱动 omp 时立即加载。
---

# tern-omp-lead：AGY 领导者在 Tern 中编排 OMP 团队

本 skill 定义 AGY 作为技术负责人（Leader / Coordinator），通过本机 Tern session daemon 驱动、看护并验收一个或多个独立 `omp` 会话的长程工程方法论与标准控制 CLI。基础 Tern session daemon 原语见 `tern-orchestration`，Tern GUI 截图与无头测试见 `tern`。

---

## 1. 定位与能力互补模型

| 角色 | 核心优势 | 承担职责 |
|---|---|---|
| **AGY（领导者 / 指挥部 / 独立验收官）** | Carbon 高阶跨仓架构规划、`writing-complex-issues` Issue 树设计、`swarm` 多路并发勘探与审查、`swarm_wait` + 后台 `run_command` + `schedule` 非阻塞长程看护 | 拆解目标与波次依赖、维护外化任务清单、隔离派单与异步看护、独立实跑验收、统筹清理与汇总交付 |
| **OMP（重装执行者 / 持久透明执行器）** | 单仓深度自治交付闭环（原生 `delivering-issues`、`wt` worktree、`ghc ev` 采证、`ghc land` 合入、TTSR 实时规则纠偏与完整工具链）；挂在独立 Tern 会话（TSP 原生 surface + 持久化 `.jsonl`）中，人类可随时切屏接管，中断可 `--restore` 续跑 | 在独立 repo 或 `git worktree` 中完成代码改造、测试采证、PR 创建与修整、多阶段深度实现 |

**只操作自己创建的会话**：严禁对用户原有的 Tern 窗格执行 `send`、`close`、`kill` 或 `focus`。

---

## 2. 四模式选型矩阵

先按任务规模与是否需要 OMP 专属交付闭环选型，**能用纯 AGY `swarm` 完成的任务严禁拉起 Tern**：

| 模式 | 拓扑 | 适用场景 | 交接契约与并发/看护要点 |
|---|---|---|---|
| **模式 0：纯 AGY `swarm`（严禁碰 Tern）** | AGY Coordinator → Swarm Workers（`workspace: "share"`） | 单仓细粒度并行改码、全仓只读勘探、文档/规则更新、多路 `review-pr`（半小时内闭环） | 走 Swarm 消息板协作；不启动任何 Tern 会话 |
| **模式 A：Issue 树契约交接** | AGY 建 Issue 树 → 单 Tern OMP（`处理#<root>`） | 单仓重度 `delivering-issues` + `ghc ev` 标准交付，或人类在场把控大节点 | 交付通过 `ghc lint --tree` 的 Issue 树；若需无人值守收尾，AGY 须挂 1 个后台 `tern-omp wait` 看护并在完成后接力 `review-pr` |
| **模式 B：单 AGY 直驱单 OMP** | 单 AGY → `tern-omp` → 1 个独立 Tern OMP | 单仓强顺序依赖的多阶段长任务（Stage 1→N），需保留 OMP 连续上下文但无需并发 | 一次性投递完整多阶段 Spec 文件，配合后台 `run_command` 运行 `tern-omp wait` 异步唤醒 |
| **模式 C：三层波次统帅架构** | L1 AGY Coordinator → L2 AGY Swarm Workers（1:1）→ L3 独立 Tern OMP Sessions | 跨仓、多波次、数小时或过夜无人值守大工程 | **并发上限 `<= 4` 路 OMP**；外化 `TODO.md` + 独立 `@prompt.md` + 独立 worktree；所有 `tern-omp wait` 封在 L2 Worker 内实现死锁隔离，L1 仅 `swarm_wait` 等 `@coordinator [done]` |

---

## 3. 标准工具入口 `scripts/tern-omp`

固定稳定路径（由 `skills-sync` 软链部署）：

```text
~/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp
```

严禁手搓 `tern wait --until idle=MS` 或临时 bash 轮询脚本，统一使用 `tern-omp`。全部分支均输出干净 JSON（参数错误或执行失败向 stderr 输出 JSON 并返回非零退出码），可用 `tern-omp --help` 与 `tern-omp <subcmd> --help` 随时核对，**禁止猜未定义子命令（不存在 `tail`/`screen`）**。

### 3.1 七个精确子命令

| 子命令 | 精确签名 | 行为与关键返回值 |
|---|---|---|
| `start` | `tern-omp start --name <sess> --cwd <dir> [--prompt-file <file>] [--idle] [--state-dir /tmp/tern-omp-state] [--window <key>] [-- omp-args...]` | 以 `tern new session ... --keep-open --json -- omp --no-title [omp-args...] [@<abs_file>]` 原生启动并记录 `<state-dir>/<block>.json`（`baseline_users: 0`）。未传 `--idle` 时必须传存在的 `--prompt-file`。返回 `{ok, session_name, session_id, block, baseline_users, state_file}`。 |
| `send` | `tern-omp send <block> [--prompt-file] <file> [--raw-paste] [--state-dir /tmp/tern-omp-state]` | **必须传已存在的文件路径**（禁传裸字符串）。先采样最新 `user_count` 更新 `baseline_users`；文件 `<= 4096` 字节或传 `--raw-paste` 时 `paste` + 0.4s + `Return`；超过 4096 字节自动发送短指令令 OMP 读取绝对路径文件（`mode: "file_pointer"`）。 |
| `answer` | `tern-omp answer <block> [--option <1-based\|label>]... [--other <text>] [--text <text>] [--note <text>] [--answers-json <json>\|--answers-file <file>] [--tool-call-id <id>] [--verify-timeout 5] [--no-verify] [--dry-run] [--force] [--state-dir /tmp/tern-omp-state]` | **确定性应答 `blocked_ask` 卡片**（严禁手搓 `tern send keys`）。先校验当前确处 `blocked_ask` 且匹配 `pending_asks`（防 `omp-ask-more` 可读性评审期间抢发按键），再按 `HtmlFormModel` 精确键位发送导航/空格多选/`n` 附注/`Other` 粘贴与 `Return` 提交，并轮询 JSONL 核验 `ask` `toolResult` 落盘后返回 `{ok, toolCallId, answered, steps, verified, ask_cleared, ask_result_summary?}`。 |
| `status` | `tern-omp status <block> [--state-dir /tmp/tern-omp-state]` | 非阻塞聚合 `tern inspect`、`tern process` 与实时 JSONL，返回 `present`、`exited`、`working`、`quiet_ms`、`omp_session_file`、`session_file_exists`、`user_count`、`baseline_users`、`last_stop_reason`、`error_message`、`last_event_at`、`pending_jobs`（含 `details.async` 与 `omp-actual-terminal` PTY `monitor`/`on_exit=wake`/`wait` 挂起作业）、`blocked_ask`、`pending_asks`、`recent_tools`、`foreground_process` 与 `state`。 |
| `wait` | `tern-omp wait <block> [--timeout 1200] [--interval 5] [--settle 2] [--max-chars 12000] [--surface-lines 80] [--state-dir /tmp/tern-omp-state]` | 双权威源判停等待器。常规任务建议 `--timeout 1200`，重度 IaC（多 workspace apply）或多容器 `ghc ev` 采证建议 `--timeout 1800`。返回含 `status`、`state_file_found`、`error_message`、`last_event_at`、`last_assistant_text` 的 JSON；超时、`pending_jobs` 非空或异常早退时附带 `recent_tools`、`surface_tail`、`foreground_process`，`blocked_ask` 时另附结构化 `pending_asks`。退出码：终态/阻塞 `0`，超时 `124`，`inspect_failed` 为 `2`。 |
| `read` | `tern-omp read <block> [--max-chars 16000] [--surface-lines 80] [--no-surface]` | 读取结构化 pane 信息、`last_assistant_text`、`error_message`、`last_event_at`、近 5 次 `recent_tools`、`pending_jobs`、`blocked_ask`、`pending_asks` 与可选 `surface_tail`。 |
| `stop` | `tern-omp stop <block> [--force] [--kill-session] [--state-dir /tmp/tern-omp-state]` | **防误杀护栏**：`working == true` 或 `pending_jobs` 非空且无 `--force` 时拒绝（exit 1）。默认 `tern close <block>`；`--kill-session` 按 `session_id` 关整会话并删 state 文件，返回 `state_file_found`。**禁用静默无效的 `tern session kill`**，一律用 `tern-omp stop <block> --kill-session` 并核验 `{"ok": true}`，兜底为 `tern kill session <session_id>`。 |

### 3.2 AGY 标准非阻塞调用模板

```bash
TERN_OMP="$HOME/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp"

# 1. 先用 write_file 写好自包含任务文件 /tmp/<run>/prompts/<task>.md，再启动 OMP
START_JSON=$("$TERN_OMP" start \
  --name "<run>-<task>" \
  --cwd "/abs/path/to/worktree" \
  --prompt-file "/tmp/<run>/prompts/<task>.md" \
  --state-dir "/tmp/<run>/state")
BLOCK=$(printf '%s' "$START_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["block"])')
```

第 2 步：**必须用 AGY `run_command` 异步后台等待**（切勿同步阻塞当前轮）：

- `CommandLine`:
  `~/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp wait <BLOCK> --timeout 1200 --interval 5 --settle 2 --state-dir /tmp/<run>/state`（重度 IaC 多 workspace apply 或多容器 `ghc ev` 采证改用 `--timeout 1800`）
- `WaitMsBeforeAsync`: **`500`**
- `NotificationTimeoutSeconds`: 常规 **`1500`**，重度任务 **`2100`**（严格 `>= wait --timeout`，避免中途空唤醒）

启动该后台命令后立即结束当前轮等待系统通知（零轮询、零空转 token）。收到完成通知后按返回 JSON 的 `status` 分流处理；验收通过后再执行：

```bash
"$TERN_OMP" stop "$BLOCK" --kill-session --state-dir "/tmp/<run>/state"
```

---

## 4. 长程任务 10 条核心铁律

1. **双权威源 + 四重判停门限（严禁 `tern wait --until idle=MS`）**
   只采信 `tern inspect --json` 与 `omp_session_file` JSONL。判 `done` 必须同时满足四条件：(a) `exited == null` 且 `working == false` 连续稳定 `>= settle`（默认 2）次；(b) JSONL 的 `user_count > baseline_users`；(c) 末尾对话消息为 `role == "assistant"` 且 `stopReason in {"stop", "length", "error"}`（严格排除 TTSR 纠偏触发的 `"aborted"`、工具调用中的 `"toolUse"`，以及 `async-result` / 唤醒类 `omp-actual-terminal-notice` 刚注入但主代理尚未完成后续汇总的中间态）；(d) JSONL 中无未完结后台异步作业（覆盖当前进程周期内所有 `details.async.state == "running"`、`omp-actual-terminal` PTY 已挂 `monitor`/`on_exit=wake` 或 `wait` 在途作业，以及 `--restore` 恢复的顶层 `subagent_reactivation`，直至收到 `job_result`/`async-result`/`fleet-receipt`/`omp-actual-terminal-notice`/`kill_session` 或 `wait`/`proc` 终态快照，并以 `session_exit`/`session_activation` 隔离跨进程旧账）。

2. **状态外化与 `AGENTS.md` Prompt Cache 保鲜**
   波次状态、任务账本与调研/验收产物一律外化到 `/tmp/<run>/` 或专用 `TODO.md`。`AGENTS.md` 保持静态（最多在开局写一次 `<= 3` 行指针，或直接通过 `@prompt.md` 传入路径），**严禁在波次推进中反复修改 `AGENTS.md`** 以免击穿全员 Prompt Cache。并行 OMP 严禁同时写入同一份 `TODO.md`，由 L1 Coordinator 独占维护。

3. **整段自包含 `@prompt.md` 与面向目标的契约交付**
   每轮任务文件一次性写清**目标、工作目录/可改与禁改范围边界、验证契约与产物路径**，通过 `tern-omp start --prompt-file`（底层 `omp --no-title @<abs_file>`）直传；严禁用 `$(cat ...)` 拼进 shell 命令行，也不要把一个阶段拆成零碎问答反复追喂。契约只约束外部目标与目录边界，**不在 prompt 中限制 OMP 内部工具或禁用 `ask`**；当 OMP 确需澄清并调用 `ask` 时，`tern-omp wait` 会以 `blocked_ask` 早退并从 JSONL 提取结构化 `pending_asks`，由 L2 Worker 基于已知上下文作答（涉及重大未决方向时上报 `@coordinator`）。

4. **分层异步看护（禁双重轮询、禁参数倒挂、禁递减短定时）**
   - `run_command` 跑 `tern-omp wait` 时，`WaitMsBeforeAsync` 设 `500`，`NotificationTimeoutSeconds` 必须 `>= wait --timeout`：常规任务用 `--timeout 1200` 配 `NotificationTimeoutSeconds: 1500`；含多 workspace apply 或多容器 `ghc ev` 采证的重度任务常跑 22–30 分钟，用 `--timeout 1800` 配 `NotificationTimeoutSeconds: 2100` 以消除无谓中间唤醒。
   - 模式 C 中只有 L2 Worker 持有并运行 `tern-omp`；**L1 Coordinator 严禁自己周期性跑 `tern ls`/`tern inspect` 重复盯盘，也严禁设置越缩越短的 `schedule` 定时器**（如 480s→420s→360s→300s）。L1 仅通过 `swarm_wait` 等待 L2 的 `@coordinator [done]`，如需兜底定时器须设 `DurationSeconds >= 1800` 且 `TimerCondition: "any"`；若同轮因 Stop Hook 唤醒导致旧 `TimerCondition: "any"` 定时器仍在运行，重设前必须先用 `manage_task` 检查并取消旧定时器，避免 `conflicting early termination condition "any"` 报错。

5. **Worktree 隔离与 `omp_session_file` 实时重读**
   所有并行写手必须各自拥有独立 repo 或 `git worktree`。OMP 创建 worktree 时会通过 `session-move` 动态变更 `omp_session_file` 路径，且冷启动首轮落盘前路径非空但磁盘文件尚未生成；`tern-omp` 每次轮询均实时重读 `tern inspect --json` 的最新 `omp_session_file` 并先判文件存在，切勿把首次读到的旧文件路径写死缓存。

6. **OMP 自治与零内部干涉原则**
   AGY / L2 Worker 只向 OMP 交付**目标、工作目录/范围边界与验收契约**，**绝不指定、限制或禁用 OMP 自身的 `subagent_swarm`、子代理（`task`/`flow`/`fork_task`）、`ask`、skills 或任何内部执行策略**。`tern-omp` 的唯一职责是在零侵入前提下忠实观测权威源（`tern inspect` + JSONL 的 `working`、`pending_jobs`、`pending_asks`、`blocked_ask`）：
   - OMP 启动 `subagent_swarm` 编排器或后台测试/构建时，其主循环会通过 `agent_pause` 维持 `working: true` 并在 JSONL `pending_jobs` 中暴露活跃作业（含 `jobId`、`agent`、`started_at`、`summary`），完成后再经 `job_result`/`fleet-receipt`/`async-result` 自动唤醒主代理继续收口；遇到单轮 `wait` 超时只要作业在健康推进，应耐心续跑异步 `tern-omp wait`，**严禁打断或要求 OMP 取消其内部子代理**。
   - 当 OMP 触发 `blocked_ask` 时，读取 `pending_asks`（必要时结合 `surface_tail`），在既有范围边界内用 **`tern-omp answer <BLOCK> ...`** 确定性作答并校验 `ask_cleared: true` 后继续 `wait`；涉及未决架构、产品或权限方向时上报 `@coordinator` 决策后再应答。

7. **结构化回收优先，`timeout` 绝不等于 `done`**
   正常结果优先读取 JSONL 抽出的 `last_assistant_text`（规避 detached pane 默认 `cols=55/80` 带来的折行与界面噪点）；仅在异常、阻塞或空输出时查看 `surface_tail` 与 `foreground_process`。遇到 `wait` 返回 `status: "timeout"`（exit 124），必须先检查 `status` 中的 `working`、`pending_jobs` 与 `foreground_process`，**严禁仅凭磁盘出现半成品文件就在 `working == true` 时调用 `stop` 误杀会话**。

8. **独立实跑验收铁律（不采信 OMP 自述）**
   OMP 返回 `done` 仅代表其自认为完成。Worker 必须亲自在目标 worktree/环境中实跑关键验证（`git status` / `git diff`、单元或集成测试、二进制版本输出、`gh pr view` checks 状态、服务健康检查），全部核实通过后才可向 Coordinator 汇报 `[done]`。

9. **最小破坏三级恢复（Steer → Interrupt → `--restore`）与安全拒绝处置**
   - **一级回复 / Steer**：处理 `blocked_ask` 时统一用 `tern-omp answer <BLOCK> ...`（按 `pending_asks` 确定性选填选项/附注/自由文本并核验 `ask_cleared: true`）；仅在确认 OMP 偏离外部目标/越出目录边界时，写简短消息文件经 `tern-omp send <BLOCK> <file>` 注入。
   - **二级 Interrupt**：仅用于确认卡死的前台工具进程（如单测或编译器僵死，须先用 `tern process <BLOCK> --json` 核实，**严禁用于打断健康运行的 `subagent_swarm`**），发送 `tern send <BLOCK> keys Escape` 或 `Ctrl-c`，确认回稳后补发文件继续。
   - **三级 Restore**：`omp` 异常退出（`exited != null`）时，保留原 worktree，用 `tern-omp start --name <new> --cwd <worktree> --prompt-file <resume.md> -- --restore <omp_session_file>` 无损断点续跑；`tern-omp` 自动以 `session_activation` 隔离旧进程遗留账目，并追踪恢复后的顶层 `subagent_reactivation`。
   - **`provider_refusal` / `assistant_stop_error`**：严禁在已触发安全拒绝的旧会话上重复敏感词做 `send` steer，也不要覆盖原 `-a.md` prompt 文件；应改写去敏规格新建 `-b.md`，关闭旧会话后重启干净会话。

10. **波次清理、配额收口核验与常驻巡检防膨胀**
    单任务验收完毕立即执行 `tern-omp stop <BLOCK> --kill-session` 并核验返回 `{"ok": true}`（**禁用静默无效的 `tern session kill`**，兜底用 `tern kill session <session_id>`）。L2 Worker 汇报 `@coordinator [done]` 时须附 `tern-omp stop` JSON 回执；Coordinator 计入完成前核对无泄漏僵尸窗格，保持活跃 OMP `<= 4` 路，整波次收口后 `swarm{action: "kill"}` 回收 Worker。常驻 `cron` 巡检会话每轮开头先 `swarm{action: "status"}` 清理异常残留 worker，结合 `tern inspect --json` 区分活跃会话与异常；因 AGY 无法自行调用用户侧 `/compact`，必须将重度读取与分析全部下放给即用即销的 Swarm Worker、仅向主会话回传精简结论，并在多轮累积后主动提示用户发送 `/compact` 释放上下文窗口。

---

## 5. 标准 L2 Worker Brief 模板（模式 C 直接抄用）

Coordinator 调用 `swarm{action: "add", name: "<worker-name>", brief: ...}` 时，按此模板填充占位符：

```markdown
你是 L2 看护 worker `<worker-name>`，负责在独立 Tern OMP 会话中完成 `<任务目标>` 并独立实跑验收。

【工作范围】
- 仓库与 worktree：`<abs-worktree-path>`（只读任务可共用仓库，写任务严禁与他人共享目录）
- 状态与 Prompt 目录：`/tmp/<run>/state`、`/tmp/<run>/prompts/<task>.md`
- 交付产物：`<期望 PR / commit / 报告文件路径>`

【必须遵守的工具与精确命令】
统一使用 `~/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp`，仅支持 7 个子命令：
- `start --name <sess> --cwd <dir> --prompt-file <file> --state-dir /tmp/<run>/state`
- `send <block> <file> --state-dir /tmp/<run>/state`（第 2 参数必须是已存在文件路径，禁传裸字符串）
- `answer <block> --option <1-based|label> [--note <text>] | --other <text> | --answers-json <json> --state-dir /tmp/<run>/state`（专用于 `blocked_ask`，禁手搓 `tern send keys`）
- `status <block> --state-dir /tmp/<run>/state`
- `wait <block> --timeout 1200 --interval 5 --settle 2 --state-dir /tmp/<run>/state`（重度 IaC/多容器采证用 `--timeout 1800`）
- `read <block> --state-dir /tmp/<run>/state`
- `stop <block> --kill-session --state-dir /tmp/<run>/state`
严禁猜测 `tail`/`screen` 等不存在的子命令，严禁使用 `tern wait --until idle=MS`。

【给 OMP 的任务契约（零内部干涉）】
写 `/tmp/<run>/prompts/<task>.md` 时只交付外部目标与边界，不干涉 OMP 内部实现：
1. 写清任务目标、工作目录与可改/禁改范围边界（例如共享 `TODO.md`、`AGENTS.md` 由 Coordinator 独占维护，不在本任务修改范围内）、交付产物与验收标准。
2. **严禁干涉 OMP 内部工具与执行策略**：不要限制或禁用 OMP 的 `subagent_swarm`、子代理、`ask`、skills 或工作流，由 OMP 自主选择最优执行方式。
3. 要求完成后输出清晰总结（含变更文件、验证命令与结果）。

【执行与看护纪律】
1. `start` 拿到 `block` 后，用 `run_command` 后台运行 `tern-omp wait <block> --timeout <1200|1800> --state-dir /tmp/<run>/state`，务必设 `WaitMsBeforeAsync: 500` 且 `NotificationTimeoutSeconds: <1500|2100>`（常规 `1200/1500`，重度 IaC 或多容器 `ghc ev` 采证 `1800/2100`），启动后结束本轮等待唤醒。
2. 若返回 `status: "timeout"`，先跑 `tern-omp status <block>` 与 `tern-omp read <block>` 核查 `working`、`pending_jobs`、`recent_tools`、`last_event_at` 与 `foreground_process`；若 OMP 正在健康运行 `subagent_swarm`、构建、采证或测试，直接续跑后台 `tern-omp wait` 耐心观测，**严禁打断健康子代理或盲目 `stop`**。
3. 若返回 `blocked_ask`，读取 `pending_asks`（必要时结合 `surface_tail`）核实问题与选项；在既有范围边界内直接用 `tern-omp answer <block> ...`（如 `--option 1`、`--option 2 --note "..."`、`--other "..."` 或多问题 `--answers-json`）作答并确认 `ask_cleared: true` 后续挂 `wait`，若涉重大未决方向则先上报 `@coordinator`。
4. 若返回 `assistant_error` / `exited`，按三级恢复（`send` → `Escape`/`Ctrl-c` → `--restore`）处理；若返回 `provider_refusal`（或因安全拒绝触发 `assistant_error`），**严禁在原会话 steer 或覆盖 `-a.md`**，须去敏改写新建 `-b.md` 并关闭旧会话后重启干净会话，必要时上报 `@coordinator`。

【独立验收与收口】
OMP 报 `done` 后，不要采信其自述，亲自实跑：
- `<验收命令 1，例如 git -C <worktree> status && git -C <worktree> diff --stat>`
- `<验收命令 2，例如测试命令 / gh pr view / 健康检查>`
全部通过后执行 `tern-omp stop <block> --kill-session --state-dir /tmp/<run>/state`（**严禁使用静默无效的 `tern session kill`**，兜底为 `tern kill session <session_id>`），核验 `{"ok": true}` 后在消息板汇报 `@coordinator [done]`，并附实测证据与 `tern-omp stop` JSON 回执供 Coordinator 核验无僵尸窗格泄漏。
```

---

## 6. 深度参考与排障速查

JSONL 事件字段细节（TTSR `aborted`、`provider_refusal` / `assistant_stop_error`、`details.async` 后台作业账本、`session-move` 路径迁移）、全部 9 个 `wait` 返回 `status` 与 10 个 `status` 综合态处置表、以及三级恢复与常见故障排查命令，见 [references/omp-jsonl-and-recovery.md](references/omp-jsonl-and-recovery.md)。
