---
name: user-skill-edit-via-source-repo
description: "Never edit deployed or generated user-level skill/rule files directly; edit the source git repo and deploy via bin/skills-sync or npx skills update"
condition: "\\S"
scope: [
  "tool:edit(**/.claude/skills/**)",
  "tool:write(**/.claude/skills/**)",
  "tool:edit(**/.claude/rules/agent-skills/**)",
  "tool:write(**/.claude/rules/agent-skills/**)",
  "tool:edit(**/.agents/skills/**)",
  "tool:write(**/.agents/skills/**)",
  "tool:edit(**/.local/share/agent-skills/**)",
  "tool:write(**/.local/share/agent-skills/**)",
  "tool:edit(**/.local/state/agent-skills/**)",
  "tool:write(**/.local/state/agent-skills/**)",
  "tool:edit(**/.gemini/config/plugins/agent-skills/**)",
  "tool:write(**/.gemini/config/plugins/agent-skills/**)",
  "tool:edit(**/.gemini/antigravity/skills/**)",
  "tool:write(**/.gemini/antigravity/skills/**)",
  "tool:edit(**/.gemini/antigravity-cli/skills/**)",
  "tool:write(**/.gemini/antigravity-cli/skills/**)",
  "tool:edit(**/.gemini/antigravity-acp/skills/**)",
  "tool:write(**/.gemini/antigravity-acp/skills/**)"
]
repeatMode: "always"
---

# 用户级 skill 与 rule 回源仓库修改

各 harness 读到的用户级 skill 和 rule 都不是源头，禁止在这些位置直接编辑或写入文件：

| 位置 | 性质 |
|---|---|
| `~/.local/share/agent-skills/repo` | `Mouriya-Emma/skills` 的部署克隆，只快进到 `origin/main` |
| `~/.local/state/agent-skills/omp/{skills,rules}`、`~/.claude/skills/`、`~/.claude/rules/agent-skills/`、`~/.gemini/config/plugins/agent-skills/`、`~/.gemini/<AGY 变体>/skills/` | `bin/skills-sync` 生成的软链与 rule 文件 |
| `~/.agents/skills/` | `npx skills` 安装的第三方 skill 副本 |

1. **溯源：** 指向部署克隆的 skill 和生成的 rule 属于 `Mouriya-Emma/skills`，源在本机 checkout `/Users/mouriya/Ext/code/skills` 的 `skills/<shared|omp|claude|agy>/<name>/` 与 `rules/<shared|omp|claude|agy>/<name>.md`。指向 `~/.agents/skills/` 的是第三方 skill，在 `~/.agents/.skill-lock.json` 查 `sourceUrl` 与 `skillPath`。
2. **在源仓库修改：** 改源仓库里的 skill/rule 或 `harness/<harness>/manifest`，提交并 push 到远程默认分支。
3. **部署与核对：** `Mouriya-Emma/skills` push 后运行 `~/.local/share/agent-skills/repo/bin/skills-sync`；第三方 skill push 后执行 `npx skills update <name> -g -y`。核对目标目录软链指向部署克隆或 `~/.agents/skills/<name>` 且内容为新版本。
