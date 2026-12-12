---
name: no-macos-keychain
description: "Never read, dump, unlock, or modify macOS Keychain; resolve CLI/API/SSH credentials from ~/.config, ~/.ssh-manager/.env, km, or OpenBao via bao-exec"
condition: [
  "\\bsecurity\\s+(?:find-(?:generic|internet)-password|dump-keychain|unlock-keychain|default-keychain|list-keychains|export|delete-(?:generic|internet)-password|add-(?:generic|internet)-password)\\b",
  "\\b(?:import\\s+keyring|from\\s+keyring\\s+import|keyring\\.(?:get_password|get_credential|set_password|delete_password))\\b"
]
scope: ["tool:bash", "tool:eval"]
repeatMode: "always"
---

# 禁止触碰 macOS Keychain

禁止通过 `security` 命令或 Python `keyring` 读取、解锁、导出或修改 macOS Keychain（不仅违反凭据规则，还会触发系统授权弹窗阻塞执行）。

- CLI/API/SSH 凭据改查既有拥有者来源：`~/.config/<tool>/`、`~/.ssh-manager/.env`、km 连接清单（`km` skill），或经 `bao-exec` 按路径读 OpenBao。
