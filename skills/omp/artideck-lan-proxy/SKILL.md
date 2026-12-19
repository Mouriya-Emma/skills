---
name: artideck-lan-proxy
description: 让局域网与 VPN 里的设备打开本机 Artideck 页面（ssot serve 等），不带 ?key=。运行 ssot serve 或用户要从手机、其他机器看本机 Artideck 页面时使用。
---

# artideck-lan-proxy

本机 Artideck 只在 `127.0.0.1` 上对浏览器免认证；它一旦监听非回环地址就要求页面链接带 `?key=`。本 skill 的反代在本机每个局域网与 VPN 私网地址上监听，把请求转给 `127.0.0.1` 上的 Artideck，并把 `Host`、`Origin`、`Referer` 改写成 `localhost`，所以局域网和 VPN 里的设备不带 key 也能打开页面、提交评论、收到热更新。

只在用户自己的局域网与 VPN 内这样用：能连到这些地址的任何设备都能看页面和写评论。

## 用法

1. 不要给 `adeck start` 传非回环的 `--host`；Artideck 保持只听 `127.0.0.1`。
2. 先启动页面（如 `ssot serve <design>`），从它的输出里取本机链接 `http://localhost:<端口>/html/<id>`。
3. 在一个后台终端（`bash` 的 `pty: true`）里运行反代，参数是这个本机链接：

   ```bash
   bun <skill-dir>/scripts/lan-proxy.ts http://localhost:27319/html/<id>
   ```

   `<skill-dir>` 是本 SKILL.md 所在目录。反代默认用与 Artideck 相同的端口，`--port <n>` 换端口。它在 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`100.64.0.0/10`（NetBird、Tailscale 等）里本机拥有的每个 IPv4 地址上各监听一个，每行打印 `地址<TAB>状态<TAB>链接`：`已启动` 是本次起的监听，`复用已有监听` 表示那个地址和端口已有监听（多半是另一个会话的反代），`失败` 带原因。
4. 回复用户时附上 Artideck 打印的页面链接，再附反代打印的局域网与 VPN 链接。

Artideck 换了端口（重启后从 27319 变成 27320 等）时，按新的本机链接重新启动反代。Artideck 不在运行时反代对每个请求回 `502 Bad Gateway`。

## 结束

页面不再需要时向反代终端发 `Ctrl-C` 或 `SIGTERM`，它只关闭自己起的监听，然后以 `0` 退出。命令行参数错误退出 `2`；本机没有任何私网 IPv4 地址或所有地址都监听失败时退出 `1`。
