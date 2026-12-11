---
name: ci-watch-and-github-polling
description: "Before watching CI, query past run durations to set a polling interval of at least 60s; never poll GitHub faster than once per minute or rerun CI as a test venue"
condition: [
  "\\bgh\\s+run\\s+watch\\b(?!(?:\\\\[^n]|[^\\\\\"\\n;&|])*(?:-i(?:\\s*|=)?\\d|--interval(?:\\s+|=)\\d))",
  "\\bgh\\s+run\\s+watch\\b(?:\\\\[^n]|[^\\\\\"\\n;&|])*(?:-i(?:\\s*|=)|--interval(?:\\s+|=))0*(?:[0-9]|[1-5][0-9])(?![0-9])",
  "\\bgh\\s+pr\\s+checks\\b(?=(?:\\\\[^n]|[^\\\\\"\\n;&|])*--watch\\b)(?!(?:\\\\[^n]|[^\\\\\"\\n;&|])*(?:-i(?:\\s*|=)?\\d|--interval(?:\\s+|=)\\d))",
  "\\bgh\\s+pr\\s+checks\\b(?=(?:\\\\[^n]|[^\\\\\"\\n;&|])*--watch\\b)(?:\\\\[^n]|[^\\\\\"\\n;&|])*(?:-i(?:\\s*|=)|--interval(?:\\s+|=))0*(?:[0-9]|[1-5][0-9])(?![0-9])",
  "\\bgithub\\s+run_watch\\b",
  "\"op\"\\s*:\\s*\"run_watch\"",
  "\\bgh\\s+run\\s+rerun\\b",
  "\\bsleep\\s+0*(?:[0-9]|[1-5][0-9])(?![0-9.]|[mhd]\\b)\\s*(?:;|&&|\\\\n|\\n)\\s*(?:gh|ghc|[^\\n\"]{0,80}gh-contract)\\b",
  "\\b(while|until)\\b(?=[^\"]{0,240}\\bgh\\s+(?:api|pr|run|issue)\\b)(?![^\"]{0,240}\\bsleep\\s+(?:0*(?:[6-9][0-9]|[1-9]\\d{2,})(?![0-9])|[1-9]\\d*(?:\\.\\d+)?[mh]\\b))"
]
scope: ["tool:bash", "tool:github", "tool:eval"]
repeatMode: "always"
---

Watching CI is allowed, but never poll faster than **60 seconds** (all local sessions share one RiriAgent 5000/h REST quota).

- **Query past duration first:** before watching or polling a workflow, check recent completed runs (`gh run list --workflow <workflow> --status completed -L 5 --json databaseId,workflowName,createdAt,updatedAt,conclusion`) to see how long it normally takes, and pick the polling interval from that duration — **never less than 60 seconds**.
- **Pass an explicit interval >= 60s:** pass `-i <seconds>` / `--interval <seconds>` (`>= 60`) to `gh run watch` and `gh pr checks --watch`, or use `sleep >= 60` (e.g. `sleep 60`, `sleep 2m`) in any `gh` polling loop. Never use `github run_watch` (its hardcoded 3–15s polling cannot be raised).
- **No CI as a test venue:** smoke and e2e tests run locally or in target environments (`ghc ev run`); do not use `gh run rerun` to get test results, and never add smoke/e2e steps to normal `test` scripts or CI workflows.
- If CI fails for external reasons (billing, unavailable runner) or REST quota is exhausted, record the boundary and stop retrying.
