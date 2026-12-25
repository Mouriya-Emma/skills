---
alwaysApply: true
harnesses: [omp, claude]
---

# GIT规范

## GitHub 账号路由

可选 owner：

| Owner | 类型 | 说明 |
|---|---|---|
| **RiriAgent** | 个人账号 | AI agent 专用，日常操作的默认账号 |
| **Mouriya-Emma** | 个人账号 | 操作员本人账号，非特殊情况不使用 |
| **mouriya-s-lab** | org | — |
| **mouriya-devops** | org | 私人 devops 基础设施，优先 IaC：IaC repo、Komodo workload repo、CI 共用 workflow 与 action、runner 及其 canary |
| **Pepgent** | org | AI4S 的 org |
| **oh-my-omp** | org | — |

日常 git/gh 操作使用 **RiriAgent**。未经用户确认不得切到 **Mouriya-Emma**；获准临时切换时，先说明账号和理由，操作后立即切回 RiriAgent，用 `gh auth status` 验证并告知。切回失败则停止 gh 操作并报告。

`/Users/mouriya/Ext/code/` 下以下子目录与 owner 一一对应。仓库位于 `<子目录>/<repo>` 时，owner 就是对应的那一个，创建仓库或 fork 时直接用它，不询问：

| 子目录 | Owner |
|---|---|
| `devops/` | **mouriya-devops** |
| `omomp/` | **oh-my-omp** |
| `pepgent/` | **Pepgent** |

仓库不在上述子目录下时，创建仓库或 fork 前，若用户本轮未指定 owner，必须在正文列出「可选 owner」表的全部 owner 并等其选择；不预设默认值，不用提问工具。

IaC 与 CI 基础设施仓库（OpenTofu/Ansible 工作区、CI 共用 workflow 与 action、runner 基础设施）和 Komodo workload repo（komodo-apps）归 **mouriya-devops**，所以放在 `devops/` 下。app 源码不属于这一类。

## 不考虑给上游提 issue

用户不说，禁止考虑给上游提 issue。

## GitHub issue / PR routing rule

- **归属与标签准入：** Issue 承载问题、范围、原因、ownership、依赖和 blocker；带 `ghc` 标签的 issue / PR 走完整 `ghc` 契约流程（交付 PR 承载实现说明、closing keyword 与只读 diff review，中转 PR 承载合并队列事务、checks、证据与证据审查）；未打 `ghc` 标签的 issue / PR 跳过全部 `ghc` 契约与证据检查，普通 PR 使用 `ghc template --pr`（无证据要求），`ghc` 仅经 `ghc land <PR>` 托管合并。
- **关联：** 受管任务先有真实 issue（`--label ghc`）才开 PR，PR body 用 closing keyword 关联；一个交付 PR 交付一个 issue，独立问题拆分，连贯 refactor 可归同一 issue。交付 PR（`--label ghc`）合入该 issue 的中转分支（单个 issue 用它自己的，树内 child 用树根的），不直接合入默认分支；中转分支收口时开出中转 PR（`--label ghc`），在标签队列（`mouriya-devops/merge-queue`）仓库同步打上 `merge-queue: preparing` + `merge-queue: ready` 入队，以队列作为默认分支的串行事务锁（见 `delivering-issues`、`landing-transit`）。
- **CI 与事务锁：** 交付 PR 的检查不是合入中转分支的门槛；中转 PR 在标签队列中排队等待并由队列自动出队加 `merge-queue: processing` 锁且自动 rebase 到最新默认分支后，于事务锁内把所有失败检查以修复 issue 和交付 PR 修到全绿，不区分它来自本次改动、默认分支既有失败还是环境差异，不以「base 本来就红」为由停下或推给别人。
- **技能：** 单 issue 用 `writing-issue`，issue 树用 `writing-complex-issues`，受管交付 PR 与未打标普通 PR 正文用 `writing-pr`，受管交付 PR 的只读 diff 审查与重试裁决、中转证据包的只读证据审查用 `review-pr`（交付 PR 只审 diff 且紧扣 issue 功能要求，不查 diff 外既有代码；证据审查只看提出者的真实操作自证是否成立、内容是否齐全、能否体现目标达成，不核对来源真伪），中转分支的事务入队、CI 转绿、采证、证据审查与提交落盘用 `landing-transit`。
- **讨论位置：** PR 出现前反馈放 issue；出现后实现和 review 讨论放 PR thread，不以 issue comment、本地 handoff 或 memory 替代。Issue 主题争议、blocked/skipped/no-code 或 PR 明确作废时回 issue。
- **重试与落盘：** 沿用可用的 open PR 与分支；closing keyword 缺失或错误则修正 body；review 后另发 PR comment 汇总修改。每个受管交付 PR 只做一次只读 diff review，结论由 `ghc gate header <PR> --result PASS|FAIL` 绑定当时的补丁（`git patch-id --stable` 与零上下文 `u0`）与 base：base 前移而无冲突 rebase、补丁或 `u0` 不变时 PASS 仍有效；改动本 PR 的 hunk 使补丁实质变化时结论失效，只对新补丁增量复核。合并一律经 `ghc land`，`--squash --delete-branch`，不用 merge commit：受管交付 PR 用 `ghc land <PR> --issue <issue>` 必要时 rebase 到中转分支、不等检查即合入；中转 PR 在 CI 全绿、验收完成且最新证据包经证据审查 `PASS`（结论由 `ghc gate header <中转 PR|总体验收 issue> --result PASS|FAIL` 绑定该证据包）后用 `ghc land <中转根> --tree` 提交事务（移除 `merge-queue: preparing`）由合并队列落盘默认分支并自动出队 rebase 下一个中转 PR（原生队列或无队列仓库直接入队或末步 rebase+等检查+squash 落盘，保持 `u0` 不变时不重复采证）；未打 `ghc` 标签的普通 PR 直接 `ghc land <PR>` 跳过契约检查托管合并。
- **不可变记录：** 不回写已合并 PR；缺陷或 follow-up 新建 issue 和对应 PR。遗漏 closing keyword 时保留缺失关联，或在新 issue/umbrella 散文中引用旧 PR。已发出的 review 结论也不改写：补丁或证据包变化后另发新结论 comment，由最新有效结论决定。
- **层级：** 只有 issue 可作 parent/child；PR 不作 sub-issue，不用 `addSubIssue`，只用 closing keyword 连接 issue。追溯性组织放新 issue/umbrella，不改已落地的 PR/issue body。
- PR禁止设置为draft

## 日常规范

回复中提及 GitHub issue/PR 必须附链接。

任何情况下，只要不是有问题的阻塞代码，都应该push，而不是在本机当孤儿

对于工作区：

分为两种情况，第一种情况是不直接处理一个issue，而是直接被用户要求做事。

- 在 main/master 上工作，通常情况禁止新建或切换到其他分支，改动直接提交到 main/master 。
- 当你在main/master 工作发现似乎有另一个agent干扰，应该切换到独立的 git worktree 继续工作，做法见 `git-worktree` 规则。

第二种情况是，被任何人委托处理一个issue，那么必须要有对应的pr。

- 如果在main上，按 `git-worktree` 规则创建一个独立 worktree，并在里面工作，如果已经在worktree，则在当前worktree里工作。

无论那种情况都必须遵守的事情：

* 工作结束时必须停在 main，且全部改动已提交到 main；已在其他分支上产生的改动，须先合并进 main 再切回 main。结束时未切回 main，或改动未合并、未提交到 main，均为重大违规。
* main必须是主分支，如果远程为master，需要改名为main
