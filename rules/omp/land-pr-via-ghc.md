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

- 按 `git` 规则，PR 合并一律走 `ghc land`，以 `--squash --delete-branch` 合并（不用 merge commit）：带 `ghc` 标签的交付 PR 用 `ghc land <PR> --issue <issue>` 核对最新补丁的有效 `PASS` review 结论后合入中转分支；中转 PR 在收口入队持锁修绿 CI 并完成验收后用 `ghc land <中转根> --tree` 提交事务落盘默认分支；未打 `ghc` 标签的普通 PR 直接用 `ghc land <PR>`（无需 `--issue`）跳过契约检查托管合并。
- 仅在明确不使用 `ghc` 流程的外部仓库且经确认时，才可直接合并。
