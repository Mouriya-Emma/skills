---
name: omomp-no-unsafe-shell-or-path-apis
description: "In omomp repos, avoid shell: true, cmd.exe, omp sh, quotePosixArgv, procmgr.getShellConfig(), and realpathSync-based path containment helpers"
condition: [
  "\\bshell\\s*:\\s*true\\b",
  "\\bcmd\\.exe\\b",
  "[\"']omp\\s+sh\\b",
  "\\bquotePosixArgv\\b",
  "\\b(?:pathIsWithin|relativePathWithinRoot|normalizePathForComparison|resolveEquivalentPath)\\b",
  "\\bprocmgr\\.getShellConfig\\b"
]
scope: [
  "tool:edit(*.ts)",
  "tool:edit(*.tsx)",
  "tool:write(*.ts)",
  "tool:write(*.tsx)"
]
globs: ["**/omomp/**"]
repeatMode: "once"
---

# omomp 跨平台 Shell 与路径 API 禁忌

按 `omomp-plugin-paradigm` 与 `omomp-plugin-paradigm-workflow` 规则：

- **不用 cmd / `shell: true`：** 不需要 shell 语法时直接 spawn argv；omp 进程内执行命令行用 `@oh-my-pi/pi-natives` 的 `Shell.run({ command })`；默认 shell 用 pi-shell（`omp bash`），不取会落到 `cmd.exe` 的 `procmgr.getShellConfig()`。
- **Tern pane 命令用 `omp bash`（不用 `omp sh` 或 `quotePosixArgv`）：** `omp sh` 不支持 `$'...'`，`quotePosixArgv` 不处理 Windows PowerShell 5.1 丢双引号问题。
- **Windows 路径包含判断：** 宿主 `pathIsWithin`、`relativePathWithinRoot`、`normalizePathForComparison`、`resolveEquivalentPath` 基于 `fs.realpathSync` 不解析 Windows 8.3 短名与 junction；路径包含比较两侧均须使用 `realpathSync.native`。
