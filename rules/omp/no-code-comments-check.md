---
name: no-code-comments-check
description: "Remind when added code includes explanatory comments outside devops/IaC repos"
condition: [
  "(?m)^[ \\t]*//(?![ \\t]*(?:@ts-|eslint-|biome-ignore|oxlint-|nolint|noinspection|pragma|SAFETY:|///\\s*<reference))",
  "(?m)^[ \\t]*/\\*(?![ \\t]*(?:eslint|biome|istanbul|v8|c8|@preserve|@license))",
  "(?m)^[ \\t]*#(?!!|\\[|!\\[|[ \\t]*(?:type:|noqa|pragma|pyright|ruff|mypy|fmt:|isort:))"
]
question: "Does the added code contain explanatory comments rather than functional annotations (such as linter/type directives or special error-handling markers) in a non-devops repository? Answer no if this file is in an infrastructure/devops/IaC/CI repo (homelab-tf, pve-vctcn, homelab-apps, homelab-trading, etc.) or only has functional annotations."
scope: [
  "tool:edit(*.{ts,tsx,js,jsx,mts,cts,mjs,cjs,rs,go,py,swift})",
  "tool:write(*.{ts,tsx,js,jsx,mts,cts,mjs,cjs,rs,go,py,swift})"
]
repeatMode: "after-gap"
---

# 清理新增的代码解释性注释

按 `no-code-comments` 规则，非基础设施/运维（devops、IaC、workload、CI 基础设施）仓库禁止在代码中写注释，只允许保留功能性标注（如特殊检查标注或特殊错误处理标注）。

- 请删除刚添加的解释性注释，保留必要的功能性标注。
