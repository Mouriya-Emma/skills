---
name: dns-check
description: 检查局域网和 VPN 网络中的域名和 IP。
allowed-tools: Bash, Read, Edit, Write, Grep, Glob, mcp__ssh-manager__ssh_execute
---

# LAN & NetBird name/IP check

Two namespaces, two authorities. Route by the name's zone or the address's range:

| Network | Zone | Addresses | Name authority |
|---|---|---|---|
| Homelab LAN | `hb.lan`, `1.168.192.in-addr.arpa` | `192.168.1.0/24` | CoreDNS on CT 312 (`dns`, `192.168.1.22`, `dns.hb.lan`) — sections "DNS layering" through "LAN step 3" |
| NetBird VPN | `mouriya.lan`; custom zones `int.237575.xyz` and the CI split-horizon `registry`/`keycloak`/`runner` `.237575.xyz` | `100.64.0.0/10` (peers currently `100.85.0.0/16`) | NetBird SaaS management for peer names; homelab-tf `netbird/main.tf` for groups, access policies, nameserver groups and custom zones; every peer's own daemon answers — section "NetBird (`mouriya.lan`)" |

For LAN names, check how the guest's name is answered by CT 312: direct PVE-plugin discovery or generated zone data. Correlate guest identity, reachability, producer state and DNS responses before selecting scanner, IaC identity, or connectivity repair. A guest need not appear in `lan.hosts` to have a valid plugin-served A record.

Use `iac-projects` before any fix that changes infrastructure. Read the current `homelab-tf` entrypoint and DNS role docs to confirm the topology below; inspection does not authorize scanner runs, playbook apply, or bridge changes.

## Arguments

- First skill argument (required): LAN guest IP, or NetBird peer name / `100.x` IP.
- Second skill argument (LAN only, optional): desired hostname; the scanner fallback is `host-<last-octet>`. `mouriya.lan` names are assigned by NetBird, not chosen here.

Commands below use `<IP>` and `<hostname>` placeholders, not shell `$0`/`$1`; substitute the verified values before running.

## DNS layering (CT 312, hostname `dns`)

Read the DNS repo entrypoint for orientation, then use current templates and parent render inputs for the contracts below:

- **unbound** — recursive resolver on `192.168.1.22:53` + `127.0.0.1:53`. Forwards `hb.lan` and `1.168.192.in-addr.arpa` to CoreDNS at `127.0.0.1:5300`, `mouriya.lan` to the CT's netbird DNS, `asus.q670csm` to `192.168.1.1`, `cn` to AliDNS, and everything else over DoT to IIJ Public DNS (`unbound_forward_zones`).
- **coredns** — authoritative for `*.hb.lan` on `127.0.0.1:5300`. The bundled `proxmox` plugin can answer PVE guest names directly; on fallthrough, the `file` plugin serves generated forward/reverse zones under `/etc/coredns/zones/`, reloading every 15 seconds.
- **kea** — DHCPv4; persists leases to `/var/lib/kea/kea-leases4.csv` (bind). The separate `kea-leases-to-hosts.timer` projects named leases into `/etc/coredns/sources/dhcp.hosts`.
- **dns-info** — HTTP info page on `:80`.

State authority split:

| File on CT 312 | Owner | How it's updated |
|---|---|---|
| `/etc/coredns/Corefile`, `/etc/coredns/sources/static.hosts`, scanner service environment | IaC | Parent `network/identities.yaml` + managed `vms/*.yaml` feed `_shared/scripts/render-dns-identity.py`; `make ct-provision-dns` injects the resulting A/alias/exclusion inputs into the DNS role |
| `/etc/coredns/sources/scan.hosts` | Runtime producer | `update-lan-hosts.timer` (ARP + mDNS + NetBIOS) |
| `/etc/coredns/sources/dhcp.hosts` | Runtime producer | `kea-leases-to-hosts.timer` from Kea's lease DB |
| `/etc/coredns/lan.hosts`, `/etc/coredns/zones/*.zone` | Runtime merger | `coredns-merge-hosts.path` triggers source merging and forward A / reverse PTR zone rendering; `lan.hosts` is an intermediate used by the renderer and info page, not the served zone |
| `/etc/unbound/*` | IaC | `roles/unbound/defaults/main.yml` |
| `/etc/kea/kea-dhcp4.conf` | IaC | `roles/kea/defaults/main.yml` |

Never hand-edit any of these files on the CT — the runtime producers or the next `make ct-provision-dns` will overwrite them without warning.

Implementation authority: `dns/roles/coredns/templates/{Corefile.j2,coredns-merge-hosts.sh.j2,update-lan-hosts.service.j2}`, parent `Makefile` and `_shared/scripts/render-dns-identity.py`. PVE-plugin answers bypass these source files; the reverse file zone contains only addresses rendered from `lan.hosts`. Unknown zone names receive authoritative NXDOMAIN with SOA, not a hosts-plugin SERVFAIL.

## Access path

Run commands on CT 312 (`dns`) through the PVE host with ordinary `ssh` (host alias `pve` in `~/.ssh/config`), then `pct exec`:

```bash
ssh pve 'pct exec 312 -- <cmd>'
```

In Claude Code, where the `ssh-manager` MCP server is configured, `mcp__ssh-manager__ssh_execute server=pve command="pct exec 312 -- <cmd>"` is an optional equivalent; other harnesses do not have it. CT 312 is not registered in `~/.ssh-manager/.env` as its own server.

Use the PVE/pct path; `ssh-mcp-sync` deliberately excludes CTs. Direct CT SSH is not a prerequisite for this workflow and should not trigger requests to install keys or sshd.

## LAN step 1: gather current state

Run these in parallel:

1. **ARP scan check** (on CT 312): `arp-scan --interface=eth0 <IP>` — does the host respond to ARP?
2. **Record provenance**: inspect `sources/*.hosts`, merged `lan.hosts`, and generated forward/reverse zone files, matching exact address/name fields. If absent, inspect the current `proxmox` plugin configuration and guest-discovery logs: plugin A answers do not pass through `lan.hosts`. Do not read its token file.
3. **Ping** (on CT 312): `ping -c 2 -W 1 <IP>` — basic reachability
4. **DNS resolution test** (from anywhere on the LAN):
   - Forward: `dig +short <hostname>.hb.lan @192.168.1.22`
   - Reverse: `dig +short -x <IP> @192.168.1.22`. A plugin-only A record does not by itself imply a PTR exists; compare against the required reverse-record contract.
5. **PVE config** (via PVE): locate the IP/hostname in `/etc/pve/lxc/*.conf` and `/etc/pve/qemu-server/*.conf` to confirm guest identity and MAC. Use the available file/search tool; do not infer guest identity from an ARP label alone.

## LAN step 2: report findings

| Check            | Result |
|------------------|--------|
| PVE config       | found / not found (VMID, type, MAC) |
| Ping             | reachable / unreachable |
| ARP scan         | found (MAC) / not found |
| Record provenance | static / dhcp / scan zone entry / direct PVE plugin / unknown |
| DNS forward | expected name and IP / unexpected answer / NXDOMAIN / SERVFAIL |
| DNS reverse | expected PTR / absent as expected for plugin-only record / missing required PTR / error |

## LAN step 3: diagnose & fix

### Case A — Expected DNS answer from its intended authority
Report success for the requested contract even if an A record is served directly by the PVE plugin and absent from `lan.hosts`. Report PTR separately; do not call a plugin-only A answer broken because it lacks a generated reverse record.

### Case B — Non-PVE device expected from scanner but absent
First rule out an intentional `IP_SKIP` exclusion or a PVE-plugin-owned identity. The scanner covers non-PVE LAN discovery; adding another source for an already authoritative name is not a repair.

- Inspect the scanner timer/service and logs. The documented schedule is every five minutes; a stopped/failed producer will not heal merely by waiting.
- **Wait for a healthy timer**: inspect the next tick and check for the discovered name or `host-<last-octet>.hb.lan`.
- **Authorized trigger** (on CT 312): `systemctl start update-lan-hosts.service`. The unit executes `/usr/local/sbin/update-lan-hosts.sh` with the IaC-rendered `IP_SKIP` environment and a 120-second timeout. Do not invoke the script directly and lose those exclusions. This changes runtime state.
- Observe scanner completion, `scan.hosts`, merger output and zone reload. `coredns-merge-hosts.path` renders both zones; the `file` plugin reloads them without restarting CoreDNS.
- Then re-check with `dig +short <hostname>.hb.lan @192.168.1.22`.

### Case C — Custom hostname wanted (won't be auto-discovered)
Static A/CNAME records live in IaC, not on the CT. Do **not** create files under `/etc/coredns/sources/` by hand — they will not survive the next playbook run.

Use the parent identity authority in the authorized `homelab-tf` implementation:

- Managed CT / infrastructure A names and addresses: `network/identities.yaml` under `ct` or `infrastructure_hosts`.
- Managed VM aliases: `coredns_aliases` in that VM's workspace `vms/<vmid>.yaml`; the target is its declared `hostname`.
- Alias for an explicitly unmanaged target: `network/identities.yaml` `external_aliases`, including its required reason.
- Extra infrastructure scanner exclusions: the owning `infrastructure_hosts` record's `scanner_exclude_ipv4`; the renderer also derives exclusions from CT/infrastructure static addresses.

The renderer produces `coredns_static_a`, `coredns_static_cnames`, `coredns_scanner_ip_skip` and `homelab_dns_ipv4`. These are mandatory caller inputs, not values to add back into role defaults. CNAME-style aliases are materialized as Corefile query/answer rewrites.

Use `iac-projects`. The approved parent entrypoint is `cd ~/Ext/code/devops/homelab-tf && make ct-provision-dns`: `Makefile` discovers managed VM YAMLs and injects renderer output through extra-vars. This is a live apply to CT 312, not a local sandbox; follow the current repo's full apply/evidence boundary.

### Case D — ARP missing or guest connectivity failing
Separate a scanner blind spot from actual guest failure. Check:

1. **Not started** — `qm status <vmid>` / `pct status <vmid>` on PVE.
2. **Network mis-configured** — check the guest has a NIC on `vmbr0` (or the correct SR-IOV VF) with a valid IP/DHCP lease.
3. **SR-IOV FDB gap** — VMs using SR-IOV VF passthrough may not appear in the PF FDB, so CT 312's veth can't reach them. Find the PF currently bridged into `vmbr0` (`bridge link` on PVE; at the time of writing `enp1s0f0`) and the PF name used by the deployed helper (`/etc/network/if-up.d/sriov-fdb`, which calls `/etc/network/sriov-rar-sync.py`), then:
   ```bash
   bridge fdb show dev <PF> | grep <VM-MAC>
   ```
   If missing, the emergency command is `bridge fdb add <VM-MAC> dev <PF>`, but it mutates the PVE host and requires an explicitly authorized recovery scope. The helper and RAR-sync script are hand-installed on PVE (not in the `pve-host` role; homelab-tf#495), so a durable repair means bringing them into IaC first. The `coredns-proxmox` plugin can resolve SR-IOV guests from its state dump even when the ARP scanner cannot see them, so a missing ARP response is not proof of failed DNS.
4. **Guest firewall** blocking ICMP/ARP.

Fix connectivity, then go back to LAN step 1.

## NetBird (`mouriya.lan`)

The peer list, peer FQDNs and overlay IPs belong to NetBird SaaS management; nothing in IaC or on CT 312 stores `mouriya.lan` records. The NetBird account's groups, access policies, nameserver groups and custom DNS zones are declared in homelab-tf's `netbird/` workspace (`make plan-netbird` / `make apply-netbird` through `iac-projects`), not edited in the dashboard. A peer's name is the hostname it enrolled with (`netbird up --hostname`, from `ct-bootstrap` or the VM cloud-init fragment), so it can differ from its `hb.lan` name — CT 312 itself is `unbound.mouriya.lan` (`100.85.197.93`), not `dns.mouriya.lan`.

Resolution paths:

- **On a NetBird peer** — the local daemon is the resolver for `mouriya.lan` and answers from its peer map: on macOS (userspace interface) at `100.85.255.254:53` via `scutil --dns` supplemental resolvers; on Linux at the peer's own `wt0` IP. The management-side nameserver group, distributed only to the `home` group, sends `hb.lan` and `mouriya.lan` to `192.168.1.22:53`; `netbird status -d` shows it under `Nameservers` with `Available`/unavailable. Custom zones are A records the daemon answers only for peers in the zone's distribution groups: `int.237575.xyz` (every access group; each live name points at its site's edge Traefik node, `hl-crit-1` or `vctcn-crit-1`, and the wildcard at `hl-crit-1`) and the split-horizon zones `registry`, `keycloak`, `runner` `.237575.xyz` (only `ci-controller` and `ci-runners`, answering `vctcn-crit-1`; every other peer keeps the public answer). Docker-capable GARM runners additionally pin `registry.237575.xyz` in `/etc/hosts`; check the client's hosts file before blaming DNS.
- **On a LAN-only client** — unbound on `192.168.1.22` forwards `mouriya.lan` to CT 312's daemon at its `wt0` IP, rendered from `ansible_wt0.ipv4.address` at `make ct-provision-dns` time. If CT 312's NetBird IP changes, the forward points at a dead address until the DNS role is re-applied. `mouriya.lan` is in `unbound_private_domains`; without it unbound strips the CGNAT answers.
- **Reverse (PTR) for `100.x`** — only NetBird daemons answer it. Unbound's built-in RFC 6303 zone returns authoritative NXDOMAIN for `85.100.in-addr.arpa`, so an empty `dig -x <100.x> @192.168.1.22` is expected, not a fault.

### NetBird step 1: gather current state

Run on the client that has the problem, in parallel:

1. `netbird status -d` — `Management`/`Signal` connected, `Nameservers` available, and the target peer's block: `NetBird IP`, `Status` (`Connected` vs `Connecting` = registered but offline), connection type, last handshake.
2. Forward via the local daemon: `dig +short <peer>.mouriya.lan @<local daemon IP>` (macOS `100.85.255.254`; Linux the client's `wt0` IP), plus the OS path (`dscacheutil -q host -a name <peer>.mouriya.lan` on macOS, `getent hosts <peer>.mouriya.lan` on Linux).
3. Forward via the LAN resolver: `dig +short <peer>.mouriya.lan @192.168.1.22`.
4. Reverse: `dig +short -x <100.x> @100.85.197.93`.
5. CT 312's own view: `curl -s http://192.168.1.22/info` — `[zones]` shows the `mouriya.lan` forward target; `[mouriya.lan:self]` and `[mouriya.lan:connected]` list CT 312's NetBird identity and reachable peers (regenerated every 60 s from `netbird status --json`; `Connecting` peers are omitted there and shown on the HTML page).
6. Reachability: `ping -c 2 <100.x>` from a NetBird peer.

### NetBird step 2: diagnose

| Observation | Cause | Action |
|---|---|---|
| Peer absent from `netbird status -d` | Not enrolled, removed, or blocked by NetBird access policy | Check the peer in NetBird management and its group in homelab-tf `netbird/main.tf`: the all-to-all `Default` policy is off, so a peer outside `operators`, `prod`, `ci-controller` and `ci-runners` reaches nothing, and CI peers reach prod only on `:443`, `:8200` and `:9120`; enrollment for homelab guests runs through `ct-bootstrap` / VM cloud-init (`iac-projects`) |
| Peer answers but a `*.int.237575.xyz` or split-horizon name resolves publicly or not at all | The client is not in that zone's distribution groups, or the record is not declared | Client's group and the zone's records in homelab-tf `netbird/main.tf` |
| Peer `Connecting` | Registered but offline/unreachable | Fix the peer's host or daemon; DNS is not the fault |
| Local daemon answers, `@192.168.1.22` returns nothing | `/info` `mouriya.lan` forward ≠ CT 312's current NetBird IP, or CT 312's daemon down | Compare with `[mouriya.lan:self]`; re-apply `make ct-provision-dns` via `iac-projects` for a changed IP; inspect `netbird.service` on CT 312 via `pct exec 312` |
| `hb.lan` fails on a NetBird peer off the LAN, `mouriya.lan` works | Nameserver group unavailable or `192.168.1.22` unreachable from that peer | `netbird status -d` `Nameservers`; reachability of `192.168.1.22` from the peer |
| Different answers on different peers | Per-peer `/etc/hosts` override | Inspect the hosts file on each peer |

Verify from the client that reported the failure: repeat the forward/reverse `dig` against the resolver that client actually uses, and confirm the answer matches the peer's `NetBird IP` in `netbird status -d`.

## LAN verification

After the authorized repair, repeat the requested forward/reverse `dig` from the actual LAN client path against `192.168.1.22`; compare each answer with its intended source and record contract. For zone-backed records, observe source, merge, generated zone and reload; for direct PVE answers, inspect guest identity/plugin discovery without requiring a `lan.hosts` entry. A required PTR must be verified independently. A successful apply/scanner exit alone does not prove resolution; `unbound-control` is not the LAN-record mutation path.
