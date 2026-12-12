---
name: tern-omp-team
description: >-
  模式 C 三层波次统帅架构（L1 AGY Coordinator → L2 AGY Swarm Workers → L3 独立 Tern OMP Sessions）：
  并发 <= 4 配额、L2 模型档位选择、状态外化与 TODO.md 完工即删、AGENTS.md 缓存保鲜、L1 分层异步看护与保活定时器、消息板静默纪律、
  波次收口与常驻 cron 巡检防膨胀、以及标准 L2 Worker Brief 模板。
disable-model-invocation: true
---

# tern-omp-team：模式 C 多波次团队统帅与 L1/L2 治理

本 skill 用于**模式 C（跨仓、多波次、数小时或过夜无人值守大工程）**。单会话 CLI 与非阻塞看护见 `../tern-omp-session/SKILL.md`；`ask` 应答协议见 `../tern-omp-ask/SKILL.md`；异常处置与三级恢复见 `../tern-omp-recovery/SKILL.md`。

## 1. 三层波次架构与资源配额

- **拓扑**：`L1 AGY Coordinator` → `L2 AGY Swarm Workers`（1:1 映射）→ `L3 独立 Tern OMP Sessions`。
- **并发硬上限**：同波次活跃 OMP 严格 **`<= 4` 路**，防止宿主资源与上下文管理失控。
- **L2 看护模型档位**：默认用 `gemini-4-neon-medium` 承担常规单会话看护与实跑验收；仅在复杂跨仓依赖或强审验波次升到 `gemini-4-neon-high`。
- **Worktree 隔离**：所有并行写手必须各自拥有独立 repo 或 `git worktree`，严禁两个写入 OMP 共享同一工作目录；只读任务可共用仓库。

## 2. 长程治理纪律

1. **状态外化、`TODO.md` 完工即删与 `AGENTS.md` Prompt Cache 保鲜**
   - 执行期的波次状态、任务账本与调研/验收产物一律外化到 `/tmp/<run>/`（`state/`、`prompts/`、`replies/`）或临时专用 `TODO.md`。
   - `AGENTS.md` 保持静态（最多在开局写一次 `<= 3` 行指针，或直接通过 `@prompt.md` 传入路径），**严禁在波次推进中反复修改 `AGENTS.md`** 以免击穿全员 Prompt Cache。
   - 并行 OMP 严禁同时写入同一份 `TODO.md`，由 L1 Coordinator 独占维护。
   - **完工即删 `TODO.md`**：`TODO.md` 仅作执行期临时账本；**全部任务完全实现后必须立刻删除 `TODO.md`**（若开局曾在 `AGENTS.md` 写入指向它的临时指针，一并清理），**严禁将其作为未清理遗留留在仓库或工作区**。若存在剩余或后续待办事项，**只允许在最终汇报中口头描述**，禁止留存或改写进 `TODO.md`。

2. **分层异步看护与 L1 缓存保活**
   - 所有 `tern-omp wait` 与 `answer … --then-wait` 全部封在 L2 Worker 内；**L1 Coordinator 严禁自己周期性跑 `tern ls`/`tern inspect` 重复盯盘，也严禁设置 `< 600s` 的高频或递减短定时器**（如 480s→420s→360s→300s）。
   - L1 仅通过 `swarm_wait` 等待 L2 的 `@coordinator [done]` 或 `@coordinator [blocked]`。
   - 如需兜底保活定时器（防止 `carbon` 大上下文静默超 20 分钟掉缓存），设 `DurationSeconds` 为 **`900`–`1200`** 且 `TimerCondition: "any"`；重设前必须先用 `manage_task` 取消仍在运行的旧定时器，避免 `conflicting early termination condition "any"`。

3. **消息板静默纪律**
   - L2 Worker 仅在完工（`@coordinator [done]`）或阻塞裁决（`@coordinator [blocked]`）时发帖，**严禁发中间进度广播或 `@all`**，避免吵醒正在后台 `wait` 的兄弟 Worker。
   - 若 L2 在 `wait` 期间被无关消息板帖唤醒，无需重复操作，继续等待后台 `wait` 通知。

4. **波次收口、配额核验与常驻 `cron` 巡检防膨胀**
   - L2 验收通过并 `tern-omp stop <BLOCK> --kill-session` 后，在 `@coordinator [done]` 汇报中**必须附实测证据与含 `broker` 字段的 `stop` JSON 回执**。
   - L1 Coordinator 在波次收口或开下一波次前，执行 `tern-omp ls --state-dir /tmp/<run>/state` 核对 `active_count <= 4`、`orphan_broker_files` 为空且无僵尸窗格，随后用 `swarm{action: "kill"}` 回收已完工的 L2 Worker。
   - **全任务最终收口**：所有波次与任务全部完全实现并验收后，L1 Coordinator **必须立刻删除 `TODO.md`**（并清理开局在 `AGENTS.md` 中添加的对应临时指针），确认仓库与工作区不残留 `TODO.md`；任何剩余或后续待办事项一律**只口头描述**，不留文档。
   - 常驻 `cron` 巡检先 `swarm{action: "status"}` 清理残留 worker，结合 `tern-omp ls` / `tern inspect --json` 判活；重度分析下放即用即销 Worker，多轮累积后提示用户 `/compact`。

## 3. 标准 L2 Worker Brief 模板（模式 C 直接抄用）

Coordinator 调用 `swarm{action: "add", name: "<worker-name>", model: "gemini-4-neon-medium", brief: ...}` 时，按此模板填充占位符：

```markdown
你是 L2 看护 worker `<worker-name>`，负责在独立 Tern OMP 会话中完成 `<任务目标>` 并独立实跑验收。

【工作范围】
- 仓库与 worktree：`<abs-worktree-path>`（只读任务可共用仓库，写任务严禁与他人共享目录）
- 状态、Prompt 与回复：`/tmp/<run>/state`、`/tmp/<run>/prompts/<task>.md`、`/tmp/<run>/replies/`
- 交付产物：`<期望 PR / commit / 报告文件路径>`

【必须遵守的工具与精确命令】
统一使用 `~/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp`（下称 `T`），仅 9 个子命令，均带 `--state-dir /tmp/<run>/state`（`broker` 除外；放子命令前或后均可，亦可用 `TERN_OMP_STATE_DIR`）：
- `start --name <sess> --cwd <dir> --prompt-file <file>`（默认起专属 Broker；跨机加 `--broker-url <url> --broker-token-file <file>`；正常禁传 `--no-broker`）
- `send <block> <file>`（必须是已存在文件，禁传裸字符串）
- `broker --listen <host:port> --token-file <PATH>`（仅跨机时在对端为本会话独立常驻一个）
- `answer <askId> --file /tmp/<run>/replies/<askId>.md --then-wait <block> --timeout 1200`（跨机加 `--broker-url <url> --broker-token-file <file>`）
- `answer <block> [--option <1-based|label>]... [--note <text>] [--other <text>] [--text <text>] [--answers-json <json>]`（仅无 Broker 会话的 `blocked_ask`）
- `status <block>`、`read <block>`、`ls`
- `wait <block> --timeout 1200 --interval 5 --settle 2`（固定 1200s 作 20m 缓存保活心跳）
- `stop <block> --kill-session`
`write_file` 与 `T start` 会自动建目录，**无需提前 `mkdir -p` 或 `ls` 检查脚本**；严禁猜测 `tail`/`screen` 等不存在的子命令，严禁 `tern wait --until idle=MS`。

【给 OMP 的任务契约（零内部干涉）】
写 `/tmp/<run>/prompts/<task>.md` 时只交付外部目标与边界：
1. 写清任务目标、工作目录与可改/禁改范围边界（临时 `TODO.md` 与 `AGENTS.md` 由 Coordinator 独占维护并在全部任务完成后删除/清理，严禁私自新建或留存 `TODO.md`）、交付产物与验收标准。
2. **严禁干涉 OMP 内部工具与执行策略**：不限制或禁用 `subagent_swarm`、子代理、`ask`、skills 或工作流。
3. 要求完成后输出清晰总结（含变更文件、验证命令与结果）。

【执行与看护纪律】
1. `start` 拿到 `block` 后用 `run_command` 后台运行 `T wait <block> --timeout 1200 --interval 5 --settle 2 …`，`WaitMsBeforeAsync: 500`、`NotificationTimeoutSeconds: 1500`，启动后结束本轮等待唤醒。
2. **消息板静默**：仅在完工（`@coordinator [done]`）或需裁决（`@coordinator [blocked]`）时发帖，严禁发中间进度广播或 `@all`；若 `wait` 期间被无关消息板帖唤醒，无需重复操作。
3. `ask` / `blocked_ask` 三级分流（细则见 `~/.gemini/config/plugins/agent-skills/skills/tern-omp-ask/SKILL.md`）：① 已批架构/全局规则有唯一解 → 立即应答并留痕；② 本波次新代码自身告警/瑕疵 → 当波次修干净不留空挂工单；③ 越界/不可逆删除/真实业务取舍 → 先报 `@coordinator` 裁决再答。Broker 态写 `/tmp/<run>/replies/<askId>.md` 后后台 `T answer <askId> --file … --then-wait <block> --timeout 1200 …`；无 Broker 态用表单 `T answer <block> …` 核验 `ask_cleared: true` 后续挂 `wait`。
4. `broker_down`（exit 2，Broker 失联且有在途 `ask`）：读 `broker_error`、`surface_tail`、`foreground_process` 与 `pending_asks`；专属 Broker 不自动恢复，`stop` 后 `start … -- --restore <omp_session_file>` 续跑，跨机 Broker 先恢复它或修正 token；处理不了上报 `@coordinator`。
5. `timeout`：直接看返回 JSON 里的 `healthy`、`working`、`stalled_sec`、`pending_jobs` 与 `recent_tools`。**`healthy: true` 时严禁补跑 `T status`/`T read`，一步直接续挂后台 `wait`**；仅 `healthy: false` 时才检查自带的 `surface_tail` 与 `foreground_process`，健康长任务继续等，**严禁打断健康子代理或盲目 `stop`**。
6. `assistant_error` / `exited`：按三级恢复（`send` → `Escape`/`Ctrl-c` → `--restore`，细则见 `~/.gemini/config/plugins/agent-skills/skills/tern-omp-recovery/SKILL.md`）；`provider_refusal`（或安全拒绝致 `assistant_error`）**严禁原会话 steer 或覆盖 `-a.md`**，去敏新建 `-b.md`，关旧会话后重启，必要时上报 `@coordinator`。

【独立验收与收口】
OMP 报 `done` 后不采信其自述，亲自实跑：
- `<验收命令 1，例如 git -C <worktree> status && git -C <worktree> diff --stat>`
- `<验收命令 2，例如测试命令 / gh pr view / 健康检查>`
全部通过后执行 `T stop <block> --kill-session`（**严禁静默无效的 `tern session kill`**，兜底 `tern kill session <session_id>`），核验 `{"ok": true}` 且 `broker.alive == false`（外部 Broker 为 `detached`），再在消息板汇报 `@coordinator [done]`，附实测证据与含 `broker` 字段的 `stop` JSON 回执。
```
