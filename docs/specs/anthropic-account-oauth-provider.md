# Anthropic 账户浏览器登录 Provider（Claude OAuth）

## 状态

已实现。2026-12-22 确认；参考 opencodex 历史 Anthropic OAuth 流程（`claude.ai/oauth/authorize` + `console.anthropic.com/v1/oauth/token`）与现有 DeepSeek / OpenAI 账户 Provider 模式。

## 目标

Anthropic 供应商不再只有 API Key 一种入口。新增一个账户登录模板，与原有 API Key 模板并列展示在「添加供应商 → Anthropic」接入方式子页：

| templateId          | 展示名（zh-CN / en-US）  | access.type        | 接入方式                                  |
| ------------------- | ------------------------ | ------------------ | ----------------------------------------- |
| `anthropic`         | Anthropic API / Anthropic API | `api-key`（保持不变） | 手工填写 API Key                          |
| `anthropic-account` | Anthropic / Anthropic    | `anthropic-account` | 浏览器 OAuth 登录 Claude 账户后粘贴授权码 |

必须满足：

- 登录 token 只保存在 Host 加密 Credential Store，不进入 Provider 配置、协议消息、Renderer 状态或日志。
- 登录成功后自动创建或复用 `anthropic-account` 模板 Provider 并刷新 Account Provider Overlay；退出登录删除 token，Provider 回到未登录态并撤回模型。
- 已保存的 Anthropic API Key Provider 不迁移、不改写；仅模板显示名改为 **Anthropic API**，旧默认名 `Anthropic` 的实例在读取时迁移。
- 不实现本地 Claude Code CLI（Claude Agent）进程接入；本期只支持 API 直连的 Claude 账户 OAuth。

## 非目标

- 不实现 Claude Agent / Claude Code 子进程、模型目录发现或工具桥接。
- 不实现 Anthropic Console「Create API Key」OAuth 流程；需要 API Key 时继续使用 `Anthropic API` 模板。
- 不在 Web / 手机 / 远程 Host 上做浏览器回调；授权页完成登录后由用户将页面显示的授权码粘贴回设置页。
- 不做多账号切换 UI；同一 Host 只保留一个 `anthropic-account` 凭据，重新登录覆盖旧凭据。
- 不宣称 Anthropic 官方支持第三方客户端使用 Claude 订阅；设置页仅提供用户主动发起的 OAuth 登录。

## 模板与 Provider

```json
{
  "templateId": "anthropic-account",
  "templateNameMap": { "zh-CN": "Anthropic", "en-US": "Anthropic" },
  "config": {
    "access": { "type": "anthropic-account" },
    "api": { "type": "anthropic-messages", "baseUrl": "https://api.anthropic.com/v1" },
    "builtinModelIds": [
      "claude-fable-5-1",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-fable-5",
      "claude-opus-5",
      "claude-sonnet-5",
      "claude-haiku-4-5-20251001"
    ],
    "logo": { "type": "builtin", "key": "anthropic" }
  }
}
```

- `anthropic` 模板显示名改为 **Anthropic API**；读取个人配置时把仍等于旧默认名 `Anthropic` 的 `anthropic` 模板实例名称迁移为 `Anthropic API`，用户自定义名称保持不动。
- 新模板复用 `anthropic` 的 8 个内置模型与相同 `templateModelRules` 启停/能力配置。
- 两个模板共享 `logo.key = "anthropic"`，在供应商选择页合并为一张 **Anthropic** 卡片；进入接入方式子页依次展示 `Anthropic API`、`Anthropic` 两个入口。
- `access.entitled` 只由 Account Provider Overlay 写入运行时快照，不进入模板或用户配置。

## 登录流程

Host 服务 `AnthropicAccountService` 是 pending 登录与凭据的唯一所有者。凭据键：`anthropic-account:oauth`。

```text
点击 Anthropic 登录模板
  → Host 生成 PKCE verifier/challenge 与 state（state = verifier）
  → 设置页打开浏览器：
     https://claude.ai/oauth/authorize
       code=true
       client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e
       response_type=code
       redirect_uri=https://console.anthropic.com/oauth/code/callback
       scope=org:create_api_key user:profile user:inference
       code_challenge=<S256>、code_challenge_method=S256
       state=<verifier>
  → 用户在浏览器登录 Claude，页面显示授权码（code#state）
  → 用户把授权码粘贴回设置页并提交
  → Host: POST https://console.anthropic.com/v1/oauth/token
       Content-Type: application/json
       {
         code, state,
         grant_type: "authorization_code",
         client_id,
         redirect_uri: "https://console.anthropic.com/oauth/code/callback",
         code_verifier: <verifier>
       }
  ← { access_token, refresh_token, expires_in }
  → 保存 Host 凭据，清除 pending，emitChange
  → Account Source refresh → Registry refresh → ProviderSettingsView 更新
```

规则：

- 授权码允许 `code#state` 或单独的 `code`；若带 `state` 部分必须与本次登录 `state` 一致（定时安全比较），为空拒绝。
- 登录尝试 10 分钟过期；重复提交失败保留 pending 以便修正授权码，成功/取消/重新 begin 清空 pending。
- token 交换失败返回可读错误；日志只记录失败原因与阶段，不记录授权码或 token。
- 退出登录只删除本地凭据并触发 `onDidChange`；不调用未公开的撤销接口。

## 请求鉴权与刷新

- `getStatus()`：无凭据返回 `connected:false / unavailableReason:"not-authenticated"`；access token 距过期不足 60 秒时先在文件锁内刷新；刷新返回 400/401/403 视为登录失效，删除本地凭据并返回未登录；网络/5xx 返回 `credential-failed` 并保留凭据。
- refresh：`POST https://console.anthropic.com/v1/oauth/token`，JSON `{grant_type:"refresh_token", refresh_token, client_id}`；新响应缺少 `refresh_token` 时沿用旧 refresh token。
- `resolveRequestAuth()` 返回：

```json
{
  "apiKey": "anthropic-account",
  "headers": {
    "Authorization": "Bearer <access_token>",
    "anthropic-beta": "oauth-2025-04-20,claude-code-20250219,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14"
  }
}
```

- CLI 的 Anthropic Messages 适配器对 `anthropic-account` 使用 dummy apiKey 构造 SDK，但在 fetch 边界移除 SDK 追加的 `x-api-key`，保留请求期注入的 `Authorization` 与 `anthropic-beta`。
- 逐 attempt 通过 provider runtime headers 端口刷新 token；刷新失败返回 `headersApplied:false` 与重新登录提示，不静默回退 API Key Provider。
- 静态 `api.headers` 中不得保留 `Authorization` / `x-api-key` 覆盖请求期凭据。

## 状态所有权

| 状态 | 所有者 | 说明 |
| --- | --- | --- |
| access / refresh token、过期时间 | `AnthropicAccountService`（Host） | 加密 Credential Store；唯一刷新者 |
| pending 登录（verifier、过期时间） | `AnthropicAccountService`（Host） | 单实例；成功/取消清空 |
| Provider 与模型 | `ProviderConfigService` / Registry | 登录成功后创建/复用 `anthropic-account` 模板实例 |
| 权益 / 可执行性 | Account Provider Overlay | `access.entitled` 控制发布 |
| 登录对话框与卡片状态 | Renderer | 只读状态，不接触 token |

事件顺序：

```text
begin → 浏览器授权 → 粘贴授权码 → token exchange → 保存凭据
      → onDidChange → Account Source refresh → Registry refresh
      → ProviderSettingsView → Renderer 更新
```

## 验收场景

1. 添加供应商页 Anthropic 合并为一张供应商卡片；进入子页展示 `Anthropic API` 与 `Anthropic` 两个入口，`Anthropic` 带浏览器登录描述。
2. 点击 `Anthropic` 打开 `claude.ai/oauth/authorize` 授权链接，设置页显示授权码输入框；粘贴 `code#state` 后登录成功并自动创建 `anthropic-account` Provider，模型列表与模板一致。
3. 授权码 state 不匹配、为空、过期或交换失败时显示明确错误且不创建 Provider；过期后重新 begin 可重新登录。
4. 登录成功后模型请求只发送 `Authorization: Bearer <token>` 与 `anthropic-beta` 头，不发送 `x-api-key`；日志、配置、协议载荷不出现 token。
5. access token 临近过期时请求前自动 refresh；刷新返回 400/401/403 时删除本地凭据、Provider 回到未登录并撤回模型；网络错误保留凭据并返回 `credential-failed`。
6. 退出登录只影响 `anthropic-account` Provider，不影响 `Anthropic API` API Key Provider。
7. 旧 `anthropic` API Key 实例及其模型继续可用，旧默认名称 `Anthropic` 自动迁移为 `Anthropic API`；用户显式改名保持不变。
8. 未装配 Anthropic 账户服务的环境不提供登录回调，登录模板回退为普通模板创建或显示不支持提示。
