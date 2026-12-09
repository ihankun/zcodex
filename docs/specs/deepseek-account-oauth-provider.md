# DeepSeek Account 浏览器登录 Provider

## 状态

实施中。2026-12-10 确认。

## 目标

新增一个独立的 **DeepSeek Account** 供应商：点击登录后通过 DeepSeek Platform 浏览器授权获取账户 token，直接用于对话，不需要用户创建/复制 API Key。

必须满足：

- 现有 `deepseek` API Key 模板和实例保持不变，不迁移、不改写。
- 新 Provider 是 `deepseek-account` 模板的独立实例，与旧 Provider 平级，可在模型列表切换。
- 第一版只做桌面端，只提供两个固定模型：`deepseek-flash`、`deepseek-v4-pro`。
- 登录 token 只保存在 Host 加密凭据库，不进入配置、协议、Renderer 或日志。

## 非目标

- 不做 Web / 手机 / 远程 Host 的浏览器登录回调。
- 不做 DeepSeek 账户模型动态目录；模型固定为两个内置模型。
- 不做账户余额查询；余额仍由现有 API Key Provider 提供。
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

DeepSeek Account 使用 **Anthropic Messages** 协议：

```text
baseURL: https://api.deepseek.com/anthropic
header:  x-dsh-auth-token: <account token>
```

- 每轮请求前由 Host 返回 `{ headers: { "x-dsh-auth-token": token } }`。
- CLI 的 Anthropic 适配器在 `deepseek-account` 模式下必须：
  - 不发送 `x-api-key`；
  - 不发送 `Authorization: Bearer`；
  - 保留请求期注入的 `x-dsh-auth-token`。
- 认证失败（401/业务码 40003）由用户重新登录处理；第一期不在状态查询里主动探测远端。

## 模型

新模板：

```json
{
  "templateId": "deepseek-account",
  "templateNameMap": { "zh-CN": "DeepSeek 账户", "en-US": "DeepSeek Account" },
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

1. 添加供应商页出现独立的 “DeepSeek 账户”，旧 “DeepSeek” API Key 模板不变。
2. 点击登录后打开 `platform.deepseek.com/dsh/authorize`；浏览器授权成功回到本机回调页，Provider 自动创建。
3. 新 Provider 显示两个模型，可直接对话；请求头只有 `x-dsh-auth-token`，没有 `x-api-key`/Bearer。
4. 退出登录后 Provider 显示未登录，模型从可选列表撤回；重新登录后恢复。
5. 关闭登录窗口/登录超时，不残留 loopback server 或 pending 状态。
6. 旧 DeepSeek API Key Provider 及其模型继续可用，新旧可在对话中切换。
