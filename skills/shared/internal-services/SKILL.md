---
name: internal-services
description: Inventory and count internal services across homelab-tf, pve-vctcn, oracle-iac and the homelab Komodo Core (what runs where, who declares it, which are retired), and refresh this skill when the inventory guidance goes stale. Recompute totals from live sources; operating a service belongs to its own skill.
disable-model-invocation: true
---

# Internal services inventory

Use this skill for inventory questions such as “内网有多少服务”, “what runs where?”, “which skills are missing for my apps?”, and for refreshing this skill. It is an overview: do not load operational skills (`km`, `keycloak`, `dns-check`, `local-cicd`) just to count or describe services. Route to them once the question becomes operating or changing a service.

## Counting policy

Never answer from a stored total. Recompute on each request; workload repos and ResourceSyncs change without this skill changing.

1. Read OpenTofu CT/VM declarations from the IaC repos.
2. Read the homelab Core's Servers, Swarms, Stacks and ResourceSyncs (commands below). It is the only Komodo Core of the personal infrastructure and deploys to every site.
3. Add the apps the IaC repos keep (Preset 4 Tier 0 in `komodo-apps/presets/4-tier0-iac-boundary.md`): DNS/DHCP, Step-CA, OpenBao, Pigsty, Keycloak, the Komodo Core and GARM. `pve-vctcn` `apps/dns` manages Cloudflare records and is not a service.
4. State the timestamp, granularity, which inactive or retired items are excluded, and the concrete names behind the total.

Count active top-level services, not backing containers. Do not count Postgres sidecars, registry `docker_auth`, the `edge-cft` `cloudflared` connector inside a Traefik Stack, edge-control's second service, init services, Komodo Periphery or CoreDNS/Unbound/Kea/dns-info sub-daemons as separate services. Count a Stack once regardless of how many Swarm services or tasks it runs.

Retired services are reported in a separate “retired” list and never counted as active, even when their Stack records, Server records, volumes or disks remain. Retention does not imply a cleanup or recovery task. Disposable test stacks on `oracle-swarm` (`komodo-apps` `ci-ephemeral/`) are not Komodo resources and not services.

## Placement guide

Use this to locate declarations, not as proof a guest is running.

### homelab-tf

DNS/DHCP (CT 312), Step-CA (CT 313), OpenBao node 1 (CT 315 `homelab-bao1`), the Pigsty replica (VM 140 `homelab-pg`), the homelab Komodo Core with its `Local` Server (VM 110 homelab-app1), the `homelab-swarm` nodes (VM 111 `hl-crit-1` manager, VM 112 `hl-disp-1` worker), and VM 130 trading-agent with the outbound Periphery of Server `trading-local`, whose only Stack `opend` is declared in `komodo-apps` and started only by the operator. OMV (VM 101) is never managed by IaC (homelab-tf `nas/` is only a placeholder that keeps IaC from claiming it); it runs its own Periphery behind the Core's Server record `omv`, whose Stacks come from workload repos. Retired and stopped: VM 100 windows, VM 102 app01, and the trading Core on VM 130 (its containers removed, its volumes retained). Static CT/PVE identities come from `network/identities.yaml`; the guest list is homelab-tf `.claude/rules/topology.md`.

### vctcn

pve-vctcn declares the guests and the apps that stay in IaC; every other app is a Stack declared in `komodo-apps`. Read current workspaces and live Stacks rather than a stored list:

- VM 180 `vctcn-app1`: Keycloak and its PostgreSQL (pve-vctcn `apps/vctcn-app1`), nothing from Komodo.
- VM 181 `vctcn-runner`: the GARM controller with its `webhook-proxy` nginx and the resident LXD runners (pve-vctcn `apps/runner`). Overflow runners run as edge Incus instances on the operator's laptop and arm64 runners on `oracle-a1`; count GARM once and do not count those runner hosts as service hosts.
- VM 182 `vctcn-registry`: the Compose Stacks on Server `vctcn-registry` (`xray-server`, `3proxy`, `wireguard`). pve-vctcn `apps/registry` holds the VM, its Periphery and DNAT, the Keycloak `registry` realm and the signing keypair, not an app.
- VM 184 `vctcn-pg` (Pigsty primary) and VM 185 `vctcn-bao1` (OpenBao node 2).
- VM 186 `vctcn-crit-1`: the single-node `vctcn-swarm` and its Stacks (`vctcn-traefik`, `vctcn-discovery`, `registry`, `github-agent-router`, `github-automation`, `zero721`).
- Retired: VM 183 `vctcn-mail` (pve-vctcn#406) and CT 171 NPM (pve-vctcn#434), both stopped with their disks retained. The Server records `ct171`, `vctcn-app1`, `vctcn-runner` and `vctcn-mail` stay on the Core without a reporting Periphery; their Stack records are retired.

### oracle

oracle-iac declares `oracle-a1` (Oracle Cloud Tokyo, arm64) with its Swarm baseline and outbound Periphery (Server `oracle-a1`). Its single-node `oracle-swarm` runs the `komodo-apps` Stacks `oracle-traefik`, `edge-control` and `ovh-console`. The Pigsty etcd voter (`mouriya-devops/pigsty`) and the garm-edge arm64 Incus stack (`mouriya-devops/garm-edge-incus`) on the same host are platform components, not apps.

### Komodo Stacks

Stack names, state, target Swarm or Server and declaring repo come from live reads only:

```bash
km -p homelab ls servers -a
km -p homelab ls swarms
km -p homelab ls stacks -a -f json
km -p homelab ls syncs -f json
```

If the local km CLI is newer than the Core and `ls stacks` fails with `ERROR: 200 OK`, use the version-matched REST reads in the `km` skill (`references/api.md`). For a repo-backed Stack, `repo`/`branch` identify its declaring workload repo; a Swarm Stack shows no Server and is placed by its Swarm's node labels. A Stack with an empty repo and non-empty `file_contents` is not repo-declared; report it as such. A stopped VM or down/stopped Stack is reported separately and excluded from an active count unless the user asks for all declared services.

## Reporting format

Return a compact table grouped by site and declaring repo: service, active/inactive/retired/unknown, placement (Swarm and node label, or Server), declaring source, evidence command or path. Then the computed total and the explicit exclusions. If a live source is unavailable, separate declared inventory from confirmed-active inventory; do not present unknown as active or silently omit a site.

## Skill coverage

Existing: `km` (all Komodo operations and app onboarding), `iac-projects` (IaC repo routing), `local-cicd` (GARM, registry, build artifacts), `cf-tunnel` (`edge-cft` and public Cloudflare tunnel entries), `keycloak` (SSO integration and inspection), `headless-auth`, `dns-check` (LAN and NetBird name discoverability, not full DNS operations), `homelab-trading` (trading workloads), `opend-client`, `image-share`.

Without a dedicated skill: registry, Homepage, Step-CA, the site Traefiks and edge-control, full DNS service operations.

## Sources

Verify current state from these before a recommendation the user may act on; discover additions rather than treating the list as complete.

homelab-tf (`/Users/mouriya/Ext/code/devops/homelab-tf`): `AGENTS.md`, `.claude/rules/topology.md`, `Makefile` (workspace list), workspace `main.tf` with `vms/*.yaml` and `network/cts/*.yaml`, `network/identities.yaml`, `_shared/ansible/inventory.yml`, `.gitmodules`.

pve-vctcn (`/Users/mouriya/Ext/code/devops/pve-vctcn`): `AGENTS.md`, `apps/*/{main.tf,README.md,variables.tf}`, the compose templates under `apps/*/templates/` (IaC-kept apps only).

oracle-iac (`/Users/mouriya/Ext/code/devops/oracle-iac`): `README.md`, `host/*.tf`.

Workload repos (`komodo-apps` at `/Users/mouriya/Ext/code/devops/komodo-apps`, `runner-canary`, …): `komodo/syncs/*.toml`, `stacks/*/` and their `README.md`. A live Stack's `repo` field names its declaring repo, including ones missing from this list.

`homelab-tf/docs/iac-drift-investigation/*` is historical incident evidence, not current inventory; it may hold stale placement or sensitive details.

## Refreshing this skill

This skill's source is `skills/shared/internal-services/SKILL.md` in `Mouriya-Emma/skills` (local checkout `/Users/mouriya/Ext/code/skills`); every installed copy in a harness's skill directory is a deployment artifact, never an editing target.

1. In the checkout, `git fetch` and work on current `origin/main`; read its `AGENTS.md`. Preserve any existing uncommitted work.
2. Collect current evidence from the sources above and the homelab Core's live reads. Initialize only the submodules whose detail is needed; report unavailable evidence as unknown.
3. Recompute with the counting policy into a named list; reconcile top-level services versus helpers, site placement, retired items, duplicate names, declaring sources, and missing or stale skills.
4. Replace stale prose directly; do not append contradictory notes or store a numeric total. Keep operational runbooks in their own skills; if another skill is stale, fix it in the same checkout.
5. Deliver as the repo's `AGENTS.md` prescribes: commit directly to `main`, push, then run `~/.local/share/agent-skills/repo/bin/skills-sync`, which fast-forwards the deployment clone and regenerates every harness's skill links. Confirm `git -C ~/.local/share/agent-skills/repo rev-parse HEAD` equals the pushed commit and that each changed skill in a harness's skill directory links into `~/.local/share/agent-skills/repo/skills/`.

When the evidence calls for host, network, storage or Komodo-installation changes, use `iac-projects`; for app changes, use `km`. A refresh does not itself authorize those changes.
