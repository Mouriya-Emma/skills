---
name: omomp-no-pinned-deps
description: "In omomp package.json files, write 'latest' for dependencies/devDependencies/optionalDependencies and '*' for peerDependencies"
condition: "\"(?!(?:version|node|bun|npm|pnpm|yarn|packageManager|minOmpVersion|engines|protocolVersion|schemaVersion)\")(?:@[a-z0-9._-]+/)?[a-z0-9._-]+\"\\s*:\\s*\"(?:\\^|~|>=?|<=?|\\d+\\.\\d+)"
scope: [
  "tool:edit(**/package.json)",
  "tool:write(**/package.json)"
]
globs: ["**/omomp/**"]
repeatMode: "once"
---

# omomp `package.json` 不锁依赖版本号

按 `omomp-plugin-paradigm-workflow` 规则：

- `dependencies`、`devDependencies`、`optionalDependencies` 每一项写 `"latest"`，`peerDependencies` 每一项写 `"*"`。
- 不写版本号、版本范围（`^` / `~` / `>=`）或指向特定提交的 git 引用（宿主包之外的依赖同样遵守；锁文件 `bun.lock` 照常提交）。
