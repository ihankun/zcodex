/* eslint-disable max-lines -- context 面板聚合 Context windows、Coding Plan 和 Start Plan 三段紧耦合展示；后续拆分需要单独梳理弹层状态边界。 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  type CodingPlanResetType,
  type ZCodeContextUsageBreakdownItem,
  type ZCodeProvider,
} from "@zcode/shared";
import type { ConversationStatsState } from "@zcode/shared/zcode-protocol-v4";
import { TID_CHAT_CONTEXT_USAGE_TRIGGER } from "@zcode/shared/test-ids";
import { DatabaseIcon, GaugeIcon, WalletIcon } from "lucide-react";
import {
  Context,
  ContextContentBody,
  ContextContent,
  ContextTrigger,
} from "@/components/ai-elements/context.js";
import { cn } from "@/components/lib/utils.js";
import { Progress } from "@/components/ui/progress.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import { isSettingsTab } from "@/store/tabStore.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { resolveCodingPlanUsageRemainingState } from "@/CodingPlanUsageRemainingPanel.js";
import {
  findCodingPlanQuotaLimit,
  formatQuotaRemainingPercentage,
} from "@/lib/codingPlanQuotaPresentation.js";
import {
  formatProviderBalanceAmount,
  readProviderBalanceWindowLimits,
} from "@/lib/providerBalancePresentation.js";
import { CodingPlanQuotaResetStatusContent } from "@/components/coding-plan-quota-reset/CodingPlanQuotaResetStatus.js";
import { useCodingPlanQuotaResetUi } from "@/hooks/useCodingPlanQuotaResetUi.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  CODING_PLAN_QUOTA_RESET_AUTOMATIC_PROCESSING_MS,
  CODING_PLAN_QUOTA_RESET_TYPES,
  advanceCodingPlanQuotaResetCelebration,
  pruneCodingPlanQuotaResetConfettiArms,
  resolveCodingPlanQuotaResetAutomaticPhase,
  type CodingPlanQuotaResetAutomaticPhase,
  type CodingPlanQuotaResetCelebrationState,
  type CodingPlanQuotaResetUiEntry,
} from "@/lib/codingPlanQuotaResetUi.js";
import {
  ChatCodingPlanUsageRemainingPanel,
  hasChatCodingPlanUsageRemaining,
  type ChatCodingPlanUsageRemainingConfig,
  type CodingPlanQuotaResetAutoConfettiArms,
} from "@/chat-input-toolbar/CodingPlanContextUsage.js";
import { resolveChatCodingPlanResetOpportunityBadge } from "@/chat-input-toolbar/codingPlanResetOpportunityBadge.js";
import {
  ChatProviderBalancePanel,
  hasChatProviderBalance,
  type ChatProviderBalanceConfig,
} from "@/chat-input-toolbar/ProviderBalancePanel.js";
import {
  formatStartPlanRemainingPercentage,
  getVisibleStartPlanLimits,
  resolveLimitRemaining,
  resolveLimitTotal,
} from "@/chat-input-toolbar/StartPlanContextBalance.js";
import {
  ChatStartPlanBalancePanel,
  hasChatStartPlanBalance,
  type ChatStartPlanBalanceConfig,
} from "@/chat-input-toolbar/StartPlanContextBalance.js";
import { runContextPanelActionWithClose } from "@/chat-input-toolbar/contextPanelAction.js";
import { coordinateCodingPlanQuotaResetAutoPlay } from "@/chat-input-toolbar/codingPlanQuotaResetAutoPlay.js";
import { formatCompactTokenNumber } from "@/lib/tokenNumberFormat.js";
import {
  CONTEXT_QUOTA_RESET_URGENT_SECONDS,
  ContextQuotaResetOpportunityReminderContent,
  contextQuotaResetOpportunityDismissalStore,
  resolveContextQuotaResetOpportunityReminder,
  resolveContextQuotaResetOpportunityTriggerTone,
  resolveContextTriggerTooltipKind,
  shouldDismissContextQuotaResetOpportunityReminder,
} from "@/chat-input-toolbar/contextQuotaResetOpportunityReminder.js";

type ContextUsageBreakdownSource = ZCodeContextUsageBreakdownItem["source"];

interface ContextUsageBreakdownSegment {
  chars: number;
  percent: number;
  source: ContextUsageBreakdownSource;
}

const CONTEXT_PROGRESS_TONE_COLORS = [
  "var(--color-usage-chart-1)",
  "color-mix(in oklab, var(--color-usage-chart-1) 78%, var(--color-surface))",
  "color-mix(in oklab, var(--color-usage-chart-1) 58%, var(--color-surface))",
  "color-mix(in oklab, var(--color-usage-chart-1) 42%, var(--color-surface))",
  "color-mix(in oklab, var(--color-usage-chart-1) 28%, var(--color-surface))",
] as const;
const PERCENT_MAX = 100;
const CACHE_HIT_RATE_DISPLAY_THRESHOLD = 0.78;

export function formatContextUsageTokenCount(
  value: number,
  locale: string,
  options: { maximumFractionDigits?: number } = {},
): string {
  return formatCompactTokenNumber(locale, value, options);
}

export function formatContextUsageSummary({
  locale,
  percent,
  size,
  used,
}: {
  locale: string;
  percent: number;
  size: number;
  used: number;
}): string {
  const percentageFormatter = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    style: "percent",
  });
  return `${formatContextUsageTokenCount(used, locale)}/${formatContextUsageTokenCount(
    size,
    locale,
    {
      maximumFractionDigits: 0,
    },
  )} (${percentageFormatter.format(percent)})`;
}

export function formatContextCacheHitRateLabel(
  hitRate: number | null | undefined,
  locale: string,
  options: { showBelowThreshold?: boolean } = {},
): string | null {
  if (hitRate === null || hitRate === undefined || !Number.isFinite(hitRate)) {
    return null;
  }

  // 生产面板只露出明显缓存收益，避免低命中率分散对上下文容量的注意力；
  // 开发环境需要观察 provider 的真实低命中值，因此允许绕过 78% 展示阈值。
  if (
    !options.showBelowThreshold &&
    hitRate < CACHE_HIT_RATE_DISPLAY_THRESHOLD
  ) {
    return null;
  }

  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    style: "percent",
  }).format(Math.max(0, hitRate));
}

function formatSessionStatsTokensPerSecond(
  decodeTokens: number,
  decodeDurationMs: number,
  locale: string,
): string | null {
  if (
    !Number.isFinite(decodeTokens) ||
    decodeTokens < 0 ||
    !Number.isFinite(decodeDurationMs) ||
    decodeDurationMs <= 0
  ) {
    return null;
  }
  const tps = decodeTokens / (decodeDurationMs / 1_000);
  if (!Number.isFinite(tps)) return null;
  const clamped = Math.max(0, tps);
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: clamped >= 10 ? 0 : 1,
  }).format(clamped);
}

/** DSH 同款紧凑时长：< 60s 显示 `3.1 秒`，之后显示 `2 分 42 秒`。 */
function formatSessionStatsDuration(
  durationMs: number,
  intl: ReturnType<typeof useZCodeIntl>["intl"],
  locale: string,
): string {
  const seconds = Math.max(0, durationMs) / 1_000;
  const numberFormatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  if (seconds < 60) {
    return intl.formatMessage(
      { id: "chat.sessionStats.durationSeconds" },
      { seconds: numberFormatter.format(seconds) },
    );
  }
  const whole = Math.round(seconds);
  return intl.formatMessage(
    { id: "chat.sessionStats.durationMinutes" },
    { minutes: Math.floor(whole / 60), seconds: whole % 60 },
  );
}

export interface ChatQuotaPillSummary {
  kind: "percent" | "money";
  /**
   * 展示值：percent → `68%`（无数据 `--`，不猜数值）；money → `¥12.3`（服务端原样金额字符串）。
   */
  value: string;
}

/**
 * 余量 pill 的汇总值唯一计算入口；点击后的完整面板仍由各余量面板组件渲染。
 *
 * 三类来源互斥，按 GLM Coding Plan → Start Plan → 第三方 provider 顺序取第一个可见来源。
 * percent 一律表达“剩余”，与对应面板读数同口径：
 * - GLM：默认只显示 5h 窗口剩余（快照缺 5h 档回退周档，档位未知显示 `--`）。
 * - Start Plan：无聚合额度，取剩余比例最低的额度桶（最保守读数）。
 * - 第三方：与 ProviderBalanceRows 同优先级（窗口余量优先于金额），窗口取 rolling → 周 → 月。
 */
export function resolveChatQuotaPillSummary(params: {
  codingPlanUsageRemaining?: ChatCodingPlanUsageRemainingConfig;
  startPlanBalance?: ChatStartPlanBalanceConfig;
  providerBalance?: ChatProviderBalanceConfig;
  locale: string;
}): ChatQuotaPillSummary | null {
  const codingPlan = params.codingPlanUsageRemaining;
  if (codingPlan && hasChatCodingPlanUsageRemaining(codingPlan)) {
    const visibleSnapshot = resolveCodingPlanUsageRemainingState({
      availableProviders: codingPlan.availableProviders,
      entitlements: codingPlan.entitlements,
      modelProvidersLoading: codingPlan.modelProvidersLoading,
      selectedProviderId: codingPlan.selectedProviderId,
    })?.visibleSnapshot;
    const limits = visibleSnapshot?.quota?.limits;
    const limit =
      findCodingPlanQuotaLimit(limits, "TOKENS_LIMIT", 3, 5) ??
      findCodingPlanQuotaLimit(limits, "TOKENS_LIMIT", 6);
    return { kind: "percent", value: formatQuotaRemainingPercentage(params.locale, limit) };
  }

  const startPlan = params.startPlanBalance;
  if (startPlan && hasChatStartPlanBalance(startPlan)) {
    let minRatio: number | null = null;
    for (const bucket of getVisibleStartPlanLimits(startPlan.snapshot)) {
      const total = resolveLimitTotal(bucket);
      const ratio = total > 0 ? Math.max(0, Math.min(1, resolveLimitRemaining(bucket) / total)) : 0;
      if (minRatio === null || ratio < minRatio) {
        minRatio = ratio;
      }
    }
    return {
      kind: "percent",
      value: minRatio === null ? "--" : formatStartPlanRemainingPercentage(minRatio, params.locale),
    };
  }

  const provider = params.providerBalance;
  if (provider && hasChatProviderBalance(provider)) {
    const windows = readProviderBalanceWindowLimits(provider.snapshot);
    const windowLimit =
      windows.find((limit) => limit.period === "rolling") ??
      windows.find((limit) => limit.period === "weekly") ??
      windows.find((limit) => limit.period === "monthly");
    if (windowLimit) {
      return { kind: "percent", value: formatQuotaRemainingPercentage(params.locale, windowLimit) };
    }
    const balance = provider.snapshot?.balance;
    if (balance?.total) {
      return {
        kind: "money",
        value: formatProviderBalanceAmount(balance.currency, balance.total),
      };
    }
    return { kind: "percent", value: "--" };
  }
  return null;
}

interface ChatSessionStatsDialogRow {
  key: string;
  label: string;
  value: string;
}

// DSH 同款 pill 观感：静态 pill 与按钮 pill 统一 1px/8px 内边距保证居中基线一致；
// 按钮 pill 悬浮/展开时加一圈浅色底（ghost 按钮同款 token），静态 pill 不响应悬浮。
const pillBaseClassName =
  "inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-px text-ui-sm tabular-nums text-foreground-subtle";
const pillButtonClassName = cn(
  pillBaseClassName,
  "cursor-pointer hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground",
);

/** 会话统计弹窗行（DSH 同款）：模型用时 / 工具用时（有则显示）/ TTFT / TPS。 */
function buildSessionStatsDialogRows(
  stats: ConversationStatsState,
  intl: ReturnType<typeof useZCodeIntl>["intl"],
  locale: string,
): ChatSessionStatsDialogRow[] {
  const rows: ChatSessionStatsDialogRow[] = [];
  if (stats.modelDurationMs > 0) {
    rows.push({
      key: "model",
      label: intl.formatMessage({ id: "chat.sessionStats.modelTime" }),
      value: formatSessionStatsDuration(stats.modelDurationMs, intl, locale),
    });
  }
  if (stats.toolDurationMs > 0) {
    rows.push({
      key: "tool",
      label: intl.formatMessage({ id: "chat.sessionStats.toolTime" }),
      value: formatSessionStatsDuration(stats.toolDurationMs, intl, locale),
    });
  }
  if (stats.ttftSteps > 0) {
    rows.push({
      key: "ttft",
      label: intl.formatMessage({ id: "chat.sessionStats.ttft" }),
      value: formatSessionStatsDuration(stats.ttftMs / stats.ttftSteps, intl, locale),
    });
  }
  const tpsLabel = formatSessionStatsTokensPerSecond(
    stats.decodeTokens,
    stats.decodeDurationMs,
    locale,
  );
  if (tpsLabel !== null) {
    rows.push({
      key: "tps",
      label: intl.formatMessage({ id: "chat.sessionStats.speedLabel" }),
      value: intl.formatMessage({ id: "chat.sessionStats.tokensPerSecond" }, { tps: tpsLabel }),
    });
  }
  return rows;
}

/**
 * 输入框下方的会话统计（参考 deepseek-harness activity / usage pills）。
 * 只读展示 ProductProjection 下发的 stats 与当前上下文用量；均无有效数据时不占位。
 * - activity pill：有任一弹窗行（模型/工具用时、TTFT、TPS）时可点击弹出「会话统计」面板。
 * - usage pill：点击打开既有的上下文容量面板（open owner 在 ConversationComposer）。
 * - quotaBalance：余量 pill 槽位（ChatQuotaBalancePill），仅在 activity/usage 至少一段可见时随统计行展示。
 */
export function ChatSessionStats({
  stats,
  contextUsage,
  onOpenContextPanel,
  quotaBalance,
  intl,
  locale,
}: {
  stats: ConversationStatsState | null | undefined;
  contextUsage?: {
    usedTokens: number;
    cache?: { hitRate: number | null } | undefined;
  } | null;
  onOpenContextPanel?: () => void;
  quotaBalance?: ReactNode;
  intl: ReturnType<typeof useZCodeIntl>["intl"];
  locale: string;
}) {
  const [statsDialogOpen, setStatsDialogOpen] = useState(false);

  let countsLabel: string | null = null;
  let activityPill: ReactNode = null;
  if (stats && stats.steps > 0) {
    const countFormatter = new Intl.NumberFormat(locale);
    countsLabel = intl.formatMessage(
      { id: "chat.sessionStats.turnsSteps" },
      {
        turns: countFormatter.format(stats.turns),
        steps: countFormatter.format(stats.steps),
      },
    );
    const tpsLabel = formatSessionStatsTokensPerSecond(
      stats.decodeTokens,
      stats.decodeDurationMs,
      locale,
    );
    const activityLabel =
      tpsLabel === null
        ? countsLabel
        : `${countsLabel} · ${intl.formatMessage(
            { id: "chat.sessionStats.tokensPerSecond" },
            { tps: tpsLabel },
          )}`;
    const dialogRows = buildSessionStatsDialogRows(stats, intl, locale);
    // 没有任何弹窗行时保持静态 pill（DSH 同规则）：不渲染打开空弹窗的按钮。
    if (dialogRows.length > 0) {
      activityPill = (
        <Popover open={statsDialogOpen} onOpenChange={setStatsDialogOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={pillButtonClassName}
              data-composer-stat="activity"
              aria-haspopup="dialog"
              aria-expanded={statsDialogOpen}
              title={activityLabel}
            >
              <GaugeIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{activityLabel}</span>
            </button>
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="center"
            sideOffset={8}
            className="w-72 gap-0 p-3"
            data-testid="composer-session-stats-dialog"
          >
            <div className="mb-2 flex min-w-0 items-center justify-between gap-4 border-b border-border pb-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-ui-sm font-medium text-foreground">
                <GaugeIcon className="size-3.5 shrink-0" aria-hidden="true" />
                {intl.formatMessage({ id: "chat.sessionStats.dialogTitle" })}
              </span>
              <span className="shrink-0 tabular-nums text-ui-sm text-foreground">
                {countsLabel}
              </span>
            </div>
            <dl className="grid gap-1.5">
              {dialogRows.map((row) => (
                <div
                  className="flex min-w-0 items-center justify-between gap-3 text-ui-sm"
                  key={row.key}
                >
                  <dt className="min-w-0 text-foreground-subtle">{row.label}</dt>
                  <dd className="shrink-0 tabular-nums text-foreground">{row.value}</dd>
                </div>
              ))}
            </dl>
          </PopoverContent>
        </Popover>
      );
    } else {
      activityPill = (
        <span className={pillBaseClassName} data-composer-stat="activity" title={activityLabel}>
          <GaugeIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{activityLabel}</span>
        </span>
      );
    }
  }

  const contextTokensLabel =
    contextUsage &&
    Number.isFinite(contextUsage.usedTokens) &&
    contextUsage.usedTokens > 0
      ? intl.formatMessage(
          { id: "chat.sessionStats.tokens" },
          {
            tokens: formatContextUsageTokenCount(contextUsage.usedTokens, locale),
          },
        )
      : null;
  // 底部 pill 常显缓存命中（含 0%），不受上下文面板 78% 展示阈值限制。
  const cacheHitRateLabel = formatContextCacheHitRateLabel(
    contextUsage?.cache?.hitRate,
    locale,
    { showBelowThreshold: true },
  );
  const usageLabel =
    contextTokensLabel === null
      ? null
      : cacheHitRateLabel === null
        ? contextTokensLabel
        : `${contextTokensLabel} · ${intl.formatMessage(
            { id: "chat.sessionStats.cacheHit" },
            { percent: cacheHitRateLabel },
          )}`;
  // 空会话（无步数且无有效上下文用量）整行隐藏，余量 pill 不单独露出，
  // 与 activity/usage pill 同门槛，避免新建对话时只显示「余量」显得突兀。
  if (activityPill === null && usageLabel === null) return null;
  return (
    <div
      data-testid="composer-session-stats"
      className="flex min-w-0 max-w-full flex-wrap items-center justify-center gap-3 gap-y-1 px-3 pt-2 pb-1"
    >
      {activityPill}
      {usageLabel !== null ? (
        <button
          type="button"
          className={pillButtonClassName}
          data-composer-stat="usage"
          onClick={onOpenContextPanel}
          title={usageLabel}
        >
          <DatabaseIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{usageLabel}</span>
        </button>
      ) : null}
      {quotaBalance}
    </div>
  );
}

function getBreakdownToneStyle(index: number): CSSProperties {
  return {
    backgroundColor:
      CONTEXT_PROGRESS_TONE_COLORS[
        Math.min(index, CONTEXT_PROGRESS_TONE_COLORS.length - 1)
      ] ?? CONTEXT_PROGRESS_TONE_COLORS[0],
  };
}

const BREAKDOWN_SOURCE_LABEL_ID: Record<ContextUsageBreakdownSource, string> = {
  messages: "chat.contextUsage.breakdown.messages",
  system_prompt: "chat.contextUsage.breakdown.systemPrompt",
  meta_user_context: "chat.contextUsage.breakdown.metaUserContext",
  skills: "chat.contextUsage.breakdown.skills",
  tool_prompt: "chat.contextUsage.breakdown.toolPrompt",
  system_tool_schemas: "chat.contextUsage.breakdown.systemTools",
  mcp_tool_schemas: "chat.contextUsage.breakdown.mcpTools",
};

const BREAKDOWN_SOURCE_ORDER: Record<ContextUsageBreakdownSource, number> = {
  messages: 0,
  system_prompt: 1,
  meta_user_context: 2,
  skills: 3,
  tool_prompt: 4,
  system_tool_schemas: 5,
  mcp_tool_schemas: 6,
};

export function buildContextUsageBreakdownSegments(
  breakdown: readonly ZCodeContextUsageBreakdownItem[] | undefined,
): ContextUsageBreakdownSegment[] {
  const charsBySource = new Map<ContextUsageBreakdownSource, number>();
  for (const item of breakdown ?? []) {
    if (!Number.isFinite(item.chars) || item.chars <= 0) {
      continue;
    }
    charsBySource.set(
      item.source,
      (charsBySource.get(item.source) ?? 0) + item.chars,
    );
  }

  const totalChars = [...charsBySource.values()].reduce(
    (sum, chars) => sum + chars,
    0,
  );
  if (totalChars <= 0) {
    return [];
  }

  return [...charsBySource.entries()]
    .map(([source, chars]) => ({
      chars,
      percent: chars / totalChars,
      source,
    }))
    .sort(
      (left, right) =>
        right.chars - left.chars ||
        BREAKDOWN_SOURCE_ORDER[left.source] -
          BREAKDOWN_SOURCE_ORDER[right.source],
    );
}

export function buildContextUsageProgressSegments(
  segments: readonly ContextUsageBreakdownSegment[],
) {
  return segments.map((segment, index) => ({
    id: segment.source,
    percent: segment.percent,
    style: getBreakdownToneStyle(index),
  }));
}

export function getRenderableTaskUsage<
  T extends { used: number; size: number },
>(taskUsage: T | null): T | null {
  if (!taskUsage) {
    return null;
  }

  // ZCode Protocol 迁移后会单独补齐真实 contextUsed/contextWindow。
  // used=0 或非法值不代表可展示的上下文占用，避免把初始化/异常兜底渲染成误导性的 0%。
  if (
    !Number.isFinite(taskUsage.used) ||
    !Number.isFinite(taskUsage.size) ||
    taskUsage.used <= 0 ||
    taskUsage.size <= 0
  ) {
    return null;
  }

  return taskUsage;
}

export function getContextCompressionCommand(_provider: ZCodeProvider): string {
  return "/compact";
}

// 自动/运营完成（startedAt 为空）当前生效的 used_at；手动完成不进入触发器交互。
function resolveAutomaticCompletedAt(
  entry: CodingPlanQuotaResetUiEntry | null,
): number | null {
  return entry?.status === "completed" &&
    entry.startedAt === null &&
    entry.observedAt !== null
    ? entry.completedAt
    : null;
}

export function refreshContextUsageOnOpen(
  open: boolean,
  onAccess: (() => Promise<void> | void) | undefined,
): void {
  if (open) {
    void onAccess?.();
  }
}

// MCP 与不足三张的主额度同排；主额度占满三列时才在下一行贯穿，浮层始终保持统一宽度。
const contextPanelWidthClass = "!w-80";

export function ChatContextUsage({
  open,
  onOpenChange,
  taskUsage,
  intl,
  locale,
}: {
  /** 受控 open：工具栏触发器 hover 与输入框下方 usage pill 点击共享同一状态（owner = ConversationComposer）。 */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taskUsage: {
    used: number;
    size: number;
    cache?: { hitRate: number | null };
    breakdown?: ZCodeContextUsageBreakdownItem[];
  } | null;
  intl: ReturnType<typeof useZCodeIntl>["intl"];
  locale: string;
  onSendCompressionCommand?: (command: string) => void;
  compressionDisabled?: boolean;
}) {
  const contextUsageTriggerRef = useRef<HTMLElement | null>(null);
  const renderableTaskUsage = getRenderableTaskUsage(taskUsage);
  // 面板打开时（含 usage pill 远程打开），面板/触发器以外的 pointerdown 直接关闭。
  // HoverCard 自身没有 outside-click 语义：桌面端 hover-out 已覆盖，触摸端此前完全无法点外关闭。
  useEffect(() => {
    if (!open) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (contextUsageTriggerRef.current?.contains(target)) return;
      if (target.closest("[data-chat-context-panel='true']")) return;
      onOpenChange(false);
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
  }, [open, onOpenChange]);

  const numberFormatter = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const contextUsageLabel = useMemo(() => {
    if (!renderableTaskUsage) {
      return null;
    }

    return intl.formatMessage(
      { id: "chat.contextUsage" },
      {
        used: numberFormatter.format(renderableTaskUsage.used),
        total: numberFormatter.format(renderableTaskUsage.size),
      },
    );
  }, [intl, numberFormatter, renderableTaskUsage]);
  const cacheHitRateLabel = useMemo(() => {
    return formatContextCacheHitRateLabel(
      renderableTaskUsage?.cache?.hitRate,
      locale,
      {
        showBelowThreshold: import.meta.env.DEV,
      },
    );
  }, [locale, renderableTaskUsage]);
  const breakdownSegments = useMemo(
    () => buildContextUsageBreakdownSegments(renderableTaskUsage?.breakdown),
    [renderableTaskUsage?.breakdown],
  );
  const progressSegments = useMemo(
    () => buildContextUsageProgressSegments(breakdownSegments),
    [breakdownSegments],
  );
  const percentageFormatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        maximumFractionDigits: 1,
        style: "percent",
      }),
    [locale],
  );

  if (!renderableTaskUsage || !contextUsageLabel) {
    return null;
  }

  const usagePercent = Math.min(
    Math.max(renderableTaskUsage.used / renderableTaskUsage.size, 0),
    1,
  );
  const compactTokenUsageLabel = formatContextUsageSummary({
    locale,
    percent: usagePercent,
    size: renderableTaskUsage.size,
    used: renderableTaskUsage.used,
  });
  const triggerLabel = contextUsageLabel;
  const contextUsedTokens = renderableTaskUsage.used;
  const contextMaxTokens = renderableTaskUsage.size;

  return (
    <Context
      usedTokens={contextUsedTokens}
      maxTokens={contextMaxTokens}
      open={open}
      onOpenChange={onOpenChange}
    >
      {/* Bugfix：span 承载 asChild 锚点（原重置提醒 tooltip 已随余量段迁至余量 pill），
          内部 ContextTrigger 仍作为 HoverCard 触发器，避免两个 Radix 浮层在同一 DOM 上叠加 ref。 */}
      <span className="inline-flex shrink-0">
        <ContextTrigger
          aria-label={triggerLabel}
          className="text-foreground-subtle"
          data-chat-toolbar-popover-trigger="true"
          data-testid={TID_CHAT_CONTEXT_USAGE_TRIGGER}
          onPointerDown={(event) => {
            // Radix HoverCard 会在 touchstart 中阻止后续 click，手机端无法打开面板；
            // 在触摸 pointerdown 阶段先打开，桌面端继续保持原有 hover/focus 语义。
            if (
              !event.defaultPrevented &&
              event.pointerType === "touch" &&
              typeof window !== "undefined" &&
              window.matchMedia?.("(hover: none)").matches
            ) {
              // 统一走受控 open handler，确保触摸打开也会触发宿主的开关链路。
              if (!open) {
                onOpenChange(true);
              }
            }
          }}
        />
      </span>
      <ContextContent
        className={cn(contextPanelWidthClass, "!rounded-xl !shadow-md")}
        data-chat-context-panel="true"
        side="top"
        sideOffset={2}
      >
        <ContextContentBody className="space-y-3">
          {/* Bugfix: 默认 ai-elements Header 会硬编码标题并把摘要拆到独立头部。
          工具栏上下文 hover 只需要一块紧凑信息面板，摘要和明细统一放在 body 里。 */}
          {renderableTaskUsage && compactTokenUsageLabel ? (
            <div className="space-y-2">
              <div className="flex min-w-0 mb-3 items-center gap-3">
                <span className="shrink-0 text-ui-base font-medium text-foreground">
                  {intl.formatMessage({ id: "chat.contextUsage.title" })}
                </span>
                <span className="ml-auto shrink-0 text-right font-mono text-ui-sm text-foreground-subtle">
                  {compactTokenUsageLabel}
                </span>
              </div>
              <Progress
                className="h-2 bg-surface"
                indicatorClassName="min-w-2"
                segments={progressSegments}
                value={usagePercent * PERCENT_MAX}
              />
            </div>
          ) : null}
          {renderableTaskUsage &&
          (breakdownSegments.length > 0 || cacheHitRateLabel) ? (
            <>
              {breakdownSegments.length > 0 ? (
                <div
                  aria-label={intl.formatMessage({
                    id: "chat.contextUsage.breakdown",
                  })}
                  className="space-y-1.5"
                >
                  <div className="grid gap-1.5">
                    {breakdownSegments.map((segment, index) => (
                      <div
                        className="flex min-w-0 items-center gap-2 text-ui-sm"
                        key={segment.source}
                      >
                        <span
                          aria-hidden="true"
                          className="size-2 shrink-0 rounded-sm border border-border"
                          style={getBreakdownToneStyle(index)}
                        />
                        <span className="min-w-0 truncate text-foreground-subtle">
                          {intl.formatMessage({
                            id: BREAKDOWN_SOURCE_LABEL_ID[segment.source],
                          })}
                        </span>
                        {/* Bugfix: breakdown 行只展示占比，分项 token 数会和顶部总量口径混在一起造成误读。 */}
                        <span className="ml-auto min-w-10 shrink-0 text-right font-mono text-ui-sm tabular-nums text-foreground">
                          {percentageFormatter.format(segment.percent)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
              {cacheHitRateLabel ? (
                <div
                  className={cn(
                    "flex items-center justify-between gap-3 text-ui-sm",
                    breakdownSegments.length > 0 &&
                      "border-t border-border pt-3",
                  )}
                >
                  <span className="text-foreground-subtle">
                    {intl.formatMessage({
                      id: "chat.contextUsage.cacheHitRate",
                    })}
                  </span>
                  <span className="font-mono text-ui-sm text-foreground">
                    {cacheHitRateLabel}
                  </span>
                </div>
              ) : null}
            </>
          ) : null}
        </ContextContentBody>
      </ContextContent>
    </Context>
  );
}

/**
 * 输入框下方统计行的余量 pill（GLM Coding Plan / Start Plan / 第三方 provider 余额，互斥）。
 *
 * 余量段从上下文容量面板独立出来后的唯一宿主：pill 只读汇总（resolveChatQuotaPillSummary），
 * 点击弹出完整余量面板（原 Context 面板的三段组件原样复用）。重置提醒 tooltip/tone、
 * 重置弹窗开关状态与自动撒花状态随余量 UI 一起迁移到这里；useCodingPlanQuotaResetUi 是
 * store 化状态（按 sourceKey 共享 in-flight），此处实例化不会产生第二份请求。
 */
export function ChatQuotaBalancePill({
  codingPlanUsageRemaining,
  startPlanBalance,
  providerBalance,
  intl,
  locale,
}: {
  codingPlanUsageRemaining?: ChatCodingPlanUsageRemainingConfig;
  startPlanBalance?: ChatStartPlanBalanceConfig;
  /** 第三方 provider（DeepSeek / OpenCode Go）的余量段；与 GLM 的两段并列、互斥。 */
  providerBalance?: ChatProviderBalanceConfig;
  intl: ReturnType<typeof useZCodeIntl>["intl"];
  locale: string;
}) {
  // Tooltip Portal 位于 body，工作区的 opacity/inert 隐藏不了它；必须跟随设置标签的可见性。
  const isWorkspaceVisible = useOptionalTabStore((state) =>
    !state.tabs.some((tab) => tab.id === state.activeTabId && isSettingsTab(tab)),
  );
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelAccessRefreshing, setPanelAccessRefreshing] = useState(false);
  const [quotaResetDialogOpen, setQuotaResetDialogOpen] = useState(false);
  const quotaResetDialogOpenRef = useRef(false);
  const quotaPillTriggerRef = useRef<HTMLElement | null>(null);
  const panelAccessRefreshSeqRef = useRef(0);
  const handlePanelOpenChange = useCallback(
    (open: boolean) => {
      // Dialog 打开后会把焦点移出 Popover，Radix 随即请求关闭 Popover；
      // 若此时卸载内容，Portal 中的重置弹框也会一起消失，因此弹框存活期间必须拒绝关闭。
      if (!open && quotaResetDialogOpenRef.current) {
        return;
      }
      setPanelOpen(open);
      // 打开面板的刷新入口不能只认 Coding Plan 的 onAccess：Start Plan（今日余额）与
      // Coding Plan 连接方式互斥，start plan 用户打开面板时整条刷新链路都不触发，余额只能被动等
      // 设置页/侧栏刷新。改为各段配置任一提供 onAccess 即发起本次静默 access 刷新（互斥下实际只有一个存在）。
      const accessRefresh =
        codingPlanUsageRemaining?.onAccess ??
        startPlanBalance?.onAccess ??
        providerBalance?.onAccess;
      if (!open || !accessRefresh) {
        return;
      }
      // silent access refresh 有缓存快照时不会把 entitlement.loading 置 true。
      // 面板内的刷新图标必须跟随本次打开触发的远端 promise，而不是只看快照 loading。
      const refreshSeq = panelAccessRefreshSeqRef.current + 1;
      panelAccessRefreshSeqRef.current = refreshSeq;
      setPanelAccessRefreshing(true);
      Promise.resolve(accessRefresh()).finally(() => {
        if (panelAccessRefreshSeqRef.current === refreshSeq) {
          setPanelAccessRefreshing(false);
        }
      });
    },
    [codingPlanUsageRemaining?.onAccess, providerBalance?.onAccess, startPlanBalance?.onAccess],
  );
  const handleQuotaResetDialogOpenChange = useCallback((open: boolean) => {
    quotaResetDialogOpenRef.current = open;
    setQuotaResetDialogOpen(open);
    if (!open) {
      setPanelOpen(false);
    }
  }, []);

  const codingPlanUsageRemainingWithClose = useMemo<
    ChatCodingPlanUsageRemainingConfig | undefined
  >(() => {
    if (!codingPlanUsageRemaining) {
      return undefined;
    }
    const base = {
      ...codingPlanUsageRemaining,
      refreshing: panelAccessRefreshing || codingPlanUsageRemaining.refreshing === true,
    };
    if (!codingPlanUsageRemaining.onUsageClick) {
      return base;
    }

    return {
      ...base,
      onUsageClick: () =>
        runContextPanelActionWithClose({
          action: codingPlanUsageRemaining.onUsageClick,
          close: () => setPanelOpen(false),
        }),
    };
  }, [codingPlanUsageRemaining, panelAccessRefreshing]);
  const startPlanBalanceWithClose = useMemo<ChatStartPlanBalanceConfig | undefined>(() => {
    if (!startPlanBalance) {
      return undefined;
    }
    const base: ChatStartPlanBalanceConfig = {
      ...startPlanBalance,
      // 静默 access 刷新不置 entitlement.loading，今日余额标题旁 spinner 需要跟随
      // 本次打开触发的 promise（panelAccessRefreshing），语义对齐 Coding Plan 段的 refreshing。
      refreshing: panelAccessRefreshing || startPlanBalance.refreshing === true,
    };
    if (!startPlanBalance.onUpgradeClick) {
      return base;
    }

    return {
      ...base,
      onUpgradeClick: () => {
        // Popover 内按钮点击不会像外部 hover leave 一样自动关闭面板。
        // 升级入口会切到设置页，必须先收起余量面板，避免旧浮层残留在新页面上。
        setPanelOpen(false);
        startPlanBalance.onUpgradeClick?.();
      },
    };
  }, [startPlanBalance, panelAccessRefreshing]);
  const hasCodingPlanUsageRemaining = codingPlanUsageRemainingWithClose
    ? hasChatCodingPlanUsageRemaining(codingPlanUsageRemainingWithClose)
    : false;
  const hasStartPlanBalance = hasChatStartPlanBalance(startPlanBalanceWithClose);

  // 自动重置：触发器和面板复用同一完整 Personal/Team scope；共享 in-flight 避免重复请求。
  const resetCodingPlanState = useMemo(
    () =>
      codingPlanUsageRemainingWithClose
        ? resolveCodingPlanUsageRemainingState(codingPlanUsageRemainingWithClose)
        : null,
    [codingPlanUsageRemainingWithClose],
  );
  const resetSourceKey = resetCodingPlanState?.displayedProviderId ?? null;
  const resetUi = useCodingPlanQuotaResetUi({
    sourceKey: resetSourceKey,
    preferredProviderId: resetCodingPlanState?.displayedEntitlement?.providerId,
    accountAccess: resetCodingPlanState?.displayedEntitlement?.accountAccess,
    onEntitlementRefresh: codingPlanUsageRemainingWithClose?.onEntitlementRefresh,
  });
  const opportunityBadge = resolveChatCodingPlanResetOpportunityBadge(resetCodingPlanState, resetUi);
  const [opportunityNow, setOpportunityNow] = useState(() => Date.now());
  const opportunityDismissal = useSyncExternalStore(
    contextQuotaResetOpportunityDismissalStore.subscribe,
    contextQuotaResetOpportunityDismissalStore.getSnapshot,
    contextQuotaResetOpportunityDismissalStore.getSnapshot,
  );
  useEffect(() => {
    const now = Date.now();
    if (
      !opportunityBadge.visible ||
      opportunityBadge.expiresAt === null ||
      opportunityBadge.expiresAt <= now
    ) {
      return;
    }
    setOpportunityNow(now);
    let countdownTimer: number | undefined;
    let urgentThresholdTimer: number | undefined;
    const startUrgentCountdown = () => {
      const update = () => {
        const currentNow = Date.now();
        setOpportunityNow(currentNow);
        const expired = (opportunityBadge.expiresAt ?? 0) <= currentNow;
        if (expired && countdownTimer !== undefined) {
          window.clearInterval(countdownTimer);
          countdownTimer = undefined;
        }
        return expired;
      };
      if (!update()) {
        countdownTimer = window.setInterval(update, 1_000);
      }
    };
    const untilUrgent =
      opportunityBadge.expiresAt -
      now -
      CONTEXT_QUOTA_RESET_URGENT_SECONDS * 1_000;
    if (untilUrgent <= 0) {
      startUrgentCountdown();
    } else {
      urgentThresholdTimer = window.setTimeout(startUrgentCountdown, untilUrgent);
    }
    return () => {
      if (countdownTimer !== undefined) window.clearInterval(countdownTimer);
      if (urgentThresholdTimer !== undefined)
        window.clearTimeout(urgentThresholdTimer);
    };
  }, [opportunityBadge.expiresAt, opportunityBadge.visible, resetSourceKey]);
  const opportunityReminder = resolveContextQuotaResetOpportunityReminder({
    dismissal: opportunityDismissal,
    now: opportunityNow,
    opportunity: { ...opportunityBadge, sourceKey: resetSourceKey },
  });
  const opportunityTriggerTone = resolveContextQuotaResetOpportunityTriggerTone({
    now: opportunityNow,
    opportunity: { ...opportunityBadge, sourceKey: resetSourceKey },
  });
  const dismissOpportunityReminder = useCallback(() => {
    if (!opportunityReminder) return;
    contextQuotaResetOpportunityDismissalStore.dismiss(opportunityReminder);
  }, [opportunityReminder?.opportunityKey, opportunityReminder?.phase]);
  useEffect(() => {
    // 设置覆盖层保留工作区挂载；后台监听不能把设置页点击算作提醒已读。
    if (!isWorkspaceVisible || !opportunityReminder || panelOpen) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (
        shouldDismissContextQuotaResetOpportunityReminder(
          event.target,
          quotaPillTriggerRef.current,
        )
      ) {
        dismissOpportunityReminder();
      }
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
  }, [
    isWorkspaceVisible,
    panelOpen,
    dismissOpportunityReminder,
    opportunityReminder?.opportunityKey,
    opportunityReminder?.phase,
  ]);
  // 两类重置各自维护撒花轨迹，避免一类完成压制另一类的触发器动效。
  const resetCelebrationStateByTypeRef = useRef<
    Record<CodingPlanResetType, CodingPlanQuotaResetCelebrationState | null>
  >({ FIVE_HOUR: null, WEEK: null });
  const fiveHourEntry = resetUi.entry;
  const weekEntry = resetUi.week.entry;
  // 自动/运营完成（startedAt 为空）只是播放候选；status 入口不能直接驱动 Tooltip/撒花。
  const automaticCompletionCandidateByType = useMemo<
    Record<CodingPlanResetType, number | null>
  >(
    () => ({
      FIVE_HOUR: resolveAutomaticCompletedAt(fiveHourEntry),
      WEEK: resolveAutomaticCompletedAt(weekEntry),
    }),
    [fiveHourEntry, weekEntry],
  );
  const [claimedAutomaticCompletion, setClaimedAutomaticCompletion] = useState<{
    sourceKey: string | null;
    completedAtByType: CodingPlanQuotaResetAutoConfettiArms;
  }>({
    sourceKey: null,
    completedAtByType: { FIVE_HOUR: null, WEEK: null },
  });
  const claimedAutomaticCompletionRef = useRef(claimedAutomaticCompletion);
  claimedAutomaticCompletionRef.current = claimedAutomaticCompletion;
  const latestAutomaticCompletionCandidateRef = useRef({
    sourceKey: resetSourceKey,
    completedAtByType: automaticCompletionCandidateByType,
  });
  latestAutomaticCompletionCandidateRef.current = {
    sourceKey: resetSourceKey,
    completedAtByType: automaticCompletionCandidateByType,
  };
  const [autoPlayReservationRetryTick, setAutoPlayReservationRetryTick] = useState(0);

  // Main 返回 claim winner 前 pill 面板可能已经卸载或切换 source。现在先获取带 token
  // 的临时 reservation，只有组件与候选仍有效且即将展示时才 commit played；失效 winner release，
  // busy loser 保留 observedAt，等待真实 played 广播或 reservation 释放后重试。
  useEffect(() => {
    let active = true;
    const retryTimers: Array<ReturnType<typeof setTimeout>> = [];
    const previous = claimedAutomaticCompletionRef.current;
    const sameSource = previous.sourceKey === resetSourceKey;
    const synchronized = {
      sourceKey: resetSourceKey,
      completedAtByType: {
        FIVE_HOUR:
          sameSource &&
          previous.completedAtByType.FIVE_HOUR ===
            automaticCompletionCandidateByType.FIVE_HOUR
            ? previous.completedAtByType.FIVE_HOUR
            : null,
        WEEK:
          sameSource &&
          previous.completedAtByType.WEEK === automaticCompletionCandidateByType.WEEK
            ? previous.completedAtByType.WEEK
            : null,
      },
    };
    if (
      previous.sourceKey !== synchronized.sourceKey ||
      previous.completedAtByType.FIVE_HOUR !==
        synchronized.completedAtByType.FIVE_HOUR ||
      previous.completedAtByType.WEEK !== synchronized.completedAtByType.WEEK
    ) {
      claimedAutomaticCompletionRef.current = synchronized;
      setClaimedAutomaticCompletion(synchronized);
    }

    for (const resetType of CODING_PLAN_QUOTA_RESET_TYPES) {
      const completedAt = automaticCompletionCandidateByType[resetType];
      if (
        completedAt === null ||
        synchronized.completedAtByType[resetType] === completedAt
      ) {
        continue;
      }
      void coordinateCodingPlanQuotaResetAutoPlay({
        reserve: () =>
          resetUi.reserveAutomaticCompletion(resetType, completedAt),
        isCurrent: () => {
          const latest = latestAutomaticCompletionCandidateRef.current;
          return (
            active &&
            latest.sourceKey === resetSourceKey &&
            latest.completedAtByType[resetType] === completedAt
          );
        },
        commit: resetUi.commitAutomaticCompletion,
        release: resetUi.releaseAutomaticCompletion,
        onCommitted: () => {
          const current = claimedAutomaticCompletionRef.current;
          const completedAtByType =
            current.sourceKey === resetSourceKey
              ? current.completedAtByType
              : { FIVE_HOUR: null, WEEK: null };
          if (completedAtByType[resetType] === completedAt) {
            return;
          }
          const next = {
            sourceKey: resetSourceKey,
            completedAtByType: {
              ...completedAtByType,
              [resetType]: completedAt,
            },
          };
          claimedAutomaticCompletionRef.current = next;
          setClaimedAutomaticCompletion(next);
        },
      }).then((result) => {
        if (result.status !== "retry" || !active) {
          return;
        }
        const latest = latestAutomaticCompletionCandidateRef.current;
        if (
          latest.sourceKey !== resetSourceKey ||
          latest.completedAtByType[resetType] !== completedAt
        ) {
          return;
        }
        retryTimers.push(
          setTimeout(() => {
            if (active) {
              setAutoPlayReservationRetryTick((tick) => tick + 1);
            }
          }, result.retryAfterMs),
        );
      });
    }

    return () => {
      active = false;
      for (const timer of retryTimers) {
        clearTimeout(timer);
      }
    };
  }, [
    automaticCompletionCandidateByType.FIVE_HOUR,
    automaticCompletionCandidateByType.WEEK,
    autoPlayReservationRetryTick,
    resetSourceKey,
    resetUi.commitAutomaticCompletion,
    resetUi.releaseAutomaticCompletion,
    resetUi.reserveAutomaticCompletion,
  ]);

  // Tooltip/撒花只消费本 pill 已经 claim 成功且仍对应当前候选的 used_at。
  const automaticCompletedAtByType = useMemo<Record<CodingPlanResetType, number | null>>(() => {
    if (claimedAutomaticCompletion.sourceKey !== resetSourceKey) {
      return { FIVE_HOUR: null, WEEK: null };
    }
    return {
      FIVE_HOUR:
        claimedAutomaticCompletion.completedAtByType.FIVE_HOUR ===
        automaticCompletionCandidateByType.FIVE_HOUR
          ? claimedAutomaticCompletion.completedAtByType.FIVE_HOUR
          : null,
      WEEK:
        claimedAutomaticCompletion.completedAtByType.WEEK ===
        automaticCompletionCandidateByType.WEEK
          ? claimedAutomaticCompletion.completedAtByType.WEEK
          : null,
    };
  }, [
    automaticCompletionCandidateByType.FIVE_HOUR,
    automaticCompletionCandidateByType.WEEK,
    claimedAutomaticCompletion,
    resetSourceKey,
  ]);
  const [resetTooltipNow, setResetTooltipNow] = useState(() => Date.now());
  // 已被 hover 收起的自动完成 used_at(按类型记录)；新的自动完成 used_at 不同会自动重新展示,
  // 因此某一类型完成时无需清空另一类型的收起状态。
  const [resetTooltipDismissed, setResetTooltipDismissed] =
    useState<CodingPlanQuotaResetAutoConfettiArms>({
      FIVE_HOUR: null,
      WEEK: null,
    });
  // 待补播撒花的自动完成 used_at(按类型记录)；打开余量面板后由对应额度条从同一位置补播撒花。
  const [armedAutoConfetti, setArmedAutoConfetti] = useState<CodingPlanQuotaResetAutoConfettiArms>({
    FIVE_HOUR: null,
    WEEK: null,
  });
  const isTypeDismissed = useCallback(
    (resetType: CodingPlanResetType): boolean => {
      const completedAt = automaticCompletedAtByType[resetType];
      return (
        completedAt !== null && resetTooltipDismissed[resetType] === completedAt
      );
    },
    [automaticCompletedAtByType, resetTooltipDismissed],
  );
  const phaseByType = useMemo<Record<CodingPlanResetType, CodingPlanQuotaResetAutomaticPhase | null>>(
    () => ({
      FIVE_HOUR:
        automaticCompletedAtByType.FIVE_HOUR === null
          ? null
          : resolveCodingPlanQuotaResetAutomaticPhase(
              fiveHourEntry,
              resetTooltipNow,
              isTypeDismissed("FIVE_HOUR"),
            ),
      WEEK:
        automaticCompletedAtByType.WEEK === null
          ? null
          : resolveCodingPlanQuotaResetAutomaticPhase(
              weekEntry,
              resetTooltipNow,
              isTypeDismissed("WEEK"),
            ),
    }),
    [
      automaticCompletedAtByType.FIVE_HOUR,
      automaticCompletedAtByType.WEEK,
      fiveHourEntry,
      weekEntry,
      resetTooltipNow,
      isTypeDismissed,
    ],
  );
  // 两类同时处于自动提示阶段时，优先展示更晚被观察到的那一类（更贴近“刚刚发生”）。
  const activeResetType = useMemo<CodingPlanResetType | null>(() => {
    const candidates = CODING_PLAN_QUOTA_RESET_TYPES.filter(
      (resetType) => phaseByType[resetType] !== null,
    );
    if (candidates.length === 0) {
      return null;
    }
    return candidates.reduce((chosen, resetType) => {
      const chosenObserved =
        (chosen === "WEEK" ? weekEntry : fiveHourEntry)?.observedAt ?? 0;
      const currentObserved =
        (resetType === "WEEK" ? weekEntry : fiveHourEntry)?.observedAt ?? 0;
      return currentObserved > chosenObserved ? resetType : chosen;
    });
  }, [phaseByType, fiveHourEntry, weekEntry]);
  const resetTooltipPhase = activeResetType ? phaseByType[activeResetType] : null;
  const activeEntry =
    activeResetType === "WEEK"
      ? weekEntry
      : activeResetType === "FIVE_HOUR"
        ? fiveHourEntry
        : null;
  const triggerTooltipKind = resolveContextTriggerTooltipKind(
    resetTooltipPhase,
    opportunityReminder?.phase ?? null,
  );
  // Tooltip Portal 位于 body，工作区的 opacity/inert 隐藏不了它；必须跟随 Root 的设置标签可见性。
  const resetStatusTooltipOpen = isWorkspaceVisible && triggerTooltipKind !== null && !panelOpen;

  // 发现新的自动/运营完成：按类型重新计时合成“正在重置”,并 arm 对应额度条补播撒花。
  // 每类各自记录,一类完成不影响另一类；dismissed 按 used_at 记录,新 used_at 会自动重新展示。
  useEffect(() => {
    const armedByType: Partial<Record<CodingPlanResetType, number>> = {};
    for (const resetType of CODING_PLAN_QUOTA_RESET_TYPES) {
      const entry = resetType === "WEEK" ? weekEntry : fiveHourEntry;
      const automaticCompletedAt = automaticCompletedAtByType[resetType];
      const result = advanceCodingPlanQuotaResetCelebration(
        resetCelebrationStateByTypeRef.current[resetType],
        {
          sourceKey: resetSourceKey,
          completedAt: entry?.completedAt ?? null,
          automaticCompletion: automaticCompletedAt !== null,
        },
      );
      resetCelebrationStateByTypeRef.current[resetType] = result.state;
      if (result.shouldCelebrate && automaticCompletedAt !== null) {
        armedByType[resetType] = automaticCompletedAt;
      }
    }
    if (Object.keys(armedByType).length > 0) {
      setResetTooltipNow(Date.now());
      setArmedAutoConfetti((prev) => ({ ...prev, ...armedByType }));
    }
  }, [automaticCompletedAtByType, fiveHourEntry, weekEntry, resetSourceKey]);

  // 跨窗口"已播"广播会把正在展示的自动完成 observedAt 置空；此时已 arm 的
  // 补播撒花必须同步清除，否则本 pill 打开面板时仍会撒花，违背“多窗口只播一次”。
  useEffect(() => {
    setArmedAutoConfetti((prev) =>
      pruneCodingPlanQuotaResetConfettiArms(prev, automaticCompletedAtByType),
    );
  }, [automaticCompletedAtByType]);

  // 合成“正在重置”阶段到期后切换为“已重置”（随后一直保留直到 hover 收起）。
  useEffect(() => {
    const observedAt = activeEntry?.observedAt ?? null;
    if (resetTooltipPhase !== "processing" || observedAt === null) {
      return;
    }
    const remaining =
      observedAt + CODING_PLAN_QUOTA_RESET_AUTOMATIC_PROCESSING_MS - Date.now();
    const timer = window.setTimeout(() => setResetTooltipNow(Date.now()), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [resetTooltipPhase, activeEntry?.observedAt]);

  // 用户打开余量面板：把当前处于自动提示阶段的**每一类**都标记收起,
  // 交由面板内对应重置项从同一位置补播撒花(两类可能同时处于提示阶段)。
  useEffect(() => {
    if (!panelOpen) {
      return;
    }
    if (opportunityReminder) {
      dismissOpportunityReminder();
    }
    setResetTooltipDismissed((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const resetType of CODING_PLAN_QUOTA_RESET_TYPES) {
        const completedAt = automaticCompletedAtByType[resetType];
        if (
          phaseByType[resetType] !== null &&
          completedAt !== null &&
          next[resetType] !== completedAt
        ) {
          next[resetType] = completedAt;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [
    panelOpen,
    phaseByType,
    automaticCompletedAtByType,
    opportunityReminder?.opportunityKey,
    opportunityReminder?.phase,
    dismissOpportunityReminder,
  ]);

  const handleAutoResetCelebrated = useCallback((completedAt: number) => {
    setArmedAutoConfetti((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const resetType of CODING_PLAN_QUOTA_RESET_TYPES) {
        if (next[resetType] === completedAt) {
          next[resetType] = null;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const summary = resolveChatQuotaPillSummary({
    codingPlanUsageRemaining: codingPlanUsageRemainingWithClose,
    startPlanBalance: startPlanBalanceWithClose,
    providerBalance,
    locale,
  });
  // 汇总分支与各段 has* 可见性一一对应：summary 为 null 即三类来源都不可见，pill 整体隐藏。
  if (summary === null) {
    return null;
  }
  const summaryLabel = intl.formatMessage(
    summary.kind === "money"
      ? { id: "chat.sessionStats.balance" }
      : { id: "chat.sessionStats.quota" },
    summary.kind === "money" ? { amount: summary.value } : { percent: summary.value },
  );

  return (
    <Popover open={panelOpen} onOpenChange={handlePanelOpenChange}>
      <ControlHintTooltip
        className={
          triggerTooltipKind === "reset-status" ? undefined : "bg-background py-0.5 pr-0.5"
        }
        open={resetStatusTooltipOpen}
        side="top"
        standalone
        triggerRef={quotaPillTriggerRef}
        title={
          triggerTooltipKind === "reset-status" && resetTooltipPhase ? (
            <CodingPlanQuotaResetStatusContent
              status={resetTooltipPhase}
              resetType={activeResetType ?? "FIVE_HOUR"}
            />
          ) : opportunityReminder ? (
            <ContextQuotaResetOpportunityReminderContent
              count={opportunityReminder.count}
              intl={intl}
              onDismiss={dismissOpportunityReminder}
              phase={opportunityReminder.phase}
              remainingSeconds={opportunityReminder.remainingSeconds}
            />
          ) : null
        }
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              pillButtonClassName,
              opportunityTriggerTone === "available" && "text-success",
              opportunityTriggerTone === "urgent" && "bg-warning/10 text-warning",
            )}
            data-composer-stat="quota"
            aria-haspopup="dialog"
            aria-expanded={panelOpen}
          >
            <WalletIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{summaryLabel}</span>
          </button>
        </PopoverTrigger>
      </ControlHintTooltip>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        className="w-80 gap-0 space-y-3 p-3"
        data-chat-quota-panel="true"
      >
        {codingPlanUsageRemainingWithClose && hasCodingPlanUsageRemaining ? (
          <ChatCodingPlanUsageRemainingPanel
            autoCelebrateArm={armedAutoConfetti}
            config={codingPlanUsageRemainingWithClose}
            intl={intl}
            locale={locale}
            quotaResetDialogOpen={quotaResetDialogOpen}
            separated={false}
            onAutoCelebrated={handleAutoResetCelebrated}
            onQuotaResetDialogOpenChange={handleQuotaResetDialogOpenChange}
          />
        ) : null}
        {startPlanBalanceWithClose && hasStartPlanBalance ? (
          <ChatStartPlanBalancePanel
            config={startPlanBalanceWithClose}
            intl={intl}
            locale={locale}
            separated={Boolean(hasCodingPlanUsageRemaining)}
          />
        ) : null}
        {providerBalance && hasChatProviderBalance(providerBalance) ? (
          <ChatProviderBalancePanel
            config={providerBalance}
            intl={intl}
            locale={locale}
            separated={Boolean(hasCodingPlanUsageRemaining || hasStartPlanBalance)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
