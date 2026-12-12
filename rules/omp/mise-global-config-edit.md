---
name: mise-global-config-edit
description: "When editing ~/.config/mise/config.toml, pin global toolchains to latest and follow /Users/mouriya/Ext/toolchains layout"
condition: "\\S"
scope: [
  "tool:edit(**/.config/mise/config.toml)",
  "tool:write(**/.config/mise/config.toml)"
]
repeatMode: "once"
---

# 修改全局 mise 配置前核对规范

- 本机全局工具链统一由 mise 管理，其他非工具链 CLI 应用不写入 `~/.config/mise/config.toml`。
- 工具链版本一律写 `latest`（不用固定版本号），通过 `mise upgrade` 升级。
- 修改前先用 `mise ls`、`command -v`、`brew list` 查清当前来源；安装目录、包缓存与全局包目录落位在 `/Users/mouriya/Ext/toolchains/<名称>` 并用符号链接指向默认位置。
