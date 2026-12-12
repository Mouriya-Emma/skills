---
name: use-wt-instead-of-git-worktree-add
description: "In omp, use the `wt` tool rather than manual `git worktree add` to create and switch worktrees"
condition: "\\bgit\\b(?:\\s+-C\\s+\\S+)?\\s+worktree\\s+add\\b"
scope: ["tool:bash", "tool:eval"]
repeatMode: "once"
---

# 在 omp 中改用 `wt` 工具创建 worktree

不要在当前仓库手工执行 `git worktree add` 切工作区。

- 按 `git-worktree` 规则，需要切换独立 worktree（处理 issue 或避免在 `main` 上与其他 agent 冲突）时，直接调用 omp 的 `wt` 工具自动创建并迁入 worktree（同时保持会话路径同步）。
- 仅在自动化测试夹具或显式跨仓脚本中必须构造临时 git worktree 时，才直接调用 `git worktree add`。
