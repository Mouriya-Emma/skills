---
name: decisions-via-ask-tool
description: "Never put a decision to the user in prose; use the ask tool"
condition: ["需要你(来)?(决定|拍板|确认|选择)", "请你(决定|拍板|确认|选择)", "你(来)?决定", "由你(来)?决定", "等你(的)?(答复|决定|确认|拍板)", "你希望怎么做", "这样做可以吗", "(删掉|保留|继续|改)[^。\\n]{0,12}还是[^。\\n]{0,12}[？?]", "要不要[^。\\n]{0,40}[？?]", "(Should I|Do you want me to|Would you like me to|Which (option|one) do you)"]
scope: "text"
agents: "main"
repeatMode: "always"
---

Never ask the user to decide in reply prose or end the turn waiting for a text choice.

1. First check whether the issue, decision comments, code or docs already settle the point. If so, act on it and cite `path:line` or the comment.
2. If a real decision remains, read `help://ask/routing` and call the `ask` tool with grounded `brief` (`where`, `what`, `how`), per-option tradeoffs and evidence.
3. Reply prose only reports what was done and observed.
