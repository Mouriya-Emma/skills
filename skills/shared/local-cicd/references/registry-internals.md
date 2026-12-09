# Private registry internals

How `registry.237575.xyz` authenticates, how GARM runners and Komodo reach it, and how to tell its failures apart. Onboarding a pushing repo and the workflow step are in [SKILL.md](../SKILL.md#private-registry-registry237575xyz).

## How authentication works

docker_auth accepts two accounts and signs a 900-second registry JWT with its RSA keypair (`auth.key` / `auth.crt`). Anonymous `/v2/` and any other username return `401`. ACLs never grant `delete` or `*`.

| Username | Docker password | Granted actions | Primary caller |
|---|---|---|---|
| `sa-registry` | Keycloak access token minted via `client_credentials` (realm `registry`, client `registry`, `aud` includes `registry`) — never the client secret | `["pull", "push"]` | GARM CI build/push workflows and Komodo refreshed registry account |
| `swarm-pull` | Static high-entropy read-only token stored in OpenBao `kv/mouriya-s-lab/vctcn-edge/runtime` (`REGISTRY_SWARM_PULL_TOKEN`), mirrored to `kv/mouriya-devops/homelab-tf/ops` (`registry_swarm_pull_token`); empty value rejects all logins | `["pull"]` | Docker Swarm nodes and cross-period rescheduling pulls |

For `sa-registry`:

1. A token producer runs `client_credentials` against realm `registry`, client `registry`, and gets an access token whose `aud` includes `registry` (Keycloak 26.6.2+ refuses introspection otherwise).
2. `docker login registry.237575.xyz -u sa-registry --password-stdin` with that token.
3. On **every** registry token request (each push/pull scope), Docker re-sends that stored token; docker_auth introspects it over internal HTTP (`http://172.16.1.180:8080`) and, if active, issues a 900-second registry JWT scoped at most to `["pull", "push"]`.

So a `sa-registry` Keycloak token must still be valid at every push and pull, not just at login. Its effective lifetime is **1800 seconds** (realm SSO session cap), there is no refresh token, and the action does not renew it. Use the action's `expires-in` output, not a remembered default.

For `swarm-pull`, docker_auth compares the password against `REGISTRY_SWARM_PULL_TOKEN` via constant-length SHA-256 digest verification and issues a 900-second JWT scoped strictly to `["pull"]`; push requests with `swarm-pull` fail with `401 UNAUTHORIZED`.

## Network path from GARM runners and public DNS

Public DNS (`pve-vctcn/apps/dns`) publishes `registry.237575.xyz` as dual-stack **gray-cloud** `A` + `AAAA` records pointing directly at vctcn (bypassing Cloudflare's 100 MB request-body cap while keeping IPv6 clients direct instead of NODATA).

Docker-capable runners resolve `registry.237575.xyz` to VM 182's mesh IP via `/etc/hosts`; VM 182's `registry-mesh-forward` (socat, Stack `mesh-forward` in `vctcn-edge`) passes TCP :443 through to NPM, which terminates TLS and routes `/v2/` to the registry and `/auth` to docker_auth. TLS and the `/auth` realm URL are identical to the public path. Outside the mesh (GitHub-hosted runners, off-mesh laptops) the name resolves publicly to the vctcn host over IPv4 or IPv6. The vctcn host hairpins `172.16.1.0/24` traffic for `192.99.9.212:80/443` back to NPM on CT 171, so the public path also works from inside vctcn; the pinned mesh path stays the default for both runner kinds.

A push opens a burst of parallel connections at once (roughly one blob HEAD per layer). From the edge host (~180 ms RTT) those handshakes complete together, so the forwarder's listen queue must hold them: with socat's default backlog of 5 the VM 182 kernel reset most of them and edge pushes failed with `connection reset by peer` while auth had already succeeded (pve-vctcn#302, fixed with `backlog=1024`). Lowering `max-concurrent-uploads` does not help, because the HEAD checks are not bounded by it. If that error returns, check the listener first on VM 182: `ss -ltn 'sport = :443'` (Send-Q is the backlog) and `nstat -az TcpExtListenOverflows TcpExtTCPReqQFullDoCookies TcpOutRsts`.

## Pull side (Komodo deploy & Swarm nodes)

Komodo Periphery never uses a CI runner's login. The target Core's Komodo installation (`homelab-tf/komodo`, role `komodo-registry-account`) maintains two `DockerRegistryAccount` entries for `registry.237575.xyz`:

- **`sa-registry`**: holds a `client_credentials` access token re-minted every 15 minutes by the Komodo Action `refresh-registry-237575-token` (shorter than the 1800-second lifetime), for Compose deploys that use the refreshed account.
- **`swarm-pull`**: holds the static read-only `registry_swarm_pull_token` from OpenBao `ops` (no refresh Action), for Docker Swarm services and cross-period node rescheduling where a 30-minute OIDC token would expire between deploys.

The workload's Stack declaration binds the appropriate account:

```toml
registry_provider = "registry.237575.xyz"
registry_account = "swarm-pull" # or "sa-registry"
```

Only the primary homelab Core has these accounts provisioned by default. Deploying a private image to another Core (trading included) first needs that Core's Komodo installation to provision the account (and refresher if using `sa-registry`, via `iac-projects`). Before relying on a pull, check the account exists (and for `sa-registry`, that the refresher Action's last run succeeded).

## Telling failures apart

| Symptom | Meaning | Where to look |
|---|---|---|
| `unauthorized: Auth failed` at login or on a later push/pull | `sa-registry` Keycloak token rejected (expired, wrong secret, unsynced repo secret, or audience/introspection broken) or `swarm-pull` static token mismatch/unset | token age vs `expires-in`; `KEYCLOAK_REGISTRY_CLIENT_SECRET` sync or `REGISTRY_SWARM_PULL_TOKEN` parity between `vctcn-edge/runtime` and `homelab-tf/ops`; `docker logs km-registry-docker_auth-1`; Keycloak `INTROSPECT_TOKEN_ERROR` |
| `401 UNAUTHORIZED` / `denied` / `403` on push or unknown user | docker_auth ACL or username rejection (`sa-registry` grants `["pull", "push"]`; `swarm-pull` grants `["pull"]` only; no `delete`/`*`; other usernames return `401`) | username used at login (`swarm-pull` cannot push) and requested scope |
| `connection reset by peer` / EOF to the registry IP | transport, not auth; login and token issuance already succeeded | runner kind (resident vs edge); VM 182 mesh-forward backlog and listen-overflow counters (see Network path); then NPM logs |
| Deploy pull fails, CI pull works | target Core's registry account, refresher (`sa-registry`), or static token parity (`swarm-pull`) | Core `DockerRegistryAccount`, refresher Action history, OpenBao token parity, Stack `registry_account` binding |
