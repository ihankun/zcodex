# 自定义供应商预设下拉框

## 状态

已实现。2026-12-22 确认并实现。

## 目标

优化“添加供应商 → 新供应商”自定义供应商详情页：在标题与 Base URL 之间新增供应商预设下拉框，默认选中“自定义”，迁移 opencodex 支持的仅 API Key 供应商预设；切换预设时自动填充 Base URL、匹配的 API 格式、供应商名称和品牌图标，用户只需填写 API Key。

需要同时满足：

- 下拉框只在自定义 Provider（无 `templateId`）的 API Key 表单显示；模板 Provider 和账号型 Provider 的现有页面不变。
- 默认选项为“自定义”；新建自定义 Provider 时初始 Base URL 为空，保持现有空白表单逻辑。
- 选择 opencodex 迁移的供应商预设后，自动写入该供应商的 Base URL、匹配的 API 格式、供应商展示名和品牌图标；API Key、模型列表及现有保存/草稿/校验逻辑不变，用户仍可手动修改已填充字段。
- 手动修改 Base URL 或 API 格式后，下拉框切回“自定义”；再次选择“自定义”不清空字段、不覆盖已设置的名称或图标，只恢复手动编辑模式。
- 下拉框选项只包含仅用一个 API Key 即可接入、具有固定 HTTPS/HTTP Base URL、且协议属于现有 5 种 `api.type` 的 opencodex Provider；不包含浏览器/OAuth/设备码登录 Provider、隐藏订阅 Provider、需要额外账户/资源字段的 Provider，以及 Base URL 含环境变量占位的 Provider。
- 预设有静态清单，排序按供应商展示名不区分大小写；支持原生下拉键盘输入检索。

## 非目标

- 不修改 `ProviderSettingsView`、`ProviderConfig` 或 `createPersonalProvider` 的契约，不持久化预设 ID。
- 不自动修改 API Key、模型列表或模型可选能力；供应商名称与图标只在选择供应商预设时自动同步，之后可手动改名。
- 不改变现有模板 Provider、账号 Provider（OpenCode/DeepSeek/OpenAI/Anthropic/GitHub Copilot/Google AI Ultra）的创建或登录逻辑。
- 不引入 opencodex 的 `/connect` Provider 模型目录同步或 OAuth 登录流程。
- 不把每个 opencodex Provider 注册为 Built-in 模板，不调整 `add provider` 外层品牌分组。
- 不引入远程图标加载；预设图标在构建期生成并打包到本地 sprite。

## 预设数据来源与过滤规则

从 opencodex 的 `packages/core/src/models-dev/snapshot.txt`（models.dev 目录，2026-12-22）生成静态预设表：

1. 只保留具有单一 API Key（或同一 Key 别名组）的 Provider；排除需要额外字段/云凭据的 Provider。
2. 排除浏览器/OAuth/外部认证 Provider：
   - `github-copilot`（key 方法被移除，走 GitHub Device Flow）；
   - `openai-codex` / `openai-chatgpt`（隐藏的 ChatGPT 订阅 Provider）；
   - `claude-agent`、`google-ai-plan`（不在 models.dev key 列表中，走独立登录）；
   - `azure`、`amazon-bedrock`、`google-vertex`、`cloudflare-ai-gateway`、`cloudflare-workers-ai`、`snowflake-cortex`、`databricks`、`neon`、`watsonx`、`infomaniak`、`sap-ai-core` 等多字段/云凭据 Provider。
3. 每个 Provider 从 chat 模型的 `recommended_api`（缺失时按模型支持的协议）选择最高频的固定 Base URL 和对应 zcodex `api.type`：
   - `messages` → `anthropic-messages`
   - `chat-completions` → `openai-chat-completions`
   - `responses` → `openai-responses`
   - `generate-content` → `google-generative-ai`
   - `interactions` → `google-interactions`
4. 过滤 Base URL 不是绝对 HTTP(S) URL 或包含 `${...}` / `{...}` 占位的模型；Provider 没有任何可用 chat 模型时排除。
5. 名称使用 opencodex 目录展示名，`xai` 使用插件覆盖名 `xAI`；生成 316 条预设，按展示名不区分大小写排序；2026-12-22 后续新增独立供应商后，`xai`、`poe`、`digitalocean`、`gitlab` 已移出自定义预设，当前为 312 条。
6. 预设图标从 `https://models.opencode.ai/logos/<id>.svg` 获取并生成 `packages/ui/src/assets/provider-icons/provider-preset-sprite.svg`（312 个 symbol，每个 symbol 保留原 viewBox 与颜色，内部 url(#)/href 引用按 id 命名空间隔离）；本地已有品牌图标的预设优先使用现有 `ProviderLogo` 资源。

## 交互与状态

```text
ProviderConnectionSection（自定义 API Key Provider）
  ├─ 供应商预设 Select：默认 CUSTOM_PROVIDER_PRESET_ID
  ├─ Base URL Input：现有草稿/保存链路
  └─ API 格式 Select：现有立即提交链路
```

- `InlineEditableProviderCard` 持有当前预设选中值（Renderer 局部状态）。
- 初始值根据当前 `provider.templateId === undefined` 时配置的 `baseUrl`/`apiType` 精确匹配预设；无匹配为“自定义”。
- 切换供应商预设时，将展示名、`preset:<id>` 图标 key、Base URL 与 API 格式写入同一草稿事务并通过现有保存链路提交；`ProviderDraftSave` 同时持久化 `providerName` 与 `config.logo`，左侧导航和卡片标题随之刷新。
- 用户手动修改 Base URL 或 API 格式时，选中值改为“自定义”；选择“自定义”不改写任何字段。
- 预设图标 key 为 `preset:<id>`：`ProviderLogo` 优先复用本地已有品牌素材，其次渲染打包的 provider preset sprite，最后以名称首字母生成确定性颜色徽标兜底。
- 预设选择只影响当前自定义 Provider 卡片，不触发其他 Provider 或内置配置变更。

## 验收场景

1. 新建自定义供应商详情页在 Base URL 上方显示供应商预设下拉框，默认显示“自定义”。
2. 选择 `Groq` 后 Base URL 变为 `https://api.groq.com/openai/v1`，API 格式变为 `OpenAI Chat Completions`，供应商名称变为 `Groq` 且左侧列表与卡片标题显示对应图标；只需填写 API Key 即可保存并添加模型。
3. 选择 `Anthropic` 后自动填充 `Anthropic Messages` 与 `https://api.anthropic.com/v1`；选择 `OpenAI` 后自动填充 `OpenAI Responses` 与 `https://api.openai.com/v1`；选择 `Google` 后自动填充 `Google Interactions` 与 `https://generativelanguage.googleapis.com/v1beta`；选择 `OpenRouter` 后自动填充 OpenAI Chat Completions 与 `https://openrouter.ai/api/v1`。
4. 下拉框中不出现 GitHub Copilot、Google AI Ultra、Claude Agent、OpenAI ChatGPT/Codex 订阅、Azure、Amazon Bedrock、Google Vertex、Cloudflare AI Gateway、Databricks 等非纯 API Key 或需要额外字段的 Provider。
5. 手动编辑 Base URL 后下拉框切回“自定义”；再选择“自定义”保留当前字段不清空；重新选择预设覆盖为预设 URL 与格式。
6. 已存在的自定义 Provider 若当前 URL/API 格式与某预设完全一致，打开卡片时显示对应预设；模板 Provider（如内置 Anthropic/OpenAI/Google）详情页不显示该下拉框。
7. 切换预设后保存、删除、API Key 显隐、模型增删改、连接测试和草稿防抖行为与改动前一致；刷新应用后名称与图标保持，预设 ID 仍只从 URL/API 格式派生。

## 验证记录

- 2026-12-22：从 opencodex `models-dev/snapshot.txt` 的 336 个 Provider 筛出 316 条静态预设；排除的 20 个 Provider 为 OAuth/隐藏订阅/云凭据多字段 Provider（`github-copilot`、`openai-codex`、`openai-chatgpt`、`azure`、`amazon-bedrock`、`google-vertex`、`cloudflare-ai-gateway`、`cloudflare-workers-ai`、`snowflake-cortex`、`databricks`、`neon`、`watsonx`、`infomaniak`、`sap-ai-core`）及无 chat 模型或仅非通用协议 Provider（`typesafe`、`klingai`、`elevenlabs`、`butler`、`turion`、`decisionmodels`）。
- `pnpm typecheck` 通过。
- `pnpm lint` 通过（0 errors，529 条既有 warnings；所触及 UI 文件的 5 条 warning 均为既有项，本次新增代码无新增诊断）。
- `pnpm architecture:check --changed` 通过（`violations: 0`）。
- 对改动 TypeScript 文件运行 `oxfmt --check` 通过；locale 文件仅追加两条文案，未整文件重排（文件存在既有格式基线噪声）。
- 用 `tsx` 临时校验脚本核验 316 条预设：ID 唯一、`localeCompare` 名称排序、URL 均为绝对 HTTP(S) 且无占位符、API 类型均属于现有 5 种，样例映射（Anthropic/OpenAI/Google/DeepSeek/Groq/OpenRouter/xAI）与 `resolveProviderPresetId` fallback 均符合预期。
- 未执行真实桌面/浏览器 E2E 点击流程（本机环境受限）；交互链路通过类型检查、静态代码核对和上述运行时数据/解析校验确认。
- 2026-12-22 后续：新增独立外部账号供应商（docs/specs/external-account-providers.md）后，从自定义供应商预设移除 xAI、Poe、DigitalOcean、GitLab Duo 四个 Key 项；当前预设 312 条，剩余 ID/URL/API 类型不变。
- 2026-12-23：选择预设自动同步名称和图标；新增 `provider-preset-sprite.svg`（312 个 symbol，覆盖 Eden AI 等全部预设），图标持久化为 `config.logo = { type: "builtin", key: "preset:<id>" }`；`pnpm typecheck`、定向 `oxlint`、`pnpm architecture:check --changed` 通过。
