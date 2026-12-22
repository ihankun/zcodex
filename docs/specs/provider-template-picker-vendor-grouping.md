# Provider Template 选择页供应商分组

## 状态

已实现。2026-12-18 确认并完成；供应商入口与接入方式子页已通过浏览器组件场景验证，Desktop E2E 用例已同步更新。

## 目标

“设置 → 模型 → 添加供应商”页面默认按供应商展示入口，避免同一厂商的多个模板（例如 OpenCode Go / OpenCode Zen 的浏览器登录与各协议 API Key 模板，以及智谱的 Start Plan preset 与 Coding Plan / API 模板）在首屏平铺占用多张卡片。

- 外层默认每个供应商只显示一张卡片，所有供应商显示在同一列表中，不再区分“智谱”和“其他”分组或分区标题。
- 外层供应商按展示名排序：英文名称排在前面并按字母顺序排列，中文名称排在后面并按拼音顺序排列；“创建自定义供应商”仍是列表第一张操作卡，不参与供应商排序。
- 点击拥有多个模板的供应商后进入该供应商的接入方式子页，再选择具体模板；只有一个模板的供应商保持点击即执行原模板动作，不强制增加一次选择。
- 智谱的两个品牌合并为 `Z.ai` / `BigModel` 供应商入口，`Z.ai` 子页包含 Start Plan 账号入口、Z.ai Coding Plan、Z.ai API，`BigModel` 子页包含 Start Plan 账号入口、BigModel Coding Plan、BigModel API。
- 分组完全从当前 `ProviderSettingsView.providerTemplates` 与智谱 preset 推导，后续新增同品牌模板会自动归入已有供应商，不维护 Renderer 侧的供应商白名单或排序表。
- 仅调整添加供应商页面的呈现与局部导航状态；模板、Provider 身份、创建流程、OAuth 登录和失败反馈语义不变。

## 非目标

- 不修改 Built-in Config Schema、revision、模板内容或 `templateRules` 顺序。
- 不修改已保存 Provider 的配置、身份、模型成员或模型选择。
- 不删除或改写智谱 Start Plan preset 与现有 BigModel / Z.ai 四个模板，只调整展示层级与排序。
- 不新增搜索、收藏或持久化的供应商选择状态。
- 不更改 `createPersonalProvider`、OpenCode / DeepSeek 浏览器登录流程或错误反馈横幅。

## 产品规则

### 分组来源与顺序

- 所有模板与智谱 Start Plan preset 参与统一的供应商分组：
  - 模板分组 key：模板声明了 `config.logo.type = "builtin"` 时使用 `config.logo.key`（同一品牌的模板共享同一个 Logo key）；没有 builtin Logo 时退化为 `templateId` 第一段前缀（按 `-` / `_` 切分），避免未配置 Logo 的模板彼此错误合并。
  - 智谱 Start Plan preset 同样按 Logo key 归入对应品牌；缺少 Logo 时退化为 `preset-<presetId>` 独立组。组内条目顺序为 preset 在首位，其后保持模板发布顺序（Coding Plan → API）；没有 preset 时按模板发布顺序。
  - “其他”模板组内保持 `providerTemplates` 中的原始发布顺序。
- 外层供应商列表统一按展示名排序，不再区分来源分组：
  - 展示名取当前界面语言（模板名称只有中英两套，沿用 `toZhOrEnLocale`）下该供应商所有条目名称的公共前缀。
  - 公共前缀若在单词中间分叉（例如 `Alibaba C...` 对应 `Cloud` / `Coding`），回退到最后一个分隔符之前，避免截出半个单词。
  - 清理尾部空白与分隔符后为空，或只有单一条目时，使用该供应商第一个条目的名称。
  - 排序先按名称首字符区分：以拉丁字母开头的英文名称排在前面，按 `Intl.Collator("en", { sensitivity: "base" })` 升序；以中文汉字开头的名称排在后面，按 `Intl.Collator("zh-CN-u-co-pinyin", { sensitivity: "base" })` 拼音升序；相同排序键再按展示名与 group key 稳定排序。
  - 例如中文界面下英文供应商在前（`Anthropic`、`BigModel`、`DeepSeek`、`Google Gemini`、`Kimi`、`MiniMax`、`OpenAI`、`OpenCode`、`OpenRouter`、`xAI`、`Xiaomi MiMo`、`Z.ai`），中文供应商在后按拼音排列（`阿里云百炼`、`硅基流动 API（中国）`、`火山方舟`、`阶跃星辰`、`腾讯 TokenHub`）。
  - 分组只是页面投影，不写回配置，也不改变模板规则或组内方式顺序。
- 接入方式子页内的条目顺序保持上述发布顺序（智谱 preset 在首位），不新增运行时排序表。

### 交互与测试定位

- 模板数（或条目数）大于 1 的供应商在外层列表展示一张供应商卡片：
  - `data-testid="model-provider-template-vendor-item-<vendorKey>"`；
  - 卡片同时带 `data-provider-template-vendor-template-ids="<templateId> ..."`，供自动化定位所属供应商。
  - 点击后进入该供应商的接入方式子页，不触发创建或登录。
- 接入方式子页：
  - 顶部返回按钮返回供应商列表，不关闭整个添加供应商页；`data-testid="model-provider-template-vendor-back-button"`。
  - 顶部显示供应商 Logo 与供应商展示名，区块标题复用 `settings.modelProvider.connectionMode`（“连接方式”）。
  - 每个模板使用原有模板卡片与 `data-testid="model-provider-template-item-<templateId>"`；账号型模板继续显示“浏览器登录”描述；智谱 Start Plan preset 保留 `data-testid="model-provider-template-item-preset-<presetId>"` 与原有导航动作。
  - 子页容器带 `data-provider-template-vendor-methods="<vendorKey>"`，兼容按供应商限定的自动化选择器。
- 外层统一供应商列表容器带 `data-provider-template-vendor-list`，不再渲染 `data-provider-template-group` 分区。
- 模板数等于 1 的供应商直接展示原模板卡片并保留 `data-testid="model-provider-template-item-<templateId>"`，点击行为与之前一致。
- 默认页顶部返回按钮仍为 `data-testid="model-provider-template-back-button"`，返回供应商详情并关闭选择页。
- 模板动作保持不变：`opencode-account` / `deepseek-account` 在对应 `onConnect*` 回调存在时打开浏览器登录；`openai-account` 按模板声明的 `method` 打开对应 OpenAI 登录流程；`anthropic-account` 在提供 `onConnectAnthropic` 时打开 Claude 授权码登录；`github-copilot-account` 在提供 `onConnectGithubCopilot` 时打开 GitHub 设备码登录；`google-ai-plan-account` 在提供 `onConnectGoogleAiPlan` 时打开 Google AI Ultra 登录；未提供回调或其余模板调用 `onCreateFromTemplate`。创建失败时继续复用当前页面的失败反馈与重试入口。

### 状态所有者与事件顺序

```text
ProviderSettingsView.providerTemplates + 智谱 Start Plan preset（唯一模板事实源）
        |
        v
ProviderTemplatePicker 纯投影：vendor groups + 展示名 + 英文/中文拼音排序
        |
        +-- 默认页点击多模板供应商 --> activeVendorKey（Renderer 局部 UI 状态）
        |                                  |
        |                                  v
        |                         接入方式子页（不写 Provider / 不落盘）
        |
        +-- 点击模板卡片 --> 既有 onConnect*/onCreateFromTemplate 回调
                                  |
                                  v
                        Host 创建 Personal Provider / 登录流程（不变）
```

| 状态                                    | 所有者                                     | 说明                                           |
| --------------------------------------- | ------------------------------------------ | ---------------------------------------------- |
| 模板集合、名称、Logo、顺序、智谱 preset | `ProviderSettingsView` / Built-in Config   | 不在 Renderer 复制或硬编码                     |
| 当前展开的供应商                        | `ProviderTemplatePicker` 组件内 `useState` | 仅本页会话；组件卸载或返回列表即清空，不持久化 |
| 创建中禁用态与失败反馈                  | 既有 `creating` / `ProviderDetailFeedback` | 语义不变                                       |

## 验收场景

1. 默认打开添加供应商页：所有供应商显示在同一列表，不再出现“智谱 / 其他”分区标题或 `data-provider-template-group` 容器；第一张卡片是“创建自定义供应商”。
2. 外层供应商按规则排序：英文名称在前按字母顺序，中文名称在后按拼音顺序；“创建自定义供应商”不参与排序。
3. OpenCode 只显示一张 `OpenCode` 供应商卡片；页面上不出现 `OpenCode Go` / `OpenCode Zen` 的独立模板卡片。
4. 点击 `OpenCode` 进入接入方式子页：展示全部 9 个模板（浏览器登录 `OpenCode Go` 与 Go/Zen 的 Responses、Anthropic、Chat、Google），`OpenCode Go` 带“浏览器登录”描述；选择任一模板仍触发原有创建或登录动作。点击 `OpenAI` 进入接入方式子页：展示 `OpenAI API` 与三个 OpenAI 登录模板，登录模板按各自方法触发授权流程。点击 `Anthropic` 进入接入方式子页：展示 `Anthropic API` 与 `Anthropic` 浏览器登录模板。点击 `Google` 进入接入方式子页：展示 `Google Gemini`（API Key）与 `Google AI Ultra`（Google 登录）。点击单模板入口 `GitHub Copilot` 直接打开 GitHub 设备码登录对话框，不经过接入方式子页。
5. 智谱合并为 `BigModel` / `Z.ai` 两张供应商卡片：点击 `Z.ai` 后显示 Start Plan preset、`Z.ai Coding Plan`、`Z.ai API`；点击 `BigModel` 后显示 Start Plan preset、`BigModel Coding Plan`、`BigModel API`；选择 preset 或模板分别触发原有导航/创建动作。
6. 多模板供应商（Anthropic、DeepSeek、Google、OpenAI、Kimi、阿里云百炼、Xiaomi MiMo、腾讯 TokenHub、火山方舟、阶跃星辰等）各合并为一张供应商卡片；OpenAI 子页展示 API Key、ChatGPT 登录、Codex 浏览器与 Codex 设备码四个模板；Anthropic 子页展示 `Anthropic API` 与浏览器登录模板；Google 子页展示 `Google Gemini` 与 `Google AI Ultra`；单模板供应商（GitHub Copilot、xAI、硅基流动、OpenRouter）保持点击即执行，其中 GitHub Copilot 使用新增图标并打开设备码登录。
7. 接入方式子页返回按钮回到供应商列表；默认页返回按钮仍关闭选择页并恢复原供应商详情。
8. 新增同 Logo key 的模板会自动出现在对应供应商接入方式子页；新增不同 Logo key 的模板生成新的供应商卡片并自动参与外层排序。
9. 390px 窄宽度与桌面宽度、中英文、浅色/深色下均无横向溢出，卡片保持两列/单列响应式布局与 Tooltip 完整名称。
10. 创建失败时仍停留当前视图并显示原有失败横幅与重试入口。

## 自动化与维护文档

- `packages/desktop/test/e2e/settings/providers/provider-opencode-go.test.ts`：覆盖 OpenCode 外层单卡片、进入方式子页与按协议创建。
- `packages/desktop/test/e2e/settings/general/settings-ui-polish.test.ts`：覆盖统一供应商列表、智谱入口与 DeepSeek 模板创建。
- `packages/ui/test/browser/manual-review/pending/provider-settings-presentation-cases.mjs`：覆盖统一列表排序、智谱与多模板分组、单模板直点、子页返回与窄屏布局。
- `packages/ui/test/browser/manual-review/pending/provider-app-icon-cases.mjs`：覆盖智谱子页与详情图标。
- `packages/desktop/test/e2e/workspace/runtime/provider-readiness-agent-startup.test.ts`：覆盖智谱分组下创建 BigModel API Provider。
- `docs/builtin-provider-maintenance/configuration.md` 展示顺序章节同步说明统一分组与排序规则。
