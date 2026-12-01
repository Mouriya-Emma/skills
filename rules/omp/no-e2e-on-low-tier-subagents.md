---
name: no-e2e-on-low-tier-subagents
description: "Never hand e2e/acceptance runs in real omp or the sandbox to task:low subagents"
condition: ["\"agent\"\\s*:\\s*\"task:low\"[\\s\\S]{0,4000}?(?:e2e|sandbox|验收|exec_command|omp --model|PTY)", "(?:e2e|sandbox|验收|exec_command|omp --model|PTY)[\\s\\S]{0,4000}?\"agent\"\\s*:\\s*\"task:low\""]
scope: "tool:task"
---

Do not dispatch e2e tests or independent acceptance to `task:low`. Acceptance here means driving real omp in the OrbStack sandbox, PTY sessions, `omp --model …` runs, browser flows, or the issue's acceptance rows. That model is too weak for it: it repeats empty polls, misreads terminal state, and reports passes from its own labels.

- Give e2e and acceptance runs to `task:mid`. Use `task:high` when the user has allowed it in this conversation.
- `task:low` stays acceptable for read-only work that runs no real runtime session, such as code review without e2e or probes over settled facts.
- Before reporting what an acceptance agent found, read its `history://<id>` and cite it.
