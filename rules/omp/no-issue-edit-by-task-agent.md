---
name: no-issue-edit-by-task-agent
description: "A subagent implementing or checking an issue must not edit that issue's body or results; report the problem to the session that dispatched it"
condition: ["gh issue edit\\b", "issue edit [0-9]+ [^\"]*--body", "/repos/[^\"]*/issues/[0-9]+[^\"]*(-X|--method) (PATCH|POST)"]
scope: ["tool:bash", "tool:exec_command"]
agents: ["sub", "task:*", "flow:*", "dispatch-*", "fork:*", "reviewer"]
---

A subagent works on a slice of an issue that the session owns; it has no authority to change the issue. That covers its body, expected results, scene, scope, tested surface and the test tool it implies (for example replacing `ego-browser` with Playwright). It also covers posting revision comments that redefine results.

When a result looks infeasible or wrong:
- Do not run `gh issue edit` or the GitHub API against the issue, and do not adapt the result to fit a test you can write.
- Report to the session that dispatched you: the exact result, the evidence that it cannot be met as written, and the change you would propose.
- Stop work on that result and keep doing the reachable work that still matches the issue as written.

The issue's author revising the issue, and the delivering session handling a contract problem, follow `writing-issue` and `delivering-issues`; this rule does not apply to them.
