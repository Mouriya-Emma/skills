---
name: opend-client
description: Connect to moomoo OpenD on VM 130 for quotes/klines/basicinfo; handle RSA InitConnect (required for non-loopback trade) and check sha error using the persisted PEM. Includes recorded market boundaries (TW unsupported). Client-side only; deployment, SMS, passwords, console, and restart policy belong to the opend skill in mouriya-devops/komodo-apps.
disable-model-invocation: true
---

# opend-client

Client connection recipe and recorded deployment observations. Read `homelab-trading` for ownership; verify endpoint, SDK/server version, and current capability before treating these observations as live state. This guide does not authorize trades or server changes.

## Endpoint

- Host: `trading-agent.mouriya.lan` (NetBird mesh); verify the client has mesh access.
- LAN fallback: `192.168.1.225` (same VM, plain LAN).
- Port: `11111` (moomoo OpenAPI binary protocol).
- `33333` (plain `ws://`, for the Node `futu-api` SDK, which is WebSocket-only) is declared in the workload compose with no WebSocket cert/key. Per the compose notes it serves quote calls; cross-mesh trade calls over it may be rejected by the encryption rule. Not verified live.
- `22222` (OpenD telnet console) is loopback-only — not reachable
  off-host. For console ops, ssh into `trading-agent` first.

The OpenD Stack (`opend` on Server `trading-local`) is `restart: "no"` and may be stopped; check `km -p homelab ls stacks -a -s trading-local` before diagnosing a `CLOSED` probe as a network problem.

Reachability probe:

```bash
bash -c '</dev/tcp/trading-agent.mouriya.lan/11111 && echo OPEN || echo CLOSED'
```

## RSA handshake: required for trade, optional for quote

The workload compose (`stacks/opend/compose.yaml` in `komodo-apps`) configures `encrypt_rsa_prikey` so OpenD refuses **unencrypted non-loopback trade** connections; quote-only connections may connect in plaintext (matching the official OpenD docs). Using `proto_encrypt` with the PEM on quote clients is still fine and keeps one client configuration. Do not retry `check sha error` by disabling encryption; check that the client uses the canonical key and matching SDK/server protocol configuration.

## RSA private key — persisted location

Canonical key source: the `FUTU_RSA_PEM_B64` field of `kv/mouriya-devops/komodo-apps/runtime` — the single-line base64 form the OpenD entrypoint decodes. The recorded key is 1024-bit RSA; the intended local credential location is:

```
~/.config/futu/futu.pem    (mode 0400)
```

Reuse an existing usable key; mere file existence is not success. An empty or unparseable local PEM is a provisioning failure, while a parseable but server-mismatched key is a separate handshake failure. When provisioning/recovery from the canonical OpenBao source is required, stage and validate the replacement before touching the destination:

```bash
(
  set -euo pipefail
  umask 077
  key="${FUTU_PEM_PATH:-$HOME/.config/futu/futu.pem}"
  mkdir -p "$(dirname "$key")"
  tmp="$(mktemp "$(dirname "$key")/.futu.pem.XXXXXXXX")"
  cleanup() { rm -f "$tmp"; }
  trap cleanup EXIT
  trap "exit 1" HUP INT TERM
  # The field travels from bao-exec through the pipe into the staging file; it
  # never reaches argv, the terminal or a log.
  bao-exec run --path kv/mouriya-devops/komodo-apps/runtime -- printenv FUTU_RSA_PEM_B64 \
    | base64 --decode > "$tmp"
  if [[ ! -s "$tmp" ]] || ! openssl pkey -in "$tmp" -passin pass: -check -noout >/dev/null 2>&1; then
    printf "OpenD key provisioning failed: extracted PEM is empty or invalid\n" >&2
    exit 1
  fi
  chmod 400 "$tmp"
  mv -f "$tmp" "$key"
)
```

Set `FUTU_PEM_PATH` to stage the recovered key somewhere other than `~/.config/futu/futu.pem` (evidence collection, a client host) without touching the canonical file; the staging file is always created in the destination directory so the final `mv` is atomic.

This requires `bao-exec`, `base64` and `openssl`. Failed extraction or validation removes the staging file and leaves any existing canonical file unchanged; no partial result becomes `futu.pem`. Validation suppresses key output and uses an empty passphrase explicitly so an unexpected encrypted PEM fails rather than prompting. A successful local parse proves usable private-key syntax/consistency, not server key agreement; verify that through the encrypted quote connection.

`bao-exec` uses the workstation OpenBao identity (`BAO_ADDR`, `BAO_EXEC_AUTH=keycloak`, `~/.config/bao-exec/{client_id,client_secret}`, `BAO_EXEC_ROLE`). Check the existing local setup rather than assuming it is provisioned. A failed read is a credential-integration gap; do not request a pasted PEM.

The PEM in `kv/mouriya-devops/komodo-apps/runtime` is the canonical copy. Any client host that needs to talk to opend reads it from there through `bao-exec`; do not copy the PEM into client repos.

Rotation: write the new `FUTU_RSA_PEM_B64` with an `admin` token (`bao kv patch kv/mouriya-devops/komodo-apps/runtime FUTU_RSA_PEM_B64=-`, value on stdin); the operator then redeploys the Stack with `km -p homelab x deploy-stack opend`. A KV write alone deploys nothing.

## Python client — minimal working snippet

```python
import os

from futu import OpenQuoteContext, SysConfig, RET_OK

SysConfig.enable_proto_encrypt(True)
SysConfig.set_init_rsa_file(os.path.expanduser('~/.config/futu/futu.pem'))

ctx = OpenQuoteContext(host='trading-agent.mouriya.lan', port=11111)
try:
    ret, df = ctx.get_market_snapshot(['HK.00700', 'US.AAPL'])
    if ret != RET_OK:
        raise RuntimeError(df)
    print(df)
finally:
    ctx.close()
```

For trade (`OpenSecTradeContext`), encryption is mandatory: pass
`is_encrypt=True` with the same key, and the `security_firm` enum member
the installed SDK actually exports for moomoo JP — current `futu-api`
(10.11.x) declares `SecurityFirm.FUTUJP`; the `SecurityFirm.MOOMOOJP` name
in older notes is not defined there. Check `list(SecurityFirm)` before use.

SDK setup, only when the current client project has no suitable environment:

```bash
# Run in the client project; reuse its existing environment when available.
python3 -m venv .venv
source .venv/bin/activate
pip install futu-api
```

The recorded successful pairing is `futu-api 10.06.6608` with `server_ver: 1006`; this is not a claim about the installed version today. Success requires `RET_OK` and actual requested quote data, not merely TCP `OPEN`. Entitlement/account/session errors are distinct from encryption or unsupported-market failures.

## Recorded server market boundary

The existing deployment record derives this accepted-code list from `get_stock_basicinfo` validation. Preserve it as the baseline for that server version; on a changed server, verify the response before asserting an expanded list:

| Code | Market |
|---|---|
| HK | Hong Kong Stock Exchange |
| US | NYSE / Nasdaq / AMEX |
| SH | Shanghai Stock Exchange |
| SZ | Shenzhen Stock Exchange |
| HK_FUTURE | HKEX futures |
| SG | Singapore Exchange |
| JP | Japan (Tokyo) |
| AU | Australian Securities Exchange |
| MY | Bursa Malaysia |
| CA | Toronto (TSX) |
| FX | Forex |
| CC | Crypto (moomoo's crypto desk) — server-side only; current `futu-api` 10.11.x has no `Market.CC`, so the SDK cannot pass it |

`get_global_state` additionally reports state for the futures markets
(`market_hkfuture`, `market_usfuture`, `market_sgfuture`,
`market_jpfuture`) but those are queried under the relevant code, not
as a separate `Market.*` enum.

TW, KR, EU venues, and IN are absent from this recorded protocol set; TW is not supported by that deployment. Do not treat unsupported-market validation as an entitlement problem or hunt for a flag to enable it. Accepted market codes also do not imply this account has quote entitlements for every instrument.

## What this skill does NOT cover

- Server-side deployment, SMS first-run, MD5 password derivation,
  device whitelist persistence, `restart: "no"` rationale, telnet
  console ops on `:22222`, retry-via-`km` mechanics → all in
  `mouriya-devops/komodo-apps::.claude/skills/opend/`.
- VM 130 lifecycle, mesh enrollment, DNS, registry → IaC repos via
  `iac-projects`.
- Operating the stack remotely (deploy/restart/destroy/logs) →
  the `km` skill with `-p homelab` (Server `trading-local`).
