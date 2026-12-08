---
name: tern
description: 在 Tern 终端中运行自动化测试、驱动控制协议、复现 GUI 现场、采集 ghc 截图证据或录制演示（无头 tern serve、真实窗口 tern --control、tern ctl --file 场景脚本、omp 原生 surface/Console/tray/jobs/form 验证、Tern Luau 插件、CSS 热加载与 tern browser 浏览器自动化）时必读。跨 harness 编排与交互等待转 tern-orchestration；AGY 长程领导 omp 团队转 tern-omp-lead。
---

# tern：Tern 自动化测试、控制协议与 GUI 采证

本机 Tern 可执行文件为 `/Users/mouriya/.local/bin/tern`（指向 `/Applications/Tern.app/Contents/MacOS/tern`）。凡涉及 Tern 界面、omp 在 Tern 中的原生渲染（TSP surface）、控制协议、Tern 插件、样式或浏览器自动化的复现、验证、证据截图与录屏，均按本 skill 执行。在 Windows 测试机 `g16pro` 上运行 Tern 时，沙箱与启动入口同时遵守 omp 专属的 `windows` skill（`omptest tern` / `omptest run <name> tern.com`）。

## 职责边界

- **跨 Harness 命令行编排、多路等待与 Raft 唤醒**：转用 `tern-orchestration`。
- **AGY 作为技术负责人在 Tern 中长程领导/看护 `omp` 团队**：转用 AGY 专属 skill `tern-omp-lead`。
- **本 skill 专注范围**：`tern serve`、`tern --control`、`tern ctl --file`、`shot` / `record` / `css` / `tree` / `dump` / `webcall`、`tern plugin`、`tern browser` 及会话探测命令。

## 硬约束：配置与生命周期

1. **使用本机普通配置，禁止用 `/tmp` 隔离 config：**
   一律在本机普通配置下运行 `tern`：配置目录是 `~/Library/Application Support/Tern`（`settings.json`、`plugins/`、内置 `omp/`），session daemon 的 socket 是同目录下的 `daemon.sock`。禁止设置 `TERN_CONFIG_DIR` 或 `TERN_DAEMON_SOCKET` 指向 `/tmp` 等临时目录：新的配置目录会让 Tern 重新下载内置 `omp`，并拉起多余的 `tern tray` 和留下孤儿 daemon。
   - `/tmp/tern-<run>/` 只放本次测试的控制端点（`ctl.sock`）、截图输出（`shots/`）、场景脚本与工作目录（`work/`），不放 Tern 配置。
   - 控制端点写成本次专用的路径（`--control /tmp/tern-<run>/ctl.sock`），不要用默认 `/tmp/tern.sock`，避免与其他测试串线。
2. **严禁在自动化中漏传 `--control`：**
   在 Tern 窗格内执行不带 `--control` 的 `tern ctl` 时，命令不会只失败或找 `/tmp/tern.sock`，而是会**经 session daemon 自动中继到当前显示该窗格的用户真实窗口**。在自动化测试中漏传 `--control "$D/ctl.sock"` 会直接操控用户正在使用的真实窗口（甚至误触发 `quit` 关闭全部窗口）。每条 `tern ctl` 调用必须显式传 `--control "$D/ctl.sock"`。
3. **只操作自己创建的对象：**
   普通配置下 `tern ls`、`tern inspect`、`tern send`、`tern capture`、`tern wait`、`tern process`、`tern browser` 连的就是用户正在使用的 session daemon，能看到用户全部会话。只对本次用 `tern new session|tab` / `tern split` 建出的 session、tab、block 执行写操作，并记录 `--json` 返回的精确 ID；用户原有的 pane 一律不碰。`tern new session` 建出的会话在用户窗口里是 `shown: false`，不会切走用户当前显示的会话。
4. **采证前先冻结代码 HEAD：**
   走 issue / PR 交付时，实现提交之后才启动 Tern 采集正式证据，且只为经 Tern 界面或会话观察到的外部面结果采集，`gui` 的截图与在 Tern 里运行的会话是典型情形；不是把 `gui`、`iac`、`agent-config` 三个面都交给 Tern：`iac` 是 OpenTofu 的 preview → apply → readback，`agent-config` 是加载本分支配置的 agent 会话（见 `writing-pr` skill「证据」与 `delivering-issues` skill）。采证前先提交实现，采证后开 PR 并按 `writing-pr` 发布；不要边改代码边手搓 Tern 采证，避免 HEAD 变化使整轮截图作废重采。
5. **用完立即退出并清理：**
   无头测试结束时执行 `tern ctl --control "$S" quit`，并等待 `tern serve` 进程退出；本次在 daemon 中建的会话用 `tern kill session <SESSION_ID>` 关闭，单个 block 用 `tern close <BLOCK>`；用 `tern plugin link` 接入的待测插件用 `tern plugin unlink <ID>` 撤下。不遗留后台 `tern serve`、多余会话或插件链接。

## 第一步：选无头 `tern serve` 还是真实窗口 `tern --control`

**默认优先用无头 `tern serve`**；要测 session daemon CLI 时在用户的 daemon 里建独立会话；只有在测试项确实依赖真实窗口才起 `tern --control`：

| 能力 / 场景 | 无头 `tern serve --control $D/ctl.sock --out $D/shots [--css DIR]` | 真实窗口 `cd $D && tern --control $D/ctl.sock --dir $D/work` |
|---|---|---|
| omp 原生渲染（TSP surface：消息、工具卡片、`ask` 表单、`tray`、`JobsSheet`、`omp.overlay.console`、输入框） | 支持 | 支持 |
| 经典终端字符网格 / `tmux` 内运行 omp ANSI TUI | 支持 | 支持 |
| 样式表热加载与 A/B 对比（`--css DIR` 或 `tern ctl css <name> <abs-path>`）、亮暗外观（`appearance light\|dark`）、移动端壳（`phone on` + `size 393 852 3`） | 支持 | 支持 |
| `shot NAME` 截图与 `record start/speed/stop` 录屏 | 支持（输出到 `$D/shots/serve/<NAME>.png` 与 `.layout.json`） | `shot` 支持（输出到**启动窗口时的工作目录**下 `target/shots/tern/live/<NAME>.png`） |
| Tern Luau 插件（`init.luau`、插件自定义 block/lens、`tern plugin list\|link\|install\|reload`） | **不支持**（`serve` 不加载插件） | **必须用真实窗口** |
| 原生 WebView 子页面（如 `<video>` 播放器，经 `tern ctl webcall SEL JSON` 驱动）与 `tern browser` | **不支持**（`a headless session shows no pages`） | **必须用真实窗口** |
| 会话守护进程 CLI（`tern ls`、`tern inspect`、`tern process`、`tern send`、`tern capture`、`tern wait`、`tern events`） | **不支持**（`serve` 自带进程内会话，不连 session daemon，其 pane 里 `TERN_PANE_SOCKET` 为空） | 不需要新窗口：用 `tern new session <NAME> --cwd DIR --keep-open --json -- <命令>` 在用户的 daemon 里建独立会话 |

**无头 `tern serve` 在普通配置下的行为：** 只多出 `tern serve` 一个进程，不拉起新的 daemon、`tern tray`，也不下载内置 `omp`；`--css DIR` 会在启动时从 `DIR` 重新读取样式表；它的会话与用户的 daemon 互不可见；`tern ctl --control "$S" quit` 后 `serve` 以退出码 0 结束。

**真实窗口在普通配置下的行为：** Tern 已在运行时，再次启动窗口由正在运行的 Tern 接管（`tern help`：`a running Tern takes the launch`），新窗口与用户现有窗口共用同一个 daemon 与插件目录 `~/Library/Application Support/Tern/plugins`。因此：
- 启动后有界等待 `$S` 出现，超时未出现说明控制端点没有建立，停止并报告，不改用其他端点。
- **禁止对真实窗口发送 `quit`**：`quit` 会结束整个应用，关闭用户的所有窗口（`tern help dev`：`end the app: every window closes`）。关窗口时先用 `tern ctl --control "$S" menus` 查出关闭窗口的菜单项 ID，再用场景命令 `menu <ID>` 关闭本次打开的窗口。
- `tern plugin link|install|reload` 直接作用于用户的插件目录和正在运行的会话；测完立即 `tern plugin unlink <ID>`。

> **真实窗口的启动目录陷阱：** 真实窗口不接受 `--out`，它的 `shot NAME` 固定写到**启动该窗口进程时的 `cwd`** 下的 `target/shots/tern/live/<NAME>.png`。启动真实窗口前必须先 `cd "$D"`（可写目录）；若在只读目录或应用包目录启动，`shot` 会报 `cannot write target/shots/tern/live: Read-only file system (os error 30)`。

## 第二步：分清两套 CLI 通道与帮助命令

### 1. 帮助命令禁令（高频卡死点）

- 查所有控制命令与场景语法：**只运行 `tern help dev`**（常规 CLI 跑 `tern help`、`tern <subcmd> --help` 或 `tern docs [PAGE | search WORD...]`）。
- **严禁运行 `tern serve --help`**：`tern serve` 会把 `--help` 当作传给应用的 `ARGS`，直接在 `/tmp/tern.sock` 启动一个永不退出的无头服务，把当前工具调用卡死到超时。
- **严禁运行 `tern ctl --help` 或 `tern ctl help`**：`tern ctl` 会把 `--help` / `help` 当成控制命令发给 socket，报 `{"ok":false,"error":"unknown command \"--help\""}` 或 `Connection refused`。
- **严禁无参数运行 `tern shot --help`**：`tern shot` 会尝试在当前目录寻找 golden fixtures 并报错退出。

### 2. 控制端点 `tern ctl --control $D/ctl.sock ...` vs 会话守护进程 `tern <subcmd>`

这两套命令走不同的 socket、语法完全不同，不要混用：

| 通道 | 作用对象 | 常用命令与精确签名 |
|---|---|---|
| `tern ctl --control $D/ctl.sock ...` | 无头 `serve` 或带 `--control` 的窗口（不传 `--control` 在 Tern pane 内会中继到用户真实窗口，自动化严禁省略） | 驱动 UI 与渲染树：`--file <scenario>`、`tree [SEL]`、`dump [SEL]`、`pick X Y`、`state`、`stats`、`layers`、`css ...`、`shot NAME`、`resize W H`、`webcall SEL JSON`、`quit` |
| `tern <subcmd>` | 用户正在使用的 session daemon（`~/Library/Application Support/Tern/daemon.sock`），只操作本次建的会话 | 管理会话、窗格、进程与浏览器：<br>• `tern ls [--json]`<br>• `tern inspect [--json]`（**不接受**位置参数；返回 `sessions`、`panes[]` 与 `clients[]`，含 `working`、`quiet_ms`、`omp_session_file`、`exited`、`keep_open`）<br>• `tern process <BLOCK> [--json]`（查看窗格内子进程与前台进程）<br>• `tern keep-open <BLOCK> on\|off [--json]`（切换退出后是否保留该 block）<br>• `tern whoami [--json]`（输出当前所在窗格的标识链）<br>• `tern capture <BLOCK> [--surfaces] [--scrollback] [--html\|--ansi] [--json]`（读 omp surface 文字必须加 `--surfaces`；`--ansi` 会忽略 `--surfaces`）<br>• `tern send <BLOCK> text "<TEXT>" \| keys <COMBO>... \| paste "<TEXT>" [--json]`<br>• `tern wait <BLOCK> [--until exit\|prompt\|idle=MS] [--timeout SECONDS] [--json]`<br>• `tern events [--filter KIND,...]`（流式 NDJSON 事件监听）<br>• `tern close <BLOCK>`（关单个 block/pane 用 `close`；**`tern kill` 只接受 `tern kill session <SESSION>`**，传 block ID 会报错）<br>• `tern browser JSON [--timeout SECONDS]`（经 session daemon 驱动真实 Tern 窗口的原生浏览器自动化接口）<br>• `tern plugin list\|reload\|dir\|install\|remove\|link\|unlink\|types [--json]`（用 `link` 接入的插件不能 `remove`，必须 `unlink <ID>`） |

### 3. `tern browser` 与 `tern ctl webcall` 的区分

- **`tern browser JSON [--timeout SECONDS]`**：走 **session daemon** 通道，面向真实 Tern 窗口中的原生浏览器子块（不支持无头 `serve`），返回 `{"ok": ...}` 或退出码 `1`（错误）/ `124`（超时）。常用操作：`{"op":"open","owner":BLOCK,"url":URL,"how":"beside"|"below"|"over","show":true|false}`、`{"op":"blocks"}`、`{"op":"snapshot","block":B,"mode":"outline"|"text","format":"tree"|"text"}`、`{"op":"act","block":B,"action":"click"|"fill"|"press"|"select"|"check"|"uncheck"|"hover"|"scroll","ref":REF,...}`、`{"op":"pick","block":B}`、`{"op":"eval","block":B,...}`、`{"op":"capture","block":B}`、`{"op":"release","block":B}`、`{"op":"close","block":B}`。
- **`tern ctl --control "$S" webcall SEL JSON`**：走 **控制端点** 通道，只针对当前受控窗口内由 CSS 选择器 `SEL` 命中的内嵌 WebView 控件执行原生页面调用（如 `{"op":"eval","function":"() => ..."}`），用于单窗口 GUI 测试与采证。

## 第三步：用 `tern ctl --file` 场景脚本驱动，禁止单步手搓

### 1. 为什么单条 CLI `tern ctl` 经常报参数错误？

`tern ctl COMMAND...` 会先把命令行 `ARGV` 用空格拼成一行，再交给场景解析器。在 shell 里直接写：
```bash
tern ctl --control "$S" run "omp --no-extensions"
tern ctl --control "$S" type "hello world"
tern ctl --control "$S" expect "How should"
```
shell 会先剥掉双引号，导致 `tern ctl` 拼出带裸参数的命令行并直接报错：
- `{"ok":false,"error":"expected run <command> [done]"}`
- `{"ok":false,"error":"type: expected 1 argument(s), got N"}`
- `{"ok":false,"error":"expected expect <text>"}`

**正确做法：** 把交互流程写成场景文件（每行一条命令，字符串保留字面双引号 `"..."`），用 `tern ctl --control "$D/ctl.sock" --file "$D/scenario.txt"` 一次性顺序执行。严禁“发一条 `tern ctl` → 截一张图 → `read` 看图 → 猜下一个坐标”的单步试探循环。

### 2. 场景命令高频陷阱对照表

| 场景命令 | 正确写法 | 高频错误与原因 |
|---|---|---|
| 设置视口尺寸 | `size 1120 760 2`（宽、高、可选缩放，空格分隔） | 写成 `size 1120x760`（报 `size: expected W H [scale], got 1 argument(s)`） |
| 等 shell 提示符就绪 | `ready` | 在 omp 已经占据前台运行时调 `ready` 或 `finished`——此时前台不是 shell 提示符，会固定卡满 **20 秒超时**（`timed out after 20s`） |
| 在 shell 里起命令 | `run "cd /tmp/work; omp ..."`（常驻程序不加 `done`；短命令等结束加 `done`） | 当焦点在 overlay、表单或已运行的 omp 里（没有聚焦在运行中的 shell）时调 `run`，会报 `no running shell has focus` 或超时 |
| **等待画面出现文字（最常见 20s 超时根源）** | • 等 **omp 原生界面（surface）** 文字：`plugins expect "目标文字"`<br>• 等 **终端字符网格（shell / tmux / ANSI）** 文字：`expect "目标文字"` | 在 Tern 原生渲染的 omp 里用 `expect "目标文字"`：`omp` 的消息、卡片、`ask` 表单、`tray`、`JobsSheet`、`Console` 全部画在 **Tern surface（`.sf-*` DOM）** 上，不在底层终端字符网格里，`expect` 永远等不到，每次白等 20 秒 |
| 截图 | `shot r1-open`（名字只能匹配 `[A-Za-z0-9_.-]+`） | 传路径 `shot /tmp/shots/r1.png`（报 `shot: name must match [A-Za-z0-9_.-]+`）。输出路径由 `serve --out` 或窗口启动 `cwd` 决定，`shot` 返回的 JSON 里直接带 `"png": "/abs/path/..."` |
| 点击元素 | `click [data-role="omp.jobs.status"] button.sf-button` 或先用 `tree` 查准坐标 | • 盲猜像素坐标点歪，导致浮层（如 tray peek）关闭、焦点落到底下 composer 输入框，后续按键被当成聊天消息发给模型<br>• 用 Playwright/CSS4 伪选择器如 `click text=Broken`、`dblclick ".x:has(.y)"`（Tern 选择器解析器不支持 `text=` 与 `:has()`，只支持标签、`.class`、`#id`、`[attr="val"]`/`[attr*='val']`、后代空格与 `>`） |
| 查可见 DOM 树与坐标 | `tern ctl --control "$S" tree` 或 `tern ctl --control "$S" tree '[data-role="omp.ask.option"]'` | 在 shell 里给 `tree` / `dump` 的选择器套双层引号 `tree '"[data-role=...]"'`（`tree` 和 `dump` 直接取整行剩余文本作 CSS 选择器，多套一层引号会报 `bad selector: unexpected QuotedString`） |
| 切换亮暗外观 | `appearance dark` / `appearance light`（或在窗口中 `palette "Dark appearance"`） | 用 `theme dark <NAME>` 以为能切到暗色模式（`theme dark <NAME>` 只设置暗色模式选用哪套配色，不切换当前亮暗状态） |
| 热加载/卸载 CSS | `tern serve --css /abs/dir` 或场景 `css <sheet-name> /abs/path/to/style.css`；卸载写 `css <sheet-name>` | 为测一段 CSS 反复重装插件或重启 Tern 窗口；用 `--css` / `css` 命令在无头 `serve` 里即可秒级完成改动前后 A/B 截图 |

## 第四步：在 Tern 中测试 omp 与插件的标准配方

### 1. 启动无头实例并拉起待测 omp

- 用 `--no-extensions -e <待测插件入口绝对路径>` 排除全局已安装副本的干扰。
- **注意 `--no-extensions` 会同时卸掉由其他扩展提供的模型 provider**：启动命令必须显式指定当前配置下无需外部扩展即可调用的模型（如 `--model openai-codex/gpt-6.1-sol` 或 `--model futureppo-pool/grok-4.5`）。
- 截图不展示思考过程时加上 `--hide-thinking`；加 `TMPDIR=/tmp --no-session --no-title` 避免截图里暴露临时目录长路径或账号启动通知（或启动后先发 `/new` 清屏）。

后台启动无头 Tern（普通配置，不设 `TERN_CONFIG_DIR` / `TERN_DAEMON_SOCKET`；测 Luau 插件改起真实窗口，见第一步），等待 `$S` 就绪后用 `--file` 执行场景：

```bash
D=/tmp/tern-test-run
mkdir -p "$D/shots" "$D/work"
S="$D/ctl.sock"

tern serve --control "$S" --out "$D/shots" >"$D/serve.log" 2>&1 &
SERVE_PID=$!
for _ in $(seq 1 100); do [ -S "$S" ] && break; sleep 0.1; done
[ -S "$S" ] || { echo "control endpoint $S not created" >&2; exit 1; }

cat >"$D/scenario.txt" <<'EOF'
size 1120 760 2
appearance dark
ready
run "cd /tmp/tern-test-run/work; TMPDIR=/tmp omp --no-extensions -e /abs/path/to/plugin/src/index.ts --no-session --no-title --hide-thinking"
wait 1500
shot 01-launched
EOF

tern ctl --control "$S" --file "$D/scenario.txt"
```

### 2. 检查 DOM 状态、精确点击与输入

需要确认界面上有哪些角色属性（`data-role`、`data-id`、`class`）、按钮位置或当前焦点在不在目标控件上时，先跑一次 `tree` 查看匹配的可见节点、文本、`rect` 坐标与 `focus` 状态：

```bash
tern ctl --control "$S" tree '.sf-main [data-role]' | jq '.nodes[] | {tag, class, text, rect, focus}'
```

确认选择器后，把后续交互写进下一个 `--file` 场景一次性跑完：
- 向 `omp` 输入框或 Console 发按键前，确认当前焦点在目标输入区（从 overlay 退回主界面先发 `key Escape` 并 `wait 200`）。
- 若在真实窗口中测试含原生 `<video>` / WebView 的块，`tern ctl` 的普通 `click`/`key` 只发给 Tern 主文档；操作子页面需经 `tern ctl --control "$S" webcall <SEL> '{"op":"eval","function":"() => ..."}'`。

### 3. 清理收尾

```bash
tern ctl --control "$S" quit
wait "$SERVE_PID"
```

真实窗口不发 `quit`，按第一步的菜单方式关闭本次窗口，并撤下本次的插件链接与会话。
