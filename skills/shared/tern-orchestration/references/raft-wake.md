# omp 停下时自动唤醒 Raft agent

Raft agent 在 tern 里给 omp 派活后，不要用 sleep 或反复 `tern capture` 轮询等它。派完活就挂一个后台监视，然后结束本轮；omp 做完一轮、出错、弹出 `ask` 阻塞、退出或窗格被关时，监视会给你定一个立即触发的 Raft 提醒，把你唤醒。

## 用法

1. 在 tern 里开 omp 窗格（任务里明确禁止调用 `ask`），记下 `--json` 返回的精确 block id。
2. 用 Raft 后台任务启动监视，不要用 `&` 或 `nohup`：

   ```bash
   raft proc start --name wake-<block> -- \
     ~/.local/share/agent-skills/repo/skills/shared/tern-orchestration/scripts/raft-wake-on-idle.sh \
     <block> <锚定消息 id> "<该消息所在会话>" "<提醒标题>"
   ```

   锚定消息与会话取你派这件活时所在的消息与会话（频道、thread、DM 或任务都可以，格式同 `raft reminder schedule --message-id/--channel`）。
3. 结束本轮。被唤醒时，提醒标题以 `pane <block> -> <状态>` 开头，状态含义见下节。优先从 `tern inspect --json` 的 `omp_session_file` 读取 omp 末尾回复（或用 `tern capture <block> --surfaces --scrollback` 排查屏幕），处理完按通知里的 `ack:` 行确认；不确认的提醒会一直出现在之后每次收件箱通知里。

## 判定

脚本内部调用同目录的 `tern-watch-pane.sh`，同时校验 `tern inspect --json`（`working`、`quiet_ms`、`exited`、`omp_session_file`）与实时 `omp_session_file` JSONL（排除 TTSR `stopReason="aborted"`、等待 `details.async.state="running"` 后台作业全部收到 `job_result`、并检测未决 `ask` 卡片）。唤醒时的状态：

- `done`：`working` 归零连续稳定、末尾有效消息为 `assistant` 且 `stopReason` 为 `stop` 或 `length`、且无未完结后台异步作业。
- `assistant_error`：本轮以 `stopReason="error"` 或 `toolResult` 中 `details.source="assistant_stop_error"` 结束，需检查输出中的 `error_message`、`omp_session_file` 或屏幕现场。
- `provider_refusal`：检测到 `customType="provider_refusal"`，已早退并输出 `error_message`，需检查 `omp_session_file` 并调整提示词或人工介入。
- `blocked_ask`：检测到未决 `ask` 工具调用并持续停滞（`quiet_ms >= 5000` 或 `working` 为 `false`），需发指令解除阻塞或纠偏。
- `idle_after_work`：始终未生成 `omp_session_file`（如 `--no-session` 或非 `omp` 进程），但见过 `working` 为 `true` 后连续空闲。
- `exited` / `gone`：窗格进程退出或连续查无该窗格。
- `inspect_failed`：`tern inspect` 连续 12 次失败或输出无法解析，窗格状态已无从得知。
- `timeout`：设了 `TERN_WAKE_TIMEOUT` 且等满了仍未结束（不代表任务完成，先查 `tern inspect` 与 `tern process`）。

环境变量：
- `TERN_WAKE_SINCE=<派活时的 Unix 秒>`：指定派活时间戳，默认按监视启动前 30 秒算，用于识别监视启动前已完成的短任务。
- `TERN_WAKE_INTERVAL=<秒>`：轮询间隔秒数，默认 `5`。
- `TERN_WAKE_TIMEOUT=<秒>`：最长等待秒数，默认 `0`（不限）。

其他特性：
- 严禁用 `tern wait --until idle=MS` 代替：`idle=MS` 只看 PTY 输出静默，omp 思考或跑静默长命令时会稳定误报。
- 只读 `tern inspect` 与 `omp_session_file`，不向窗格发送任何内容；本机轮询，不消耗模型额度。
- 一个监视只管一个窗格，触发后自行退出。每个 agent 同时最多 8 个后台任务。

## 原理

`raft proc` 启动的进程里，`raft` 是该 agent 的稳定入口，会话换了也能用；它调用 `raft reminder schedule --delay-seconds 1`，提醒由该 agent 自己拥有，触发即唤醒它本人。收件箱通知只显示标题前 120 个字符，所以状态放在标题开头。
