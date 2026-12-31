# 模型版本 Badge（供应商目录展示标签）

## 状态

已实现。2026-12-27 为 DeepSeek 账户动态模型目录新增，仿 DeepSeek Harness 的模型 badge。

## 目标

在显示模型名称的位置展示供应商模型目录下发的短版本标签（如 `1214`、`预览版`），让用户区分同名或滚动更新的模型。标签是展示事实，不参与模型请求、协议或 CLI 语义。

必须满足：

- badge 由模型目录（目前只有 `deepseek-account` 的 `/models` 响应的 `client_metadata[<client>].badge`）提供，写入该模型的 `ModelConfig.badge`。
- badge 只展示、不可由用户编辑；模型请求、Session 事件、协议与 CLI 不读取或携带 badge。
- 标签包含文案与语气：`text` 为字符串或按小写语言 id 映射的多语言对象（必须含 `en`）；`tone` 取值 `neutral` | `info` | `success` | `warning`。
- 显示位：
  - 输入框模型选择器触发器：在模型名后显示当前选中模型的 badge；
  - 模型选择器下拉条目：在模型名后显示 badge；
  - 设置页模型列表行：在显示名旁显示 badge；
  - 复用 `ModelConfigSelect` 的工作流 / 子代理 / 自动化模型选择器自动遵循相同规则。
- 多语言文案按当前 locale 精确匹配 → 主语言（如 `zh-CN` → `zh`）→ `en` → 首个可用项回退；无可用文案时不显示。
- 视觉遵循 `DESIGN.md`：`text-ui-xs`、胶囊形标签，不引入新的字号或硬编码颜色；语气映射主题 token（neutral 中性、info 蓝色、success 绿色、warning 黄色）。info 背景使用专用 `--color-info-surface`，深色主题下比 `--color-accent` 的深蓝略浅，保证 badge 底色可辨。

## 非目标

- 不修改 `displayName` 的解析优先级（手动覆盖 → 对照表 → 规则推导 → 原始 id）；badge 不参与显示名拼接。
- 不在模型编辑弹窗增加 badge 编辑项，不提供用户手动设置 badge 的入口。
- 不改变请求头、Provider 协议、Session 事件或 CLI 模型目录协议。
- 不为开关 provider 或静态模板批量补 badge；后续需要时由各自模型目录写入。

## 数据与状态所有权

| 状态                      | 所有者                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| 目录下发的原始 badge 数据 | `DeepSeekAccountService`（Host 内存目录）                                                 |
| 持久化的模型 badge 叶子   | `ProviderConfigService` Personal ModelConfig（随目录同步写入/清除）                       |
| 视图投影                  | Resolver / `serializeRegistryModelConfig` / `ProviderSettingsView` / `ModelSelectionView` |
| 选中语言文案与渲染        | UI `ModelVersionBadge` 纯投影                                                             |

事件顺序：

```text
GET /models → badge 解析校验 → syncPersonalModels(ModelConfig.badge)
            → registry / view 投影 → ModelSelectionView / ProviderSettingsView
            → ModelConfigSelect / ProviderFormControls 渲染

下一次刷新 badge 变化或缺失 → syncPersonalModels 覆盖/移除 badge → UI 重渲染
```

## 接口

### 共享契约（`packages/shared/src/model-config.ts`）

```ts
export const modelBadgeToneDataSchema = z.enum(["neutral", "info", "success", "warning"]);
export const modelBadgeTextDataSchema = z.union([
  z.string().min(1),
  z.record(z.string(), z.string().min(1)),
]);
export const modelBadgeDataSchema = z
  .object({
    text: modelBadgeTextDataSchema,
    tone: modelBadgeToneDataSchema,
  })
  .strict();
```

`completeModelConfigDataSchema` / `modelConfigDataSchema` 增加可选 `badge`。字段可选，无需迁移，`CURRENT_SCHEMA_VERSION` 不变。

### Provider 层

- `ModelConfig` 增加 `badge` 字段（构造 / `fromData` / `overlay` / `toJSON`）；`resolver.serializeRegistryModelConfig` 有值时输出 `badge`。
- `manual-model-config.ts` 将 `badge` 作为系统展示叶子列入手动白名单但不暴露编辑器；`savePersonalModelDraft` 在草稿未带 badge 时保留上一份 badge。
- 模型配置的 badge 为完整对象覆盖：新目录值替换旧值，缺失则移除。

### UI 层

- `ModelInputCapabilityBadge.tsx` 导出 `ModelVersionBadge` 与 `resolveModelBadgeText`：
  - 基础类名：`pointer-events-none inline-flex max-w-24 shrink-0 items-center truncate rounded-full px-1 py-px text-ui-xs font-medium leading-normal`；
  - tone 映射：`neutral` → `bg-surface text-foreground-subtle`；`info` → `bg-info-surface text-info-surface-foreground`；`success` → `bg-success-surface text-success-surface-foreground`；`warning` → `bg-warning-surface text-warning-surface-foreground`；
  - 根节点带 `data-model-version-badge` 与 `data-tone`，文案为空或缺失时不渲染。
- `ModelConfigSelect.tsx`：`ModelSelectGroupItem` 增加 `badge?: ModelBadgeData`；条目行在模型名后渲染；触发器在非 `showSelectionLabel` 分支的模型名后渲染选中项 badge（与设置页模型行、下拉条目一致）。
- `lib/modelSelectionGroups.ts` 从 `config.badge` 投影到 `ModelSelectGroupItem.badge`。
- `ProviderFormControls.tsx` 模型行在显示名旁渲染 `ModelVersionBadge`（双行与单行布局均保留原 id/上下文/视觉徽标）。

## 验收场景

1. `deepseek-account` `/models` 返回 `client_metadata["deepseek-harness"].badge = { text: "1214", tone: "info" }` 后，模型选择器触发器、下拉条目与设置页模型行均在模型名后显示蓝色 `1214` 标签。
2. 多语言 badge（`{ en: "New", zh: "新" }`）在中文界面显示“新”，英文界面显示 “New”；缺少当前语言时回退 `en`，再回退首个可用项。
3. 缺失、`null` 或非法 badge 不显示标签，但模型仍正常展示；下次目录刷新移除 badge 后，界面标签消失。
4. `tone` 为 `neutral` / `info` / `success` / `warning` 时使用对应主题 token，浅色/深色主题可读。
5. 设置页编辑模型显示名或能力保存后 badge 不丢失；模型请求与 CLI 协议不携带 badge。
6. `pnpm typecheck` / `pnpm lint` / 相关浏览器验收场景通过（实际未执行项如实记录）。

## 验证记录

- 2026-12-27：`pnpm typecheck`、`pnpm lint`（0 errors，529 条既有 warnings）、`pnpm architecture:check --changed`、`pnpm docs:stale-phrases:check`、`pnpm i18n:check`、`pnpm test:architecture`（60 pass / 1 skip）通过。
- 新增浏览器验收用例 `model version badge in settings, picker and trigger` 在本机用 Edge 通过 390/zh-CN/light 与 1200/en-US/dark：设置页模型行、选择器触发器（名字前）与下拉条目（名字后）均显示 `新`/`New` 且 `data-tone="info"`。
- 2026-12-31：按截图反馈将触发器 badge 移到模型名后（图标 → 模型名 → badge → 思考档位），与设置页模型行和下拉条目顺序一致；验收断言改为校验触发器内模型名先于 badge 出现。
- 2026-12-31：新增 `--color-info-surface` / `--color-info-surface-foreground` 四个主题 token（浅色与 `--color-accent` 一致，深色改用 sky-800 45% / Zai Dark `#0b2e57`），info tone 改用它，badge 蓝色底略浅；文字仍沿用各主题的 icon-blue。
- 既有 `coding plan vision badge in settings and picker` 1200/en-US/dark 通过；390/zh-CN/light 出现 Vite 冷启动 `page.goto` 30s 超时（与本次 badge 无关的本机基线问题）。
- Resolver 冒烟场景验证 badge 写入 `ModelConfig` 后通过 registry 视图保留，缺失 badge 时模型仍可执行。
