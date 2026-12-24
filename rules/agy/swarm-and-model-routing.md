---
alwaysApply: true
description: "Global rules for Swarm parallel workspaces and model routing across Carbon, Neon, and Hydrogen."
---

# Swarm 与多模型分工规范

## 并行写代码与调度方式

- 日常编排不要使用 `invoke_subagent`，应使用 `swarm`，并将任务拆分为细粒度、高并发的工作单元并行推进；Swarm worker 默认使用 `neon`（`gemini-4-neon-*`）。
- 多 worker 并行写代码时，必须使用 `workspace: "share"`。
- 所有子代理（含 swarm worker 与 `invoke_subagent` 子代理）都必须拿出可核验的直接证据（如具体文件路径及行号、实际执行的命令与实测输出、diff/commit、日志或运行现场记录）自证自己的报告是可信的，禁止只交口头结论或无证据自述；派工 brief 必须明确提出该自证要求，缺少可核验证据的报告一律不予采信。
- 任何 subagent（含 swarm worker 与 `invoke_subagent` 子代理）给出的报告都必须全量阅读，禁止只看摘要或截断跳读；采纳、引用或基于其继续决策前，必须回到对应文件、代码、日志或运行现场实地考察并核实其结论，禁止未经核实直接照搬。

## 模型职责分工

模型简称对应 `agy models` 中的精确模型 ID 与显示名（按需选择思考档位）：

| 简称 | 显示名 | 精确模型 ID（`agy models`） | 适用职责 |
|---|---|---|---|
| `hydrogen` | `Gemini 4 Hydrogen` | `gemini-4-hydrogen-low` / `gemini-4-hydrogen-medium` / `gemini-4-hydrogen-high` / `gemini-4-hydrogen-xhigh` | 调查与小规模代码任务（优先将任务拆分到它也能独立完成的粒度） |
| `neon` | `Gemini 4 Neon` | `gemini-4-neon-low` / `gemini-4-neon-medium` / `gemini-4-neon-high` / `gemini-4-neon-xhigh` | Swarm worker 默认执行模型；大型、复杂且只能由单个 worker/subagent 完成的代码任务 |
| `carbon` | `Gemini 4 Carbon` | `gemini-4-carbon-low` / `gemini-4-carbon-medium` / `gemini-4-carbon-high` | 高级模型，负责意图分析、设计分析、重要决策，也可直接参与执行 |

- **工具传参区分：**
  - `swarm`（`add` / `model`）与 `agy --model`：直接传入上表中的精确模型 ID 或显示名（以 `swarm` 的 `models` 动作返回为准）。
  - `invoke_subagent`（仅在明确需要或无法使用 `swarm` 时）：`Model` 参数仅支持 `inherit` / `flash_lite` / `flash` / `pro` 四个档位枚举，不接受 `hydrogen` / `neon` / `carbon` 模型名；其中 `flash_lite` 运行时路由到 `gemini-3.5-flash-lite`，并非 `Gemini 4 Hydrogen`。
