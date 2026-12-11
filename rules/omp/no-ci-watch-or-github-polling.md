---
name: no-ci-watch-or-github-polling
description: "Never watch CI, rerun workflows to get test results, or poll GitHub in loops"
condition: ["\\bgh\\s+run\\s+(watch|rerun)\\b", "\\bgh\\s+workflow\\s+run\\b", "\\bgh\\s+pr\\s+checks\\b[^\"]{0,200}--watch", "\\bgithub\\s+run_watch\\b", "\"op\"\\s*:\\s*\"run_watch\"", "\\bsleep\\s+\\d+\\s*(;|&&)\\s*(gh|ghc|[^\"]{0,80}gh-contract)\\b", "\\b(while|until)\\b[^\"]{0,200}\\bgh\\s+(api|pr|run|issue)\\b", "\\bfor\\s+\\w+\\s+in\\b[^\"]{0,200};\\s*do\\s+gh\\s+run\\s+(watch|view)\\b"]
scope: ["tool:bash", "tool:github", "tool:eval"]
repeatMode: "always"
---

Never watch CI, rerun or trigger workflows as a smoke/e2e venue, or poll GitHub by hand (all local sessions share one RiriAgent 5000/h REST quota).

- Forbidden: `gh run watch`, `gh run rerun`, `gh workflow run`, `gh pr checks --watch`, `github run_watch`, `sleep N; gh/ghc ...`, and `while`/`until`/`for` loops calling `gh`.
- Smoke and e2e tests run manually in the local or target environment (recorded with `ghc ev run`); never put smoke/e2e steps into normal `test` scripts or CI workflows.
- Check CI once with `gh run view <id> --json status,conclusion,jobs` only when the next step depends on it. Waiting on PR checks to merge belongs to `ghc land`, not manual polling.
- If CI fails for external reasons (billing, unavailable runner) or REST quota is exhausted, record the boundary and stop retrying.
