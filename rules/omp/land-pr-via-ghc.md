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

- 按 `git` 规则，PR 合并一律走 `ghc land`，以 `--squash --delete-branch` 合并（不用 merge commit）：交付 PR 用 `ghc land <PR> --issue <issue>`，核对最新 patch-id 的有效 `PASS` review 结论、必要时 rebase 到中转分支后合入，不等检查；中转 PR 用 `ghc land <中转根> --tree`，必要时 rebase 到默认分支、等新 HEAD 检查通过、核对证据后落盘。
- 仅在明确不使用 `ghc` 流程的外部仓库且经确认时，才可直接合并。
