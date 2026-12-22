# 独立外部账号供应商（xAI / Poe / DigitalOcean / GitLab / Snowflake / Azure / Vertex / Bedrock / LiteLLM / Claude Agent）

## 状态

已实现基础接入。2026-12-22 按用户确认的接入顺序实现；Claude Agent 当前只提供独立入口、图标与本机 Claude Code 探测，尚未接入模型执行。

## 目标

在「设置 → 模型 → 添加供应商」中，为 opencodex 支持但 zcodex 尚未接入的非纯 Key 供应商新增独立 Built-in 模板、品牌图标、登录/连接入口与模型能力，并从自定义供应商预设下拉框中移除已经升级为独立供应商的项目。

顺序：

1. xAI SuperGrok（复用现有 `xai` 模板的模型与 API 类型）
2. Poe
3. DigitalOcean / GitLab Duo
4. Snowflake Cortex
5. Azure / Google Vertex / Amazon Bedrock
6. LiteLLM / Claude Agent

规则：

- 新增统一 `external-account` access，携带 `provider` 标识与 Account Overlay 写入的 `entitled`；凭据（OAuth/设备码/外部 CLI token/PAT/API Key）只保存在 Host 加密 Credential Store 或本机外部 CLI 配置，不进入 Provider Config、协议消息、Renderer 状态或日志。
- 每个供应商为独立 Built-in 模板，使用自己的 `logo.key` 与独立图标资源；支持 Key 的供应商在同一独立模板内提供 Key 入口（xAI 继续保留已有 `xai` API Key 模板，并新增 `xai-supergrok` SuperGrok 登录模板；xAI、Poe、DigitalOcean、GitLab 从自定义供应商预设下拉框中移除）。
- 保持现有模板 Provider、账号 Provider（OpenCode/DeepSeek/OpenAI/Anthropic/GitHub Copilot/Google AI Ultra）行为不变。
- 不支持多账号切换；每个供应商同一 Host 同时保留一份连接。

## 通用架构

| 层 | 所有者 | 说明 |
| --- | --- | --- |
| 外部账号凭据/待登录 | `ExternalAccountService`（Host） | 加密 Credential Store；唯一 token/key 刷新与保存者 |
| Provider 模板与模型 | `config/provider/zcode-builtin.json` / `zcode-builtin.test.json` | 独立模板、logo key、静态模型目录 |
| Account Overlay | `ProviderConfigResolver` / `AccountProviderConnectionResolver` | 根据 Host 状态写 `entitled`，失效撤回模型 |
| 请求鉴权 | CLI provider runtime headers 端口 | 新协议字段 `externalAccountProvider`；Host 返回 `apiKey`/`headers`/可选 `baseURL`，逐 attempt 注入 |
| UI | `ModelProviderSection` / `ProviderCardSections` | 通用外部账号登录对话框与卡片区块，按 provider 展示字段、登录方式、Key 输入与状态 |

各供应商登录方式：

- xAI SuperGrok：Device Code OAuth（`SuperGrok Subscription`），支持 refresh/revoke。
- Poe：Browser OAuth PKCE loopback，换取 Poe API Key（过期后重新登录）；也支持 Key。
- DigitalOcean：Browser OAuth implicit loopback，读取 GenAI model routers；也支持 Key。
- GitLab Duo：Browser OAuth PKCE（gitlab.com 内置应用；自建实例需要自定义实例 URL/PAT），refresh token rotation；也支持 PAT Key。
- Snowflake Cortex：External Browser OAuth（需要 account，可选 role），支持 refresh；也支持 account + PAT key。
- Azure：Microsoft Entra ID（Azure CLI 获取 token）或 resource + API key；动态资源 endpoint。
- Google Vertex：Google Cloud ADC（gcloud 获取 token）或 API Key；project + location 动态 endpoint。
- Amazon Bedrock：AWS profile（SSO/named profile）或 Bedrock API key；region 配置。
- LiteLLM：浏览器 OAuth（well-known + PKCE，需要 LiteLLM v1.99+）或 proxy URL + API key；模型由 `/v1/models` 动态发现。
- Claude Agent：检测本机 Claude Code 登录状态，外部 CLI/SDK；不保存 token。

## 验收场景

1. 添加供应商页按品牌分组展示十个独立入口及对应图标，图标浅/深色背景可见；同品牌 API Key 与账号模板合并为一张品牌卡。
2. 点击各账号模板打开对应登录流程；登录/连接成功后创建或复用模板 Provider，并按模板模型目录（或动态发现结果）展示模型；退出登录移除本地凭据并撤回模型。
3. 支持 Key 的供应商可在独立模板卡片输入 Key 保存/清除；Key 不进入 Renderer 日志或 Provider Config。
4. 模型请求通过 `externalAccountProvider` 逐 attempt 向 Host 获取当前凭据，静态认证头不覆盖 Host 注入；动态 endpoint 供应商返回正确 baseURL。
5. 自定义供应商预设下拉框不再出现 xAI、Poe、DigitalOcean、GitLab Duo。
6. `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过；未执行的真实外部授权需在验证记录中如实标注。

## 模型目录

静态目录由 opencodex `models-dev/snapshot.txt` 生成，写入 `packages/services/src/model-provider/externalAccountModels.json`，登录/保存 Key 后由 Host 通过 `syncPersonalModels` 写入 Personal 模型：

- xAI SuperGrok：7 个模型（Responses）
- Poe：51 个非 deprecated chat 模型（Chat Completions）
- DigitalOcean：72 个 chat 模型（Chat Completions）
- GitLab Duo：25 个基础模型（Messages / Chat Completions / Responses，统一走 `gitlab-ai-provider` agentic chat）
- Snowflake Cortex：25 个 chat 模型（Chat Completions）
- Azure：90 个 chat 模型（OpenAI Chat / Responses / Anthropic Messages 等模型级协议）
- Google Vertex：47 个 chat 模型（Gemini / Anthropic / OpenAI-compatible 模型级协议）
- Amazon Bedrock：145 个 Converse chat 模型（`@ai-sdk/amazon-bedrock`）
- LiteLLM：登录/保存 Key 后动态读取 `/v1/models`
- Claude Agent：当前留空，待接入 Claude Agent SDK 后补齐模型发现与执行

## 验证记录

- 2026-12-22：`pnpm typecheck` 通过；CLI `@zcode/contracts`、`@zcode/core` 已重新 build，`@zcode/adapters` 与 `@zcode/bootstrap` typecheck 通过。
- 2026-12-22：`pnpm lint` 通过（0 errors，529 条既有 warnings）；新增 services/UI 模块定向 `oxlint` 0 error/0 warning。
- 2026-12-22：`pnpm architecture:check --changed` 通过（violations: 0）。
- 2026-12-22：`tsx` 冒烟脚本验证 xAI 设备码 pending→success、token 解析、退出清理、Poe Key 保存/读取及 8 个静态模型目录数量（7/51/72/25/25/90/47/145）均通过；`google-wire.test.ts` 与 `model-request-headers.test.ts` 共 13 项通过；bootstrap `zcode-builtin-model-runtime-integration.test.ts` 3 项通过；builtin config 解析验证 55 个模板、10 个 `external-account` 模板。
- 2026-12-22：未执行真实外部账号授权（xAI/Poe/DigitalOcean/GitLab/Snowflake/Azure/Vertex/Bedrock/LiteLLM 真实网络流程）与桌面 UI 点击 E2E；Claude Agent 未完成模型执行，需后续单独接入 Claude Agent SDK。
