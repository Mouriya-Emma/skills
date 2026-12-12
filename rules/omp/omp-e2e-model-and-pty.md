---
name: omp-e2e-model-and-pty
description: "When running omp e2e, try futureppo-pool models first (with 30s timeout) before fallback models, and prefer bash pty: true over omp -p"
condition: [
  "\\bomp\\b(?:\\\\[^n]|[^\\\\\"\\n;&|])*--model(?:\\s+|=)[\"']?(?:anthropic/|opencode-go/)",
  "\\bomp\\b(?:\\\\[^n]|[^\\\\\"\\n;&|])*(?:\\s-p\\b|\\s--print\\b)"
]
scope: ["tool:bash", "tool:eval"]
repeatMode: "once"
---

# omp e2e 优先走 PTY 与 `futureppo-pool` 模型链

按 `omp-maintenance` 与 `omp-maintenance-e2e` 规则：

- **入口：** 优先用 `bash` 的 `pty: true` 交互运行 `omp`（配合 `write_stdin` 与 `kill_session`），观察真实渲染与落盘副作用；仅在 PTY 覆盖不了的场景才用 `omp -p`。
- **模型顺序：** 先按顺序试 `futureppo-pool/nemotron-3-ultra-550b-a55b` → `futureppo-pool/grok-4.5` → `futureppo-pool/IFM/K2-Horizon-375B-A23B` → `futureppo-pool/grok-4.7` → `futureppo-pool/nemotron-3.5-super-vl-120b-a12b`（单模型超 30 秒无回复立即打断切换）；仅在 `futureppo-pool` 失败或超时后才回退 `opencode-go/deepseek-v4.1-flash` → `anthropic/claude-haiku-5-5`，不跳过 `futureppo-pool` 起手用回退模型。
