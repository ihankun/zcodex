# OpenAI 账户登录 Provider（ChatGPT / Codex）

## 状态

已实现。2026-12-22 确认；参考 opencodex `packages/core/src/plugin/provider/openai.ts` 与 `chatgpt.ts` 的 OpenAI 连接方式，按 ZCodex 现有 `deepseek-account` / `opencode-go-account` 模式落地。

## 目标

OpenAI 在 ZCodex 中不再只有 API Key 一种入口。新增三个账户登录模板，与原有 API Key 模板并列展示在「添加供应商 → OpenAI」接入方式子页：

| templateId              | 展示名（zh-CN / en-US）                        | access.method           | 登录方式                                           |
| ----------------------- | ---------------------------------------------- | ----------------------- | -------------------------------------------------- |
| `openai`                | OpenAI API / OpenAI API                        | `api-key`（保持不变）   | 手工填写 API Key                                   |
| `openai-account`        | OpenAI / OpenAI                                | `chatgpt-token-sharing` | 浏览器登录 ChatGPT（Token Sharing）                |
| `openai-codex-browser`  | OpenAI Codex 浏览器 / OpenAI Codex browser     | `chatgpt-browser`       | Codex 浏览器登录（旧版，localhost:1455/1457 回调） |
| `openai-codex-headless` | OpenAI Codex 设备码 / OpenAI Codex device code | `chatgpt-headless`      | Codex 设备码登录（旧版，手动输入设备码）           |

必须满足：

- 只在桌面 / Host 侧持有 token 与登录状态；Renderer 只读取授权 URL、设备码、状态，不接触 access token / refresh token / client ID。
- 每个登录模板拥有独立的 Provider 实例与独立凭据键，可同时存在，互不覆盖；已保存的 API Key Provider 不迁移、不隐藏、不改写。
- 登录成功后自动创建（若不存在）对应模板的 Provider 并刷新 Account Provider Overlay；退出登录删除对应方法凭据，Provider 回到未登录态并从可选模型列表撤回。
- API 请求使用 Host 在每次模型请求前注入的 Bearer token（OpenAI Responses API），不把 token 写入 Provider Config、Model Config、协议日志或客户端持久化。
- 不宣称 OpenAI 官方支持第三方客户端；请求头、客户端名与 User-Agent 使用 ZCodex 自身身份，不冒用 opencode 或其他客户端名称。

## 非目标

- 不在 Web / 手机 / 远程 Host 上实现浏览器登录回调；登录入口只在装配了 OpenCode/DeepSeek/OpenAI 账户服务的 Host 出现。
- 不支持多账号切换 UI、账号改名或主动在多个 ChatGPT 账号间轮换；一个方法同时只保留一条凭据，重新登录覆盖该方法的已有凭据。
- 不实现 OpenAI 账户模型动态目录与用量/余额查询；模板使用固定的 OpenAI 模型子集。
- 不修改 `openai` API Key 模板的协议、地址、模型成员与个人覆盖。
- 不实现旧版 Codex WebSocket / zstd 请求编码；统一使用 Host 当前支持的 HTTP Responses 请求链。

## 内置模板与模型

### 模板

三个账户模板均复用 builtin logo `openai`，`access.type = "openai-account"`，`access.method` 取值见上表；`access.entitled` 仍只由 Account Overlay 写入运行时快照，不进入模板或用户配置。

```json
{
  "templateId": "openai-account",
  "templateNameMap": { "zh-CN": "OpenAI", "en-US": "OpenAI" },
  "config": {
    "access": { "type": "openai-account", "method": "chatgpt-token-sharing" },
    "api": { "type": "openai-responses", "baseUrl": "https://api.openai.com/v1" },
    "builtinModelIds": [
      "gpt-6-astra",
      "gpt-5.6-terra",
      "gpt-6.1-sol",
      "gpt-6.1-terra",
      "gpt-6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-luna"
    ],
    "logo": { "type": "builtin", "key": "openai" }
  }
}
```

`openai-codex-browser` / `openai-codex-headless` 的 `api.baseUrl` 为 `https://chatgpt.com/backend-api/codex`，`access.method` 分别为 `chatgpt-browser` / `chatgpt-headless`。三者成员与启停一致；旧版 Codex 模板的 `optionSpecs.maxOutputTokens.map` 设为 `{"max_output_tokens": null}`，避免请求携带 ChatGPT 后端不接受/计入限额的输出上限。模板成员均为当前 OpenAI 中间层允许 ChatGPT/Codex 使用的模型（排除 `gpt-5.6` alias、`gpt-5.4*`、`gpt-5.3-codex`）。

原 `openai` 模板显示名改为 **OpenAI API**，与 `deepseek` → `DeepSeek API` 的处理一致；读取个人配置时把仍等于旧默认名 `OpenAI` 的 `openai` 模板实例名称迁移为 `OpenAI API`，用户自定义名称保持不动。

### 模板选择页

- `openai`、`openai-account`、`openai-codex-browser`、`openai-codex-headless` 共享 `logo.key = "openai"`，因此外层只显示一张 **OpenAI** 供应商卡片；点击后进入「连接方式」子页，依次展示 API Key 与三个登录模板。
- 三个登录模板卡片带账号类型描述（如「浏览器登录」「旧版 Codex 浏览器登录」「旧版 Codex 设备码登录」）；`openai` 保持普通 API Key 卡片，不显示登录描述。
- 点击登录模板先走登录流程，成功后由 Host 创建/复用对应 Provider；若当前 Host 未装配 OpenAI 账户能力，则回退为创建模板（与 DeepSeek/OpenCode 模板的兼容行为一致）或显示不支持提示。

## 登录流程

Host 服务 `OpenaiAccountService` 是三种登录方式与凭据的唯一所有者。三种方式共享同一服务实例，按方法隔离 pending 与凭据：

- 凭据键：`openai-account:<method>:oauth`
- 辅助键：`openai-account:host-id`（Token Sharing 动态客户端主机 ID）、`openai-account:expired-clients`（refresh token 失效的客户端 ID 列表）

### 1. ChatGPT Token Sharing（`chatgpt-token-sharing`）

Authorization Code + PKCE + loopback（`127.0.0.1:<随机端口>/auth/callback`）：

```text
点击 OpenAI 模板（浏览器登录）
  → Host 启动 127.0.0.1 随机端口 loopback
  → GET https://auth.openai.com/api/accounts/authorize
      client_id=dynamic_agent_client（重连已失效客户端时复用其 client_id）
      agent_name_hint=ZCodex、ext_agent_host_id=<持久 host id>
      response_type=code、scope=openid profile email offline_access resource.invoke chatgpt.tokens.use.direct
      resource=https://api.openai.com/v1、state、nonce、code_challenge_method=S256、code_challenge
  → 浏览器回调 /auth/callback?code=...&state=...&client_id=...
  → POST https://auth.openai.com/api/accounts/oauth/token
      grant_type=authorization_code、client_id、code、code_verifier、redirect_uri、resource
  ← access_token、refresh_token、id_token、expires_in、scope
  → 校验 scope 含 chatgpt.tokens.use.direct
  → 用 https://auth.openai.com/.well-known/jwks.json 校验 id_token（RS256、iss、aud=client_id、exp、nonce、sub）
  → 保存 Host 凭据（含 client_id、email）
```

规则：

- 新登录使用 `dynamic_agent_client`；回调必须返回 `client_id`。若该 client 的 refresh 已因 OpenAI `invalid_grant` 失效，则重连时复用原 `client_id`，回调可省略 `client_id`（若返回不同 `client_id` 必须拒绝）。
- state 使用定时安全比较；回调只接受 GET `/auth/callback`，重复回调返回 410；只允许单次 callback 响应。
- 回调页在 token exchange 完成后才显示成功；失败显示失败页并把错误状态交给轮询。
- 登录尝试 10 分钟过期；取消/重试时关闭旧 loopback server 并清掉 pending。
- refresh：`POST /api/accounts/oauth/token`，`grant_type=refresh_token`、`client_id`、`refresh_token`、`resource`；失败 `invalid_grant` 时记录 expired client 并让状态变为未登录/凭据失效；网络或 5xx 保留本地凭据。
- 退出登录先 best-effort 调用 `POST /api/accounts/oauth/revoke`（`token=refresh_token`、`token_type_hint=refresh_token`、`client_id`，最多等待 5 秒），失败也删除本地凭据。

### 2. Legacy Codex 浏览器（`chatgpt-browser`）

- 固定 client ID `app_EMoamEEZ73f0CkXaXp7hrann`，Authorization Code + PKCE，loopback 端口优先 `1455`，占用时 best-effort GET 该端口 `/cancel` 后重试，仍占用则回退 `1457`；两者都失败返回明确错误。
- 授权地址 `https://auth.openai.com/oauth/authorize`，参数 `response_type=code`、`client_id`、`redirect_uri`、`scope=openid profile email offline_access`、`code_challenge`、`code_challenge_method=S256`、`id_token_add_organizations=true`、`codex_cli_simplified_flow=true`、`state`、`originator=zcodex`。
- 回调地址 `http://localhost:<port>/auth/callback`；code 交换 `POST https://auth.openai.com/oauth/token`（`grant_type=authorization_code`、`code`、`redirect_uri`、`client_id`、`code_verifier`）。
- 从 id_token / access_token 的 JWT claim 解析 `chatgpt_account_id`、`https://api.openai.com/auth.chatgpt_account_id` 或 `organizations[0].id` 作为 `accountID`；存入凭据。
- refresh 使用同一 `/oauth/token` 与固定 client ID，保留已有 `accountID` 兜底。

### 3. Legacy Codex 设备码（`chatgpt-headless`）

- `POST https://auth.openai.com/api/accounts/deviceauth/usercode` `{ client_id }` → `{ device_auth_id, user_code, interval }`。
- 返回给 Renderer：`userCode`、`verificationUri = https://auth.openai.com/codex/device`、`intervalMs = max(interval,1)*1000 + 3000`、`expiresAt`（默认 10 分钟）。
- 轮询：Host 每次 `pollLogin()` 调用 `POST https://auth.openai.com/api/accounts/deviceauth/token` `{ device_auth_id, user_code }`；200 返回 `{ authorization_code, code_verifier }` 后交换 `POST https://auth.openai.com/oauth/token`（`redirect_uri=https://auth.openai.com/deviceauth/callback`、固定 client ID、`code_verifier`）；403/404 保持 pending；其他状态失败。
- 取消/过期清空 pending；下一次登录重新申请设备码。

## 请求鉴权

三种方法均使用 OpenAI Responses API（`https://api.openai.com/v1/responses` 对应 template baseUrl `https://api.openai.com/v1`；旧版 Codex 为 `https://chatgpt.com/backend-api/codex/responses`）。Host 在每次模型请求 attempt 前通过既有 provider runtime headers 反向请求返回：

```json
{
  "apiKey": "<access_token>",
  "headers": {
    "session-id": "<sessionId>",
    "thread-id": "<sessionId>",
    "x-client-request-id": "<sessionId>",
    "chatgpt-account-id": "<accountID>"
  }
}
```

- `apiKey` 由 CLI OpenAI SDK 作为 `Authorization: Bearer <access_token>` 发送；不写入 Provider Config。
- Token Sharing 仅注入 `session-id` / `thread-id` / `x-client-request-id`；旧版 Codex 额外由模板 `api.headers` 提供 `originator: zcodex`、`x-codex-beta-features: remote_compaction_v2`，并由 Host 注入动态 `chatgpt-account-id`。
- 请求前若 access token 接近过期（60 秒内），Host 串行刷新；刷新失败返回 `headersApplied:false` 与明确“重新登录”错误文案，本轮请求失败，不静默回退 API Key。
- CLI 适配器对 `openai-account` 的 Model 逐 attempt 调用 runtime headers port，且不要求静态 apiKey。

## 状态所有权

| 状态                                                    | 所有者                             | 说明                                                         |
| ------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------ |
| access / refresh token、client ID、accountID、expiresAt | `OpenaiAccountService`（Host）     | 加密 Credential Store；三方法独立键；唯一刷新者              |
| pending 登录（loopback server / device code / 状态）    | `OpenaiAccountService`（Host）     | 同一时刻只保留一个 pending；取消/关闭释放                    |
| Host ID / expired client 列表                           | `OpenaiAccountService`（Host）     | Credential Store 辅助键；不进入配置或协议                    |
| Provider 与模型                                         | `ProviderConfigService` / Registry | 登录成功按模板创建/复用 Provider；Account Overlay 派生可用性 |
| 权益 / 可执行性                                         | Account Provider Overlay           | `access.entitled`；各方法独立判断                            |
| 登录对话框和卡片状态                                    | Renderer                           | 只读取授权 URL / 设备码 / 状态，不构成事实来源               |

事件顺序：

```text
begin(method) → loopback/device auth → 用户授权 → callback/轮询
             → token exchange/verify → 保存凭据
             → onDidChange → Account Source refresh → Registry refresh
             → ProviderSettingsView → Renderer 状态与模型更新
```

## 失效清理与兼容

- `getStatus(method)`：无凭据返回 `connected:false / unavailableReason:"not-authenticated"`；refresh 的 `invalid_grant` 标记客户端失效并返回未登录（保留客户端元数据供重新登录复用 `client_id`，不继续发布模型）；网络/5xx 返回 `credential-failed`，保留本地凭据。
- `logout(method)` 只删除该方法凭据，不影响另外两种登录方法或 `openai` API Key Provider。
- Account Provider Overlay 对 `openai-account` 按 `access.method` 调用对应状态；未装配服务或状态未知时 fail-closed（`entitled=false`），不发布模型。
- `provider.config.access` 的 CRUD、个人覆盖与序列化必须保留 `method`；方法字段只由模板声明，不在设置页手工编辑。
- 旧 `openai` API Key Provider 的配置、模型成员与个人覆盖完全不变；仅模板显示名和旧默认实例名迁移。

## 验收场景

1. 添加供应商页显示 OpenAI 供应商卡片；点击后连接方式子页包含 OpenAI API、OpenAI（ChatGPT 登录）、OpenAI Codex 浏览器、OpenAI Codex 设备码四项，组内顺序与模板发布顺序一致。
2. 点击 OpenAI（ChatGPT 登录）打开浏览器授权；Host 完成回调、token exchange 与 ID token 校验后自动创建 `openai-account` Provider，卡片显示已登录，模型列表为模板 7 个模型。
3. 点击 OpenAI Codex 浏览器打开 `auth.openai.com/oauth/authorize`，本地 `1455`（占用回退 `1457`）回调成功后创建 `openai-codex-browser` Provider；重复回调被拒绝，端口被占用且回退失败给出明确错误。
4. 点击 OpenAI Codex 设备码显示用户码与验证地址；在浏览器确认后轮询成功并创建 `openai-codex-headless` Provider；设备码过期/取消不残留 pending。
5. 三种登录方式可同时存在，各自 Provider 独立登录/退出；退出一种不清除另外两种或 API Key Provider，模型随该 Provider 从未登录态撤回。
6. 模型请求只携带 Host 注入的 `Authorization: Bearer <token>` 与对应请求头；请求体不含 `max_output_tokens`（旧版 Codex 模板）；日志、配置与协议载荷中不出现 token / refresh token。
7. access token 过期时请求前自动 refresh；refresh token 被 OpenAI 以 `invalid_grant` 拒绝时状态回到未登录并提示重新登录；临时网络错误不删除本地凭据。
8. 未装配 OpenAI 账户服务的环境不提供登录回调，OpenAI 模板行为与现有 Key 模板兼容；旧 API Key Provider 及其模型继续可用。
