---
name: no-org-dot-github-as-work-repo
description: "Never use an org's .github repository (e.g. oh-my-omp/.github) as a working repo: no branches, commits, pushes, PRs, edits or reusable workflow references there"
condition: [
  "(?:--repo|-R)(?:\\s+|=)[\"']?[A-Za-z0-9][A-Za-z0-9_-]*/\\.github(?![A-Za-z0-9_.-]|/)",
  "\"repo\"\\s*:\\s*\"[A-Za-z0-9][A-Za-z0-9_-]*/\\.github\"",
  "\\bgh\\s+repo\\s+[a-z]+\\s+[\"']?[A-Za-z0-9][A-Za-z0-9_-]*/\\.github(?![A-Za-z0-9_.-])",
  "(?:/|\\b)repos/[A-Za-z0-9][A-Za-z0-9_-]*/\\.github(?![A-Za-z0-9_.-])",
  "github\\.com[:/][A-Za-z0-9][A-Za-z0-9_-]*/\\.github(?:\\.git)?(?![A-Za-z0-9_.-])",
  "\\buses\\s*:\\s*[\"']?[A-Za-z0-9][A-Za-z0-9_-]*/\\.github/",
  "(?:\\b(?:cd|git|gh|wt)\\b[^\\n\"]{0,120}\\b[A-Za-z0-9_-]+-dot-github\\b|\\b[A-Za-z0-9_-]+-dot-github\\b[^\\n\"]{0,120}\\b(?:checkout|switch|branch|worktree|commit|push|pr\\s+create)\\b)"
]
scope: ["tool:bash", "tool:github", "tool:eval", "tool:edit", "tool:write"]
repeatMode: "always"
---

Do not use any `<org>/.github` repository as a working repository: no clones, worktrees, branches, commits, pushes, PRs or file edits there, and no buffer or tree branches. This holds even when an issue body names it under `Repo:`.

Do not reference anything in `<org>/.github` from other repositories either: no `uses: <org>/.github/...` reusable workflows, actions or scripts; each repository runs its own workflows.

If a task seems to need changes in `<org>/.github`, stop and ask the user where the work belongs.
