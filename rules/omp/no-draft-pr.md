---
name: no-draft-pr
description: "Never create a draft PR or convert an existing PR back to draft"
condition: [
  "\\bgh\\s+pr\\s+create\\b(?:\\\\[^n]|[^\\\\\"\\n;&|])*(?:\\s--draft\\b|\\s-d\\b)",
  "\\bgh\\s+pr\\s+ready\\b(?:\\\\[^n]|[^\\\\\"\\n;&|])*--undo\\b",
  "\"op\"\\s*:\\s*\"(?:pr_create|create_pr|pr_update)\"(?:\\\\[^n]|[^\\\\\"\\n}])*\"draft\"\\s*:\\s*true\\b",
  "\"draft\"\\s*:\\s*true\\b(?:\\\\[^n]|[^\\\\\"\\n}])*\"op\"\\s*:\\s*\"(?:pr_create|create_pr|pr_update)\""
]
scope: ["tool:bash", "tool:github", "tool:eval"]
repeatMode: "always"
---

# PR 禁止设置为 draft

不要创建 draft PR（不要给 `gh pr create` 传 `--draft` / `-d`，也不要在 GitHub 工具里传 `draft: true`），也不要用 `gh pr ready --undo` 把已有 PR 退回 draft。

- 直接创建普通 open PR：带 `ghc` 标签的受管交付 PR 按 `writing-pr` 填齐 closing keyword 与实现说明，中转 PR 按 `landing-transit` 的模板并带 `ghc` 与队列事务标签，未打 `ghc` 标签的普通 PR 用 `ghc template --pr`。
