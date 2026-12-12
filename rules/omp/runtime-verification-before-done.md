---
name: runtime-verification-before-done
description: "Remind if a completion claim relies only on static checks or mocks without real runtime verification"
condition: "(?:已完成|已经完成|已修复|修复完成|全部通过|验证通过|已落地|可以合并|\\ball\\s+(?:tests\\s+)?pass\\b)"
question: "Does this reply claim a code, config, prompt, skill, script, CI, or deployment change is complete or verified based only on typecheck, build, lint, mock unit tests, or static review, without citing an actual runtime verification (and without explicitly stating that runtime verification could not be completed and why)?"
scope: "text"
agents: "main"
repeatMode: "after-gap"
---

# 核实端到端 runtime 验证证据

按 `runtime-verification-required` 规则，类型检查、build、lint、mock 单测与静态审查不能替代实际 runtime 验证。

- 若已执行真实入口/端到端运行验证，请补齐可复现命令与实际观察结果；
- 若尚未执行，请立即补跑真实 runtime 验证，或明确标注「已改，未完成 runtime 验证」并说明环境限制及可执行验证的方法。
