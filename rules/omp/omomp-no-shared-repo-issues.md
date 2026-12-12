---
name: omomp-no-shared-repo-issues
description: "Never open GitHub issues in oh-my-omp/shared; open shared/cross-repo issues in oh-my-omp/omp-config instead"
condition: [
  "\\bgh\\s+issue\\s+create\\b(?:\\\\[^n]|[^\\\\\"\\n;&|])*oh-my-omp/shared\\b",
  "repos/oh-my-omp/shared/issues",
  "\"repo\"\\s*:\\s*\"oh-my-omp/shared\"(?:\\\\[^n]|[^\\\\\"\\n}])*\"op\"\\s*:\\s*\"issue_create\"",
  "\"op\"\\s*:\\s*\"issue_create\"(?:\\\\[^n]|[^\\\\\"\\n}])*\"repo\"\\s*:\\s*\"oh-my-omp/shared\""
]
scope: ["tool:bash", "tool:github", "tool:eval"]
repeatMode: "always"
---

# `oh-my-omp/shared` 不开 issue

按 `omomp-plugin-paradigm` 规则，`oh-my-omp/shared` 不承载 issue。

- 涉及 `oh-my-omp/shared` 或跨仓库公共能力的 RFC、umbrella 与 child issue 一律开在 `oh-my-omp/omp-config`。
- 改 `oh-my-omp/shared` 的 PR 仍开在 `oh-my-omp/shared`，正文用 `Closes oh-my-omp/omp-config#N` 关联关闭。
