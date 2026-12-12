---
name: user-skill-bash-via-source-repo
description: "Never mutate deployed or generated user-level skill/rule directories from shell; edit the source git repo and run bin/skills-sync"
condition: [
  "(?:>>?|\\b(?:tee|cp|mv|rm|ln|mkdir|touch|chmod)\\b|\\bsed\\s+-i\\b|\\bperl\\s+-[^\\s]*i\\b)(?:\\\\[^n]|[^\\\\\"\\n;&|])*(?:\\.local/(?:share|state)/agent-skills|\\.claude/(?:skills|rules/agent-skills)|\\.gemini/(?:config/plugins/agent-skills|antigravity(?:-cli|-acp)?/skills)|\\.agents/skills)/",
  "\\bgit\\b(?:\\\\[^n]|[^\\\\\"\\n;&|])*\\.local/share/agent-skills/repo(?:\\\\[^n]|[^\\\\\"\\n;&|])*\\b(?:add|commit|push|checkout|switch|reset|rebase|merge|cherry-pick|apply|am|stash|rm|mv)\\b",
  "\\bcd\\s+[\"']?(?:\\\\[^n]|[^\\\\\"\\n;&|])*\\.local/share/agent-skills/repo(?:\\\\[^n]|[^\\\\\"\\n])*\\bgit\\s+(?:add|commit|push|checkout|switch|reset|rebase|merge|cherry-pick|apply|am|stash|rm|mv)\\b"
]
scope: ["tool:bash", "tool:eval"]
repeatMode: "always"
---

# 禁止用 shell 修改部署克隆或生成的 skill/rule 目录

`~/.local/share/agent-skills/repo` 是只跟随 `origin/main` 的部署克隆，`~/.local/state/agent-skills/`、`~/.claude/{skills,rules/agent-skills}/`、`~/.gemini/config/plugins/agent-skills/`、`~/.gemini/antigravity*/skills/` 与 `~/.agents/skills/` 是生成目录或第三方安装副本，禁止在其中写入、覆盖、删改或提交。

- 属于 `Mouriya-Emma/skills` 的改动：去 `/Users/mouriya/Ext/code/skills` 修改、提交并推送到 `main`，然后运行 `~/.local/share/agent-skills/repo/bin/skills-sync` 同步部署。
- 第三方 skill：按 `~/.agents/.skill-lock.json` 回其源仓库修改并推送，再运行 `npx skills update <name> -g -y`。
