---
name: headless-auth
description: 为特定应用、CLI、工作站、daemon、agent、CI 与服务间调用设计并落地无头（免人工介入）认证接入：以 Keycloak client_credentials 短期 JWT 为统一身份源，描述 OpenBao、私有镜像仓库（registry）及新增应用的无头接入契约、凭据投递、权限分层与正负例验收。任何应用需要无头/静默接入认证系统、评审或新增无头身份时先读本 skill。
---

# headless-auth：应用无头接入认证系统

本 skill 描述**特定应用如何以无头、免人工介入的方式接入认证系统**（权威身份源为 Keycloak `https://keycloak.237575.xyz`，由 `pve-vctcn` 声明；Keycloak 本身的运维与人类浏览器 SSO 见 `../keycloak/SKILL.md`）。

## 1. 原则与威胁模型边界

1. **人类交互与无头接入严格分离**：浏览器登录应用（OpenCloud、Paseo）走人类 SSO；CLI、工作站脚本/agent、LaunchAgent/systemd daemon、Komodo Periphery、CI job、service-to-server 一律走无头认证。
2. **不靠人工确认防主机失陷**：受信任工作站或主机在开机态被攻陷不在登录交互层防守范围内。对无头调用方强加 OAuth 2.0 Device Flow 或浏览器确认既防不住开机失陷，又制造人工摩擦，还会逼出下游旁路静态凭据。
3. **身份权威收口在 Keycloak**：无头身份由 Keycloak 签发短期 JWT（`client_credentials`），吊销与轮换只在 Keycloak 完成；下游应用只验 Keycloak 公钥（JWKS）或做 Token Introspection，不持有 Keycloak client secret，也不自建第二套长期静态认证（例如不再使用 OpenBao AppRole）。
4. **按职责拆分 client 做防呆分层**：同一台主机按最小权限拆分独立 confidential client（如只读、只写、单路径写、管理），全部静默认证，靠 `aud` + `azp`（`client_id`）+ 下游最小策略隔离，不靠人工点确认区分权限。
5. **零明文泄露**：`client_secret` 只经 Keycloak Admin API（`riri-agent`）通过 stdin/SSH 管道直写目标主机 `0600` 文件；不进 git、argv、日志、终端，也不跨 OpenTofu workspace 用 `terraform_remote_state` 传给本不该持有它的下游验证方。

## 2. 新应用接入选型

按目标应用自身支持的认证机制从上到下选择第一条满足的方案：

| 优先级 | 应用能力 | 无头接入方案 |
|---|---|---|
| 1（首选） | 支持 OIDC/JWT JWKS 校验（如 OpenBao `jwt` auth、自研 API/网关） | Keycloak confidential `client_credentials` client（`full_scope_allowed = false`、短期 `access_token_lifespan` 如 `300s`）+ 专用 `keycloak_openid_client_scope` 与 `audience` protocol mapper 写入自定义 `aud = <app>`；应用侧配 `oidc_discovery_url` / JWKS，强制校验 `iss`、`aud` 与精确 `azp`（`client_id`），不持 client secret |
| 2 | 仅支持 OAuth2 Token Introspection / Bearer Token（如 `registry.237575.xyz`） | Keycloak `client_credentials` + 专用 audience；应用侧向 Keycloak 内省端点校验 `active` 与 `aud` |
| 3 | 运行在 GitHub Actions CI 且应用支持 JWKS 校验 | 直接使用 GitHub Actions OIDC JWT（零静态密钥，如 OpenBao `jwt-github`，绑定 `aud`、`repository` 与 `ref = refs/heads/main`） |
| 4 | 不支持外部 IdP，只认自有静态 API Key / 口令 | 静态凭据存入 OpenBao KV 权威路径；客户端仍以 Keycloak 无头身份经 `bao-exec` 读取并注入子进程环境 |

## 3. 特定应用无头接入契约

已接入无头认证的应用按应用分节维护；每接入一个新应用，必须按同样结构补录到本节。

### 3.1 OpenBao（`jwt-keycloak` + `bao-exec`）

- **IdP 侧**（`pve-vctcn` `apps/vctcn-app1/main.tf`，realm `moat`）：
  - 共享 scope `openbao-audience`（`include_in_token_scope = false`）挂 `keycloak_openid_audience_protocol_mapper`：`included_custom_audience = "openbao"`、`add_to_access_token = true`、`add_to_id_token = false`。
  - 每个身份独立一个 confidential client `openbao-<role>`：`service_accounts_enabled = true`、`standard_flow_enabled = false`、`implicit_flow_enabled = false`、`direct_access_grants_enabled = false`、`oauth2_device_authorization_grant_enabled = false`、`full_scope_allowed = false`、`access_token_lifespan = "300"`、`default_scopes = ["basic", "openbao-audience"]`。
- **应用侧**（`homelab-tf` `openbao-config/main.tf`）：
  - `vault_jwt_auth_backend` 挂载于 `jwt-keycloak/`（`type = "jwt"`、`oidc_discovery_url = "https://keycloak.237575.xyz/realms/moat"`、`bound_issuer = "https://keycloak.237575.xyz/realms/moat"`，不持 `oidc_client_secret`）。
  - 每个 `vault_jwt_auth_backend_role` 设 `role_type = "jwt"`、`user_claim = "azp"`、`bound_audiences = ["openbao"]`、`bound_claims = { azp = "openbao-<role>" }` 与最小 policy；不启用 `approle/` 与交互式 `oidc/`。
  - 紧急兜底：`userpass` `breakglass`（口令在引导 SOPS）。
- **现有身份分层**：
  - 工作站与自动化：`operator-admin`（`admin`，`~/.config/bao-exec-admin/`）、`workstation-macmini`（只读 `kv/*`，`~/.config/bao-exec/`）、`keeper`（只写 `kv/*`，`~/.config/bao-exec-keeper/`）、`twitter-cli-cookie-refresh`（单路径只写，`~/.config/twitter-cli-cookie-refresh/`）。
  - Komodo Periphery：`periphery-<server>`（8 台 Server 各一个，只读该 Server 承载仓库的 `runtime` 路径，宿主 `/etc/bao-exec/{client_id,client_secret}` 0600 root 只读挂入容器）。
- **客户端调用方式**：
  - 读 KV 注入进程 env：`bao-exec run --path <kv-path> -- <cmd>`，配置 `BAO_EXEC_AUTH=keycloak`、`BAO_KC_TOKEN_URL=https://keycloak.237575.xyz/realms/moat/protocol/openid-connect/token`、`BAO_KC_CLIENT_ID_FILE`（或 `BAO_KC_CLIENT_ID`）、`BAO_KC_CLIENT_SECRET_FILE`、`BAO_EXEC_ROLE=<role>`。
  - 注入短期 OpenBao token 给 CLI / OpenTofu：`bao-exec run --token-env VAULT_TOKEN -- <cmd>`（`homelab-tf/_shared/scripts/tofu-sops.py`、`~/.local/bin/bao-admin`）或 `bao-exec login`。
  - 直连 HTTP 客户端（如 `twitter-cli-cookie-refresh`）：`POST <token_endpoint>`（`grant_type=client_credentials`）→ `POST <bao>/v1/auth/jwt-keycloak/login`（`{"role","jwt"}`）→ 执行写入 → `POST <bao>/v1/auth/token/revoke-self`。专属脚本的默认凭据路径与 role 不得继承交互 shell 的通用 `BAO_KC_CLIENT_*` / `BAO_EXEC_ROLE`，避免被工作站默认只读身份劫持。
- **新增 OpenBao 无头调用方**：1) 在 `pve-vctcn/apps/vctcn-app1/main.tf` 的 `local.openbao_service_clients` 加条目并 apply；2) 在 `homelab-tf/openbao-config/main.tf` 加 policy 与 `vault_jwt_auth_backend_role` 并 apply；3) 按 §4 投递 0600 凭据；4) 按 §5 验收。

### 3.2 私有镜像仓库 `registry.237575.xyz`（`docker_auth` Introspection）

- **IdP 侧**（`pve-vctcn` `apps/registry/main.tf`，realm `registry`）：独立机器 realm，confidential `client_credentials` client `registry` + audience mapper `aud = registry`（短期 token，见 `apps/registry/README.md`）。
- **应用侧**：`docker_auth` 向 Keycloak 内省端点验证令牌有效且 `aud` 包含 `registry`。
- **客户端调用方式**：
  - CI：使用 `mouriya-devops/keycloak-token-action` 换取短期 `access_token`，经 `--password-stdin` 登录 `registry.237575.xyz`（用户名 `sa-registry`）。
  - Komodo Core：`komodo-registry-account` 的定时 Action 每 15 分钟以 `client_credentials` 刷新 `DockerRegistryAccount`。

### 3.3 新增应用接入记录约定

任何新应用接入无头认证，必须在本节新增 `3.N <应用名>`，写明：IdP realm/client/scope/audience 声明位置、应用侧校验配置与 claim 绑定、客户端调用方式、紧急兜底（若有）以及新增调用方步骤。

## 4. 凭据投递标准管道

`client_id` 与 `client_secret` 由 `master` realm 管理员 `riri-agent` 从 Keycloak Admin REST API 读出，经管道直写目标主机 `0600` 文件（`../keycloak/token.sh` 在 `bao-exec` 子进程内取 `KC_TOKEN`）：

```bash
KC_HELPER=<keycloak-skill-dir>/token.sh bao-exec run --path kv/mouriya-devops/pve-vctcn/ops -- bash -c '
  set -euo pipefail
  export KC_ADMIN_USERNAME=riri-agent
  export KC_ADMIN_PASSWORD="$keycloak_agent_password"
  source "$KC_HELPER"

  CLIENT_ID="<openbao-or-app-client-id>"
  REALM="moat"
  UUID=$(curl -fsS --get "$KC_HOST/admin/realms/$REALM/clients" \
    --data-urlencode "clientId=$CLIENT_ID" \
    -H "Authorization: Bearer $KC_TOKEN" | jq -er "if length == 1 then .[0].id else error(\"expected 1 client\") end")
  SECRET=$(curl -fsS "$KC_HOST/admin/realms/$REALM/clients/$UUID/client-secret" \
    -H "Authorization: Bearer $KC_TOKEN" | jq -er ".value")

  # 本地写入（远端改为管道接 ssh target "install -m 0600 -o root -g root /dev/stdin /etc/..."）
  install -d -m 0700 "$TARGET_DIR"
  printf "%s" "$CLIENT_ID" | install -m 0600 /dev/stdin "$TARGET_DIR/client_id"
  printf "%s" "$SECRET"    | install -m 0600 /dev/stdin "$TARGET_DIR/client_secret"
'
```

严禁打印 `SECRET`、`KC_TOKEN` 或换得的 JWT，严禁把 secret 放进命令行参数、日志或跨仓 Terraform output。

## 5. 反模式与必做验收

### 禁止（反模式）

- 对 CLI、工作站、daemon、agent 或服务间调用启用 OAuth 2.0 Device Flow 或强制人类浏览器点确认。
- 在下游应用保留或新建第二套长期静态密钥体系（如 OpenBao AppRole）去绕过认证摩擦。
- 省略自定义 `audience` mapper 或保留 `full_scope_allowed = true`，导致其他 client 令牌跨应用生效。
- 把只负责验签（JWKS）的下游应用配置成 `oidc` 交互模式或跨 workspace 传递 `client_secret`。

### 必做验收

每次新增应用或新增无头身份，均须完成全部四项真实运行时核对：

1. **JWT 载荷核对**：向 Keycloak token endpoint 实测换证，解码 payload（不打印原 token）确认 `iss`、`aud`、`azp`、`exp - iat` 与声明完全一致。
2. **正向通路**：在真实运行环境（本机 shell / LaunchAgent / 目标容器内）执行实际业务读写通过。
3. **负向边界**：同一 client 冒充更高权限 role 被拒；同一身份访问未授权路径/资源被拒；若应用移除了旧认证方式，确认旧 mount / 旧 client 已不存在。
4. **凭据卫生**：凭据目录 `0700`、文件 `0600`；命令输出、日志与状态中无 secret 明文；对应 IaC workspace 再次 `plan` 为 `No changes`。
