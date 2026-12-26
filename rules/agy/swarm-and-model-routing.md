---
alwaysApply: true
description: "Global rules for Swarm parallel workspaces and model routing across Carbon, Neon, and Hydrogen."
---

# Swarm 与多模型分工规范

## 调度职责与并发编排

- 日常编排优先使用 `swarm`，并将任务拆分为细粒度、互不碰撞的工作单元并行推进；开启 Swarm 并行交付时，coordinator 只负责分诊调度、规则把关、状态同步与只读核查，不下场直接修改业务代码或代跑长耗时实施与验证，覆盖内置 skill 中「coordinator 可自做小型改码/终测」的建议。
- **单次任务隔离（禁止复用）：** 每个 issue 的实现 coder 独立专人专单，禁止跨单复用，交付 PR 合入目标分支交接或确认阻塞后及时 `kill`；每次交付 PR 的只读 diff 审查与每次中转证据包审查（含 `FAIL` 重采后的复审）必须新开一次性只读审查 worker（`workspace: "inherit"`），结论发布后立即 `kill`，严禁复用前轮审者。
- **工作区与跨仓 Worktree 隔离：** 覆盖内置 skill 默认 `inherit` 的建议，凡并行修改、切分支或构建主仓库的 worker 必须使用 `workspace: "share"`（仅纯只读排查、只读审查与运行在独立 `/tmp/` 外部仓 worktree 内的 worker 除外）。涉及跨仓库（非主仓库）并行开发、构建或运行验收时，禁止多个 worker 直接编辑该外部仓库主检出或并发执行 `git worktree`；必须设立唯一专职 worktree 管家 worker，在 `/tmp/` 下基于最新 `origin/main` 串行创建、重建并清理隔离 worktree，且避开其他会话持有的活跃 worktree，业务 worker 仅限在分配给自己的 `/tmp/` 目录内工作。
- **本地运行时资源与测试并发隔离：** 多 worker 在宿主机并行跑本地端到端验收时，coordinator 须在派工 brief 中分配互斥的端口区间、独立 `/tmp/` 状态目录（含独立数据库/配置/运行路径）和独立 `ego-browser` 空间名，并在交付或收尾前核对关闭浏览器空间、停止自建进程与清理临时目录。同时控制重型测试与全量构建的并发度（优先指定单 worker 或受控并发跑法）；并发期间出现的时序类失败须在隔离状态下独立重跑通过并附实测输出，禁止以未复核的并发失败充当通过或阻塞依据。
- **锁交接与长程可观测：** 同 Swarm 内由 coder 交接给新建 transit worker 时，coder 退出前应释放 `ghc claim` 或由同 Swarm 接任的 transit worker 显式接管；遇到外部其他会话持有的 `ghc claim` 必须直接跳过，严禁强行抢锁。每波中转落盘后，coordinator 须及时同步主仓库本地 `main`（无本地未提交冲突时）并向用户回报可核验进度；面向持续新增任务的场景，波次间与收尾前必须派只读分诊 worker 复核新增 issue 与前置阻塞解锁状态。worker 处于 `waiting` 且长时间未发帖时，coordinator 须按 `subagent-delegation` 抽查对应 `transcript.jsonl` 末尾记录以区分「等待后台测试完成」与「异常停滞」。
- **自证与全量核实：** 所有子代理（含 swarm worker 与 `invoke_subagent` 子代理）都必须拿出可核验的直接证据（如具体文件路径及行号、实际执行的命令与实测输出、diff/commit、日志或运行现场记录）自证自己的报告是可信的，禁止只交口头结论或无证据自述；派工 brief 必须明确提出该自证要求，缺少可核验证据的报告一律不予采信。任何 subagent（含 swarm worker 与 `invoke_subagent` 子代理）给出的报告都必须全量阅读，禁止只看摘要或截断跳读；采纳、引用或基于其继续决策前，必须回到对应文件、代码、日志或运行现场实地考察并核实其结论，禁止未经核实直接照搬。

## 模型职责分工

模型选择按以下优先级执行（高优先级覆盖低优先级）：

1. 用户在本轮显式指定的模型约束（如全局只用 `hydrogen` 或指定单 worker 模型）。
2. 本地 `swarm_monitor` 规范对 `monitor` 的轻量化要求（强制切换至 `gemini-4-hydrogen-high`，并在到达 24 轮 tick 上限后轮换 `monitor-N`）。
3. 本规则默认的 Swarm worker 执行模型 `neon`（`gemini-4-neon-*`）。
4. 内置 `swarm` skill 默认跟随 coordinator 自身模型的策略。

模型简称对应 `agy models` 中的精确模型 ID 与显示名（按需选择思考档位）：

| 简称 | 显示名 | 精确模型 ID（`agy models`） | 适用职责 |
|---|---|---|---|
| `hydrogen` | `Gemini 4 Hydrogen` | `gemini-4-hydrogen-low` / `gemini-4-hydrogen-medium` / `gemini-4-hydrogen-high` / `gemini-4-hydrogen-xhigh` | 调查与小规模代码任务（优先将任务拆分到它也能独立完成的粒度） |
| `neon` | `Gemini 4 Neon` | `gemini-4-neon-low` / `gemini-4-neon-medium` / `gemini-4-neon-high` / `gemini-4-neon-xhigh` | Swarm worker 默认执行模型；大型、复杂且只能由单个 worker/subagent 完成的代码任务 |
| `carbon` | `Gemini 4 Carbon` | `gemini-4-carbon-low` / `gemini-4-carbon-medium` / `gemini-4-carbon-high` | 高级模型，负责意图分析、设计分析、重要决策，也可直接参与执行 |

- **工具传参区分：**
  - `swarm`（`add` / `model`）与 `agy --model`：直接传入上表中的精确模型 ID 或显示名（以 `swarm` 的 `models` 动作返回为准）。
  - `invoke_subagent`（仅在明确需要或无法使用 `swarm` 时）：`Model` 参数仅支持 `inherit` / `flash_lite` / `flash` / `pro` 四个档位枚举，不接受 `hydrogen` / `neon` / `carbon` 模型名；其中 `flash_lite` 运行时路由到 `gemini-3.5-flash-lite`，并非 `Gemini 4 Hydrogen`。
