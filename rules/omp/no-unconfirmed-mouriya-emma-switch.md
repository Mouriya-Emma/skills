---
name: no-unconfirmed-mouriya-emma-switch
description: "Never switch gh auth to Mouriya-Emma without explicit user confirmation, and switch back to RiriAgent immediately afterward"
condition: "\\bgh\\s+auth\\s+switch\\b(?:\\\\[^n]|[^\\\\\"\\n;&|])*\\bMouriya-Emma\\b"
scope: ["tool:bash", "tool:eval"]
repeatMode: "once"
---

# 切到 Mouriya-Emma 前必须确认已获用户批准

日常 git/gh 操作默认使用 **RiriAgent**；未经用户明确确认，严禁切换到 **Mouriya-Emma**。

- 若本轮尚未获得用户明确许可，立即停下并先向用户说明目标账号与理由，等确认后再切换。
- 若已获准临时切换，操作完成后必须立刻切回 `RiriAgent`，用 `gh auth status` 验证并向用户告知；切回失败则立即停止所有 `gh` 操作并报告。
