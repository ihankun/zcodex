# DeepSeek 账户登录 Provider

## 状态

已实现。2026-12-10 确认，同日补充显示名称调整、余额查询与 401/40003 失效清理；2026-12-27 账户模型改为动态跟随官方 `/models` 目录（对齐 DeepSeek Harness），并支持模型版本 badge。

## 目标

新增一个独立的 **DeepSeek** 供应商（模板 `deepseek-account`）：点击登录后通过 DeepSeek Platform 浏览器授权获取账户 token，直接用于对话，不需要用户创建/复制 API Key。

必须满足：

- 现有 `deepseek` API Key 模板和实例保持不变，不迁移、不改写；显示名称改为 **DeepSeek API**，与新登录入口区分。
- 新 Provider 是 `deepseek-account` 模板的独立实例，与旧 Provider 平级，可在模型列表切换。
- 桌面端通过账户 token 动态跟随 `GET https://api.deepseek.com/models` 获取模型目录；首次请求前或列表不可用时使用内置兜底模型 `deepseek-flash`、`deepseek-v4-pro`。
- 登录 token 只保存在 Host 加密凭据库，不进入配置、协议、Renderer 或日志。
- 设置页与输入框浮层显示账户余额；余额接口与推理共用同一 Host token。

## 非目标

- 不做 Web / 手机 / 远程 Host 的浏览器登录回调。
- 不改变 `deepseek` API Key 模板的静态模型目录与规则；动态目录只作用于 `deepseek-account`。
- 不支持用户配置或覆盖 `models` 字段来替换账户目录（仅展示目录提供的模型）。
- 不迁移或复用现有 `deepseek` API Key 实例。
- 不实现 token 刷新；DeepSeek 账户 token 没有 refresh 流程。

## 登录流程

DeepSeek Platform 使用 Authorization Code + PKCE + 本地 loopback 回调：

```text
点击“通过浏览器登录”
  → Host 启动 127.0.0.1:<随机端口>/oauth/callback
  → POST https://platform.deepseek.com/auth-api/v0/dsh/auth_init
      {
        code_challenge, code_challenge_method: "S256",
        state, redirect_uri, locale, login_source: "desktop"
      }
  ← { authorize_url, authorize_id, expires_in }

  → 浏览器打开 authorize_url（platform.deepseek.com/dsh/authorize?...）
  → 用户登录并授权
  → Platform 重定向到 http://127.0.0.1:<port>/oauth/callback?code=...&state=...

  → POST /auth-api/v0/dsh/auth_exchange
      { code, code_verifier, redirect_uri,
        device_id, device_model, os_version }
  ← { token, authorized_url, user? }

  → 浏览器 302 到 authorized_url 完成页
  → token 加密保存到 Credential Store
```

规则：

- `redirect_uri` 必须是 `127.0.0.1` 的显式端口，Host 只监听 loopback。
- `auth_init` / `auth_exchange` 必须使用同一组客户端头：
  - `x-client-platform`: `desktop-win` / `desktop-mac`
  - `x-client-version`: 当前应用版本
  - `x-client-locale`: `zh_CN` / `en_US`
  - `x-client-timezone-offset`: 秒
  - `x-client-bundle-id`: 空字符串
- 回调只接受 GET `/oauth/callback`，校验 `Host`、单次 `state`、单次 `code`；state 用定时安全比较。
- 设备 ID 为随机 UUID，持久化在凭据库；`device_model` 为 `${platform}-${arch}`，`os_version` 为系统版本。
- 登录尝试 10 分钟过期；取消/关闭窗口时关闭 loopback server 并 best-effort 调 `auth_cancel`。
- 退出登录先 best-effort 调 `POST /auth-api/v0/users/logout`，再删除本地 token。

## 请求鉴权

DeepSeek 账户使用 **Anthropic Messages** 协议：

```text
baseURL: https://api.deepseek.com/anthropic
header:  x-dsh-auth-token: <account token>
```

- 每轮请求前由 Host 返回 `{ headers: { "x-dsh-auth-token": token } }`。
- CLI 的 Anthropic 适配器在 `deepseek-account` 模式下必须：
  - 不发送 `x-api-key`；
  - 不发送 `Authorization: Bearer`；
  - 保留请求期注入的 `x-dsh-auth-token`。
- 认证失败（HTTP 401 / 业务码 40003）由 Host 清理本地 token，并提示用户重新登录；网络或临时协议失败不清理，避免离线误登出。
- 每轮推理前若距上次校验超过 60 秒，Host 先用 Profile 接口校验 token；失效时本轮直接失败并返回“请重新登录”，不把过期 token 发给推理接口。

## 余额查询

复用现有 Provider 余额 UI（设置页供应商详情 + 输入框浮层）：

```text
GET https://platform.deepseek.com/api/v0/users/get_user_summary
  x-dsh-auth-token: <account token>
  + 与登录相同的 x-client-* 头
← { normal_wallets: [{ currency, balance }],
    bonus_wallets:  [{ currency, balance }] }
```

- 该接口与 API Key 的 `https://api.deepseek.com/user/balance` 不同：前者认账户 token，后者认 `Authorization: Bearer`。
- `normal_wallets` 映射为充值余额（`toppedUp`），`bonus_wallets` 映射为赠金（`granted`），`total` 为两者之和。
- 金额一律按十进制字符串用 BigInt 求和，不转浮点；未知币种原样展示 `CODE 金额`。
- 现有金额余额模型只承载一个币种：多币种时取第一个有余额的钱包币种，避免把不同币种相加。
- 没有钱包数据时返回空结果，UI 显示「暂不可用」，不伪造 0 余额。
- 余额查询失败不能回退到 API Key 余额：两种凭据属于不同账号体系。

## 失效清理

- `getStatus()` 与 `getBalance()` 命中 HTTP 401 或业务码 40003 时：
  1. 删除 Host 凭据库中的 `deepseek-account:oauth`；
  2. 触发 `onDidChange` → Account Overlay 刷新 → 模型从 Registry 撤回；
  3. 余额 UI 显示「请先登录」，设置卡片恢复登录按钮。
- `getStatus()` 成功校验后 60 秒内复用结果，避免设置页刷新反复请求 Profile。
- 网络错误、超时、非鉴权的 5xx 不清理 token：状态查询保留登录，余额查询返回不可用，下次再试。
- 推理请求的 401 仍由 Provider 错误链路呈现；Host 不解析推理响应，避免把业务错误误判成登录失效。

## 模型

### 模板与成员

`deepseek-account` 模板不再声明静态 `builtinModelIds`（改为 `[]`），也不保留对应 `templateModelRules`；模型全部由 Host 动态目录经 `syncPersonalModels` 写入 Personal 模型。该写法与 OpenCode Go / GitHub Copilot 的账户模型同步一致。构建配置 revision 递增为 62，测试配置由 `pnpm provider:config:sync-test` 派生。

```json
{
  "templateId": "deepseek-account",
  "templateNameMap": { "zh-CN": "DeepSeek", "en-US": "DeepSeek" },
  "config": {
    "access": { "type": "deepseek-account" },
    "api": {
      "type": "anthropic-messages",
      "baseUrl": "https://api.deepseek.com/anthropic"
    },
    "builtinModelIds": [],
    "logo": { "type": "builtin", "key": "deepseek" }
  }
}
```

### 动态模型目录

模型目录由 Host 的 `DeepSeekAccountService` 持有，Renderer 不直接请求 `/models`：

```text
GET https://api.deepseek.com/models
  Accept: application/json
  x-dsh-auth-token: <account token>
  User-Agent: zcodex/<appVersion>
← { data: [{ id, name?, context_window?, max_output_tokens?,
             input_modalities?, output_modalities?,
             api_capabilities?: { anthropic_messages?: {
               system_prompt_update?, tool_update? } },
             client_requirements?: { "<client>"?: { min_version? } },
             client_metadata?: { "<client>"?: { badge? } } }] }
```

规则：

- 端点固定为 baseURL origin 根路径 `https://api.deepseek.com/models`，不请求其他 origin；请求拒绝重定向（`redirect: "error"`），超时 5 秒（`modelsTimeoutMs` 等价常量）。
- 首次访问当前凭证的目录时等待本次请求最多 5 秒；成功后按 `settledAt` 计时，默认每 10 分钟在后台刷新一次，失败在下个同间隔重试；`forceRefresh` 可立即等待刷新。请求单飞（同一时刻只发一次）。
- 设置页 DeepSeek 账户卡片在已登录时提供「刷新模型」按钮（与 OpenCode Go 一致）：调用 `refreshDeepseekModels(providerId)` → `DeepseekAccountControl.refreshModels` → Host `getModels({ forceRefresh: true })` 并重新 `syncPersonalModels`，保留用户已保存的模型启停与顺序；刷新失败沿用 last-known-good/内置兜底语义并显示失败提示。
- 缓存仅存于 Host 内存，按 token 的 SHA-256 作用域隔离；不同账户 token 各自一份目录。切换 token 或重新登录后重新加载，不沿用上一账户结果。
- 列表请求失败（网络、超时、非 2xx、无效 JSON、空/无可用条目）保留上一份成功目录（含 badge）；首次尚无成功目录时回退内置兜底模型 `deepseek-flash`（`DeepSeek-V4.1-Flash`，1,048,576 上下文，text+image，`system_prompt_update: in-history`）与 `deepseek-v4-pro`（`DeepSeek-V4-Pro`，1,048,576 上下文，text-only）。列表返回 HTTP 401 只记本次刷新失败，不清除本地登录，避免与 Profile 校验混淆。
- 登出、Profile 校验 401/40003 清理 token、服务 `dispose` 时清空目录缓存、定时器与进行中的列表请求。

### 解析与门控

解析逻辑对齐 DeepSeek Harness `llm-deepseek` 的 `parseModelListing` / `resolveListedCatalog`，并保留 ZCodex 的稳健退回：

- 必须存在 `data` 数组；逐条解码，跳过无合法 `id` 的条目与重复 `id`；空目录视为本次加载失败。
- 条目能力字段：
  - `name` 非空时使用；`context_window`、`max_output_tokens` 为正安全整数，否则该条目不可用；
  - `input_modalities` 缺省按 `["text"]`，只认 `text` / `image`；`output_modalities` 缺省按 `["text"]`，不含 `text` 的条目不可用；
  - 必须声明对象形态的 `api_capabilities.anthropic_messages`，否则该条目不可用；`system_prompt_update` 读 `in-history` / `leading-only`（其他值按 `leading-only`），`tool_update` 读 `in-history` / `addition-only`（其他值按 `leading-only`）；`effort` 字段忽略，推理档位固定 `disabled/low/high/max`。
  - 已知内置 ID 即使缺能力字段也可用内置知识补齐（避免官方接口退化为最小字段时整目录不可用）；未知 ID 必须有可用能力字段。
- 门控：
  - `client_requirements` / `client_metadata` 的产品键优先查 `"zcodex"`，缺失回退 `"deepseek-harness"`（官方当前只下发 harness 键）。
  - 已知内置 ID 始终可提供（无 requirement 或 requirement 满足均可）；未知 ID 仅在声明合法 `min_version` 且当前 ZCodex `appVersion` 按 semver 满足 `>= min_version` 时提供；未知 ID 无 requirement、requirement 无法解析或版本不足（`upgrade-required`）时隐藏并记录诊断，不进入目录。
  - 请求解析中未在目录出现的模型 ID 仍可透传（现有请求链路不因目录变化拦截），但选择器只展示提供的目录项。
- Badge：`client_metadata[<client>].badge`；`text` 为 1–12 个用户可见字符的单行字符串，或按小写语言 id 映射且必须含 `en` 的对象（控制字符、Unicode 行/段分隔符、bidi 控制符、纯空白/不可见字符判非法）；`tone` 仅 `neutral` / `info` / `success` / `warning`，缺失或未知按 `neutral`；`null`/缺省/非法只丢弃 badge，模型仍提供。
- 每条条目合并内置知识后产出解析模型：`name` 覆盖显示名，`context_window` 覆盖上下文，`max_output_tokens` 限制输出上限，`input_modalities` 覆盖输入模态，`system_prompt_update` / `tool_update` 为 `leading-only` 时移除内置的会话中更新能力（缺省或 `null` 继承内置知识）。

### 映射为 Provider 模型配置

Host 在登录成功、已登录启动初始化与目录变化时调用 `ProviderSettingsFacade.syncPersonalModels` 写入 Personal 模型：

- `displayName` ← 条目 `name`（无 `name` 不写，UI 回落推导显示名）；
- `properties.contextWindow` ← `context_window`（缺失用内置兜底 1,048,576，未知模型用 1,000,000）；
- `properties.inputFormat`：`supportsText: true`、`supportsImage` ← 输入含 `image`、`supportsVideo/Audio/Pdf: false`；
- `properties.supportsJsonSchemaOutput: false`、`supportsNativeWebSearch: true`、`supportsMidConversationSystem` ← `system_prompt_update === "in-history"`；
- `optionSpecs.reasoningLevel`：`values: ["disabled", "low", "high", "max"]`，Messages map 与全局 DeepSeek 规则一致；`optionSpecs.maxOutputTokens.max` ← `max_output_tokens`（缺失 384,000），map 为 `{"max_tokens": maxOutputTokens}`；
- 模型级 `api` 不写入，沿用模板的 Anthropic Messages 端点；
- `badge` ← 解析后的 badge（展示叶子，见 [模型版本 Badge](model-version-badge.md)）。
- `syncPersonalModels` 保留既有模型的用户 enabled 状态与顺序，新模型默认启用；目录移除的模型连同规则一并删除；用户手动编辑的模型配置在下次目录同步时被目录配置覆盖（enabled/顺序仍保留）；无变化时不重复写盘。
- 退出登录保留 Provider 实例与 Personal 模型配置，Account Overlay 将 `entitled` 置 false，模型从 Registry 与可选列表撤回；重新登录后自动重新同步。

## 状态所有权

| 状态                               | 所有者                                      |
| ---------------------------------- | ------------------------------------------- |
| account token、device id、issuer   | `DeepSeekAccountService`（Host）            |
| pending login / loopback server    | `DeepSeekAccountService`（Host）            |
| 模型目录缓存、刷新定时器、门控结果 | `DeepSeekAccountService`（Host，内存）      |
| Provider 与模型成员/配置           | `ProviderConfigService` / Registry          |
| 权益/可执行性                      | Account Provider Overlay                    |
| 登录对话框状态                     | Renderer（只读）                            |
| 模型 badge 展示                    | `ModelConfig.badge` → 视图投影 → UI（只读） |

事件顺序：

```text
begin → auth_init → 浏览器授权 → callback code → auth_exchange
      → 保存 token → getModels（首次等待 / 失败回退内置目录）
      → syncPersonalModels → refreshAccountSource → registry refresh
      → ProviderSettingsView / ModelSelectionView → Renderer

列表自动刷新（每 10 分钟）
      → GET /models → 与上一份目录比较
      → 变化时 emit onModelsDidChange
      → ProviderRuntime syncPersonalModels → refreshAccountSource → registry refresh
      → Renderer 重新渲染模型名 / badge
```

## 风险

- `/auth-api/v0/dsh/*`、`x-dsh-auth-token` 与 `https://api.deepseek.com/models` 的扩展字段是 DeepSeek Harness 的第一方接口，不是公开 OAuth API。发布前必须确认 DeepSeek 允许第三方客户端使用；本实现只作为桌面端集成，不宣称官方支持。
- loopback 回调要求浏览器与 Host 在同一台机器；远程/手机/Web 不在本期范围。
- token 无 refresh；被吊销后只能重新登录。
- 客户端身份使用 ZCodex 版本，不冒用 Harness 的版本号或 bundle id；`client_requirements` 的 `min_version` 以 ZCodex `appVersion` 做 semver 比较，若官方未来引入不兼容的新能力，仅靠 `min_version` 可能不足以表达客户端差异，需要后续扩展协议能力判断。
- 列表缓存仅在 Host 内存；App 启动后无网络时先使用内置兜底模型，网络恢复后由定时刷新替换。

## 验收场景

1. 添加供应商页出现独立的 “DeepSeek”，旧 API Key 模板显示为 “DeepSeek API”；已有实例的名称在读取时同步迁移。
2. 点击登录后打开 `platform.deepseek.com/dsh/authorize`；浏览器授权成功回到本机回调页，Provider 自动创建。
3. 登录后 Provider 动态显示 `/models` 返回的模型（含未知 ID 但声明满足版本 requirement 的新模型）；请求头只有 `x-dsh-auth-token`，没有 `x-api-key`/Bearer。
4. 列表返回的 `name`、`context_window`、`max_output_tokens`、输入模态、`system_prompt_update` 与 badge 正确映射到模型配置与 UI；刷新后改名、改 badge 或移除 badge 会同步更新。
5. `/models` 首次失败或返回空时使用内置兜底 `deepseek-flash` / `deepseek-v4-pro`；已有成功目录后失败保留上一份（含 badge），不删除模型。
6. 列表返回未知 ID 且无 requirement 或版本不满足时隐藏/拒绝；列表 401 不清除登录 token。
7. 已登录时设置页卡片显示「刷新模型」按钮；点击后立即强制请求 `/models` 并同步模型列表（保留启停与顺序），刷新失败显示提示且保留已有模型。
8. 设置页与输入框浮层都能查询账户余额，金额与平台 `get_user_summary` 一致。
9. 退出登录后 Provider 显示未登录，模型从可选列表撤回；重新登录后恢复。
10. 余额/状态查询返回 401 或 40003 时，本地 token 被删除，模型撤回，余额显示“请先登录”，设置卡片恢复登录按钮。
11. 关闭登录窗口/登录超时，不残留 loopback server 或 pending 状态。
12. 旧 DeepSeek API Key Provider 及其模型继续可用，新旧可在对话中切换。

## 验证记录

- 2026-12-27：`pnpm typecheck`、`pnpm lint`（0 errors，529 条既有 warnings）、`pnpm architecture:check --changed`（0 violation）、`pnpm docs:stale-phrases:check`、`pnpm i18n:check` 通过。
- `node --test scripts/test/builtin-provider-*.test.mjs` 33 项通过（正式/测试 builtin 配置均可解码且既有规则无回归）。
- 临时运行时场景（注入 mock fetch 与 Credential Store 调用 `createDeepseekAccountService`）验证：动态 listing 解析/合并/badge、`min_version` 门控与未知模型隐藏、刷新保留 last-known-good、首次失败回退内置两条、列表 401 不清 token、登出清理缓存并删除 token，通过。
- Resolver 冒烟场景验证：固定两条 + 未知动态 ID 的同步模型配置在 `deepseek-account` Personal 模型下解析为 complete/executable，badge 正确投影，通过。
- 新增浏览器验收 `deepseek account refresh models button` 在 Edge 通过 390/zh-CN/light 与 1200/en-US/dark：已登录卡片显示「刷新模型」，点击后模型数从 2 更新为 3。
- 未执行真实 DeepSeek 账户浏览器授权与桌面 Electron E2E（本机环境限制）；真实 `/models` 线上字段与授权联调待发布前验证。
