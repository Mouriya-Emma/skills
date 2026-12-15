---
name: local-cicd
description: Self-hosted CI on GARM (resident LXD on VM 181, edge Incus overflow, arm64 Incus on Oracle A1) and the private registry registry.237575.xyz. Use to onboard a repo to GARM pools, write mesh-aware workflows, build and push images, publish or consume release artifacts, handle concurrency on shared delivery state, and pick evidence per delivery shape. Also own the single required `test` PR gate (`mouriya-devops/ci/actions/mise-check@main`) and the fast/slow CI split. Deploying to Komodo itself is in the km skill.
disable-model-invocation: true
---

# local-cicd: self-hosted CI/CD 体系

`runner-canary` 是当前 **image-service 样板**，不是所有 GARM 项目的唯一形态。先按项目类型判断，再套对应链路；不要把 registry image、healthz、Komodo DeployStack 强加给 plugin / sync / E2E-only repo。它同时是 PR 门禁与合入后重检的完整参考实现（`pr.yml`、`ci.yml`、`scripts/ci.ts`、`test/ci-policy.test.ts`）。

## Authoritative sources first

Before asserting current state, verify from live/current sources:

1. **Live GARM on VM 181** — repo/pool truth lives in GARM sqlite; read it through the host CLI, whose root profile is restored from the OpenBao `ops` path by `pve-vctcn/apps/runner/scripts/login-garm-admin.sh` (it reads `garm_admin_username`/`garm_admin_password` through `bao-exec` and pipes the password into `garm-cli profile login`; see the runner README "GARM administration"):
   ```sh
   ssh root@vctcn-runner.mouriya.lan '/usr/local/bin/garm-cli pool ls --format json'
   ssh root@vctcn-runner.mouriya.lan '/usr/local/bin/garm-cli repository ls --format json'
   ```
   Never print `garm-cli profile list --format json` (it contains the token).
2. **Runner/registry docs** — `/Users/mouriya/Ext/code/devops/pve-vctcn/apps/runner/README.md`, `/Users/mouriya/Ext/code/devops/pve-vctcn/apps/registry/README.md` (VM, Keycloak, signing keypair, consumer secrets) and `/Users/mouriya/Ext/code/vctcn-edge/stacks/registry/README.md` (registry + docker_auth app).
3. **Consumer repo latest default branch** — fetch/pull latest default branch or inspect `origin/<default>` if the working tree is dirty.
4. **Owning IaC repo** — for placement and install/deploy truth: `homelab-tf` or `pve-vctcn` current docs/state/submodules.

Static lists in this skill are examples/patterns. Treat live GARM + current repo docs as final.

## System boundaries

| Stage | Authority |
|---|---|
| Source repo | App/plugin/sync code, workflow YAML, artifact naming, app-level deploy trigger. |
| Runner seam | One GARM controller on VM 181 `vctcn-runner`, pool state in GARM sqlite (not TF). Each onboarded repo has a resident `lxd_local` pool (LXD on VM 181, mesh via VM 181's NetBird peer) and an edge `incus_edge` pool (Incus on the operator's CachyOS laptop, mesh via that laptop's peer) with the same base labels; a common-label job prefers resident and overflows to edge. An edge pool may additionally carry `cachyos` (pve-vctcn#300), which makes jobs requiring it edge-only. A repo that needs arm64 also gets an `incus_oracle` pool (Incus on Oracle A1, host owned by `oracle-iac`, mesh via the stack's own NetBird peer `oracle-a1-ci`, always enabled, no gate) labelled only `self-hosted,linux,arm64`. See `pve-vctcn/apps/runner/README.md`. |
| Mesh boundary | NetBird groups and policies are declared in homelab-tf `netbird/`. VM 181 is in `ci-controller`; the arm64 garm-edge stack on `oracle-a1` runs with `EDGE_NETBIRD=container`, so its Incus API and runners use the stack's own peer `oracle-a1-ci` in `ci-runners`. From those groups CI reaches prod only through the edge Traefik `:443`, OpenBao `:8200` and the Komodo Core `:9120`, and resolves `registry`, `keycloak` and `runner` `.237575.xyz` to `vctcn-crit-1` through split-horizon zones. The edge garm-edge stack on the CachyOS laptop runs without that sidecar: edge runners leave through the laptop's own peer `cachyos`, and the transitional group `edge-incus-legacy` (only `cachyos`) lets `ci-controller` reach its Incus API `:8443`. |
| Private registry | `registry.237575.xyz`: the `registry` Swarm Stack (registry + docker_auth, `ext_auth.sh`) on `vctcn-swarm` (VM 186 `vctcn-crit-1`), declared in `vctcn-edge` and routed by vctcn-traefik. Keycloak realm `registry` with its client, the token-signing keypair and the consumer repos' Actions secret are `pve-vctcn/apps/registry`; the Core's pull accounts `sa-registry` and `swarm-pull` are homelab-komodo's. |
| Komodo deploy | Workload repo declarations, webhook and value workflow, image release triggers, app onboarding: `km` skill. Komodo installation, registry pull accounts and Core listener ingress: the IaC repos that install Komodo and the edge (`iac-projects`). |
| vctcn hosts and edge | `pve-vctcn`: VMs 180–186 (Keycloak, GARM, the `vctcn-registry` Periphery, the `vctcn-swarm` node), host NAT/DNAT and Cloudflare DNS. `vctcn-edge`: the Stacks on `vctcn-swarm`, `oracle-swarm` and `vctcn-registry`, including vctcn-traefik, which routes `registry`, `keycloak` and `runner` `.237575.xyz`. |

## PR 门禁与合入后重检（所有仓库）

每个仓库的 PR 只认一个必过检查 `test`，由 `.github/workflows/pr.yml` 产出；重型验证在合入后的 `.github/workflows/ci.yml` 按变更重新规划。快慢分离与 artifact 类型无关，三类仓库（纯代码/插件、镜像服务、IaC/Komodo workload）都照它接入；三类差异、模板、策略自测和合并开关命令见 [references/pr-gate-and-ci-split.md](references/pr-gate-and-ci-split.md)。

- `pr.yml`：`pull_request`（`main` 与 `'tree/**'`）加 `merge_group`；job `test` 在公网托管 runner（默认 `ubuntu-24.04`，macOS 专属仓 `macos-latest`）以 `uses: mouriya-devops/ci/actions/mise-check@main` 带 `task: check:pr` 运行；`checkout` 写 `persist-credentials: false`。禁止 workflow 级 `paths` / `paths-ignore`（纯文档 PR 也产出 `test`）和 `continue-on-error: true`。
- `ci.yml`：只有 `push` 到 `main` 与 `'tree/**'`、每日 `schedule`、`workflow_dispatch`，禁止无分支过滤的 `on: push`。`plan` → 各套件 job → `gate`：`plan` 比较 `before..HEAD` 变更文件，纯文档跳过重型套件，未知或共享配置路径回退全量；`gate` 在被选套件任一非 `success` 时失败。
- `mise.toml`：`check:pr` 是托管 runner 上的快门禁（测试、构建、策略自测）；`check` 是完整重检（本地与合入后，含容器冒烟等重型套件）。工具链由 `mise` 提供，workflow 不钉版本。
- 运行位置：PR 门禁只上公网托管 runner；mesh/registry/GARM 套件放 `ci.yml`，需要 GARM 时用 `mouriya-devops/ci/.github/workflows/check.yml@main` 并传 `task`（保留托管 `parse` 闸门）。
- 证明方式：交付 PR 合入中转分支不看 `test`；中转 PR（`tree/**` → `main`）有成功 `test` 时，可测试面（`library`、`cli`、`service`、`data`）由随交付 PR 入库的真实行为/集成测试证明，不发 `ghc ev` 包；外部面（`gui`、`iac`、`agent-config`）始终要在中转分支上采 `ghc ev`；仓库没有 `test` 检查时全部结果都要 `ghc ev`。

## Decide the CI/CD shape by artifact type

### First decide the build artifact authority

Before writing a Docker workflow, inspect the repo's existing release/build
pipeline and choose exactly one compiler for each released version.

- **Source-built image:** use when the container image is the primary release
  artifact. The Docker build may run the project build once and publish the
  resulting image.
- **Release-artifact image:** use when an existing workflow already publishes
  the executable/package consumed at runtime. That workflow is the sole
  compiler. The image workflow waits for the release artifact, verifies it,
  and only packages it into the runtime image.

Do not rebuild an executable in Docker after its release workflow already compiled it. Verify the release checksum/digest and package those exact bytes; otherwise the same version can name different artifacts.

### A. Image service consumed by Komodo or a host

Use for services like `paseo`, `github-agent-router`, and the `runner-canary` sample.

```mermaid
flowchart TD
    start[GitHub workflow on GARM] -->|image is primary artifact| build[Project-native build]
    start -->|release artifact already exists| download[Download and verify release artifact]
    build -->|one authoritative artifact| image[Docker runtime image]
    download -->|verified bytes only| image
    image -->|Keycloak token login| push[Push immutable registry tags]
    push -->|pull and inspect| evidence[Published image evidence]
    evidence -->|deployment in scope| deploy[GitHub Deployment or version commit triggers the km deploy]
```

Implementation expectations:

- A release-artifact image should trigger only after the artifact is complete
  (`release: published`, a successful upstream workflow, or an equivalent
  explicit dependency), not race a parallel release job on the same tag.
- Keep compilation and packaging separate: the compiler produces the artifact;
  the runtime Dockerfile copies it and installs only runtime dependencies.
- Runner: `runs-on: [self-hosted, linux, vctcn]` plus `netbird` / `vctcn-runner` / `x64` only when the live pool labels require or clarify capability. These base labels select the repo's pool pair, not resident vs edge: a job may run on either, so it must not depend on `172.16.1.0/24`, a VM 181 source IP, or the VM 181 image cache. A job that needs more memory than VM 181's 4 GiB (shared by all resident runners) adds `cachyos`, which only the repo's edge pool carries once the operator adds it there (today only paseo's); that job runs only on the CachyOS edge host and waits while the edge pool is disabled (pve-vctcn#300).
- arm64 jobs: `runs-on: [self-hosted, linux, arm64]`, only in repos that have an `incus_oracle` pool. That pool never carries `vctcn`, so every x64 job in such a repo must keep `vctcn` in `runs-on`; otherwise it can match the arm64 pool or be handed to an arm64 runner.
- Pool: Docker build/push jobs need `flavor=docker` and VM181 helper-generated `extra_specs` (`build-extra-specs.sh --docker`), identical on the repo's resident and edge pools. A default-flavor pool (e.g. homelab-moat) has no Docker and no registry pin.
- Concurrency: a repo has capacity for at most one resident and one edge job at a time, and the edge half is conditional: the availability gate must have the edge pool enabled, and the edge Incus project allows only **two instances across all repositories**. Every job that writes a shared object (Komodo Stack, floating image tag, release asset, branch) uses a job-level `concurrency` group named after that object, identical across all workflows that write it, with `cancel-in-progress: false`. Use `queue: max` when each run carries its own intent (a release tag, a version to deploy) that must not be dropped; a workflow that only syncs the current default branch may keep the default single pending run, since the newer run supersedes the older one (mouriya-devops/garm-edge-incus#15). actionlint 1.7.12 does not know `queue`; suppress only that diagnostic.
- Registry push: follow [Private registry](#private-registry-registry237575xyz) below. Naming the token action is not enough; the repo must be onboarded to the registry secret first.
- Push immutable tags; add convenience tags only when appropriate (`short-sha`, `latest` on main, release tag, PR tag).
- Deploying to Komodo: release CI holds no Komodo credentials and does not edit Komodo resources, host storage, mesh, placement or the target Core's registry account. When the source repo is separate from the workload repo, the release workflow creates a GitHub Deployment after the last image push (immutable tag first, then the channel tag), using its own `GITHUB_TOKEN` with `permissions: deployments: write`; a deployment-only hook on the source repo runs the workload repo's `deploy-<stack>` Procedure. When the source repo is the workload repo, the release workflow commits the exact version into that Stack's `environment` in the Sync TOML and pushes. The `km` skill's onboarding section owns the Komodo side of both shapes.
- If the service has HTTP semantics, prefer `/healthz` and `/version`; if not, use an equivalent runtime smoke.

Canonical sample docs:

- `/Users/mouriya/Ext/code/devops/runner-canary/README.md`
- `/Users/mouriya/Ext/code/devops/runner-canary/docs/cicd-template.md`
- `/Users/mouriya/Ext/code/devops/runner-canary/komodo/syncs/stacks.toml`
- `/Users/mouriya/Ext/code/devops/runner-canary/stacks/runner-canary/compose.yaml`

### B. Release artifact consumed through the owning deployment workflow

Use when an existing authoritative build publishes a release artifact and checksum for a separate consumer.

- Keep that build as the sole compiler; the consumer verifies and uses the published bytes, without rebuilding the same version.
- Choose the consumer and deployment workflow from the actual project contract; this shape does not imply a particular live workload or deployment endpoint.
- Do not force Docker registry publication or Komodo DeployStack. Normal artifact/version delivery stays with the owning deployment workflow.
- Evidence is the published artifact and checksum plus consumer verification; when deployment is in scope, its owner supplies deployment and runtime evidence.

### C. Komodo workload repo

Use for repos that declare Komodo Stacks (`komodo/syncs/` + `stacks/`), such as `homelab-apps`, `vctcn-edge`, `runner-canary` and `homelab-trading`. The repo layout, its ResourceSync, the GitHub webhook to km and the value workflow are defined in the `km` skill's onboarding section; this skill only covers the CI side of that workflow.

CI rules for the declaration workflow:

- It runs on a GARM pool that has `curl` and `jq` (requested through `--extra-packages`, see below), installs `bao-exec` from its latest release through its own `.github/scripts/install-sync-tools.sh` (asset verified against the release's checksum manifest), and needs mesh access to the Core (`:9120`) and both OpenBao nodes (`:8200`), which the CI groups' NetBird policies allow.
- Authenticate with GitHub OIDC (`permissions: id-token: write`; `BAO_EXEC_AUTH=github-actions`, `BAO_EXEC_ROLE=ci-<owner>-<repo>`) and read the repo's `ci` group plus the Core's `kv/mouriya-devops/homelab-tf/komodo-ci-homelab` path through `bao-exec`. No value file, decrypted copy or repository secret is involved, and the script writes no Komodo Variable; a missing ResourceSync or a resource the CI identity may not write fails the job instead of being created on the fly.
- One job-level `concurrency` group per ResourceSync, `cancel-in-progress: false`.
- Evidence is the `bao-exec` auth/tooling check, the Sync/Procedure API responses, the terminal `RunSync` or declaration Procedure result, the live Stack repo/branch/file path and its `compose_cmd_wrapper`, and a real runtime smoke of the affected app.

### D. GARM-only E2E / notification / runner canary

Use when the repo is not a deployed service, e.g. PR bridge E2E or runner capability checks.

Rules:

- GARM may be required for mesh reachability or parity with production runners.
- These E2E and smoke suites run in the post-merge `ci.yml`, never in the `pr.yml` gate.
- No registry or Komodo deploy evidence is required unless the workflow actually publishes/deploys something.
- Evidence is the workflow's target behavior (notification sent, bridge template executed, toolchain check passed, canary HTTP/DNS probe passed).

## When GARM/local-cicd is mandatory

Use GARM or a GARM job for any post-merge or release workflow that must:

- reach the Komodo Core API, OpenBao, or services behind an edge Traefik over the mesh (`*.int.237575.xyz`, and `registry`, `keycloak`, `runner` `.237575.xyz` through the CI split-horizon zones);
- publish to `registry.237575.xyz` from inside the mesh/private path;
- validate production-like nested Docker runner behavior (resident LXD or edge Incus);
- call Komodo APIs without public ingress;
- prove a release/deploy path that is consumed by homelab/vctcn infra.

From the CI groups no other prod port is open, so a job must not depend on reaching a host's own service ports (`<host>.mouriya.lan:<port>`, Step-CA, a Periphery); route such a need through an edge Traefik or change the NetBird policy in homelab-tf `netbird/`.

A repo may mix runner classes by responsibility. The PR gate never runs on GARM: `pr.yml` is a hosted `test` check. Mesh/publish/deploy/integration suites belong in the post-merge `ci.yml`, where they may use GARM.

## GARM onboarding / pool shape

Each onboarded repo gets a GARM repository entity, a resident `lxd_local` pool and an edge `incus_edge` pool with the same base labels and `extra_specs`, plus an optional `incus_oracle` arm64 pool; Docker build/push needs the Docker-capable pool shape. The exact pool shape, how pools are changed live, and the runner environment differences a workflow must tolerate (mesh reachability, registry pin, image cache, preinstalled tools) are in [references/garm-pools.md](references/garm-pools.md). Read it before onboarding a repo or writing a job that depends on runner tools or network.

## Private registry (`registry.237575.xyz`)

Owner: the registry + docker_auth app is `vctcn-edge/stacks/registry` (Swarm Stack on `vctcn-swarm`); Keycloak realm `registry`, the token-signing keypair and the consumer repos' `KEYCLOAK_REGISTRY_CLIENT_SECRET` are `pve-vctcn/apps/registry`. Read both READMEs ("Authentication flow" in the IaC one) before changing anything here.

### How authentication works

`registry.237575.xyz` (published via dual-stack gray-cloud `A` + `AAAA` in `pve-vctcn/apps/dns`) uses a two-account model in `docker_auth`:

- **`sa-registry`** (`["pull", "push"]`, for CI build/push and the Komodo account that single-host Compose Stacks pull with): Docker password is a **Keycloak access token** minted with `client_credentials` (realm `registry`, client `registry`), never the client secret. `docker_auth` introspects that token on every push and pull scope; its lifetime is **1800 seconds** with no refresh, so use the action's `expires-in` output.
- **`swarm-pull`** (`["pull"]` only, for Swarm Stacks: deploys and cross-period rescheduling pulls): Docker password is the static long-lived read-only token from OpenBao (`kv/mouriya-s-lab/vctcn-edge/runtime` `REGISTRY_SWARM_PULL_TOKEN`, mirrored to `kv/mouriya-devops/homelab-tf/ops` `registry_swarm_pull_token`).

The full flow, runner network path, Komodo/Swarm pull side and failure table are in [references/registry-internals.md](references/registry-internals.md).

### Onboarding a repo that pushes

GARM onboarding does **not** give a repo registry access. First add the repo to the IaC secret sync in `pve-vctcn/apps/registry/variables.tf` (`registry_consumer_repos_mouriya_s_lab` or `registry_consumer_repos` for moat-lab) and apply that workspace; it writes the Actions secret `KEYCLOAK_REGISTRY_CLIENT_SECRET` and keeps it in sync when the client secret rotates. Never set this secret by hand, never put it in a public repo (a public source repo publishes through a private deploy repo).

Workflow step:

```yaml
- id: registry-token
  uses: mouriya-devops/keycloak-token-action@v1
  with:
    keycloak-url: https://keycloak.237575.xyz
    realm: registry
    client-id: registry
    client-secret: ${{ secrets.KEYCLOAK_REGISTRY_CLIENT_SECRET }}
- run: printf '%s' "$TOKEN" | docker login registry.237575.xyz -u sa-registry --password-stdin
  env:
    TOKEN: ${{ steps.registry-token.outputs.access-token }}
```

Place the token step **after** the build and immediately before the first push, so login-to-last-push stays well under the token lifetime. A job with several publish phases separated by long work mints and logs in again before each phase. The action lives at `mouriya-devops/keycloak-token-action`; reference it by that path, since GitHub documents no redirect guarantee for `uses:` after a repository is renamed or transferred.

To check the runner/registry seam without releasing anything, dispatch runner-canary's pull-only canary: `gh workflow run registry-auth.yml -R mouriya-devops/runner-canary`. Its `release.yml` is the full publish example.

## CI/CD 与其他 skill 的分工

- app 的发布与部署（GitHub Deployment 或版本提交触发的部署、Stack 声明、OpenBao 值、RunSync 与声明部署 Procedure）归 workload repo 与 km，见 `km` skill。
- 主机、VM/CT、DNS、mesh、公网入口、根信任、GARM pool 之外的 runner 主机、Komodo 安装，交给 `iac-projects` 定位的 IaC repo；未决设计写清 blocker。
- 给别的 repo 开 issue 时写清已发布的 artifact 和剩余工作；不要让执行方重跑已经自动完成的 build/push/RunSync。

## Evidence matrix

Pick evidence by CI/CD shape:

| Shape | Required evidence |
|---|---|
| Image service | artifact-authority decision; one project build; release checksum/digest match when packaging an existing artifact; Docker build; pushed immutable image; pull/inspect of the pushed digest from the runner; GARM job success; when deploy is in scope, the **target Core's** Compose Pull success for that digest and a run smoke (CI pullback does not prove the target can pull). |
| Release artifact consumption | authoritative build/release success; published artifact + checksum; consumer checksum verification; owning deployment workflow and runtime evidence when deployment is in scope. |
| Komodo workload repo | `bao-exec` auth/tooling check, Sync/Procedure API success, the wrapper present on every Stack that reads a `runtime` path, `RunSync` or declaration Procedure terminal result, Stack repo/branch/file path, runtime smoke of the affected app. |
| E2E-only/canary | Workflow success plus the behavior being tested; no synthetic registry/deploy evidence. |

PR bodies still follow `writing-pr`. If app and infra are split, say exactly which repo owns each evidence layer and link the owning issue/PR.
