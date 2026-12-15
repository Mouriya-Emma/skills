---
name: tern-omp-lead
description: >-
  AGY 作为技术负责人（Leader / Coordinator）在 Tern 中编排、领导和看护一个或多个 omp 会话完成长程工程任务的入口路由：
  涵盖 AGY 原生 swarm 与外部 Tern omp 的四模式选型（纯 AGY swarm vs Issue 树契约交接 vs 单 AGY 直驱单 omp vs
  三层波次统帅架构）、专用 `scripts/tern-omp` 非阻塞单会话驱动与验收、多波次 L1/L2 团队治理与 Brief 模板、
  HTTP Broker / 表单 `ask` 三级分流应答闭环、异常处置与三级恢复、以及双权威源 JSONL 状态机观测。
  凡用户在 AGY 中提及用 tern 跑 omp、领导 omp 团队、盯紧 omp、长程多波次交付或过夜无人值守驱动 omp 时先读本 skill，再按能力进入下一层隐藏 skill。
---

# tern-omp-lead：AGY 领导 Tern OMP 路由

本 skill 是 AGY 通过本机 Tern session daemon 驱动、看护并验收独立 `omp` 会话的入口路由，并托管统一 CLI：

```text
~/.gemini/config/plugins/agent-skills/skills/tern-omp-lead/scripts/tern-omp
```

Tern 跨 harness 通用原语见 `tern-orchestration`，GUI/无头测试见 `tern`。

## 定位与能力互补

| 角色 | 核心优势 | 承担职责 |
|---|---|---|
| **AGY（领导者 / 指挥部 / 独立验收官）** | Carbon 高阶跨仓架构规划、`writing-complex-issues` Issue 树设计、`swarm` 多路并发勘探与审查、`swarm_wait` + 后台 `run_command` + `schedule` 非阻塞长程看护 | 拆解目标与波次依赖、维护执行期外化清单、隔离派单与异步看护、独立实跑验收、统筹清理与汇总交付 |
| **OMP（重装执行者 / 持久透明执行器）** | 单仓深度自治交付闭环（`delivering-issues`、`landing-transit`、`wt`、`ghc ev`、`ghc land`、TTSR 纠偏）；独立 Tern 会话（TSP 原生 surface + `.jsonl`），人类可切屏接管，中断可 `--restore` 续跑 | 在独立 repo 或 `git worktree` 中完成代码改造、测试采证、PR 创建修整与多阶段实现 |

## 第 0 步：四模式选型

先按任务规模与是否需要 OMP 专属交付闭环选型，**能用纯 AGY `swarm` 完成的任务严禁拉起 Tern**：

| 模式 | 拓扑 | 适用场景 | 交接契约与进入哪一层 |
|---|---|---|---|
| **模式 0：纯 AGY `swarm`（严禁碰 Tern）** | AGY Coordinator → Swarm Workers（`workspace: "share"`） | 单仓细粒度并行改码、全仓只读勘探、文档/规则更新、多路 `review-pr`（半小时内闭环） | 走 Swarm 消息板协作；不启动任何 Tern 会话，无需加载下层 skill |
| **模式 A：Issue 树契约交接** | AGY 建 Issue 树 → 单 Tern OMP（`处理#<root>`） | 单仓重度 `delivering-issues` + `landing-transit` 标准交付，或人类在场把控大节点 | 交付通过 `ghc lint --tree` 的 Issue 树；需无人值守收尾时进 `../tern-omp-session/SKILL.md` 挂后台 `wait` 并接力 `review-pr` |
| **模式 B：单 AGY 直驱单 OMP** | 单 AGY → `tern-omp` → 1 个独立 Tern OMP | 单仓强顺序依赖的多阶段长任务（Stage 1→N），需保留 OMP 连续上下文但无需并发 | 进 `../tern-omp-session/SKILL.md` 投递完整 Spec 文件并异步看护 |
| **模式 C：三层波次统帅架构** | L1 AGY Coordinator → L2 AGY Swarm Workers（1:1）→ L3 独立 Tern OMP Sessions | 跨仓、多波次、数小时或过夜无人值守大工程 | 并发上限 `<= 4` 路 OMP；进 `../tern-omp-team/SKILL.md` 统筹波次与派发 L2 Worker，单会话操作见 `../tern-omp-session/SKILL.md` |

## 下一层隐藏 skill（按能力按需加载）

下一层 skill 不在 skill 目录里列出，按同级相对路径 `../<name>/SKILL.md` 读取，只加载当前阶段所需的能力：

| 能力 / 当前阶段 | skill |
|---|---|
| 单 OMP 会话全生命周期驱动与看护：`tern-omp` 9 个精确子命令、AGY 标准非阻塞 `start`→`wait`（`1200s` 缓存保活与健康超时心跳）→`stop` 模板、自包含 `@prompt.md` 与零内部干涉、独立实跑验收与收口 | `../tern-omp-session/SKILL.md` |
| 模式 C 多波次团队统帅：L1/L2/L3 拓扑与 `<= 4` 并发配额、L2 模型档位、状态外化与 `TODO.md` 完工即删、`AGENTS.md` 保鲜、L1 保活定时器与消息板静默纪律、波次收口与常驻 `cron` 巡检、标准 L2 Worker Brief 模板 | `../tern-omp-team/SKILL.md` |
| `ask` 应答闭环与 HTTP Broker：三级分流准则、专属/跨机 Broker 主流程与 HTTP v1 端点、`answer <askId> --file … --then-wait` 闭环、以及旧环境 `--no-broker` 表单模式与 `HtmlFormModel` 键位 | `../tern-omp-ask/SKILL.md` |
| 异常处置、三级恢复与常见故障排查：`wait` 11 个 `status` 与 `status` 12 个 `state` 处置矩阵、最小破坏三级恢复（Steer → Interrupt → `--restore`）、`provider_refusal`/`assistant_stop_error` 去敏重开、常见故障速查 | `../tern-omp-recovery/SKILL.md` |
| 双权威源状态机与观测字段：`tern inspect --json` 与 `omp_session_file` JSONL 事件模型（冷启动、`session-move`、TTSR、PTY/`subagent_swarm`/`--restore` 销账）、四重判停与早退公式、全量观测字段定义 | `../tern-omp-observability/SKILL.md` |

## 跨层红线

- **只操作自己创建的会话**：严禁对用户原有的 Tern 窗格执行 `send`、`close`、`kill` 或 `focus`。
- **统一经 `scripts/tern-omp` 控制**：严禁手搓 `tern wait --until idle=MS`、严禁猜测未定义子命令（无 `tail`/`screen`）、严禁使用静默无效的 `tern session kill`（兜底命令为 `tern kill session <session_id>`）。
- **OMP 自治与零内部干涉**：只交付外部目标、目录边界与验收契约，严禁限制或禁用 OMP 自身的 `subagent_swarm`、子代理、`ask`、skills 或内部策略。
- **独立实跑验收**：OMP 返回 `done` 仅代表其自述完成，必须亲自在目标 worktree/环境实跑关键验证后再收口或汇报。
- **完工即删 `TODO.md`**：执行期用于外化进度的 `TODO.md` 在全部任务完全实现后**必须立刻删除**（若开局曾在 `AGENTS.md` 写入指向它的临时指针，一并清理），严禁作为未清理遗留留在仓库或工作区；若存在剩余或后续待办事项，**只允许口头描述**，禁止留存或改写进 `TODO.md`。
