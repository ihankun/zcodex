# GitHub Copilot 账户登录 Provider

## 状态

已实现。2026-12-22 确认。

## 目标

在「设置 → 模型 → 添加供应商」新增 **GitHub Copilot** 入口，参考 opencodex 的 GitHub Copilot 集成，使用 GitHub 设备码（Device Flow）登录，并在登录后读取当前账号的 Copilot 模型清单与 API 入口。

需要同时满足：

- 新增一个 Provider 模板 `github-copilot-account`，展示名 `GitHub Copilot`，使用 GitHub Copilot 品牌图标；项目原有 Provider 图标集中没有该图标，需要新增浅色/深色两套资源并接入 `ProviderLogo`。
- 登录凭据只保存在 Host 加密 Credential Store，不进入 Provider 配置、协议消息、Renderer 状态或日志。
- 登录成功后读取当前账号的 Copilot API 入口与模型列表，自动创建或复用 `github-copilot-account` 模板 Provider，并把模型同步到该 Provider 的 Personal 模型规则中。
- 模型级 API 路由沿用现有 `model.api` 能力：同一 GitHub Copilot Provider 可以同时承载 OpenAI Responses、OpenAI Chat Completions 与 Anthropic Messages 模型。
- 不新增固定内置模型列表；模型集合以当前 GitHub Copilot 账号的 `/models` 响应为准。
- 退出登录删除本地凭据，Provider 回到未登录状态并撤回模型；再次登录复用同一 Provider。

## 非目标

- 不支持 GitHub Enterprise Server / 自定义 GitHub 域名登录；仅支持 `github.com`。
- 不做多账号切换 UI；同一 Host 同时只保留一份 `github-copilot-account` 凭据。
- 不实现 GitHub Copilot Auto 路由、会话级 `Copilot-Session-Token` / 路由 token 缓存、额度与账单展示。
- 不实现 Copilot 图片生成模型（`capabilities.type === "image"`）和嵌入模型。
- 不实现 Copilot 专用 utility title 请求或供应商级独占标题链。
- 不实现 GitHub OAuth App 服务端撤销（当前没有 client secret）；退出登录只删除 Host 本地凭据。
- 不实现 Copilot 专属的请求体 `x-initiator` / `Copilot-Vision-Request` 推断；本期先提供标准请求头与 Bearer 鉴权。

## 模板与图标

`config/provider/zcode-builtin.json` 与 `config/provider/zcode-builtin.test.json` 新增模板（revision 递增）：

```json
{
  "templateId": "github-copilot-account",
  "templateNameMap": { "zh-CN": "GitHub Copilot", "en-US": "GitHub Copilot" },
  "config": {
    "access": { "type": "github-copilot-account" },
    "api": { "type": "openai-chat-completions", "baseUrl": "https://api.githubcopilot.com" },
    "logo": { "type": "builtin", "key": "github-copilot" }
  }
}
```

- 模板不声明 `builtinModelIds`，模型由登录后的账号同步写入 Personal 模型列表。
- `logo.key = "github-copilot"` 在 `ProviderLogo` 中解析到新增的
  `model-provider-github-copilot-light.svg` / `model-provider-github-copilot-dark.svg`：
  浅色主题使用深色 Copilot 标记，深色主题使用白色标记；素材来源与处理方式记录在
  `packages/ui/src/assets/provider-icons/model-provider-logo-sources.json`。
- 添加供应商页仍遵循 `docs/specs/provider-template-picker-vendor-grouping.md`：
  GitHub Copilot 只有单个模板，因此外层直接展示可点击的 `GitHub Copilot` 模板卡片，
  带「GitHub 设备码登录」描述，点击后打开登录对话框而不是直接创建空 Provider。

## 登录流程（GitHub Device Flow）

Host 服务 `GithubCopilotAccountService` 是 pending 登录与凭据的唯一所有者。凭据键：
`github-copilot-account:oauth`。

```text
点击 GitHub Copilot 模板
  → Host: POST https://github.com/login/device/code
       headers: Accept: application/json, Content-Type: application/json, User-Agent: zcodex/<version>
       body: { client_id: "Ov23li8tweQw6odWQebz", scope: "read:user" }
  ← { device_code, user_code, verification_uri, expires_in, interval }
  → Renderer 显示 user_code，并通过平台能力打开 verification_uri
  → Renderer 按 Host 返回的间隔轮询 Host poll
  → Host: POST https://github.com/login/oauth/access_token
       headers: 同上
       body: {
         client_id: "Ov23li8tweQw6odWQebz",
         device_code,
         grant_type: "urn:ietf:params:oauth:grant-type:device_code"
       }
  ← authorization_pending / slow_down / access_token / access_denied / expired_token
  → 拿到 access_token 后 Host: GET https://api.github.com/copilot_internal/user
       headers: Accept: application/json, Authorization: Bearer <access_token>,
                User-Agent: zcodex/<version>, X-GitHub-Api-Version: 2025-04-01
  ← { chat_enabled?, can_signup_for_limited?, endpoints?: { api? }, login? }
  → 权益允许（或查询失败/返回不完整）时保存凭据；显式 chat_enabled === false 拒绝登录
  → emitChange → Account Source refresh
```

规则：

- `client_id = "Ov23li8tweQw6odWQebz"` 与 `scope = "read:user"` 对齐 opencodex 的 GitHub Copilot 登录。
- 设备码有效期按 GitHub 返回的 `expires_in`，默认 10 分钟；再次 begin 会取消旧 pending。
- `interval` 按返回秒数换算毫秒，并在每次轮询等待上增加 3 秒安全余量；`slow_down` 时采用响应 `interval` 或当前间隔 + 5 秒。
- `user_code`、`verification_uri` 可以回到 Renderer；`device_code` 与 `access_token` 只能留在 Host。
- `verification_uri` 必须是 `https://github.com` 同源 HTTPS URL；非法响应按登录启动失败处理。
- 显式 `chat_enabled === false` 返回 `not-entitled`：
  - `can_signup_for_limited === true` 时提示该账号未开通 Copilot Free，并给出开通链接；
  - 否则提示需要有效 Copilot 订阅或组织分配的 seat。
- 只要 `/copilot_internal/user` 网络失败或响应无法解析，登录仍视为成功，使用默认 API 入口
  `https://api.githubcopilot.com`；只有 GitHub 明确给出 `chat_enabled: false` 才拒绝。
- `endpoints.api` 仅接受 HTTPS 且主机为 `githubcopilot.com` 或 `*.githubcopilot.com` 的地址；
  去尾斜杠后保存为凭据的 `apiEndpoint`，否则回退到默认入口。
- 凭据结构：`{ accessToken, apiEndpoint?, login?, updatedAt }`；GitHub OAuth token 无 refresh token，
  `getStatus` 只依据本地凭据判断已登录，不做定时网络校验。

## 模型发现与同步

登录成功或手动刷新模型时：

1. 读取当前凭据；优先重新调用 `/copilot_internal/user` 获取最新 `endpoints.api`，失败时使用凭据中保存的
   `apiEndpoint`，再回退到 `https://api.githubcopilot.com`。
2. 请求 `GET <endpoint>/models`：
   - `Authorization: Bearer <accessToken>`
   - `Accept: application/json`
   - `User-Agent: zcodex/<version>`
   - `X-GitHub-Api-Version: 2026-08-01`
3. 解析响应 `data` 数组，只保留可聊天的模型：
   - `id` 非空，`policy.state !== "disabled"`，`model_picker_enabled !== false`；
   - `capabilities.type` 不是 `"image"` / `"embedding"`；
   - `capabilities.limits.max_prompt_tokens` 与 `max_output_tokens` 为正数；
   - `capabilities.supports.tool_calls` 为布尔值。
4. 为每个模型计算路由：
   - `supported_endpoints` 包含 `/v1/messages` → `anthropic-messages`，baseUrl 为 `<endpoint>/v1`；
   - 否则包含 `/responses` → `openai-responses`，baseUrl 为 `<endpoint>`；
   - 否则包含 `/chat/completions` → `openai-chat-completions`，baseUrl 为 `<endpoint>`；
   - 未声明端点时按 opencodex 规则回退：`gpt-5` 及以上（`gpt-5-mini` 除外）、`grok-*`、
     `mai-code-*` 走 `openai-responses`，其余走 `openai-chat-completions`。
5. 模型配置：
   - `displayName` 取响应 `name`；
   - `properties.contextWindow` 取 `max_context_window_tokens ?? max_prompt_tokens`；
   - `inputFormat.supportsImage` 取 `supports.vision` 或媒体类型包含 `image/*`；
   - `inputFormat.supportsPdf` 仅在非 Chat Completions 路由且模型支持图片与 `application/pdf` 时为 true；
   - `supportsJsonSchemaOutput` 取 `supports.structured_outputs === true`；
   - `supportsNativeWebSearch` / `supportsMidConversationSystem` / `requiresMfjsToolSchema` 为 false；
   - `optionSpecs.maxOutputTokens.max` 取 `max_output_tokens`，map 按路由：Responses 写
     `max_output_tokens`，Chat / Messages 写 `max_tokens`；
   - `optionSpecs.reasoningLevel` 取 `supports.reasoning_effort` 非空值：
     - Chat Completions → `{"reasoning_effort": reasoningLevel}`；
     - Responses → `{"reasoning": {"effort": reasoningLevel}}`；
     - Messages 且 `adaptive_thinking === true` → 使用现有 adaptive thinking map；
     - Messages 无 adaptive、但 `max_thinking_budget > 1` 时提供 `high` / `max` 两档
       `thinking.type = "enabled"` 的预算映射；
     - 没有可用档位时为单值 `disabled` + `{}`。
6. `syncPersonalModels` 以一次原子写入替换该 Provider 的 Personal 模型：
   - 保留仍存在模型的用户 `enabled` 状态与顺序；新模型默认启用；
   - 账号已移除的模型连同规则一起删除。
7. Provider 创建/复用与失败规则：
   - 首次登录时在模型读取成功后创建 `github-copilot-account` Provider，`providerName = "GitHub Copilot"`；
   - 同步失败且 Provider 是本次新建时删除该空 Provider；已有 Provider 保留旧模型等待重试；
   - 账号无可用聊天模型返回 `not-entitled`，不创建空 Provider。
   - `/models` 返回 401 时删除失效凭据并发出 `onDidChange`；其他非 2xx 返回 `credential-failed` 并保留凭据。

## 请求鉴权

Host `resolveRequestAuth()` 返回：

```json
{
  "apiKey": "<GitHub OAuth access_token>",
  "headers": {
    "Authorization": "Bearer <GitHub OAuth access_token>",
    "X-GitHub-Api-Version": "2026-08-01",
    "Openai-Intent": "conversation-edits",
    "User-Agent": "zcodex/<version>"
  }
}
```

- CLI 通过 provider runtime headers 协议用 `githubCopilotAccount: true` 标记请求；
  逐 attempt 刷新并注入 `requestAuth`。
- `applyModelRequestAuth` 对 `github-copilot-account` 先移除静态 `Authorization` / `x-api-key`，
  再合并 Host 返回的请求期 headers，避免静态配置覆盖新 token。
- OpenAI Responses / Chat Completions 路由使用 `apiKey` 与合并后的 headers。
- Anthropic Messages 路由按 Bearer 账户处理：SDK 使用占位 `apiKey` 构造，fetch 边界移除
  SDK 自动添加的 `x-api-key`，保留 Host 注入的 `Authorization: Bearer` 与版本/意图头。
- 静态 Provider/模型 headers 不得包含 `Authorization` 或 `x-api-key` 覆盖请求期凭据。

## 状态所有权

| 状态 | 所有者 | 说明 |
| --- | --- | --- |
| access token、apiEndpoint、login | `GithubCopilotAccountService`（Host） | 加密 Credential Store；唯一凭据所有者 |
| pending 设备码、device_code、轮询间隔 | `GithubCopilotAccountService`（Host） | Renderer 只拿到 user_code / verification_uri |
| Provider 与动态模型列表 | `ProviderConfigService` / `syncPersonalModels` | 登录后同步；退出登录不删除配置，只撤回模型 |
| 权益 / 可执行性 | Account Provider Overlay | `access.entitled` 控制模型发布 |
| 登录对话框与卡片状态 | Renderer | 只读展示，不保存 token 或模型事实 |

事件顺序：

```text
begin → device code → browser approve → poll token
      → /copilot_internal/user 权益/入口 → store credential
      → emitChange → Account Source refresh
      → sync /models → syncPersonalModels → Provider create/update
      → Account Source refresh → Registry refresh → ProviderSettingsView → Renderer
```

## 验收场景

1. 添加供应商页出现 `GitHub Copilot` 卡片，使用新增的 Copilot 品牌图标；浅色/深色主题下图标可见且不会出现空白方框。
2. 点击卡片打开登录对话框，显示 GitHub 设备码与授权页入口；浏览器打开 `https://github.com/login/device`，Host 没有把 `device_code` 或 token 发送到 Renderer。
3. 在 GitHub 批准后，Host 保存凭据、读取 `/copilot_internal/user` 与 `/models`，自动创建 `GitHub Copilot` Provider 并展示模型列表；同一账号的不同协议模型显示在同一个 Provider 内。
4. 账号 `chat_enabled === false` 时拒绝登录并显示明确的未开通/无 seat 提示；不创建 Provider。
5. 轮询期间 `authorization_pending` 继续等待，`slow_down` 延长间隔，`access_denied` / `expired_token` 显示明确错误；关闭对话框或重新登录会清理旧 pending。
6. 退出登录后 Provider 保留但显示未登录、模型不再可执行；再次登录复用原 Provider，不创建第二个 GitHub Copilot Provider。
7. 手动刷新模型会更新模型集合；仍存在的模型保留启停状态，移除的模型从 Provider 中删除。
8. 模型请求包含 `Authorization: Bearer <token>`、`X-GitHub-Api-Version: 2026-08-01` 与 `Openai-Intent: conversation-edits`；Anthropic Messages 路由不发送 `x-api-key`。
9. 静态配置中写入的 `Authorization` / `x-api-key` 被请求期凭据覆盖；Provider 配置、协议载荷、Renderer 日志不包含 access token。
10. `/models` 返回 401 时清除本地凭据并刷新 Provider 状态；网络异常 / 5xx 保留凭据并显示刷新失败。

## 验证记录

2026-12-22：

- `pnpm architecture:check --changed`：通过，0 violations。
- `pnpm typecheck`：通过；CLI `@zcode/contracts`、`@zcode/core`、`@zcode/adapters`、`@zcode/bootstrap` typecheck 通过。
- `pnpm lint`：0 errors；目标修改文件无新增 hook 诊断（仅保留既有 `ProviderFormControls` / `ProviderCardSections` / `InlineEditableProviderCard` / `ModelProviderSection` warnings）。
- `node --test scripts/test/builtin-provider-*.test.mjs`：33/33 通过（revision 59）。
- `pnpm docs:stale-phrases:check`：通过。
- 临时模拟 fetch 集成检查：设备码请求参数、`authorization_pending`、token 存储、`/copilot_internal/user` 权益拒绝、`/models` 三种协议路由与能力映射、请求头、非法 endpoint 回退、退出登录与 401 清理均通过。
- Resolver 检查：`github-copilot-account` 模板配 Account Overlay 可发布模型级 API 路由，`entitled: false` 时全部模型不可执行。
- 未执行真实 GitHub 账号授权和桌面端 E2E；需要真实账号在桌面端验证。
