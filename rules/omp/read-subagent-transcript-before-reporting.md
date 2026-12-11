---
name: read-subagent-transcript-before-reporting
description: "Read a subagent's transcript before telling the user what that subagent did or is doing"
condition: "(验收者|子代理|subagent|owner|reviewer|Owner|Acceptance|Review)[^\\n]{0,80}(在跑|正在|已通过|已经通过|跑完|完成|还没|写了|实现)"
question: "Does the reply say what a subagent did or is doing (its progress, rows passed, code written, current activity) based only on status lines, without quoting or citing that subagent's transcript or output read through history://<id> or agent://<id>?"
scope: "text"
repeatMode: "after-gap"
---

Before reporting what a subagent did or is doing, read `history://<id>` or `agent://<id>` to verify its actual commands, edits and outputs. The `stage:` status line is self-reported and is not evidence. Report only what the transcript shows, state plainly what was not checked, and stop an off-course subagent with `proc://<id>/kill` before reporting.
