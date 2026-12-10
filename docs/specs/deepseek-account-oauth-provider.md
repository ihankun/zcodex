# DeepSeek 账户登录 Provider

## 状态

已实现。2026-12-10 确认，同日补充显示名称调整、余额查询与 401/40003 失效清理。

## 目标

新增一个独立的 **DeepSeek** 供应商（模板 `deepseek-account`）：点击登录后通过 DeepSeek Platform 浏览器授权获取账户 token，直接用于对话，不需要用户创建/复制 API Key。

必须满足：

- 现有 `deepseek` API Key 模板和实例保持不变，不迁移、不改写；显示名称改为 **DeepSeek API**，与新登录入口区分。
- 新 Provider 是 `deepseek-account` 模板的独立实例，与旧 Provider 平级，可在模型列表切换。
- 第一版只做桌面端，只提供两个固定模型：`deepseek-flash`、`deepseek-v4-pro`。
- 登录 token 只保存在 Host 加密凭据库，不进入配置、协议、Renderer 或日志。
- 设置页与输入框浮层显示账户余额；余额接口与推理共用同一 Host token。

## 非目标

- 不做 Web / 手机 / 远程 Host 的浏览器登录回调。
- 不做 DeepSeek 账户模型动态目录；模型固定为两个内置模型。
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

新模板：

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
    "builtinModelIds": ["deepseek-flash", "deepseek-v4-pro"],
    "logo": { "type": "builtin", "key": "deepseek" }
  }
}
```

同时新增两条 `templateModelRules`，让两个模型默认启用；模型能力和参数继续复用全局 DeepSeek 规则。

## 状态所有权

| 状态 | 所有者 |
| --- | --- |
| account token、device id、issuer | `DeepSeekAccountService`（Host） |
| pending login / loopback server | `DeepSeekAccountService`（Host） |
| Provider 与模型 | `ProviderConfigService` / Registry |
| 权益/可执行性 | Account Provider Overlay |
| 登录对话框状态 | Renderer（只读） |

事件顺序：

```text
begin → auth_init → 浏览器授权 → callback code → auth_exchange
      → 保存 token → account source refresh → registry refresh
      → ProviderSettingsView → Renderer
```

## 风险

- `/auth-api/v0/dsh/*` 和 `x-dsh-auth-token` 是 DeepSeek Harness 的第一方接口，不是公开 OAuth API。发布前必须确认 DeepSeek 允许第三方客户端使用；本实现只作为桌面端集成，不宣称官方支持。
- loopback 回调要求浏览器与 Host 在同一台机器；远程/手机/Web 不在本期范围。
- token 无 refresh；被吊销后只能重新登录。
- 客户端身份使用 ZCodex 版本，不冒用 Harness 的版本号或 bundle id。

## 验收场景

1. 添加供应商页出现独立的 “DeepSeek”，旧 API Key 模板显示为 “DeepSeek API”；已有实例的名称在读取时同步迁移。
2. 点击登录后打开 `platform.deepseek.com/dsh/authorize`；浏览器授权成功回到本机回调页，Provider 自动创建。
3. 新 Provider 显示两个模型，可直接对话；请求头只有 `x-dsh-auth-token`，没有 `x-api-key`/Bearer。
4. 设置页与输入框浮层都能查询账户余额，金额与平台 `get_user_summary` 一致。
5. 退出登录后 Provider 显示未登录，模型从可选列表撤回；重新登录后恢复。
6. 余额/状态查询返回 401 或 40003 时，本地 token 被删除，模型撤回，余额显示“请先登录”，设置卡片恢复登录按钮。
7. 关闭登录窗口/登录超时，不残留 loopback server 或 pending 状态。
8. 旧 DeepSeek API Key Provider 及其模型继续可用，新旧可在对话中切换。
