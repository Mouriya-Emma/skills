---
name: no-legacy-content-in-docs-check
description: "Remind when a doc edit leaves strikethrough legacy guidance, old-vs-new layers, or ad-hoc changelogs"
condition: [
  "~~[^~\\n]{2,}~~",
  "(?:旧版|原版|已废弃|已过时)[^\\n]{0,30}(?:新版|现改为|替换为|不再使用)",
  "(?m)^#{1,4}\\s*(?:变更记录|修改记录|更新日志|Changelog|Change\\s*Log)\\b"
]
question: "Does this markdown edit leave legacy or contradictory documentation layers (strikethrough old guidance, old-vs-new comparison, or ad-hoc non-git changelog sections) in a regular documentation file (excluding CHANGELOG.md and immutable PR/issue bodies)?"
scope: [
  "tool:edit(*.md)",
  "tool:write(*.md)"
]
repeatMode: "after-gap"
---

# 文档直接替换，不留遗留层或变更记录

按 `no-legacy-content-in-docs` 规则：

- 核实新结论后直接替换旧正文、示例和路径，历史交给 git，不要用删除线、追加更正或新旧对照保留旧指导。
- 不要在常规文档里维护非 git 的变更记录/更新日志，并顺手核对关联文档的语义一致性。
