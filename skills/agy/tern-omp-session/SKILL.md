---
name: tern-omp-session
description: >-
  单 OMP 会话全生命周期驱动与非阻塞看护：scripts/tern-omp 9 个精确子命令、AGY 标准非阻塞 start→wait→stop 调用模板、
  20 分钟 AGY Prompt Cache 保活与健康超时心跳、整段自包含 @prompt.md 与 OMP 零内部干涉自治、结构化回收、独立实跑验收与收口核验。
disable-model-invocation: true
---

# tern-omp-session：单 OMP 会话驱动与非阻塞看护

本 skill 负责单个 Tern OMP 会话的启动、派单、异步看护、结果回收、独立验收与清理收口（模式 A 收尾、模式 B 直驱、模式 C 的 L2 Worker 均按本 skill 执行）。

- 收到 `status: "ask"` / `blocked_ask` 或需配置跨机 Broker 时，转 `../tern-omp-ask/SKILL.md`。
- 收到非 `done` 异常态（`broker_down`、`provider_refusal`、`assistant_error`、`exited`、`gone`、`idle_after_work`、`inspect_failed`、`timeout` 且 `healthy: false`）或排障时，转 `../tern-omp-recovery/SKILL.md`。
- 需核对 JSONL 判停公式、事件模型或全部观测字段含义时，转 `../tern-omp-observability/SKILL.md`。

## 1. 标准工具入口与通用参数

固定稳定路径（由 `skills-sync` 软链部署）：

```text
~/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp
```

- 全分支输出 JSON（报错向 stderr 输出 JSON 并返回非零退出码），可用 `--help` 核对；**严禁手搓 `tern wait --until idle=MS` 或临时轮询，禁猜未定义子命令（无 `tail`/`screen`）**。
- 除 `broker` 外均接受 `--state-dir`（默认 `/tmp/tern-omp-state`，也支持环境变量 `TERN_OMP_STATE_DIR`）与 `--window <key>`，且这两个参数**可放在子命令之前或之后**。
- **`ask` 默认走 HTTP Broker**：`start` 默认拉起专属 Broker 并传 `--afk-solver <url>`（由 `omp-ask-ng` 插件注册，不出现在 `omp --help`）；显式传 `--no-broker` **仅限确认旧环境报 `unknown flag: --afk-solver` 时兜底**，正常禁止传入。

### 九个精确子命令

| 子命令 | 精确签名 | 关键行为与返回 |
|---|---|---|
| `start` | `tern-omp start --name <sess> --cwd <dir> [--prompt-file <file>] [--idle] [--state-dir …] [--window <key>] [--broker-url <url> [--broker-token-file <file>] \| --no-broker] [-- omp-args...]` | 未传 `--idle` 须给存在的 `--prompt-file`（`@<abs_file>` 传给 omp），自动创建 `--state-dir`。默认在 `127.0.0.1:0` 拉起专属 Broker 并经 `--afk-solver` + `OMP_AFK_SOLVER_TOKEN_FILE` 启动 omp；`--broker-url` 接外部 Broker（`stop` 不停）；`--no-broker` 仅限旧环境报 `unknown flag: --afk-solver` 时兜底。返回 `{ok, session_name, session_id, block, baseline_users, state_file}`，挂载 Broker 时附 `broker_*` 字段。 |
| `send` | `tern-omp send <block> [<file> \| --prompt-file <file>] [--raw-paste] [--state-dir …] [--window <key>]` | 二选一必须给已存在的文件（禁传裸字符串）。先刷新 `baseline_users`；`<= 4096` 字节或 `--raw-paste` 时整段 `paste` + `Return`，更大文件改发短指令令 OMP 读绝对路径（`mode: "file_pointer"`）。 |
| `broker` | `tern-omp broker --listen <host:port> [--token-env <VAR> \| --token-file <PATH>] [--state-file <PATH>] [--keepalive 15]` | 前台常驻 HTTP v1 ask Broker，仅跨机时手工在对端为每个会话起一个；非回环地址无 token 拒启（exit 2），启用 token 后错 Bearer 一律 `401`。协议见 `../tern-omp-ask/SKILL.md`。 |
| `answer` | Broker 模式：`tern-omp answer <askId> (--file <reply.md> \| --reply <text>) [--block <block> \| --broker-url <url> [--broker-token-file <file>]] [--then-wait <block>] [--timeout 1200] [--interval 5] [--settle 2] [--max-chars 12000] [--surface-lines\|--lines 80] [--state-dir …] [--window <key>]`<br>表单模式（仅无 Broker 会话）：`tern-omp answer <block> [--option <1-based\|label>]... [--other <text>] [--text <text>] [--note <text>] [--answers-json <json>\|--answers-file <file>] [--tool-call-id <id>] [--verify-timeout 5] [--no-verify] [--dry-run] [--force] [--state-dir …] [--window <key>]` | 给 `--file`/`--reply` 即 Broker 模式：向 Broker 提交自然语言答复；无 `--then-wait` 返回 `{ok, mode: "broker", ask_id, status: "answered", broker_url}`，有 `--then-wait` 则接着等，输出与退出码同 `wait` 并附 `answered_ask_id`；失败 stderr JSON、exit 1。表单模式按 `HtmlFormModel` 键位应答 `blocked_ask` 并核验 `ask_cleared`（严禁手搓 `tern send keys`），挂 Broker 的会话直接拒绝。详情见 `../tern-omp-ask/SKILL.md`。 |
| `status` | `tern-omp status <block> [--state-dir …] [--window <key>]` | 非阻塞聚合 `tern inspect`、`tern process`、JSONL 与 Broker，返回 `working`、`pending_jobs`、`recent_tools`、`foreground_process`、`broker_pending_asks` 等与 12 个 `state` 之一。 |
| `wait` | `tern-omp wait <block> [--timeout 1200] [--interval 5] [--settle 2] [--max-chars 12000] [--surface-lines\|--lines 80] [--baseline-users <n>] [--state-dir …] [--window <key>]` | 双权威源判停等待器，返回 11 个 `status` 之一。`ask`：Broker 有待答 `ask`，附 `ask_id`/`prompt`/`pending_count` 等，exit 0；`timeout`（exit 124）：附 `healthy` 与 `stalled_sec`，健康运行态（`working == true` 且 `stalled_sec < 300`）省略 `surface_tail`/`foreground_process`/`last_assistant_text` 作极轻量保活心跳，疑似停滞才附全量诊断；`broker_down`：Broker 失联且 JSONL 有在途 `ask`（连续 2 次），`ok: false`，exit 2；无在途 `ask` 时照常报终态并附 `broker_alive: false`；`blocked_ask` 仅无 Broker 会话。退出码：终态/`ask`/阻塞 `0`，`timeout` `124`，`inspect_failed`/`broker_down` `2`。 |
| `read` | `tern-omp read <block> [--max-chars 16000] [--surface-lines\|--lines 80] [--no-surface] [--state-dir …] [--window <key>]` | 读取 `last_assistant_text`、`error_message`、`recent_tools`、`pending_jobs`、Broker 字段与可选 `surface_tail`。 |
| `ls` | `tern-omp ls [--state-dir …] [--window <key>]`（别名 `list`） | 聚合 `--state-dir` 状态文件、`tern inspect --json` 与 Broker 探活，返回 `active_count`、`gone_count`、`sessions[]`、`orphan_broker_files[]` 与 `untracked_omp_panes[]`，供核对 `<= 4` 配额与清理核验。 |
| `stop` | `tern-omp stop <block> [--force] [--kill-session] [--state-dir …] [--window <key>]` | **防误杀护栏**：`working == true` 或 `pending_jobs` 非空且无 `--force` 时拒绝（exit 1）。先 `tern close`（`--kill-session` 按 `session_id` 关整会话）再停专属 Broker、删 token/元数据/日志与 state，回执含 `broker` 字段（外部 Broker 为 `detached`）。**禁用静默无效的 `tern session kill`**，兜底 `tern kill session <session_id>`。 |

## 2. AGY 标准非阻塞调用模板

`write_file` 与 `tern-omp start` 会自动创建父目录，**无需提前 `mkdir -p` 或 `ls` 检查脚本**。

```bash
TERN_OMP="$HOME/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp"

# 1. 先用 write_file 写好自包含任务文件 /tmp/<run>/prompts/<task>.md，再直接启动 OMP
START_JSON=$("$TERN_OMP" start \
  --name "<run>-<task>" \
  --cwd "/abs/path/to/worktree" \
  --prompt-file "/tmp/<run>/prompts/<task>.md" \
  --state-dir "/tmp/<run>/state")
BLOCK=$(printf '%s' "$START_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["block"])')
```

第 2 步：**必须用 AGY `run_command` 异步后台等待**（切勿同步阻塞当前轮）：

- `CommandLine`:
  `~/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp wait <BLOCK> --timeout 1200 --interval 5 --settle 2 --state-dir /tmp/<run>/state`
- `WaitMsBeforeAsync`: **`500`**
- `NotificationTimeoutSeconds`: **`1500`**（严格 `>= --timeout`，避免中途空唤醒）

启动后立即结束当前轮等待系统通知（零轮询、零空转 token）。唤醒后按 `status` 分流：

- **`done`**：读 `last_assistant_text` 并亲自在目标 worktree/环境实跑验收；全部通过后执行：
  ```bash
  "$TERN_OMP" stop "$BLOCK" --kill-session --state-dir "/tmp/<run>/state"
  ```
- **`timeout`（极轻量 20m 保活心跳）**：若返回 `healthy: true`（`working == true` 且 `stalled_sec < 300`），**严禁再补调 `tern-omp status` 或 `read`**，当轮直接一步续挂后台 `tern-omp wait`；仅在 `healthy: false` 时读取返回中自带的 `surface_tail` / `foreground_process` 并按 `../tern-omp-recovery/SKILL.md` 排查。
- **`ask` / `blocked_ask`**：转 `../tern-omp-ask/SKILL.md` 按三级分流闭环作答。
- **`broker_down` / `provider_refusal` / `assistant_error` / `exited` / `gone` / `idle_after_work` / `inspect_failed`**：转 `../tern-omp-recovery/SKILL.md` 处置。

## 3. 单会话执行与看护纪律

1. **整段自包含 `@prompt.md` 与面向目标的契约交付**
   每轮任务文件一次性写清**目标、工作目录/可改与禁改范围边界、验证契约与产物路径**，经 `tern-omp start --prompt-file` 直传；禁 `$(cat ...)` 拼进命令行或拆碎追喂。
2. **OMP 自治与零内部干涉原则**
   只交付外部目标、目录边界与验收契约，**绝不指定、限制或禁用 OMP 自身的 `subagent_swarm`、子代理（`task`/`flow`/`fork_task`）、`ask`、skills 或任何内部执行策略**。OMP 运行 `subagent_swarm` 或后台测试/构建时，即使 `working: false`，只要 `pending_jobs` 非空就不能判停；单轮 `wait` 超时而作业健康推进时耐心续跑 `wait`，**严禁打断或要求 OMP 取消其内部子代理**。
3. **20 分钟 AGY 缓存保活与参数纪律**
   后台跑 `tern-omp wait` 或 `answer … --then-wait` 时，`WaitMsBeforeAsync` 设 `500`，`--timeout` 统一用 **`1200`（20 分钟）**、配 `NotificationTimeoutSeconds: 1500`：**不要拉长到 `1800` 以上**，避免越过 AGY 侧 Prompt Cache 驱逐拐点引发整段 cache miss；同时健康超时已自动瘦身为精简心跳 JSON，保活代价极低。
4. **Worktree 隔离**
   所有并行写手必须各自拥有独立 repo 或 `git worktree`。`omp` 创建 worktree 时会动态迁移 `omp_session_file`，`tern-omp` 每次轮询实时重读最新路径并容忍冷启动未落盘（机理见 `../tern-omp-observability/SKILL.md`）。
5. **结构化回收优先，`timeout` 绝不等于 `done`**
   正常结果优先读 JSONL 抽出的 `last_assistant_text`（规避 detached pane `cols=55/80` 折行噪点）；仅在异常、阻塞或空输出时看 `surface_tail` 与 `foreground_process`。`wait` 返回 `timeout`（exit 124）且 `healthy: true` 时禁补跑 `status`/`read`；**严禁仅凭磁盘出现半成品文件就在 `working == true` 时 `stop` 误杀会话**。
6. **独立实跑验收铁律（不采信 OMP 自述）**
   OMP 返回 `done` 仅代表其自认为完成。必须亲自在目标 worktree/环境中实跑关键验证（`git status` / `git diff`、单元或集成测试、二进制版本输出、`gh pr view` checks 状态、服务健康检查），全部核实通过后才可收口。
7. **收口清理与回执核验**
   验收完毕立即 `tern-omp stop <BLOCK> --kill-session --state-dir <dir>`，核验 `{"ok": true}` 且 `broker` 已停（`alive: false` 且 `files_removed: true`，外部 Broker 为 `detached`），必要时用 `tern-omp ls --state-dir <dir>` 确认无僵尸窗格与 `orphan_broker_files`。全部任务完全实现后，若期间维护过 `TODO.md`，**必须立刻删除 `TODO.md`**（并清理 `AGENTS.md` 中为此写入的临时指针），禁止作为未清理遗留留在仓库或工作区；若有后续待办事项，**只允许口头描述**。
