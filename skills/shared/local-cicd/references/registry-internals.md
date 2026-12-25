# Private registry internals

How `registry.237575.xyz` authenticates, how GARM runners and Komodo reach it, and how to tell its failures apart. Onboarding a pushing repo and the workflow step are in [SKILL.md](../SKILL.md#private-registry-registry237575xyz).

## How authentication works

docker_auth accepts two accounts and signs a 900-second registry JWT with its RSA keypair (`auth.key` / `auth.crt`). Anonymous `/v2/` and any other username return `401`. ACLs never grant `delete` or `*`.

| Username | Docker password | Granted actions | Primary caller |
|---|---|---|---|
| `sa-registry` | Keycloak access token minted via `client_credentials` (realm `registry`, client `registry`, `aud` includes `registry`) — never the client secret | `["pull", "push"]` | GARM CI build/push workflows, and the refreshed Komodo account of single-host Compose Stacks |
| `swarm-pull` | Static high-entropy read-only token stored in OpenBao `kv/mouriya-devops/komodo-apps/runtime` (`REGISTRY_SWARM_PULL_TOKEN`), mirrored to `kv/mouriya-devops/homelab-tf/ops` (`registry_swarm_pull_token`); empty value rejects all logins | `["pull"]` | Swarm Stacks: deploys and cross-period rescheduling pulls |

For `sa-registry`:

1. A token producer runs `client_credentials` against realm `registry`, client `registry`, and gets an access token whose `aud` includes `registry` (Keycloak 26.6.2+ refuses introspection otherwise).
2. `docker login registry.237575.xyz -u sa-registry --password-stdin` with that token.
3. On **every** registry token request (each push/pull scope), Docker re-sends that stored token; docker_auth introspects it over internal HTTP (`http://172.16.1.180:8080`) and, if active, issues a 900-second registry JWT scoped at most to `["pull", "push"]`.

So a `sa-registry` Keycloak token must still be valid at every push and pull, not just at login. Its effective lifetime is **1800 seconds** (realm SSO session cap), there is no refresh token, and the action does not renew it. Use the action's `expires-in` output, not a remembered default.

For `swarm-pull`, docker_auth compares the password against `REGISTRY_SWARM_PULL_TOKEN` via constant-length SHA-256 digest verification and issues a 900-second JWT scoped strictly to `["pull"]`; push requests with `swarm-pull` fail with `401 UNAUTHORIZED`.

## Network path from GARM runners and public DNS

The registry is the `registry` Swarm Stack on `vctcn-swarm` (VM 186 `vctcn-crit-1`) and publishes no host port: vctcn-traefik terminates TLS with its Let's Encrypt certificate and routes `/` to `registry:5000` (900-second response-header and idle timeouts, no body limit) and `/auth` to `docker_auth:5001`. Public DNS (`pve-vctcn/apps/dns`) publishes `registry.237575.xyz` as dual-stack **gray-cloud** `A` + `AAAA` records pointing directly at vctcn (bypassing Cloudflare's 100 MB request-body cap while keeping IPv6 clients direct instead of NODATA): IPv4 `192.99.9.212`, DNATed by the vctcn host to VM 186, and IPv6 `2607:5300:60:3ad4::186`.

Docker-capable runners resolve `registry.237575.xyz` to `vctcn-crit-1`'s mesh IP via `/etc/hosts` (`registry-mesh-hosts.sh`), and peers in the NetBird CI groups get the same answer from the split-horizon zone; the NetBird policy `ci-to-prod-gateways` lets CI reach that address only on `:443`. TLS and the `/auth` realm URL are identical to the public path. Outside the mesh (GitHub-hosted runners, off-mesh laptops) the name resolves publicly to the vctcn host over IPv4 or IPv6.

## Pull side (Komodo deploy)

Komodo Periphery never uses a CI runner's login. homelab-komodo (`homelab-tf/komodo`, role `komodo-registry-account`) maintains two `DockerRegistryAccount` entries for `registry.237575.xyz` on the homelab Core, the only Core of the personal infrastructure:

- **`sa-registry`**: holds a `client_credentials` access token re-minted every 15 minutes by the Komodo Action `refresh-registry-237575-token` (shorter than the 1800-second lifetime), for single-host Compose Stacks.
- **`swarm-pull`**: holds the static read-only `registry_swarm_pull_token` from OpenBao `ops` (no refresh Action), for Swarm Stacks, where a 30-minute OIDC token would expire before Swarm reschedules a task on another node.

The workload's Stack declaration binds the account by its deployment plane:

```toml
registry_provider = "registry.237575.xyz"
registry_account = "swarm-pull" # Swarm Stack; "sa-registry" for a Compose Stack
```

For a Swarm Stack the Core hands the account's token to the manager's Periphery, which deploys with `--with-registry-auth`; the nodes hold no registry login of their own and pull only from the registry, never building on the host. Before relying on a pull, check the account exists (and for `sa-registry`, that the refresher Action's last run succeeded).

## Telling failures apart

| Symptom | Meaning | Where to look |
|---|---|---|
| `unauthorized: Auth failed` at login or on a later push/pull | `sa-registry` Keycloak token rejected (expired, wrong secret, unsynced repo secret, or audience/introspection broken) or `swarm-pull` static token mismatch/unset | token age vs `expires-in`; `KEYCLOAK_REGISTRY_CLIENT_SECRET` sync or `REGISTRY_SWARM_PULL_TOKEN` parity between `komodo-apps/runtime` and `homelab-tf/ops`; `docker service logs registry_docker_auth` on `vctcn-crit-1`; Keycloak `INTROSPECT_TOKEN_ERROR` |
| `401 UNAUTHORIZED` / `denied` / `403` on push or unknown user | docker_auth ACL or username rejection (`sa-registry` grants `["pull", "push"]`; `swarm-pull` grants `["pull"]` only; no `delete`/`*`; other usernames return `401`) | username used at login (`swarm-pull` cannot push) and requested scope |
| `connection reset by peer` / EOF / timeout to the registry IP | transport, not auth; login and token issuance already succeeded | runner kind and the peer it leaves through; the pinned or resolved address (`vctcn-crit-1`); the NetBird policy for `:443`; `docker service logs vctcn-traefik_traefik` on `vctcn-crit-1` |
| Deploy pull fails, CI pull works | the Core's registry account, refresher (`sa-registry`), static token parity (`swarm-pull`), or the account the Stack binds for its plane | Core `DockerRegistryAccount`, refresher Action history, OpenBao token parity, Stack `registry_account` binding |
