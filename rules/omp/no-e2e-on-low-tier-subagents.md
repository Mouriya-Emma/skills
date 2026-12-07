---
name: no-e2e-on-low-tier-subagents
description: "Never hand e2e/acceptance runs in real omp or the sandbox to task:low subagents"
condition: ["\"agent\"\\s*:\\s*\"task:low\"[\\s\\S]{0,4000}?(?<!\\b(?:no|not|without|non|never|avoid|skip)\\b[\\w/\\s,-]{0,24})(?<!(?:无|非|不做|不跑|不用|不含|不涉及|避免|跳过)[\\w/\\s,-]{0,12})(?:\\be2e\\b|\\bsandbox\\b|验收|\\bexec_command\\b|omp --model|\\bPTY\\b)", "(?<!\\b(?:no|not|without|non|never|avoid|skip)\\b[\\w/\\s,-]{0,24})(?<!(?:无|非|不做|不跑|不用|不含|不涉及|避免|跳过)[\\w/\\s,-]{0,12})(?:\\be2e\\b|\\bsandbox\\b|验收|\\bexec_command\\b|omp --model|\\bPTY\\b)[\\s\\S]{0,4000}?\"agent\"\\s*:\\s*\"task:low\""]
scope: "tool:task"
---

Do not dispatch e2e tests or independent acceptance to `task:low`. Acceptance here means driving real omp in the OrbStack sandbox, PTY sessions, `omp --model …` runs, browser flows, or the issue's acceptance rows. That model is too weak for it: it repeats empty polls, misreads terminal state, and reports passes from its own labels.

- Give e2e and acceptance runs to `task:mid`. Use `task:high` when the user has allowed it in this conversation.
- `task:low` stays acceptable for read-only work that runs no real runtime session, such as code review without e2e or probes over settled facts.
- Before reporting what an acceptance agent found, read its `history://<id>` and cite it.
