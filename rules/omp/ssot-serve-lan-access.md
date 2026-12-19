---
name: ssot-serve-lan-access
description: "Running ssot serve requires reading the artideck-lan-proxy skill for LAN/VPN access to the page"
condition: "\\bssot(?:\\.ts)?[\"']?\\s+serve\\b"
scope: ["tool:bash", "tool:eval"]
repeatMode: "once"
---

# 运行 `ssot serve` 前先读 `artideck-lan-proxy`

运行 `ssot serve` 时必须先读 `skill://artideck-lan-proxy`，按它为页面起局域网与 VPN 反代，并在回复用户时附上它打印的链接。
