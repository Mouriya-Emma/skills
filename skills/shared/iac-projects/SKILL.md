---
name: iac-projects
description: 定位个人基础设施的 IaC repo（homelab-tf、pve-vctcn、nekoringo-iac、oracle-iac）：VM/CT、网络、DNS、mesh、存储、根信任、Komodo 安装，以及按归属判据留在 IaC 的 app；从 app 或 workload 上下文把基础设施需求交给 IaC repo 的 issue 写法。归 km 的 app 不走这里。
disable-model-invocation: true
---

# iac-projects：IaC repo 路标

IaC 只管机器和平台：VM/CT 生命周期、磁盘、网卡、主机基线（含 Docker 引擎、主机 DNS 与 mesh）、Swarm 节点与节点标签和 `gateway` overlay、网络与 DNS、NetBird 分组与访问策略、公网入口对象、根信任、Komodo Core 与 Periphery 的安装，以及按 `personal-infra-routing` 规则的归属判据必须留在 IaC 的 app（`homelab-apps/presets/4-tier0-iac-boundary.md` 的 Tier 0：DNS、Step-CA、OpenBao、Pigsty、Keycloak、Komodo Core、GARM）。其余 app 归 km（`km` skill），不在 IaC 里声明。

本 skill 只是路标。定位到 repo 后先读它的 `AGENTS.md`，跟着它指向的 rules/skills 走；记忆与 repo 现行文档冲突时以文档为准。

## 下一层 skill

| 任务 | skill |
|---|---|
| Keycloak realm、client、user、mapper 与 SSO/OIDC/SAML 接入 | `../keycloak/SKILL.md` |

## repo

IaC repo 都在 GitHub org `mouriya-devops`，本地 checkout 都在 `/Users/mouriya/Ext/code/devops/<repo>/`，每个都是独立 git repo；`devops/` 本身只是目录，不是 git repo，git 操作在各 repo 目录里做。

### homelab-tf：家庭 LAN

- 本地 `/Users/mouriya/Ext/code/devops/homelab-tf`；GitHub `mouriya-devops/homelab-tf`。
- 单台 Proxmox host，家庭 LAN `192.168.1.67`，ISP NAT 之后。OpenTofu workspace 管 CT/VM，包括唯一 Komodo Core 所在的 VM 110 homelab-app1 与 `homelab-swarm` 的节点 VM 111 `hl-crit-1`、VM 112 `hl-disp-1`；`<app>/` 下是 Ansible role submodule（各自独立 git repo，parent 跟踪指针），其中 `komodo`（`mouriya-devops/homelab-komodo`）安装 Core、outbound Periphery（如 `hl-crit-1`、VM 130 的 `trading-local`）和 registry 账号 `sa-registry`、`swarm-pull`。
- `cf-ingress` workspace 管 Cloudflare tunnel：集中双活的 `edge-cft` 及其锚点与服务 CNAME（见 `../cf-tunnel/SKILL.md`）；`netbird` workspace（provider `netbirdio/netbird`，凭据是 `ops` 的 `netbird_pat`）管 NetBird 分组、访问策略、nameserver group、custom DNS zone 与 `garm-edge-ci` setup key。
- 入口 `AGENTS.md`，之后 `.claude/rules/` 与 `.claude/skills/`（IaC 变更任务入口是 repo skill `iac-deploy`）。

### pve-vctcn：OVH 云主机与公网边缘

- 本地 `/Users/mouriya/Ext/code/devops/pve-vctcn`；GitHub `mouriya-devops/pve-vctcn`。
- 单台 OVH 裸金属 Proxmox host `192.99.9.212`，单公网 IP NAT；guest 内网 `172.16.1.0/24` 于 `vmbr1`；SSH key-only。OpenTofu workspace 在 `apps/` 下管 VM 180（Keycloak）、181（GARM 与其 webhook proxy）、182（`vctcn-registry` 的 Periphery 与 DNAT）、184（Pigsty 主库）、185（OpenBao 节点 2）、186（`vctcn-swarm` 的 `vctcn-crit-1`），以及 `237575.xyz` 的 Cloudflare DNS；oneclickvirt 建的 VM 111、VM 200 不在 TF state，手工管理。没有 Ansible。
- 入口 `AGENTS.md`（指向 `CLAUDE.md`），之后 `.claude/rules/`、`.claude/skills/`（IaC 变更任务入口同样是 `iac-deploy`）；规则与 homelab-tf 各自独立。

### nekoringo-iac

- 本地 `/Users/mouriya/Ext/code/devops/nekoringo-iac`；GitHub `mouriya-devops/nekoringo-iac`。
- Nekoringo 专用主机 nekoringo1 的 NetBird 入网，只有一个 root `host/`，不属 homelab 或 vctcn；该主机不运行 Komodo。入口 `README.md`，之后 `.claude/skills/`（IaC 变更任务入口是 `iac-deploy`）。

### oracle-iac：Oracle Cloud tenancy

- 本地 `/Users/mouriya/Ext/code/devops/oracle-iac`；GitHub `mouriya-devops/oracle-iac`。
- Oracle Cloud tenancy（`ap-tokyo-1`）的 OpenTofu：`bootstrap/` 管 state bucket `oracle-iac-tfstate` 与预算告警，`host/` 管 VCN、A1 实例 `oracle-a1`，它作为 GARM arm64 runner 主机的基线（NetBird、Docker）与 garm-edge-incus Incus 栈（`ci.tf`），以及单节点 `oracle-swarm` 的边缘基线与连 homelab Core 的 outbound Periphery（`swarm-edge.tf`）。入口 `README.md`。

## 跨 repo 不变量

- 两个 repo 的 OpenTofu state 是不同对象：共用 Cloudflare R2 bucket `homelab-tf`，homelab-tf 用 key `<workspace>/terraform.tfstate`，pve-vctcn 用 `pve-vctcn/<workspace>/...`。PVE provider 凭据、各自的 OpenBao 路径与引导 SOPS 文件、Ansible inventory（仅 homelab-tf 有）互不共享。
- homelab PVE 已入 NetBird mesh（`pve.mouriya.lan`），vctcn PVE（`192.99.9.212`）未入；不能从 guest 可达推断 PVE host 的状态。
- 唯一的 Komodo Core 在 homelab VM 110，管三个站点：每个站点的 IaC repo 只装本站的 Swarm 底座与 Periphery（homelab-tf `docker-swarm.yml` 与 `komodo` 子模块、pve-vctcn `apps/vctcn-swarm` 与 `_shared/modules/komodo-periphery`、oracle-iac `swarm-edge.tf`）；outbound Periphery 用 Core 的 onboarding key 自注册 Server 记录。`[[swarm]]` 资源与 Stack 归 workload repo。
- GARM runner 经 NetBird mesh 伸进 homelab 做 CI/CD：控制器在 pve-vctcn VM 181，执行端是 VM 181 上的常驻 LXD，或常驻满时操作员笔记本上的边缘 Incus，arm64 job 则在 oracle-iac 的 `oracle-a1` 上的 Incus。runner 在 homelab 侧所见的变更按对象归属：homelab DNS 记录归 homelab-tf；NetBird 分组、访问策略、nameserver group 与 custom DNS zone 归 homelab-tf 的 `netbird` workspace（`make plan-netbird` / `make apply-netbird`，不在 dashboard 改）。全通的 `Default` 策略关闭：每个 peer 必须在 `operators`、`prod`、`ci-controller` 或 `ci-runners` 里，新 peer 要先写进 `netbird/main.tf` 才有 mesh 访问；`operators` 单向到全网，`prod` 之间互通，CI 两组到 prod 只放行边缘 Traefik `:443`、OpenBao `:8200` 与 Core `:9120`，CI peer 经 split-horizon zone 把 `registry`、`keycloak`、`runner` `.237575.xyz` 解析到 `vctcn-crit-1`。`oracle-a1` 上的 garm-edge-incus 以 `EDGE_NETBIRD=container` 运行，Incus API 与 arm64 runner 走栈自己的 peer `oracle-a1-ci`（用 `garm-edge-ci` key 入 `ci-runners`）；操作员笔记本上的 garm-edge-incus 不用该模式，边缘 runner 借宿主 peer `cachyos` 出网，`cachyos` 因此在过渡组 `edge-incus-legacy` 里，供 `ci-controller` 访问它的 Incus API `:8443`。runner workspace 在 pve-vctcn 不改变这些归属。
- 根信任服务 Step-CA（CT 313）留在 homelab；vctcn 服务需要时经 NetBird 使用。没有 homelab-tf issue 与设计，不把根信任外移。
- OpenBao 是两边共用的凭据存储，两个节点各站一个：`homelab-bao1`（homelab-tf 的 CT 315）与 `vctcn-bao1`。agent 与工作站经 `bao-exec` 按路径读（`BAO_ADDR` 列表按序尝试），写入只用 `admin` token；只有「OpenBao 不可用时重建或修复它」所需的值留在 homelab-tf、pve-vctcn、pigsty 三个 repo 的引导 SOPS。访问失败的类别（`config`、`auth`、`path`、`field`、`addresses`）指向哪一个环节是确定的，不要改从别的来源取。

## 从 app 或 workload 上下文提基础设施需求

在 app repo、workload repo、外部 agent 或普通对话里，没有加载 IaC repo 的 rules 时：

- 可以做非机密调查，写 app 的运行契约，在 IaC repo 开 issue 并双向链接。
- 不改 IaC 文件，不跑 apply/destroy、IaC playbook 或主机变更操作，不直接改 Proxmox、DNS、网络、存储、根信任或 Komodo 安装。

先用归属判据把工作拆开：app 的 compose、镜像、OpenBao 值、发布归 km 与 workload repo，不开 IaC issue；只有机器、网络、DNS、公网入口、存储、根信任、Komodo 安装、或判据留在 IaC 的 app 才进 IaC issue。issue 按 `writing-issue` 写，模板用 `ghc template --scene 基础设施`。app 一侧的事实这样落位：

- 驱动方（app repo、issue/PR 或用户请求）和服务用途写进原始意图；
- app 现在跑不起来或缺什么的经过写进现场；
- 入站调用方和流量形态、出站依赖、持久化与备份预期、secret 的用途与来源（不写值）、已知的 app 监听口、health 接口和已有资源身份写进上下文的 Anchors 与预期结果；
- app 一侧固定的约束及理由写进预期结果，范围外写进范围边界。

阻止实施的事实在写作期查清，不留未决项。没有外部硬约束或现行声明证据时，不替 IaC repo 指定 VMID、hostname、端口、NetBird ACL 或存储布局：这些是 IaC repo 的实现细节，结果写成性质（「app 经 `<域名>` 可达」），不写取值。

`iac:deploy` label 会被 github-agent-router 自动派给 IaC repo 里的 agent 执行。只给可直接执行的基础设施工作加这个 label；只想记录、讨论或暂不执行的 issue 不加。

已在 IaC repo 里并加载了它的 rules 时，按 repo 自己的流程实施；用户明确要求跨 repo 端到端修复时，逐个进入每个 repo 按它的规则完成，不以开 issue 代替完成。凭据按 `credentials-from-owning-source` 规则取，不让用户粘贴。
