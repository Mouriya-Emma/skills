---
name: github-issue-pr-link-in-reply
description: "Remind when a reply mentions a GitHub issue or PR number without attaching a clickable link"
condition: "(?<![/\\[A-Za-z0-9_])(?:(?:[Ii]ssue|PR|pr)\\s*#\\d+(?![\\d\\]\\)])|#\\d{1,5}(?![\\da-fA-F\\]\\)]))"
question: "Does this reply mention a GitHub issue or pull request by number (such as #123 or issue #123) without attaching a clickable GitHub URL for it?"
scope: "text"
agents: "main"
repeatMode: "after-gap"
---

# 提及 GitHub issue/PR 必须附链接

按 `git` 规则，回复中提及的每个 GitHub issue 或 PR 都必须附带可点击的 GitHub 链接（例如 `[#123](https://github.com/<owner>/<repo>/issues/123)`）。请补充对应链接。
