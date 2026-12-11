---
name: no-issue-edit-by-task-agent
description: "A subagent implementing or checking an issue must not edit that issue's body or results; report the problem to the session that dispatched it"
condition: ["\\bgh\\s+issue\\s+edit\\b", "/repos/[^\"]*/issues/[0-9]+[^\"]*(-X|--method)\\s*(PATCH|POST)"]
scope: ["tool:bash", "tool:eval"]
agents: ["sub", "task:*", "flow:*", "dispatch-*", "fork:*", "reviewer"]
repeatMode: "always"
---

Subagents have no authority to edit an issue's body, expected results, scope, surface or test tool, or to post revision comments redefining results.

When a result is infeasible or wrong:
- Do not run `gh issue edit` or mutate the issue via the GitHub API, and do not narrow the result to fit a weaker test.
- Report the exact result, the evidence that it cannot be met as written, and the proposed change to the dispatching session.
- Stop work on that result and finish all other reachable work that matches the issue as written.
