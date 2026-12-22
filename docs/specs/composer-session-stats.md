# Composer 会话统计（轮数 / 步数 / 输出速度 / 上下文 / 缓存命中 / 余量 pill 弹窗）

## 状态

已实现。2026-12-18 确认并完成；CLI 投影/冷恢复测试与浏览器组件用例已覆盖。

## 目标

参考 `deepseek-harness`，在对话输入框下方展示会话级统计：对话轮数、执行步数、输出速度（tok/s）、当前上下文总量和缓存命中率；三个 pill 均可点击展开（参考 DSH 的 stat dialog / context meter）：

1. **activity pill（轮/步/速度）**：点击弹出「会话统计」面板——标题行 `会话统计 | N 轮 N 步`，行内容为模型用时、工具用时（>0 才显示）、首 token 平均（TTFT）（有样本才显示）、输出速度（TPS）。没有任何弹窗行时保持静态 pill。
2. **usage pill（token 总量/缓存命中）**：点击打开既有的上下文容量面板（单实例受控 open，owner 为 ConversationComposer；工具栏触发器 hover 行为不变）。
3. **余量 pill**：GLM Coding Plan 显示 5h 窗口剩余百分比（缺 5h 回退周档）；Start Plan 显示剩余比例最低额度桶；第三方 provider 金额优先级同 ProviderBalanceRows（窗口余量优先，取 rolling → 周 → 月），金额类显示余额（服务端原样金额字符串）。点击弹出独立面板 = 原 Context 面板的三段余量组件原样复用；**上下文容量面板不再显示余量**。无任何余量来源时隐藏（`has*` 的 onAccess 首查兜底仍然显示 pill，值为 `--`）。**每轮执行完成**（`prewarming` / `running` 进入 `completedSuccess` / `completedInterrupted` / `error`）时，对当前 provider 实际展示的余量来源静默强制刷新一次；切换会话、冷恢复初始帧及流式/工具事件不触发。**余量 pill 与 activity/usage pill 同门槛**：只在会话已有统计或有效上下文用量时随统计行出现，空会话（点击新建/草稿态）不单独展示余量 pill。

- 形式参考 DSH 的 activity / usage pills：`{turns} 轮 {steps} 步 · {tok/s} tok/s` 与 `{tokens} tok · 缓存命中 {percent}%`，分别前置 gauge / database / wallet 图标，使用 `text-ui-sm` 与 `tabular-nums`，桌面/手机布局均保持在输入框下方居中且不产生横向溢出（390px 下 `flex-wrap` 兜底）。
- 会话统计来自权威投影，上下文总量取 `snapshot.usage.contextWindow.usedTokens`，缓存命中率取 `contextWindow.cache.hitRate`；缓存面板的 78% 展示阈值不适用于底部 pill，命中率 0% 也直接显示；缺少缓存数据时仅显示 token 总量。
- 数据来自会话权威投影，不从当前尾部窗口行或滚动加载页面前端估算；翻页、重载、冷恢复后结果稳定。
- 没有可展示步骤或有效上下文用量时隐藏对应分段；activity 与 usage 分段都不可用时整行不占位（余量 pill 也不显示，即使余量来源可用）；只有步数但没有有效速度时仍显示 `轮 / 步`。
- 底部统计行已接管 composer 底部留白：统计行存在时取消 dock 的 `pb-4`，由统计行自身保留 4px 底部间距，避免页面最下方多出一条空白行。

## 非目标

- 不修改缓存命中率与 Provider 余量面板组件本身（只迁移展示宿主）；不修改模型菜单/连接切换语义。
- 不修改任务队列、输入路由、消息发送语义。
- 不把统计写入 local storage 或用户配置。

## 数据与状态所有者

`ProductProjection` 是会话统计的唯一所有者；`ConversationSnapshot.stats` 为 additive optional 字段，`StatePatch` 同步接受 `stats` 键：

```ts
interface ConversationStatsState {
  turns: number; // 可见 Agent 对话轮数
  steps: number; // 主轮模型响应步数
  decodeTokens: number; // 参与速度统计的输出 token 数
  decodeDurationMs: number; // 首内容到请求完成的累计解码时长
  modelDurationMs: number; // 主轮模型请求累计墙钟（additive，default 0）
  ttftMs: number; // 首 token 累计（additive，default 0）
  ttftSteps: number; // 参与 TTFT 平均的请求数（additive，default 0）
  toolDurationMs: number; // 工具执行累计墙钟（additive，default 0）
}
```

规则：

- 轮数：主会话 `TurnStarted` 且 `executionKind !== "controlOnly"`、`inputVisibility !== "model-only"` 时 +1；冷恢复从 active transcript 的真实用户轮统计。
- 步数：主轮 `ModelComplete`（`querySource` 缺省或 `main_turn`）时 +1；冷恢复按 active transcript 中非 summary、非 provider-context-only 的 assistant 消息计数。
- 输出速度：主轮 `ModelNetworkStatus(model_request_completed)` 累加 `usage.outputTokens` 与解码时长；解码时长优先 `durationMs - timeToFirstContentMs`，缺失首字时间时使用 `durationMs`；`decodeDurationMs > 0` 时显示 `decodeTokens / (decodeDurationMs / 1000)`。
- 模型用时：同事件累加 `durationMs`；TTFT 取 `timeToFirstContentMs`（>0 且 ≤ durationMs 才记样本，缺失首字时间不拉低均值）。`ModelNetworkStatus`/`timeToFirstContentMs` 只存于内存 event store，重启即失。
- 工具用时：`ToolCallResult.duration` 累加；与 `onToolCallResult` 同一验收边界——stop 后迟到的 ghost 结果不改变投影也不计入统计（镜像 subagent 事件与 `!isRunning()` 一律跳过）。
- 冷恢复种子：v4 bridge 在持久化消息基础上计算同一组统计，经 `SessionUsageSeed.stats` 注入投影，覆盖合成事件的占位值；后续 live 事件继续累加。时序口径差异（与 live 对比）：模型用时按 `info.time.completed - created`、TTFT 按 `首内容 part start - created`、工具用时按工具 part `time.end - start` 近似推导（压缩前的工具随 summary 排除，与步数同一过滤集）。
- 合成 hydration 事件（`HYDRATION_TRACE_ID`）不参与统计累加，避免与持久化种子重复。

架构投影：

```text
CLI events ──> ProductProjection (stats 唯一所有者) ──> ConversationSnapshot.stats / StatePatch.stats
                                                               |
持久化 transcript ──> SessionUsageSeed.stats (cold seed) ──────+
                                                               v
ConversationComposer ──> ChatSessionStats（输入框下方展示）
                          ├─ activity pill ──> 「会话统计」Popover
                          ├─ usage pill ────> 既有上下文容量面板（受控 open，owner=Composer）
                          └─ quota pill ─────> 余量面板 Popover
                                  （余量配置唯一构建 = V4ComposerToolbar 的
                                    useComposerUsagePanelConfigs，结果经 props 回传 toolbar）
```

余量状态所有者不变：快照/刷新节流归 `useUsageEntitlement`（60s access 窗口 + in-flight 合并 + 轮次完成强制刷新），重置/撒花 UI 状态归 store 化的 `useCodingPlanQuotaResetUi`；余量 pill 只迁移展示宿主与打开时机（hover → 点击），不新增第二份数据状态。

## 验收场景

1. 会话完成一轮且存在模型输出后，输入框下方显示 `1 轮 1 步 · N tok/s`（i18n 文案），并在存在上下文用量时显示 `{tokens} tok · 缓存命中 {percent}%`；命中率为 0% 也显示。
2. 点击 activity pill 弹出会话统计面板并显示模型用时/工具用时（有则显示）/TTFT（有样本才显示）/TPS 行；全部无计时数据时 pill 为静态。
3. 点击 usage pill 打开既有上下文容量面板（内容只含容量/来源占比/缓存命中率，无余量段）；Esc、点击外部或再次点击 pill 关闭。
4. 余量 pill：GLM 显示 `余量 {5h 剩余%}`（缺 5h 回退周档）、Start Plan 显示剩余最低桶、金额类显示 `余额 {amount}`；点击弹出的面板完整呈现原余量组件（含重置/撒花/刷新），上下文容量面板中不再出现余量；无余量来源时 pill 隐藏（onAccess 首查兜底除外，显示 `--`）。
5. 多轮/多步会话随事件更新；未开始时隐藏；冷恢复/刷新后各统计保持一致。空会话（无步数且无有效上下文用量）即使余量来源可用，余量 pill 也隐藏，不渲染统计行。
6. 统计行位于 composer 输入区域下方，与输入框水平居中；390px 宽度下不横向溢出；统计行存在时页面底部不再保留额外的 16px dock 留白。
7. 现有队列/状态胶囊、发送按钮和移动端布局行为不变。
8. 持久化种子和 live 事件不会重复累计；hydration 合成事件不污染统计。
9. 一轮执行完成（`prewarming` / `running` 进入 `completedSuccess` / `completedInterrupted` / `error`）后，输入框下方余量自动静默刷新一次当前 provider 对应的余量来源；未展示余量来源的 provider 不发请求，切换会话、冷恢复初始帧及流式/工具事件不触发。

## 验证

- CLI 投影测试覆盖 live 累加（含模型用时/TTFT/工具用时与 ghost 拒收）、冷恢复 seed 与合成事件跳过。
- UI 浏览器用例覆盖 composer 下方展示、上下文总量/缓存命中格式化（含 0%）、会话统计弹窗、余量 pill 汇总与弹窗、隐藏条件和窄屏布局。
- `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。
