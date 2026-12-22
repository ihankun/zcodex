# Google AI Ultra 套餐账户 Provider

## 状态

已实现。2026-12-22 确认。

## 目标

在现有 Google 品牌供应商卡片下新增 **Google AI Ultra** 接入方式，参考 opencodex 的 Google AI Ultra plan 集成，使用 Google OAuth 登录，并通过 Google Interactions API 的 per-user quota 入口调用模型。

需要同时满足：

- 添加供应商页面中 `Google Gemini`（API Key）与 `Google AI Ultra`（Google 登录）共用 `logo.key = "google"`，自动合并为一张 `Google` 供应商卡片；点击进入接入方式子页后再选择具体入口，与 DeepSeek 的 `DeepSeek API` / `DeepSeek` 结构一致。
- 现有 `google` API Key 模板、实例和模型保持不变；新模板使用独立 `google-ai-plan-account` 模板、`google-ai-plan-account` access 类型和独立 Provider 实例。
- 登录凭据只保存在 Host 加密 Credential Store；token、refresh token、DPoP 私钥不进入 Provider 配置、Renderer 状态、协议消息或日志。
- 登录成功后自动创建或复用 `google-ai-plan-account` 模板 Provider；退出登录删除本地凭据并撤回模型。
- Google AI Ultra 请求走 `https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota`，使用 `Authorization: Bearer <access_token>`，不把 OAuth token 当作 `x-goog-api-key` 发送。
- 登录前在对话框展示 Google 关于 Google AI Ultra 套餐在第三方应用中的未付费服务条款提示。

## 非目标

- 不支持 Vertex AI / Google Cloud 账号、企业 SSO 或自定义 Google 域名登录。
- 不实现 Google Search grounding、文件上传、Deep Research、图片/音频输出或 Interactions 服务端状态。
- 不实现 Google AI Ultra 专用错误文案重写（月额度/升级提示、重置时间、Retry-After 计算等）；Google 原始错误消息继续经既有 Provider 错误链路展示。
- 不做多账号切换；同一 Host 同时只保留一个 `google-ai-plan-account` 凭据。
- 不实现 Google 原生签名链路的额外改动；复用现有 Gemini Interactions 请求与签名回放实现。
- 不实现自定义 OAuth 授权页/粘贴回调 URL 输入；桌面 Host 使用本机 loopback 回调。

## 模板与供应商分组

内置配置新增模板（revision 递增）：

```json
{
  "templateId": "google-ai-plan-account",
  "templateNameMap": { "zh-CN": "Google AI Ultra", "en-US": "Google AI Ultra" },
  "config": {
    "access": { "type": "google-ai-plan-account" },
    "api": {
      "type": "google-interactions",
      "baseUrl": "https://generativelanguage.googleapis.com/v1beta"
    },
    "builtinModelIds": [
      "gemini-helium",
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-3.5-flash-lite",
      "gemini-flash-lite-latest"
    ],
    "logo": { "type": "builtin", "key": "google" }
  }
}
```

- 与现有 `google` 模板（展示名 `Google Gemini`）共用 `logo.key = "google"`；供应商展示名取模板名称公共前缀 `Google`，不新增独立图标或排序表。
- 接入方式子页按发布顺序展示 `Google Gemini`（API Key）与 `Google AI Ultra`（Google 登录），符合“普通 API 在前，套餐随后”。
- 模板模型固定为 opencodex Google AI Ultra plan 列表顺序：`gemini-helium` 在最前，后接 `gemini-4-hydrogen`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-3.5-flash-lite`、`gemini-flash-lite-latest`。不使用动态 `/models` 发现，避免选择 per-user quota 端点不支持的模型。
- `templateModelRules` 为上述 6 个模型提供完整能力与 Interactions option map，不修改现有 `google` API Key 模板成员或规则：
  - 上下文 1,048,576；输入支持文字、图片、视频、音频、PDF；输出仅文字；支持工具与 JSON Schema；关闭原生 WebSearch 和中途 system。
  - 最大输出 65,536（与现有 Gemini 4 模板一致）。
  - `reasoningLevel` 映射为 `{"generation_config":{"thinking_level":reasoningLevel,"thinking_summaries":"auto"}}`；`maxOutputTokens` 映射为 `{"generation_config":{"max_output_tokens":maxOutputTokens}}`。
  - 档位：
    - `gemini-helium`：`minimal`、`low`、`medium`、`high`、`xhigh`；
    - `gemini-4-hydrogen` / `gemini-4-neon`：`low`、`medium`、`high`、`xhigh`；
    - `gemini-4-carbon`：`low`、`medium`、`high`；
    - `gemini-3.5-flash-lite` / `gemini-flash-lite-latest`：`minimal`、`low`、`medium`、`high`。

## 登录流程（Google OAuth + PKCE + DPoP）

Host 服务 `GoogleAiPlanAccountService` 是 pending 登录与凭据的唯一所有者。凭据键：`google-ai-plan-account:oauth`；重新授权标记键：`google-ai-plan-account:reconsent`。

```text
点击 Google AI Ultra 模板
  → Host 启动 127.0.0.1 临时端口 loopback server，路径 /oauth2callback
  → Host 生成 PKCE verifier/challenge、state、nonce 和 P-256 DPoP 设备密钥
  → 返回授权 URL 并打开浏览器：
     https://accounts.google.com/o/oauth2/v2/auth
       client_id=680186431664-n77kagmc2shlutibutg718vdv027dpl1.apps.googleusercontent.com
       redirect_uri=http://127.0.0.1:<port>/oauth2callback
       response_type=code
       scope=openid email profile https://www.googleapis.com/auth/generative-language.peruserquota
       access_type=offline
       code_challenge=<S256>、code_challenge_method=S256
       state=<state>、nonce=<nonce>
       （仅当上次登录未拿到 refresh token 时带 prompt=consent）
  → 浏览器回调 GET /oauth2callback?code=...&state=...
  → Host 校验 state 后：POST https://oauth2.googleapis.com/token
       Content-Type: application/x-www-form-urlencoded
       DPoP: <ES256 proof，jti = base64url(sha256(code))>
       grant_type=authorization_code, code, code_verifier, redirect_uri,
       client_id, client_secret
  ← { access_token, refresh_token, expires_in, scope, id_token }
  → 校验 scope 包含 per-user quota scope，校验 id_token 的 iss/aud/nonce/exp，
    解析 sub/email；缺少 refresh_token 时记录 reconsent 标记并拒绝本次登录
  → 立即执行一次 refresh（DPoP 证明，必要时按 Google 返回的 DPoP-Nonce 或 Date 时钟重试）
  → 保存 Host 凭据，emitChange → Account Source refresh → Provider 创建/刷新
```

规则：

- `client_id` / `client_secret` 复用 opencodex 的 Google Desktop OAuth 公开客户端（RFC 8252：桌面客户端 secret 非机密）；不得写入日志。
- DPoP 密钥使用 WebCrypto P-256 ECDSA，私钥 JWK 随凭据保存在 Host 加密 Credential Store；每个 token 请求生成独立 `jti`，header 只包含 `kty`/`crv`/`x`/`y`。
- DPoP proof claims：`htm = "POST"`、`htu = "https://oauth2.googleapis.com/token"`、`iat`（秒）、可选 `nonce`；签名使用 ES256 raw R||S。
- 登录有效期 10 分钟；超时、取消或重复回调的浏览器响应分别返回明确状态码，不覆盖或污染当前有效 pending 状态。
- 回调 `state` 不匹配的 stray 请求返回 400 且不结束当前 pending 登录（与 opencodex 的 `ignoreStateMismatch` 一致）。
- 回调 `error=access_denied` 归为 denied/cancelled 登录错误，其他 OAuth 错误归为 error；错误响应页不展示 token。
- refresh 请求：`grant_type=refresh_token`、`refresh_token`、`client_id`、`client_secret`，带 DPoP proof；支持 `use_dpop_nonce` 更新 nonce 重试和 `invalid_dpop_proof` 使用响应 `Date` 时间重试，最多 2 次额外重试。
- refresh 返回 `invalid_grant` / `unauthorized_client` 时删除本地凭据并返回未登录；网络/5xx 保留凭据并返回 `credential-failed`。
- 凭据结构：`{ accessToken, refreshToken, expiresAt, dpopKey, dpopNonce?, email?, sub, updatedAt }`。
- 退出登录 best-effort 调用 `POST https://oauth2.googleapis.com/revoke`（仅 refresh token，无 DPoP）后删除本地凭据；撤销失败仍以本地删除为权威结果。

## 请求鉴权与 per-user quota 入口

Host `resolveRequestAuth()` 返回：

```json
{
  "apiKey": "<Google OAuth access_token>",
  "headers": {
    "User-Agent": "zcodex/<version>"
  }
}
```

- 请求前若 access token 距过期不足 60 秒，在文件锁内 refresh；刷新失败不静默回退到 API Key Provider。
- CLI 通过 provider runtime headers 协议用 `googleAiPlanAccount: true` 标记请求，逐 attempt 获取最新凭据。
- CLI Google 适配器对 `google-ai-plan-account` 在 fetch 边界执行：
  1. 从 SDK 的 `x-goog-api-key` 读取本次 token；
  2. 删除 `x-goog-api-key`，设置 `Authorization: Bearer <token>`；
  3. 当 URL 路径以 `/interactions` 结尾时改写为 `/interactions:createPerUserQuota`（保留协议、主机、前缀与查询参数）；
  4. 保留 Host 注入的 `User-Agent` 与现有归因/安全头。
- `applyModelRequestAuth` 对 `google-ai-plan-account` 先移除静态 `Authorization`、`x-api-key`、`x-goog-api-key`，避免静态配置覆盖新 token。
- 不使用 API Key 模板的 `google-interactions` 普通入口；不把 OAuth token 发往 `https://generativelanguage.googleapis.com` 之外的主机。

## 状态所有权

| 状态 | 所有者 | 说明 |
| --- | --- | --- |
| access/refresh token、过期时间、DPoP 密钥/nonce、账号 email | `GoogleAiPlanAccountService`（Host） | 加密 Credential Store；唯一刷新者 |
| pending 登录（state、verifier、nonce、loopback server） | `GoogleAiPlanAccountService`（Host） | Renderer 只拿到 authorizeUrl 和状态 |
| Provider 与固定模型 | `ProviderConfigService` / Built-in Config | 登录成功后创建/复用模板实例；模型由模板声明 |
| 权益 / 可执行性 | Account Provider Overlay | `access.entitled` 控制模型发布 |
| 登录对话框与卡片状态 | Renderer | 只读展示，不保存 token 或 DPoP 密钥 |

事件顺序：

```text
begin → 浏览器授权 → loopback callback → token 交换 + 立即 refresh
      → store credential → emitChange → Account Source refresh
      → Provider 创建/复用 → Account Source refresh → Registry refresh
      → ProviderSettingsView → Renderer
```

## 验收场景

1. 添加供应商页的 Google 合并卡片标题为 `Google`；进入子页依次展示 `Google Gemini` 与 `Google AI Ultra`，后者带 Google 登录描述。
2. 点击 `Google AI Ultra` 打开登录对话框，展示授权页按钮与 Google 未付费服务条款提示；Host 启动本机 loopback server，浏览器授权后自动完成登录并创建/复用 `Google AI Ultra` Provider，展示 6 个模型，`gemini-helium` 排在首位。
3. Google 未授予 per-user quota scope、ID token 校验失败、缺少 refresh token 时拒绝登录且不保存凭据；缺少 refresh token 时下一次登录 URL 带 `prompt=consent`。
4. 回调 state 不匹配不会结束当前登录；access_denied、超时、取消分别显示明确状态并清理 pending。
5. access token 将过期时请求前自动 refresh；`use_dpop_nonce`、`invalid_dpop_proof` 时钟偏差各按 Google 要求重试一次；refresh 返回 `invalid_grant` 删除凭据并回到未登录。
6. 模型请求 URL 为 `https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota`，只带 `Authorization: Bearer <token>`，不带 `x-goog-api-key`；静态配置中的认证头不会覆盖请求期 token。
7. 退出登录调用 revoke（best-effort）并删除本地凭据，Provider 保留但显示未登录、模型不可执行；再次登录复用同一 Provider。
8. 现有 `google` API Key 模板、实例和模型解析结果保持不变；API Key 与 Ultra Provider 可同时存在并独立选择。
9. 日志、Provider 配置、协议消息、Renderer 状态不包含 access token、refresh token 或 DPoP 私钥。

## 验证记录

2026-12-22：

- `pnpm architecture:check --changed`：通过，0 violations。
- `pnpm typecheck`：通过；CLI `@zcode/contracts`、`@zcode/core`、`@zcode/adapters`、`@zcode/bootstrap` typecheck 通过。
- `pnpm lint`：0 errors（529 条既有 warnings）；目标修改文件无新增 lint 诊断。
- `node --test scripts/test/builtin-provider-*.test.mjs`：33/33 通过（revision 60）。
- `pnpm docs:stale-phrases:check`：通过。
- CLI `@zcode/adapters` `vitest run tests/google-wire.test.ts`：11/11 通过；新增用例验证 `google-ai-plan-account` 请求改写为 `/v1beta/interactions:createPerUserQuota`、Bearer 鉴权、移除 `x-goog-api-key`、纯 `User-Agent` 归因与 Interactions option map。
- 临时模拟 Google OAuth 集成检查：loopback 授权链接参数、stray state 不终止 pending、DPoP ES256 proof 签名与 `jti`/nonce、授权码交换、scope 校验、ID token 校验、立即 refresh、token 轮换、自动 refresh、退出撤销、缺少 refresh token 触发下次 `prompt=consent` 均通过。
- Resolver 检查：`google-ai-plan-account` 模板解析出固定 6 个模型且顺序与能力规则正确，`entitled: false` 时全部不可执行；现有 `google` 模板 4 个模型保持可执行。
- 未执行真实 Google 账号授权和桌面端 E2E；需要真实 Google AI Ultra 账号在桌面端验证。
