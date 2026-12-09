# OpenCode Go 浏览器登录 Provider

## 状态

实施中。2026-12-10 确认。

## 目标

在“设置 → 模型 → 添加供应商”新增一个独立的 **OpenCode Go** 入口。用户选中后走 OpenCode Console 的设备码授权，授权成功后直接读取该 workspace 的 Go 模型，不再要求用户去官网创建 API Key。

需要同时满足：

- 旧的四个 OpenCode Go API Key 模板（Responses / Anthropic / Chat / Google）保持原样，不迁移、不隐藏、不改写旧实例。
- 新旧入口是不同 Provider，用户可以在模型选择器里随时切换。
- 新的 OpenCode Go 是一个 Provider，不是按协议拆成的四个入口。
- 旧的 `opencode.ai/auth` 手工 Key 流程继续可用。

## 非目标

- 不迁移或删除已有 API Key Provider。
- 不在本期支持 OpenCode Zen；Go 与 Zen 将来若都支持，必须各自拥有独立刷新链。
- 不改变 Standalone CLI（`apps/zcode-cli` 独立模式）的登录入口；本期以桌面 / Host 设置页为准。
- 不做多账号、多 workspace 并行登录；一个 Host 同时只保留一个 OpenCode Go 登录。

## 身份与数据模型

### Provider

新增内置模板：

```json
{
  "templateId": "opencode-go-account",
  "templateNameMap": { "zh-CN": "OpenCode Go", "en-US": "OpenCode Go" },
  "config": {
    "logo": { "type": "builtin", "key": "opencode" },
    "access": { "type": "opencode-account" },
    "api": {
      "type": "openai-chat-completions",
      "baseUrl": "https://opencode.ai/inference/go/openai/v1"
    }
  }
}
```

- Provider 唯一身份仍是 `providerId`，由 `createPersonalProvider` 分配。
- `access.type = "opencode-account"` 表示该 Provider 的凭据来自 Host 的 OpenCode 登录，不来自配置文件中的 `apiKey`。
- 模板的 `api` 只是兜底；每个模型的协议和 base URL 由模型级 `api` 覆盖。

### 模型级协议路由

`ModelConfig` 新增可选字段：

```json
{
  "api": {
    "type": "openai-responses",
    "baseUrl": "https://opencode.ai/inference/go/openai/v1"
  }
}
```

解析顺序：`model.api` 优先于 `provider.api`。Adapter 在绑定模型时用模型级 `api` 覆盖 Provider 的 kind / baseURL，使一个 Provider 可以同时承载：

- `openai-chat-completions`
- `openai-responses`
- `anthropic-messages`
- `google-generative-ai`

模型级 `api` 只由登录同步写入，不暴露给用户手工编辑；旧 Provider 不写该字段。

### 凭据

凭据只保存在 Host 的加密 Credential Store，不进入 `config.json`、Provider 快照、协议或日志。

```text
key:   opencode-go:oauth
value: {
  accessToken: string,
  refreshToken: string,
  expiresAt: number,      // Unix ms
  orgId?: string,
  orgName?: string,
  accountEmail?: string,
  updatedAt: number
}
```

- 兼容 `/console/api/v1/models` 需要的 `x-org-id`。
- refresh token 单次使用；刷新必须串行，失败不得回退到旧 refresh token。
- 退出登录先 best-effort 调用 `/auth/oauth/revoke`，再删除本地凭据。

## 授权流程

Host 服务 `OpencodeAccountService` 是唯一所有者。

```text
Renderer                     Host                                   opencode.ai
   |  beginOpencodeLogin       |                                          |
   |-------------------------->| POST /console/auth/device/code           |
   |                           | {client_id:"zcodex",                     |
   |                           |  supports_org_scope:true}                |
   |                           |----------------------------------------->|
   |                           |<-----------------------------------------|
   |<--------------------------| {device_code,user_code,                  |
   |   {userCode,url,expiresAt}|  verification_uri_complete,interval}     |
   |                           |                                          |
   |  pollOpencodeLogin        | POST /console/auth/device/token          |
   |-------------------------->| {client_id, grant_type, device_code}     |
   |                           |----------------------------------------->|
   |<--------------------------| pending / slow_down / denied / expired   |
   |                           |                                          |
   |                           | success: 加密保存 token                  |
   |                           | 拉取 workspace 模型                      |
   |                           | 创建/更新 Provider + 模型                |
   |<--------------------------| {providerId, modelCount}                 |
```

规则：

- `client_id = "zcodex"`；不冒用 `opencode-console-cli` 或 `openclaw`。
- `verification_uri_complete` 必须是 `https://opencode.ai` 同源路径；Host 只回传 URL 给 Renderer，由 Renderer 通过平台能力打开。
- 设备码有效期 10 分钟；`interval` 默认 5 秒；`slow_down` 增加 5 秒；`authorization_pending` 继续轮询。
- Renderer 只拿到 `userCode`、URL、状态；不拿 `device_code`、access token、refresh token。
- 同一 Host 同时只允许一个 pending 登录；再次 begin 会取消旧 pending。
- `begin` 时如果已有有效登录且未要求 `force`，直接返回 `already-connected`，不重复授权。

## 模型发现与同步

登录成功后：

1. 读取 workspace 模型清单：
   - `GET https://opencode.ai/console/api/v1/models`
   - `Authorization: Bearer <accessToken>`
   - `x-org-id: <orgId>`（如有）
2. 读取完整目录元数据：
   - `GET https://opencode.ai/inference/go/v1/models`
   - 公开接口；使用 `User-Agent: zcodex/<version>`。
3. 取交集，只保留：
   - workspace 明确提供的模型；
   - `type === "chat"`；
   - 有可识别协议（`chat-completions` / `responses` / `messages` / `generate-content`）的模型。
4. 为每个模型生成完整 `ModelConfig`：
   - `displayName` 来自目录；
   - `properties` 从 `limit`、`modalities`、`capabilities` 映射；
   - `optionSpecs.maxOutputTokens` 与 `reasoningLevel` 按协议生成；
   - `api` 使用目录里的 `base_url` 与协议。
5. 以一次原子写入替换该 Provider 的 personal model 列表：
   - 保留仍然存在的模型的用户 `enabled` 状态和 `modelOrder`；
   - 新模型默认启用；
   - workspace 已移除的模型从列表和规则中删除。
6. 刷新 Account Provider Overlay 和 Registry。

### 协议映射

| 目录 `api` key     | zcodex `api.type`         |
| ------------------ | ------------------------- |
| `chat-completions` | `openai-chat-completions` |
| `responses`        | `openai-responses`        |
| `messages`         | `anthropic-messages`      |
| `generate-content` | `google-generative-ai`    |
| `interactions`     | `google-interactions`     |

优先使用 `generate-content`（当前 Gemini 模型稳定入口）；没有时再用 `interactions`。

### 权益与失败

- `/inference/go/v1/models` 是库存，不是权益。必须用 `/console/api/v1/models` 的 workspace 结果判断是否真的有 Go 模型。
- workspace 没有 Go chat 模型时，登录成功也不创建 Provider，返回 `not-entitled`，并保留凭据供用户开通后重试。
- access token 过期时，请求期先刷新；刷新失败返回 `credential-failed`，Provider 显示“重新登录”，不静默回退到 API Key Provider。
- 目录接口失败时保留旧模型列表并提示；不得清空用户可用的模型。

## 状态所有权

| 状态                                  | 所有者                           | 说明                               |
| ------------------------------------- | -------------------------------- | ---------------------------------- |
| access / refresh token、过期时间、org | `OpencodeAccountService`（Host） | 加密 Credential Store；唯一刷新者  |
| pending device flow                   | `OpencodeAccountService`（Host） | Renderer 不保存 device_code        |
| OpenCode 登录 Provider 与模型         | `ProviderConfigService`          | 一次同步写入；Registry 从其派生    |
| 权益 / 可执行性                       | Account Provider Overlay         | `access.entitled` + `accountState` |
| 模型选择                              | Registry / ModelSelection        | 新旧 Provider 平级，用户自由切换   |
| 登录对话框状态                        | Renderer                         | 只读展示，不构成事实来源           |

事件顺序：

```text
begin → poll(s) → store credential → fetch workspace models
      → create/sync provider models → account source refresh
      → registry refresh → ProviderSettingsView event → Renderer 更新
```

不允许 Renderer 自己写 token、自己判断 `entitled`、或直接改 Provider access。

## 兼容性

- 旧 API Key Provider 的 `access.type` 仍是 `api-key` / `zhipu-coding-plan-api-key`，不读取 OpenCode 凭据。
- 旧模板名、模型 ID、base URL、模型规则不变。
- 新增模板与旧模板在添加供应商页并列显示。
- 已保存的模型选择不受影响；新 Provider 的模型 ref 使用新的 `providerId`，与旧 Provider 不冲突。
- `model.api` 只对新 Provider 的模型生效；旧模型没有该字段时行为完全不变。

## 验收场景

1. 添加供应商页出现独立的 “OpenCode Go”，logo 与其他 OpenCode 模板一致。
2. 选中后显示设备码与授权链接；浏览器授权成功后自动创建 Provider，模型数等于 workspace 的 Go chat 模型数。
3. 同一个 Provider 内同时存在 Chat / Responses / Anthropic / Google 模型，模型选择器只显示一个 “OpenCode Go” 分组。
4. 旧 API Key OpenCode Go 实例及其模型保持可用；新旧 Provider 可在对话中切换。
5. 授权取消、设备码过期、拒绝授权、workspace 无 Go 模型分别显示明确状态，不留下空 Provider。
6. access token 过期后请求自动刷新；刷新 token 轮换后仍可继续请求。
7. 退出登录后该 Provider 显示未登录且不再出现在可选模型列表；重新登录后恢复。
8. 重新登录不会创建第二个 OpenCode Go Provider。
9. Renderer 日志、协议消息、错误信息中不出现 access / refresh token。
10. Windows / macOS / Linux 桌面均通过平台能力打开授权链接；手机远控由 Host 解析请求，不在手机端保存 token。

## 验证记录

2026-12-10 实测：

- `POST /console/auth/device/code` 使用 `client_id = "zcodex"` 返回有效设备码；
- 真实账号在浏览器批准后拿到 access / refresh token 与 `org_id`；
- `GET /console/api/v1/models` 返回该 workspace 的 Go 模型；
- 与 `/inference/go/v1/models` 合并后得到 31 个 chat 模型，覆盖 Chat Completions、Responses、Anthropic Messages、Google 四种协议；
- Provider 层一次同步 31 个模型后，Registry 能同时解析四种模型级 `api`；
- 未验证项：应用内点击流程、请求期 CLI token 注入和多窗口并发刷新，需在集成环境继续验收。
