---
name: homelab-trading
description: Workload routing for VM 130 trading-agent - the moomoo OpenD Stack `opend`, declared in mouriya-devops/komodo-apps on the homelab Komodo Core (Server trading-local) and started only by the operator. VM 130, SR-IOV, DNS, mesh and the Periphery installation belong to IaC (iac-projects); Stack operations use the km skill with -p homelab.
disable-model-invocation: true
---

# homelab-trading — workload-only signpost

The workloads of VM 130 `trading-agent` are declared in `mouriya-devops/komodo-apps`, at `/Users/mouriya/Ext/code/devops/komodo-apps`, together with the Stacks of every other site. That repo does not own the VM or its infrastructure. VM 130 runs no Komodo Core: its outbound Periphery is the homelab Core's Server `trading-local`, and its Stacks are single-host Compose Stacks (Preset 3, `server = "trading-local"`). Read the repo's current `CLAUDE.md` and `README.md` before changing Stacks or values. This guide locates authority; it does not establish live runtime state.

The trading Komodo Core is retired (homelab-tf#681): its volumes on VM 130 and its credentials in homelab-tf's `retained` path are kept, and nothing deploys or restarts it.

## Owned surface

VM 130 has one Stack, `opend`:

| Path in `komodo-apps` | Authority |
|---|---|
| `komodo/syncs/opend.toml` | The Stack declaration: `server = "trading-local"`, the `compose_cmd_wrapper`, and `FUTU_ACCOUNT_PWD_MD5` as a literal, because it is a one-way hash |
| `stacks/opend/compose.yaml`, `stacks/opend/README.md` | The compose; network, runtime values, first-run SMS and persistence |
| `.claude/skills/opend/SKILL.md` | Account format, login and SMS, RSA, restart policy and debug commands |
| OpenBao `kv/mouriya-devops/komodo-apps/runtime` | Single source of `FUTU_ACCOUNT_ID` and `FUTU_RSA_PEM_B64` (single-line base64 PEM), under exactly the names the compose interpolates |

The Stack shares the repo's ResourceSync `komodo-apps`, declaration Procedure `sync-komodo-apps`, push hook, workflow and `ci` values with every other Stack; the repo's `README.md` describes them. `trading-agent` is the VM name, not a Compose service name. Client quote connections use `../opend-client/SKILL.md`.

## Ownership outside this repo

| Task | Route |
|---|---|
| VM 130 lifecycle, sizing, disks, SR-IOV, cloud-init | `iac-projects`, `homelab-tf/trading/` |
| The `trading-local` Periphery and host bootstrap; the homelab Core installation | `iac-projects`, `homelab-tf` `komodo` submodule (homelab-komodo) |
| DNS / NetBird enrollment and groups | `iac-projects`, homelab-tf `dns/` and `netbird/` |
| `registry.237575.xyz` | registry app: `stacks/registry` in `komodo-apps`; Keycloak realm and signing keypair: `pve-vctcn/apps/registry`; CI push and pull side: `local-cicd` |
| GARM controller (VM 181) and its resident/edge runners | `pve-vctcn/apps/runner`, `local-cicd` |
| Core connection/profile, Stack deploy/restart/stop/list, container ps/inspect/restart, REST reads | `km` skill with `-p homelab` |

Work that reaches the VM, network, DNS or the Komodo installation goes to the IaC repo through `iac-projects`. Workload changes use the issues and PRs of `komodo-apps`.

## Connection

- Pass `km -p homelab` on every call; there is no active-endpoint switch. Check the Server with `km -p homelab ls servers` and its Stacks with `km -p homelab ls stacks -a -s trading-local`.
- VM LAN `192.168.1.225`, mesh name `trading-agent.mouriya.lan`; the Core is `http://homelab-app1.mouriya.lan:9120`. Verify current reachability/config before operating. The SSH MCP key is normalized by `ssh-mcp-sync` (the trading-agent name becomes `TRADINGAGENT`).
- Values are read from OpenBao through `bao-exec` with the workstation's Keycloak identity (`BAO_EXEC_AUTH=keycloak`, `~/.config/bao-exec/{client_id,client_secret}`, `BAO_EXEC_ROLE=workstation-macmini`). Never print a value as a verification step.

## Changing and deploying

`opend` has no `deploy = true`, because its login may demand an SMS code. A push to `main` updates its declaration through RunSync but never starts or redeploys it, and it may be stopped. Only the operator starts it.

| Change | Path |
|---|---|
| Compose or declaration of `opend` | Merge to `main` in `komodo-apps`; the operator then applies it with `km -p homelab x deploy-stack opend`. |
| `FUTU_ACCOUNT_ID` or `FUTU_RSA_PEM_B64` | Write the field in `kv/mouriya-devops/komodo-apps/runtime` with an `admin` token, value through stdin; the operator then runs the same command. A KV write alone deploys nothing. A new PEM must also reach the clients (`../opend-client/SKILL.md`). |
| Another Stack on VM 130 | Declare it in `komodo-apps` with `server = "trading-local"`, following the repo's `CLAUDE.md` (Adding a Stack) and the `km` skill's onboarding steps. |

A successful `RunSync` or `DeployStack` is control-plane evidence, not proof the app works: inspect the terminal deployment result, then verify OpenD on VM 130 through a client request as in `../opend-client/SKILL.md`.
