---
name: tern-omp-lead
description: >-
  AGY 作为技术负责人（Leader / Coordinator）在 Tern 中编排、领导和看护一个或多个 omp 会话完成长程工程任务时必读。
  涵盖 AGY 原生 swarm 与外部 Tern omp 的选型矩阵（纯 AGY swarm vs Issue 树契约交接 vs 单 AGY 直驱单 omp vs
  AGY Coordinator + Swarm Worker 看护多路独立 Tern omp）、OMP 自治与零内部干涉原则、专用 `scripts/tern-omp`
  控制脚本（免手搓轮询、双权威源判停、排除 TTSR aborted 与未完结后台 `subagent_swarm`/异步 job、常驻 HTTP Broker
  经 `omp --afk-solver` 接收 `ask` 并由 `wait` 以 `status: ask` 唤醒、`answer <askId> --file --then-wait` 答完接着等的闭环）、
  状态外化与 AGENTS.md 缓存保鲜、非阻塞异步看护、独立实跑验收与异常恢复。凡用户在 AGY 中提及用 tern 跑 omp、领导 omp 团队、盯紧 omp、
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

**`ask` 默认走 HTTP Broker**：`start` 默认为每个会话拉起专属 Broker 并以 `omp --afk-solver <url>` 启动 OMP；OMP 的 `ask` 进入 Broker 排队，`wait` 以 `status: "ask"` 唤醒，作答用 `answer <askId> --file <reply> --then-wait <block>`。`--afk-solver` 需要装有 oh-my-omp/omp-ask-ng#71 客户端的 `omp`（本机 omp/19.4.9 报 `Error: unknown flag: --afk-solver`，exit 2），否则用 `start --no-broker`：无 Broker 会话（state 无 `broker` 记录）的 `ask` 以 TUI 卡片出现、`wait` 报 `blocked_ask`，按参考文档第 4.2–4.4 节表单键位兜底。Broker 协议、端点与文件见 [参考文档第 4.1 节](references/omp-jsonl-and-recovery.md)。

### 3.1 八个精确子命令

`--state-dir` 默认 `/tmp/tern-omp-state`；除 `broker` 外均接受 `--window <key>`。字段含义见参考文档第 1.4 节。

| 子命令 | 精确签名 | 关键行为与返回 |
|---|---|---|
| `start` | `tern-omp start --name <sess> --cwd <dir> [--prompt-file <file>] [--idle] [--state-dir …] [--window <key>] [--no-broker \| --broker-url <url> [--broker-token-file <file>]] [-- omp-args...]` | 未传 `--idle` 时必须给存在的 `--prompt-file`（以 `@<abs_file>` 传给 omp）。默认拉起专属 Broker 后启动 `omp --no-title --afk-solver <url>`，`--broker-url` 接入外部 Broker（`stop` 不停它），`--no-broker` 不挂 Broker。返回 `{ok, session_name, session_id, block, baseline_users, state_file}`，挂 Broker 时另含 `broker_url` 等字段。 |
| `send` | `tern-omp send <block> [<file> \| --prompt-file <file>] [--raw-paste] [--state-dir …] [--window <key>]` | 二选一必须给已存在的文件（禁传裸字符串）。先刷新 `baseline_users`；`<= 4096` 字节或 `--raw-paste` 时整段 `paste` + `Return`，更大文件改发短指令令 OMP 读绝对路径（`mode: "file_pointer"`）。 |
| `broker` | `tern-omp broker --listen <host:port> [--token-env <VAR> \| --token-file <PATH>] [--state-file <PATH>] [--keepalive 15]` | 前台常驻 HTTP v1 ask Broker，仅跨机时手工在对端为每个会话起一个；非回环地址无 token 拒启（exit 2），启用 token 后错 Bearer 一律 `401`。 |
| `answer` | Broker 模式：`tern-omp answer <askId> (--file <reply.md> \| --reply <text>) [--block <block> \| --broker-url <url> [--broker-token-file <file>]] [--then-wait <block>] [--timeout 1200] [--interval 5] [--settle 2] [--max-chars 12000] [--surface-lines 80] [--state-dir …] [--window <key>]`<br>表单模式（仅无 Broker 会话）：`tern-omp answer <block> [--option <1-based\|label>]... [--other <text>] [--text <text>] [--note <text>] [--answers-json <json>\|--answers-file <file>] [--tool-call-id <id>] [--verify-timeout 5] [--no-verify] [--dry-run] [--force] [--state-dir …] [--window <key>]` | 给 `--file`/`--reply` 即 Broker 模式：向 Broker 提交自然语言答复；无 `--then-wait` 返回 `{ok, mode: "broker", ask_id, status: "answered", broker_url}`，有 `--then-wait` 则接着等，输出与退出码同 `wait` 并附 `answered_ask_id`；失败 stderr JSON、exit 1。表单模式按 `HtmlFormModel` 键位应答 `blocked_ask` 并核验 `ask_cleared`（严禁手搓 `tern send keys`），挂 Broker 的会话直接拒绝。 |
| `status` | `tern-omp status <block> [--state-dir …] [--window <key>]` | 非阻塞聚合 `tern inspect`、`tern process`、JSONL 与 Broker，返回 `working`、`pending_jobs`、`recent_tools`、`foreground_process`、`broker_pending_asks` 等与 12 个 `state` 之一。 |
| `wait` | `tern-omp wait <block> [--timeout 1200] [--interval 5] [--settle 2] [--max-chars 12000] [--surface-lines 80] [--baseline-users <n>] [--state-dir …] [--window <key>]` | 双权威源判停等待器，返回 11 个 `status` 之一。`ask`：Broker 有待答 `ask`，附 `ask_id`、`prompt`、`pending_count` 等，exit 0；`broker_down`：Broker 失联且 JSONL 有在途 `ask`（连续 2 次），`ok: false`，exit 2；无在途 `ask` 时照常报终态并附 `broker_alive: false`；`blocked_ask` 仅无 Broker 会话。退出码：终态/`ask`/阻塞 `0`，`timeout` `124`，`inspect_failed`/`broker_down` `2`。 |
| `read` | `tern-omp read <block> [--max-chars 16000] [--surface-lines 80] [--no-surface] [--state-dir …] [--window <key>]` | 读取 `last_assistant_text`、`error_message`、`recent_tools`、`pending_jobs`、Broker 字段与可选 `surface_tail`。 |
| `stop` | `tern-omp stop <block> [--force] [--kill-session] [--state-dir …] [--window <key>]` | **防误杀护栏**：`working == true` 或 `pending_jobs` 非空且无 `--force` 时拒绝（exit 1）。先 `tern close`（`--kill-session` 按 `session_id` 关整会话）再停专属 Broker、删 token/元数据/日志与 state，回执含 `broker` 字段（外部 Broker 为 `detached`）。**禁用静默无效的 `tern session kill`**，兜底 `tern kill session <session_id>`。 |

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
- `NotificationTimeoutSeconds`: 常规 **`1500`**，重度任务 **`2100`**（严格 `>= --timeout`，避免中途空唤醒）

启动后立即结束当前轮等待系统通知（零轮询、零空转 token）。唤醒后按 `status` 分流（处置矩阵见参考文档第 2.1 节）：

- **`ask`**：读 `prompt`、`objective`、`cwd`，在既定边界内作答：`write_file` 写 `/tmp/<run>/replies/<askId>.md`，再用 `run_command` 后台运行 `tern-omp answer <askId> --file /tmp/<run>/replies/<askId>.md --then-wait <BLOCK> --timeout 1200 --interval 5 --settle 2 --state-dir /tmp/<run>/state`，`WaitMsBeforeAsync` 与 `NotificationTimeoutSeconds` 同上，随后结束本轮。它提交后接着等，下次唤醒再按本表分流：收到就醒、答完接着等。涉及未决架构、产品或权限方向时先上报 `@coordinator`。
- **`broker_down`**：OMP 卡在送不到的 `ask` 上，专属 Broker 不自动重启；按参考文档第 3.2 节 `stop` 后 `start … -- --restore` 重开。
- **`blocked_ask`**（仅无 Broker 会话）：按参考文档第 4.4 节 `answer <BLOCK> ...` 表单应答后重挂后台 `wait`。
- **其余**：按第 4 节铁律处理；验收通过后执行：

```bash
"$TERN_OMP" stop "$BLOCK" --kill-session --state-dir "/tmp/<run>/state"
```

---

## 4. 长程任务 10 条核心铁律

1. **双权威源 + 四重判停门限（严禁 `tern wait --until idle=MS`）**
   只采信 `tern inspect --json` 与 `omp_session_file` JSONL（挂载 Broker 时另以 Broker 待答队列判 `ask`）。判 `done` 必须同时满足四条件：(a) `exited == null` 且 `working == false` 连续稳定 `>= settle`（默认 2）次；(b) JSONL 的 `user_count > baseline_users`；(c) 末尾对话消息为 `role == "assistant"` 且 `stopReason in {"stop", "length", "error"}`（严格排除 TTSR 纠偏触发的 `"aborted"`、工具调用中的 `"toolUse"`，以及 `async-result` / 唤醒类 `omp-actual-terminal-notice` 刚注入但主代理尚未完成后续汇总的中间态）；(d) JSONL 中无未完结后台异步作业（覆盖 `details.async.state == "running"`、`omp-actual-terminal` PTY 已挂 `monitor`/`on_exit=wake` 或 `wait` 在途作业，以及 `--restore` 恢复的顶层 `subagent_reactivation`，并以 `session_exit`/`session_activation` 隔离跨进程旧账）。细则见参考文档第 1 节。

2. **状态外化与 `AGENTS.md` Prompt Cache 保鲜**
   波次状态、任务账本与调研/验收产物一律外化到 `/tmp/<run>/` 或专用 `TODO.md`。`AGENTS.md` 保持静态（最多在开局写一次 `<= 3` 行指针，或直接通过 `@prompt.md` 传入路径），**严禁在波次推进中反复修改 `AGENTS.md`** 以免击穿全员 Prompt Cache。并行 OMP 严禁同时写入同一份 `TODO.md`，由 L1 Coordinator 独占维护。

3. **整段自包含 `@prompt.md` 与面向目标的契约交付**
   每轮任务文件一次性写清**目标、工作目录/可改与禁改范围边界、验证契约与产物路径**，通过 `tern-omp start --prompt-file` 直传；严禁用 `$(cat ...)` 拼进 shell 命令行，也不要把一个阶段拆成零碎问答反复追喂。契约只约束外部目标与目录边界，**不在 prompt 中限制 OMP 内部工具或禁用 `ask`**；OMP 调用 `ask` 时由 Broker 收取、`wait` 以 `ask` 唤醒，L2 Worker 基于已知上下文按 3.2 闭环作答（重大未决方向先上报 `@coordinator`）。

4. **分层异步看护（禁双重轮询、禁参数倒挂、禁递减短定时）**
   - 后台跑 `tern-omp wait` 或 `answer … --then-wait` 时，`WaitMsBeforeAsync` 设 `500`，`NotificationTimeoutSeconds` 必须 `>= --timeout`：常规 `--timeout 1200` 配 `1500`；含多 workspace apply 或多容器 `ghc ev` 采证的重度任务常跑 22–30 分钟，用 `--timeout 1800` 配 `2100`。
   - 模式 C 中只有 L2 Worker 持有并运行 `tern-omp`；**L1 Coordinator 严禁自己周期性跑 `tern ls`/`tern inspect` 重复盯盘，也严禁设置越缩越短的 `schedule` 定时器**（如 480s→420s→360s→300s）。L1 仅通过 `swarm_wait` 等待 L2 的 `@coordinator [done]`，如需兜底定时器须设 `DurationSeconds >= 1800` 且 `TimerCondition: "any"`；重设前先用 `manage_task` 取消仍在运行的旧定时器，避免 `conflicting early termination condition "any"`。

5. **Worktree 隔离与 `omp_session_file` 实时重读**
   所有并行写手必须各自拥有独立 repo 或 `git worktree`。OMP 创建 worktree 时会通过 `session-move` 变更 `omp_session_file` 路径，且冷启动首轮落盘前文件尚未生成；`tern-omp` 每次轮询实时重读 `tern inspect --json` 的最新路径并先判文件存在，切勿写死旧路径。

6. **OMP 自治与零内部干涉原则**
   AGY / L2 Worker 只向 OMP 交付**目标、工作目录/范围边界与验收契约**，**绝不指定、限制或禁用 OMP 自身的 `subagent_swarm`、子代理（`task`/`flow`/`fork_task`）、`ask`、skills 或任何内部执行策略**。`tern-omp` 只在零侵入前提下观测 `working`、`pending_jobs` 与 Broker 待答 `ask`：
   - OMP 运行 `subagent_swarm` 或后台测试/构建时会维持 `working: true` 并在 `pending_jobs` 暴露活跃作业，完成后自动唤醒主代理收口；单轮 `wait` 超时而作业健康推进时耐心续跑 `wait`，**严禁打断或要求 OMP 取消其内部子代理**。
   - `ask` 一律按 3.2 写回复文件后 `answer <askId> --file … --then-wait <BLOCK>`；涉及未决架构、产品或权限方向先上报 `@coordinator`。

7. **结构化回收优先，`timeout` 绝不等于 `done`**
   正常结果优先读 JSONL 抽出的 `last_assistant_text`（规避 detached pane `cols=55/80` 折行噪点）；仅在异常、阻塞或空输出时看 `surface_tail` 与 `foreground_process`。`wait` 返回 `timeout`（exit 124）时先查 `working`、`pending_jobs` 与 `foreground_process`，**严禁仅凭磁盘出现半成品文件就在 `working == true` 时 `stop` 误杀会话**。

8. **独立实跑验收铁律（不采信 OMP 自述）**
   OMP 返回 `done` 仅代表其自认为完成。Worker 必须亲自在目标 worktree/环境中实跑关键验证（`git status` / `git diff`、单元或集成测试、二进制版本输出、`gh pr view` checks 状态、服务健康检查），全部核实通过后才可向 Coordinator 汇报 `[done]`。

9. **最小破坏三级恢复（Steer → Interrupt → `--restore`）与安全拒绝处置**
   - **一级回复 / Steer**：`ask` 按 3.2 经 Broker 作答（无 Broker 会话的 `blocked_ask` 才用表单模式 `answer <BLOCK>`）；仅在确认 OMP 偏离目标/越出边界时，写简短消息文件经 `tern-omp send <BLOCK> <file>` 注入。
   - **二级 Interrupt**：仅用于确认卡死的前台工具进程（先用 `tern process <BLOCK> --json` 核实，**严禁用于打断健康运行的 `subagent_swarm`**），发送 `tern send <BLOCK> keys Escape` 或 `Ctrl-c`，回稳后补发文件继续。
   - **三级 Restore**：`omp` 异常退出或 `broker_down` 无法恢复时，保留原 worktree，用 `tern-omp start --name <new> --cwd <worktree> --prompt-file <resume.md> -- --restore <omp_session_file>` 断点续跑（自带新专属 Broker）。命令与排障见参考文档第 3 节。
   - **`provider_refusal` / `assistant_stop_error`**：严禁在已触发安全拒绝的旧会话上重复敏感词做 `send` steer，也不要覆盖原 `-a.md`；改写去敏规格新建 `-b.md`，关闭旧会话后重启干净会话。

10. **波次清理、配额收口核验与常驻巡检防膨胀**
    单任务验收完毕立即 `tern-omp stop <BLOCK> --kill-session`，核验 `{"ok": true}` 且回执 `broker` 显示专属 Broker 已停（`alive: false`，外部 Broker 为 `detached`），不留孤儿 Broker 与 token 文件（参考文档第 3.2 节）。L2 Worker 汇报 `@coordinator [done]` 时须附 `stop` JSON 回执；Coordinator 计入完成前核对无僵尸窗格与孤儿 Broker，保持活跃 OMP `<= 4` 路，整波次收口后 `swarm{action: "kill"}` 回收 Worker。常驻 `cron` 巡检会话每轮先 `swarm{action: "status"}` 清理异常残留 worker，结合 `tern inspect --json` 区分活跃会话与异常；AGY 无法自行调用 `/compact`，须把重度读取与分析下放给即用即销的 Swarm Worker、仅回传精简结论，并在多轮累积后提示用户发送 `/compact`。

---

## 5. 标准 L2 Worker Brief 模板（模式 C 直接抄用）

Coordinator 调用 `swarm{action: "add", name: "<worker-name>", brief: ...}` 时，按此模板填充占位符：

```markdown
你是 L2 看护 worker `<worker-name>`，负责在独立 Tern OMP 会话中完成 `<任务目标>` 并独立实跑验收。

【工作范围】
- 仓库与 worktree：`<abs-worktree-path>`（只读任务可共用仓库，写任务严禁与他人共享目录）
- 状态、Prompt 与回复：`/tmp/<run>/state`、`/tmp/<run>/prompts/<task>.md`、`/tmp/<run>/replies/`
- 交付产物：`<期望 PR / commit / 报告文件路径>`

【必须遵守的工具与精确命令】
统一使用 `~/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp`（下称 `T`），仅 8 个子命令，均带 `--state-dir /tmp/<run>/state`（`broker` 除外）：
- `start --name <sess> --cwd <dir> --prompt-file <file>`（omp 报 `unknown flag: --afk-solver` 时加 `--no-broker`；跨机加 `--broker-url <url> --broker-token-file <file>`）
- `send <block> <file>`（必须是已存在文件，禁传裸字符串）
- `broker --listen <host:port> --token-file <PATH>`（仅跨机时在对端为本会话独立常驻一个）
- `answer <askId> --file /tmp/<run>/replies/<askId>.md --then-wait <block> --timeout <1200|1800>`（跨机加 `--broker-url <url> --broker-token-file <file>`）
- `answer <block> [--option <1-based|label>]... [--note <text>] [--other <text>] [--text <text>] [--answers-json <json>]`（仅无 Broker 会话的 `blocked_ask`）
- `status <block>`、`read <block>`
- `wait <block> --timeout 1200 --interval 5 --settle 2`（重度 IaC/多容器采证 `--timeout 1800`）
- `stop <block> --kill-session`
严禁猜测 `tail`/`screen` 等不存在的子命令，严禁 `tern wait --until idle=MS`。

【给 OMP 的任务契约（零内部干涉）】
写 `/tmp/<run>/prompts/<task>.md` 时只交付外部目标与边界：
1. 写清任务目标、工作目录与可改/禁改范围边界（共享 `TODO.md`、`AGENTS.md` 由 Coordinator 独占维护）、交付产物与验收标准。
2. **严禁干涉 OMP 内部工具与执行策略**：不限制或禁用 `subagent_swarm`、子代理、`ask`、skills 或工作流。
3. 要求完成后输出清晰总结（含变更文件、验证命令与结果）。

【执行与看护纪律】
1. `start` 拿到 `block` 后用 `run_command` 后台运行 `T wait <block> --timeout <1200|1800> …`，`WaitMsBeforeAsync: 500`、`NotificationTimeoutSeconds: <1500|2100>`，启动后结束本轮等待唤醒。
2. `ask`：读 `prompt`/`objective`/`cwd`，`write_file` 写 `/tmp/<run>/replies/<askId>.md`，后台运行 `T answer <askId> --file … --then-wait <block> --timeout <1200|1800> …`（同第 1 条参数），结束本轮；下次唤醒再按本纪律分流。涉重大未决方向先上报 `@coordinator`。
3. `broker_down`（exit 2，Broker 失联且有在途 `ask`）：读 `broker_error`、`surface_tail`、`foreground_process` 与在途 `pending_asks`；专属 Broker 不自动恢复，`stop` 后以 `start … -- --restore <omp_session_file>` 续跑，跨机 Broker 先恢复它或修正 token；处理不了上报 `@coordinator`。
4. `timeout`：先 `T status`/`T read` 查 `working`、`pending_jobs`、`recent_tools`、`last_event_at`、`foreground_process`；OMP 健康运行 `subagent_swarm`、构建、采证或测试时续跑后台 `wait`，**严禁打断健康子代理或盲目 `stop`**。
5. `blocked_ask`（仅无 Broker 会话）：读 `pending_asks` 后用表单模式 `T answer <block> …` 作答，确认 `ask_cleared: true` 后续挂 `wait`。
6. `assistant_error` / `exited`：按三级恢复（`send` → `Escape`/`Ctrl-c` → `--restore`）；`provider_refusal`（或安全拒绝致 `assistant_error`）**严禁原会话 steer 或覆盖 `-a.md`**，去敏新建 `-b.md`，关旧会话后重启，必要时上报 `@coordinator`。

【独立验收与收口】
OMP 报 `done` 后不采信其自述，亲自实跑：
- `<验收命令 1，例如 git -C <worktree> status && git -C <worktree> diff --stat>`
- `<验收命令 2，例如测试命令 / gh pr view / 健康检查>`
全部通过后执行 `T stop <block> --kill-session`（**严禁静默无效的 `tern session kill`**，兜底 `tern kill session <session_id>`），核验 `{"ok": true}` 且 `broker.alive == false`（外部 Broker 为 `detached`），再在消息板汇报 `@coordinator [done]`，附实测证据与含 `broker` 字段的 `stop` JSON 回执。
```

---

## 6. 深度参考与排障速查

见 [references/omp-jsonl-and-recovery.md](references/omp-jsonl-and-recovery.md)：第 1 节 JSONL 事件模型、判停公式与观测字段（含 Broker 字段）；第 2 节全部 11 个 `wait` 返回 `status` 与 12 个 `status` 综合态处置表；第 3 节三级恢复与故障速查（含 `unknown flag: --afk-solver`、`broker_down`、孤儿 Broker 核对与跨机 `401`）；第 4 节 `ask` 应答协议（4.1 HTTP Broker 主流程与端点，4.2–4.4 无 Broker 会话的 `HtmlFormModel` 键位与表单模式）。
