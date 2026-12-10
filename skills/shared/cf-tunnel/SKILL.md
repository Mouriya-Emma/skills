---
name: cf-tunnel
description: 新增、修改或退役 237575.xyz 上经 Cloudflare tunnel 的公网入口时用：共用的双活 edge-cft tunnel 及其两个 connector、边缘 Traefik 上的 cft 路由，以及边缘 Traefik 路由不了时的专属 tunnel；普通 DNS 记录与 km app 本身的部署不用它。
disable-model-invocation: true
---

# cf-tunnel：Cloudflare tunnel 怎么管

公网 tunnel 入口只有一条：集中双活的 `edge-cft` tunnel。它唯一的 ingress 规则把每个请求交给 `http://traefik:80`，由边缘 Traefik 按 Host 与 path 路由。服务不各开 tunnel，app 的 Stack 里也不放 `cloudflared` sidecar。

## 谁管什么

| 对象 | 所在 | 改动方式 |
|---|---|---|
| `edge-cft` tunnel、它的 ingress、connector token output `edge_cft_tunnel_token`、橙云锚点 `edge-cft.237575.xyz`，以及 OpenTofu 声明的服务 CNAME（`runner-canary`、`paseo`、`s3`、`komodo-hook`、`omp-dispatch`） | `homelab-tf` 的 `cf-ingress` workspace（`cf-ingress/main.tf`） | homelab-tf 的 `iac-deploy` 流程：issue → 分支 → `make plan-cf-ingress` → `make apply-cf-ingress` → PR |
| connector（`cloudflared tunnel run`），两个副本同用一个 token | `homelab-apps` 的 Swarm Stack `homelab-traefik`（`homelab-swarm`，hl-crit-1）与 `vctcn-edge` 的 Swarm Stack `oracle-traefik`（`oracle-swarm`，oracle-a1），各自与本站 Traefik 同在 `gateway` overlay | `km` skill 的流程；token 是两个 repo 的 OpenBao `kv/<owner>/<repo>/runtime` 字段 `EDGE_CFT_TUNNEL_TOKEN`，由 Stack 的 `bao-exec swarm-sync` 做成 Swarm secret，connector 经 `TUNNEL_TOKEN_FILE` 读文件 |
| 主机的 Traefik 路由 | `homelab-swarm` 服务的 `traefik.*` 标签；Swarm 外回源写在 `homelab-apps` 的 `stacks/homelab-traefik/dynamic.yml`；其他站点的服务由 `vctcn-edge` 的 edge-control 生成 oracle-traefik 的路由 | 对应 workload repo，经 `km` 部署 |
| 新主机的业务 CNAME | edge-control 按服务声明自动写到锚点，带 `managed-by=edge-control` 注释；它不改没有该注释的记录 | 不手工改 |
| `237575.xyz` 的其他记录（apex、wildcard、MX、锚点 `edge-ovh`/`edge-oracle` 等） | `pve-vctcn/apps/dns` | 不在本 skill 范围 |

两个 connector 都在线时 Cloudflare 把请求分给任一个，一个站点停机时另一个继续服务。所以一个主机只有在两边 Traefik 都能路由时才挂到 `edge-cft`：homelab-traefik 路由本站 `web` 入口上的主机，edge-control 从 homelab-traefik 的 API 读出这些 `web` 路由，让 oracle-traefik 带原 Host 经 NetBird 转到 homelab-traefik 的 `:80`；`s3.237575.xyz` 例外，两个 Traefik 各有一条到 vctcn Silo 的静态路由，edge-control 不生成它的路由也不写它的记录。

## 回源写法

- `homelab-swarm` 上的服务：挂 `gateway`，`traefik.*` 标签不设 `entrypoints`（`web` 服务 `edge-cft`，`websecure` 服务内网），不发布宿主机端口；对外主机名为 zone 下一级子域时，edge-control 据此写 CNAME。
- Swarm 外的回源（VM 110 上的 Core、操作员工作站上的服务）：在 homelab-traefik 的 `dynamic.yml` 加 `web` 路由，回源写 `http://<peer>.mouriya.lan:<port>`，对方监听器要绑定在 NetBird 地址上。只暴露 webhook 时规则加 `Path`/`PathPrefix`，其余 path 由 Traefik 回 404（`komodo-hook` 只放 `/listener/github/`，`omp-dispatch` 只放 `/github/webhook`）。
- 回源在操作员工作站时工作站不运行 cloudflared。NetBird 默认不让 prod 主机连操作员设备：homelab-tf `netbird/main.tf` 的策略 `prod-to-macmini` 只放行三个边缘 Traefik 节点到 Mac mini 的 `:22` 与 `:47592`，新端口或新设备要先改这个 workspace。

## 新增一个入口

1. 按上节让 homelab-traefik 的 `web` 入口路由这个主机，经所属 workload repo 部署。不改 `cf-ingress`，不开新 tunnel，不写 OpenBao。
2. 验证：edge-control 的 `http://100.85.171.178:8080/healthz` 不对该主机报 warning，Cloudflare 上有它到 `edge-cft.237575.xyz` 的 proxied CNAME；公网请求拿到回源服务自己的响应，限定 path 的主机其余 path 为 404。公网请求只经过其中一个 connector，所以再从操作员工作站（NetBird 受信网段）带 `Host` 头分别请求 `http://100.85.48.165/`（homelab-traefik）与 `http://100.85.171.178/`（oracle-traefik），两边都要拿到回源的响应。
3. 只有边缘 Traefik 还不能路由的新服务才另开专属 tunnel：在 `cf-ingress/main.tf` 加四件套（tunnel、tunnel config、token data source 加 sensitive output `<name>_tunnel_token`、proxied CNAME），按 `iac-deploy` 走完 plan、apply、PR；用操作员的 `admin` token 把 token 写进 connector 所在 workload repo 的 `runtime` 路径，全程不打印（在 homelab-tf 里取 `_shared/scripts/tofu-sops.py cf-ingress output -raw <name>_tunnel_token`，管道接到 `bao kv patch kv/<owner>/<repo>/runtime <KEY>=-`）；connector Stack 按 `km` 的接入步骤设 wrapper（Swarm Stack 用 `swarm-sync` 与 `TUNNEL_TOKEN_FILE`，Compose Stack 用 `bao-exec run` 与 `TUNNEL_TOKEN: ${<KEY>}`）。验证 connector 日志出现 `Registered tunnel connection`。

## 修改、换 token 与退役

- 改 `edge-cft` 主机的回源或 path：只改对应 workload repo 的 Traefik 路由或服务标签，`cf-ingress` 不动。
- 换 `edge-cft` token：用 `admin` 把同一个新值写进 `kv/mouriya-s-lab/homelab-apps/runtime` 与 `kv/mouriya-s-lab/vctcn-edge/runtime` 的 `EDGE_CFT_TUNNEL_TOKEN`，再对 `homelab-traefik` 与 `oracle-traefik` 各执行 `km -p homelab x deploy-stack <name>`；OpenBao 写入本身不触发部署。
- 撤下一个 `edge-cft` 主机：删掉它的路由或标签；edge-control 删除自己写的 CNAME。OpenTofu 声明的那五个主机由 `cf-ingress` 删除记录。
- 专属 tunnel 换 connector 位置：先让新位置的 connector 上线，再停旧的，最后改回源。
- 专属 tunnel 退役或并入 `edge-cft`：先让两个边缘 Traefik 都路由该主机并把 CNAME 指向 `edge-cft`，再在 `cf-ingress` 用 `removed { lifecycle { destroy = false } }` 让 state 忘掉 tunnel 与 config，不删除 Cloudflare 上的对象；connector Stack 按 workload repo 的退役流程停掉。
