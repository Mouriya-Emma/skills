---
name: headless-auth
description: 特定应用（OpenBao、Silo S3、registry 及新增应用）无头接入 Keycloak 认证系统的最简步骤与凭据投递。
---

# headless-auth：应用无头接入认证

## 通用接入（Keycloak `client_credentials` → JWT）

1. **Keycloak（`pve-vctcn`）**：建 confidential client，只开 `service_accounts_enabled = true`（关闭 standard/implicit/direct/device flow），`full_scope_allowed = false`，短期 `access_token_lifespan`（如 `300`），挂 audience protocol mapper 写入 `aud = <app>`。按权限职责拆独立 client。
2. **应用侧**：配置 Keycloak `oidc_discovery_url` / JWKS（不支持 JWKS 时用 Token Introspection），校验 `iss`、`aud = <app>` 与精确 `azp = <client_id>`；应用侧不持 `client_secret`。
3. **投递凭据**：用 `riri-agent`（见 `../keycloak/SKILL.md`）从 Keycloak Admin API 拉 `client_secret`，管道直写目标主机 `0600` 文件，不打印、不进 argv/state：

```bash
KC_HELPER=<keycloak-skill-dir>/token.sh bao-exec run --path kv/mouriya-devops/pve-vctcn/ops -- bash -c '
  set -euo pipefail
  export KC_ADMIN_USERNAME=riri-agent KC_ADMIN_PASSWORD="$keycloak_agent_password"
  source "$KC_HELPER"
  UUID=$(curl -fsS --get "$KC_HOST/admin/realms/$REALM/clients" --data-urlencode "clientId=$CLIENT_ID" -H "Authorization: Bearer $KC_TOKEN" | jq -er "if length==1 then .[0].id else error(\"expected 1\") end")
  SECRET=$(curl -fsS "$KC_HOST/admin/realms/$REALM/clients/$UUID/client-secret" -H "Authorization: Bearer $KC_TOKEN" | jq -er ".value")
  umask 077
  install -d -m 0700 "$TARGET_DIR"
  printf "%s" "$CLIENT_ID" > "$TARGET_DIR/client_id"
  printf "%s" "$SECRET"    > "$TARGET_DIR/client_secret"
'
```

不支持外部 IdP 的应用：静态凭据存 OpenBao KV，调用方经 `bao-exec` 注入进程环境。GitHub Actions CI 优先直接用 GitHub OIDC JWT。

## 已接入应用

### OpenBao（`jwt-keycloak` + `bao-exec`）

1. **Keycloak**：在 `pve-vctcn/apps/vctcn-app1/main.tf` 的 `local.openbao_service_clients` 加 `<role>`（自动在 `moat` realm 建 `openbao-<role>` 并挂 `openbao-audience` → `aud = openbao`），apply。
2. **OpenBao**：在 `homelab-tf/openbao-config/main.tf` 加 policy 与 `vault_jwt_auth_backend_role`（`backend = "jwt-keycloak"`、`role_type = "jwt"`、`user_claim = "azp"`、`bound_audiences = ["openbao"]`、`bound_claims = { azp = "openbao-<role>" }`），apply。
3. **投递与调用**：投递 `client_id` / `client_secret` 到 `0600` 文件；`bao-exec` 设：
   - `BAO_EXEC_AUTH=keycloak`
   - `BAO_KC_TOKEN_URL=https://keycloak.237575.xyz/realms/moat/protocol/openid-connect/token`
   - `BAO_KC_CLIENT_ID_FILE`（或 `BAO_KC_CLIENT_ID`）、`BAO_KC_CLIENT_SECRET_FILE`、`BAO_EXEC_ROLE=<role>`
   - 读 KV：`bao-exec run --path <path> -- <cmd>`；注 token：`bao-exec run --token-env VAULT_TOKEN -- <cmd>` 或 `bao-exec login`。
   - 独立直连脚本：POST token endpoint → `POST /v1/auth/jwt-keycloak/login` → 用完 `revoke-self`；默认路径不读通用 `BAO_KC_CLIENT_*`/`BAO_EXEC_ROLE`。

### Silo S3（`s3.237575.xyz`，STS `AssumeRoleWithWebIdentity`）

1. **Keycloak**：在 `pve-vctcn/apps/vctcn-app1/main.tf` 的 `local.silo_service_clients` 加 `<name>`（在 `moat` realm 建 `silo-<name>` 并挂 `silo-audience` → `aud = silo`），apply。
2. **Silo**：在 `mouriya-devops/pigsty` 的 `pigsty.yml` 对应 Silo 集群加桶（`minio_buckets`，桶策略同名），并在 `minio_extra_vars` 加一个 OpenID provider：`MINIO_IDENTITY_OPENID_CONFIG_URL_<NAME>`（moat discovery）、`MINIO_IDENTITY_OPENID_CLIENT_ID_<NAME>=silo-<name>`、`MINIO_IDENTITY_OPENID_ROLE_POLICY_<NAME>=<桶策略>`，不写 client secret；`minio.yml -l <集群> -t minio_config,minio_launch`（重启该 Silo）。Silo 只接受 `azp`（或 `aud`）等于 provider `client_id` 的 token，一个 client 只拿到它的 role policy。不建静态 Silo 用户。
3. **投递与调用**：投递 `client_id` / `client_secret` 到 `0600` 文件（ririagent 在 Mac mini `~/.config/silo-ririagent/`）。调用方 `client_credentials` 换 token，再 `POST https://s3.237575.xyz/`，表单 `Action=AssumeRoleWithWebIdentity`、`Version=2011-06-15`、`DurationSeconds`、`RoleArn`、`WebIdentityToken`，取回 `AccessKeyId`/`SecretAccessKey`/`SessionToken`；S3 请求用 SigV4（region `us-east-1`、path-style）并带 `x-amz-security-token`。`RoleArn` 必填，等于 `arn:minio:iam:::role/` 加 `client_id` 的 SHA-1 摘要的无填充 base64url（`silo-ririagent` → `arn:minio:iam:::role/rZT8tC44VYbVSc8SsS0CdUGsfN8`），可用 `mcli idp openid ls <alias>` 读回。

### Registry（`registry.237575.xyz`）

- Keycloak 在 `pve-vctcn/apps/registry/main.tf`（realm `registry`，`aud = registry`），`docker_auth` 内省验 `aud`。
- CI 用 `mouriya-devops/keycloak-token-action`；Komodo 用 `komodo-registry-account` 定时刷新。

## 验收

换证核对 JWT 的 `iss`/`aud`/`azp`/`ttl`，实测允许路径通过 + 越权角色/路径拒绝（Silo 另测其他 client 的 token 在 STS 被拒：`azp` must match configured OpenID Client ID），确认凭据文件 `0600` 且对应 workspace `plan` 无变更。
