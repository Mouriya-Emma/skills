---
name: land-pr-via-ghc
description: "Land PRs through `ghc land` rather than raw `gh pr merge`"
condition: [
  "\\bgh\\s+pr\\s+merge\\b",
  "\"op\"\\s*:\\s*\"(?:pr_merge|merge_pr)\""
]
scope: ["tool:bash", "tool:github", "tool:eval"]
repeatMode: "once"
---

# PR 落盘一律经 `ghc land`

不要直接调用 `gh pr merge` 合并 PR。

- 按 `git` 规则，PR 落盘一律走 `ghc land`：它负责核对最新 patch-id 的有效 `PASS` review 结论、必要时 rebase 到最新 base、等待新 HEAD 检查通过，并以 `--squash --delete-branch` 合并（不用 merge commit）。
- 仅在明确不使用 `ghc` 流程的外部仓库且经确认时，才可直接合并。
