---
name: no-sops-decrypt
description: "Never decrypt SOPS files (not even for verification); run commands through sops exec-env / exec-file or existing runtime wrappers instead"
condition: "\\bsops\\b(?:\\\\[^n]|[^\\\\\"\\n;&|])*(?:\\s(?:-d|--decrypt)\\b|\\sdecrypt\\b)"
scope: ["tool:bash", "tool:eval"]
repeatMode: "always"
---

# 严禁解密 SOPS 凭据

SOPS 凭据严禁解密，验证也不可以（禁止 `sops -d`、`sops --decrypt`、`sops decrypt`）。

- 禁止解密不等于禁止使用 SOPS 凭据运行：改用既定入口（如 `bao-exec`、repo 入口脚本）或 `sops exec-env` / `sops exec-file` 直接以环境变量/临时文件注入方式运行命令，不把明文 secret 打印到 stdout 或上下文。
- 任何情况下不要拿“禁止解密 SOPS”宣称存在阻塞点而停止推进。
