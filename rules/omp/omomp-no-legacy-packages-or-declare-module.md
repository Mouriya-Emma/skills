---
name: omomp-no-legacy-packages-or-declare-module
description: "In omomp repos, never write declare module '@oh-my-pi/...', legacy @mariozechner/typebox imports, or cross-plugin omp-config hooks"
condition: [
  "\\bdeclare\\s+module\\s+[\"']@oh-my-pi/",
  "[\"']@mariozechner/",
  "\\bfrom\\s+[\"'](?:@sinclair/)?typebox[\"']",
  "\"(?:@sinclair/)?typebox\"\\s*:",
  "\\bSymbol\\.for\\(\\s*[\"']omp-config",
  "(?:from|import)\\s+[\"'][^\"']*extensions/_shared/"
]
scope: [
  "tool:edit(*.ts)",
  "tool:edit(*.tsx)",
  "tool:write(*.ts)",
  "tool:write(*.tsx)",
  "tool:edit(**/package.json)",
  "tool:write(**/package.json)"
]
globs: ["**/omomp/**"]
repeatMode: "always"
---

# omomp 禁止旧包名、`declare module` 与跨插件耦合 `omp-config`

按 `omomp-plugin-paradigm` 与 `omomp-plugin-paradigm-workflow` 规则：

- **类型来自宿主导出：** 直接从 `@oh-my-pi/*` 宿主包 import 或派生类型，禁止写 `declare module "@oh-my-pi/..."`。
- **不用旧包名：** 不用 `@mariozechner/*`、裸 `typebox` 或 `@sinclair/typebox`，统一改用 `@oh-my-pi/*` 与 `@oh-my-pi/omptype/typebox`。
- **插件独立归属：** 不 import `omp-config`（含 `extensions/_shared/`），也不用 `Symbol.for("omp-config...")` 探查其内部对象；无 `omp-config` 时插件必须完整可用。
