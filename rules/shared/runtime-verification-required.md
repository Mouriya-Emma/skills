---
alwaysApply: true
---

# 没有端到端 runtime 验证 = 没做

凡被人、agent 或自动化消费的代码、配置、prompt、skill、脚本、CI、依赖或部署改动，未经实际 runtime 验证不得称完成。类型检查、build、lint、mock 单测、review 和历史经验只能辅助。

## 验证路径

- 优先从真实用户入口或测试版本触发本次行为，观察 UI、DB、文件、消息或下游最终结果；否则使用接近生产的集成测试。
- **Web 必须走真实用户路径：** 启动本地 dev server 或使用目标环境，按 `ego-browser` skill 操作浏览器，以真实用户身份完成登录、进入功能、操作、提交和结果/持久化核对；关键节点检查页面、接口及 DB/下游副作用。首页探活、单页 smoke、单接口或 curl 不能替代。
- 沙箱 dry-run 仅在沙箱即真实运行环境时算端到端验证。
- 走带 `ghc` 标签的 issue 流程时，交付 PR 只经 diff 审查合入中转分支，中转 PR 开出即入合并队列事务，出队拿到 `merge-queue: processing` 锁并自动 rebase 到最新默认分支后，在中转分支当前 HEAD 上修绿 CI 并做端到端验收：树由总体验收 issue 承担（见 `writing-complex-issues`），单个 issue 在它的中转 PR 上验收（见 `landing-transit`）；未打 `ghc` 标签的普通 PR 与不走 issue 流程的直接改动不走 `ghc` 证据检查（普通 PR 使用 `ghc template --pr` 并经 `ghc land <PR>` 托管合并），仍按本节做必要的真实 runtime 验证。
- 委派真实 runtime e2e（PTY、沙箱、浏览器或独立验收）给子代理时，按 `subagent-delegation` 规则选择能承担真实运行会话的档位，不交给轻量或纯只读档位。

## 交付证据

- 报告在哪里跑了什么、观察到什么、为何证明本次改动正确，并附可复现命令、输出、截图、日志或响应；由子代理执行的验证，必须先按 `subagent-delegation` 规则读取子代理的执行记录，核对实际执行的命令、改动与输出后再引用，进度标签和未核实的自述不算证据。
- 失败后修复并重跑完整相关路径，不只验证最后修的点。
- 无法验证时明确“已改，未完成 runtime 验证”，说明环境限制及可执行的验证位置和方法，不隐瞒缺口或无说明地转交用户。
- **真实操作由提出者自证：** 需要真实操作验证的结果，不分 Web、CLI、服务、部署还是 agent 配置，都要以使用者身份在真实运行的系统上从真实入口逐步操作并亲自看到结果，并由提出者写明谁在哪里做了什么、看到什么、证据里哪一处能证明；用另一套程序去操作和判定被验证的功能，或转述别处的运行结果，都不算。证不出来就是没有验证。
- **证明分层：** 中转 PR 上有成功的 `test` 检查时，可测试面（`library`、`cli`、`service`、`data`）的结果由随交付 PR 提交、经真实入口或真实本地依赖运行且去掉本次改动即失败的行为/集成测试证明，交付 PR 的实现说明写明对应测试文件与用例名；mock、stub、只钉内部实现细节或在改动前后都通过的测试不算。外部观察面（`gui`、`iac`、`agent-config`）与总体验收结果始终由 `ghc` 证据包证明（`ghc ev run`/`ghc ev attach` 采集，`ghc ev publish` 发布）：一个 issue 同时含两类面时，每个外部面至少有一条结果经它观察，其余结果仍由 `test` 满足；步骤按面交，`gui` 交含截图的 `after`，`iac` 交有序的 `preview`、`apply`、`readback`，`agent-config` 交 `session`。
- 仓库还没有接入 `test` 检查时回退：每条结果都要有中转分支当前补丁的 `ghc ev` 记录，禁止既无 CI `test` 也无运行证据。
- 按 `git` 规则的 GitHub issue / PR routing 走带 `ghc` 标签的 issue→交付 PR→中转 PR；`ghc ev` 记录按 `landing-transit` 由 `ghc`（`gh-contract` skill）在持有中转事务锁的当前 HEAD 上采集，以证据包发布到中转 PR（树发布到总体验收 issue），由不继承采证上下文的只读审者按 `review-pr` 审查提出者的真实操作自证是否成立、内容是否齐全、能否体现目标达成并取得绑定该证据包的 `PASS` 后，`ghc land --tree` 提交事务（最终步 rebase 保持 `u0` 不变且检查通过时不重复采证与证据审查）；Web UI 改动的截图经 `gh-attachment` 上传后进入证据包。未打 `ghc` 标签的 PR 不要求 `ghc ev` 证据包。本地验证不能替代交付。
