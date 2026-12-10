---
alwaysApply: true
---

# 子代理派工与执行记录（omp）

- **档位：** `task:low` 是以完整思考质量运行的更快、更便宜的模型档；有界的机械改动、按已定事实更新文档、AST/类型/lint/cast 迁移和只读核查默认交给它，不需要 bash 与写权限的纯只读审计交给 `task:readonly`。只有两类工作用 `task:mid`（仅本轮对话获用户明确允许时可用 `task:high`），不交给 `task:low`：真实 runtime e2e（PTY、OrbStack 沙箱、浏览器、真实 `omp --model` 运行、issue 的独立验收），以及跨文件的复杂行为综合或隐蔽问题调试。
- **执行记录：** 引用子代理的结论或回答状态追问前，先读 `history://<id>` 或 `agent://<id>`，核对实际执行的命令、改动与输出；`wait` 状态行（`stage: …`、`~NN%`）只是子代理自报的标签，不是证据。
- **终止：** 子代理或后台任务偏离任务时，用 `proc://<id>/kill` 终止。
