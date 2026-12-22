/* eslint-disable max-lines -- Model Provider 设置页需要集中编排导航、表单和 OAuth 交互，后续整体拆分时再收敛。 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { marketingNavigation, finishMarketingNavigation } from "@/lib/marketingNavigation.js";
import {
  getProviderFormApiKey,
  type ProviderSettingsFormProvider,
} from "@/lib/providerSettingsFormTypes.js";
import {
  BIGMODEL_PROVIDER_ID,
  BUILTIN_MODEL_PROVIDER_IDS,
  DesktopCommandIds,
  isStartPlanModelProviderId,
  type BuiltinModelProviderId,
  type ModelConnectivityResult,
  type ProviderFamilyConnectionSelection,
  type ProviderFamilyConnectionSelectionSettings,
  type ProviderFamilyDomain,
  type OAuthProviderId,
  type OAuthAccountAvailability,
  type OpenaiAccountMethod,
  isZaiOAuthProvider,
  resolveModelProviderFamilySpecByProviderId,
  resolveProviderFamilyDomainFromOAuthProvider,
  resolveStartPlanFamilyFromOAuthProvider,
  toZhOrEnLocale,
  ZAI_PROVIDER_ID,
} from "@zcode/shared";
import type { ExternalAccountProviderKey } from "@zcode/services";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { CopyIcon, ExternalLinkIcon, LoaderCircleIcon } from "lucide-react";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useModelProviders } from "@/hooks/useModelProviders.js";
import { resolveEntitledAccountProviderAccess } from "@/lib/accountProviderAccess.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeStore } from "@/store/StoreProvider.js";
import { logger } from "@/logger.js";
import {
  PRESET_PROVIDER_SPECS,
  PRESET_SUBSCRIPTION_TIMEOUT_MS,
  BIGMODEL_REGISTRATION_URL,
  type CodingPlanStatus,
  type ModelProviderNavGroup,
} from "./model-provider-section/constants.js";
import { ModelProviderSectionDetail } from "./model-provider-section/Detail.js";
import { ModelProviderSectionLayout } from "./model-provider-section/SectionLayout.js";
import { ProviderTemplatePicker } from "./model-provider-section/ProviderTemplatePicker.js";
import type { CodingPlanLoginOptions } from "./model-provider-section/codingPlanPricingCards.js";
import { useModelProviderNavigation } from "./model-provider-section/useModelProviderNavigation.js";
import { reportPresetSubscriptionSuccess } from "./model-provider-section/oauthActions.js";
import {
  createCodingPlanProviderNodeKey,
  createCustomProviderNodeKey,
  createPresetProviderNodeKey,
} from "./model-provider-section/utils.js";
import {
  confirmAndDeleteModelProvider,
  refreshModelProviderSection,
  refreshProviderPanelAfterAuthChange as refreshModelProviderPanelAfterAuthChange,
} from "./model-provider-section/modelProviderActions.js";
import {
  useCodingPlanAccessRefresh,
  useCodingPlanEntitlements,
} from "./model-provider-section/useCodingPlanEntitlements.js";
import { sortModelProvidersForDisplay } from "@/lib/modelProviderOrdering.js";
import { readCodingPlanPurchaseTokenState } from "@/settings/model-provider-section/codingPlanPurchaseAuth.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { resolveLogoutProviderFamilyDomain } from "@/lib/providerFamilyDomainSettings.js";
import {
  addPendingSettingsSectionListener,
  consumePendingSettingsModelProviderTarget,
  type SettingsModelProviderTarget,
} from "@/lib/settingsNavigation.js";
import { useEnterpriseCodingPlanProducts } from "@/settings/model-provider-section/useEnterpriseCodingPlanProducts.js";
import {
  EXTERNAL_ACCOUNT_FIELDS,
  EXTERNAL_ACCOUNT_PROVIDER_NAMES,
  EXTERNAL_ACCOUNT_SUPPORTS_KEY,
  initialExternalAccountFields,
  normalizeExternalAccountFields,
} from "@/settings/model-provider-section/externalAccountUi.js";

export {
  fuzzyMatch,
  handleEndpointSuggestionPopoverOpenAutoFocus,
  resolveEndpointSuggestionOpenRequest,
} from "./model-provider-section/utils.js";

type CodingPlanConnectionNavItem = Extract<
  ModelProviderNavGroup["items"][number],
  { type: "codingPlan" | "teamPlan" }
>;

export function resolveCodingPlanProviderSyncAttemptKey({
  accountAvailability,
  oauthProviderId,
  providerId,
}: {
  accountAvailability: OAuthAccountAvailability | null;
  oauthProviderId: OAuthProviderId;
  providerId: BuiltinModelProviderId;
}): string | null {
  const family = resolveProviderFamilyDomainFromOAuthProvider(oauthProviderId);
  if (!family || !accountAvailability?.families.includes(family)) return null;
  return `${providerId}:${accountAvailability.userId}:${accountAvailability.sessionRevision}`;
}

export function shouldRetryUnchangedCodingPlanProviderSync({
  attemptKey,
  attemptStatus,
  modeUnchanged,
  selectedKeyUnchanged,
}: {
  attemptKey: string | null;
  attemptStatus: "inFlight" | "succeeded" | "failed" | undefined;
  modeUnchanged: boolean;
  selectedKeyUnchanged: boolean;
}): boolean {
  return modeUnchanged && selectedKeyUnchanged && attemptKey !== null && attemptStatus === "failed";
}

function resolveCodingPlanIntentProviderId(
  target: SettingsModelProviderTarget | undefined,
): BuiltinModelProviderId | null {
  switch (target?.providerId) {
    case BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan:
    case BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan:
    case BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan:
    case BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan:
    case BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan:
    case BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan:
      return target.providerId;
    default:
      return null;
  }
}

function shouldRefreshCodingPlanEntitlementsAfterSave(
  previousProvider: ProviderSettingsFormProvider | undefined,
  nextProvider: ProviderSettingsFormProvider,
): boolean {
  const isCodingPlanProvider =
    nextProvider.providerId === BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan ||
    nextProvider.providerId === BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan ||
    nextProvider.providerId === BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan ||
    nextProvider.providerId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan ||
    nextProvider.providerId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan ||
    nextProvider.providerId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan;
  if (!isCodingPlanProvider) {
    return false;
  }

  // 只比较手工 Key 配置；OAuth account access 不读取旧 Key，由账号/权益事件刷新。
  // Bugfix: enabled/name/models 这类 UI 配置不会改变权益查询凭据。
  // 之前保存任意 Coding Plan 字段都会刷新状态，导致侧栏短暂进入 loading 并冲掉当前选中。
  return (
    (previousProvider ? getProviderFormApiKey(previousProvider).trim() : "") !==
    getProviderFormApiKey(nextProvider).trim()
  );
}

function resolveBuiltinPresetOAuthProvider(
  presetId: BuiltinModelProviderId,
): OAuthProviderId | null {
  if (
    presetId === BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan ||
    presetId === BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan ||
    presetId === BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan
  ) {
    return ZAI_PROVIDER_ID;
  }
  if (
    presetId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan ||
    presetId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan ||
    presetId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan
  ) {
    return BIGMODEL_PROVIDER_ID;
  }
  return null;
}

// 智谱品牌入口只在对应族真正可用（已连接账号）时才默认展示；
// 未连接时不占侧栏，用户可在“添加供应商”里主动展开，连接后常驻。
// 注意：不能改用上游的 providerFamilyDomain / availableFamilies 判定——前者只表示当前账号区域，
// 未连接时也会命中，会让 BigModel / Start Plan 重新常驻侧栏（2.3.5）。
function isPresetProviderConnected(
  presetId: BuiltinModelProviderId,
  provider: ProviderSettingsFormProvider | null,
): boolean {
  const presetOAuthProvider = resolveBuiltinPresetOAuthProvider(presetId);
  if (!presetOAuthProvider) {
    return true;
  }
  return provider?.accountState?.availability === "available";
}

function clearPendingProviderFamilyConnectionSelection(
  selections: ProviderFamilyConnectionSelectionSettings,
  familyId: ProviderFamilyDomain,
  selection: ProviderFamilyConnectionSelection,
): ProviderFamilyConnectionSelectionSettings {
  if (JSON.stringify(selections[familyId]) !== JSON.stringify(selection)) {
    return selections;
  }
  const { [familyId]: _removed, ...rest } = selections;
  return rest;
}

function resolveProviderFamilySideNodeKey(providerId: BuiltinModelProviderId): string | null {
  if (isStartPlanModelProviderId(providerId)) return createCodingPlanProviderNodeKey(providerId);
  const familySpec = resolveModelProviderFamilySpecByProviderId(providerId);
  return familySpec ? createPresetProviderNodeKey(familySpec.startPlanProviderId) : null;
}

function resolveConnectionSelectionForNavItem(
  item: Extract<
    ModelProviderNavGroup["items"][number],
    { type: "preset" | "codingPlan" | "teamPlan" }
  >,
): ProviderFamilyConnectionSelection | null {
  if (item.type === "preset") return null;
  if (item.type === "teamPlan") {
    const productId = item.currentProductId?.trim() ?? "";
    const organizationId = item.organizationId?.trim() ?? "";
    const projectId = item.projectId?.trim() ?? "";
    return productId && organizationId && projectId
      ? { kind: "team-coding-plan", productId, organizationId, projectId }
      : null;
  }
  return isStartPlanModelProviderId(item.presetId) ? null : { kind: "individual-coding-plan" };
}

export function resolveModelProviderSideSelectionKey(
  item: ModelProviderNavGroup["items"][number],
): string {
  if (item.type !== "preset" && item.type !== "codingPlan" && item.type !== "teamPlan") {
    return item.key;
  }
  if (
    item.type === "preset" ||
    (item.type === "codingPlan" && isStartPlanModelProviderId(item.presetId))
  )
    return item.key;
  return resolveProviderFamilySideNodeKey(item.presetId) ?? item.key;
}

/**
 * 模型 Provider 设置只由 SettingsPage 注入 Local Host；这里不接收 workspaceIdentity，
 * 防止远程 workspace 误将 Provider Settings 的读写路由到远端 Environment。
 */
export function ModelProviderSection({
  workspacePath = "",
  connectivityWorkspacePath,
  connectivityWorkspaceRequired = false,
  pendingModelProviderTarget,
  onConsumePendingModelProviderTarget,
}: {
  workspacePath?: string;
  connectivityWorkspacePath?: string;
  connectivityWorkspaceRequired?: boolean;
  pendingModelProviderTarget?: SettingsModelProviderTarget;
  onConsumePendingModelProviderTarget?: () => void;
} = {}) {
  const { intl, locale } = useZCodeIntl();
  const confirmDialog = useConfirmDialog();
  const platform = usePlatform();
  const { modelSelectionService, oauthService } = useServices();
  const {
    modelProviders,
    providerTemplates,
    displayOrder,
    loading,
    loadError,
    reload,
    refreshing: modelProvidersRefreshing,
    refresh,
    saveProvider,
    createPersonalProvider,
    addPersonalModel,
    savePersonalModelDraft,
    setPersonalModelEnabled,
    deletePersonalModel,
    deleteProvider,
    reorderProviderModels,
    saveDisplayOrder,
    reorderableProviderIds,
    testModelConnectivity,
    providerSettingsView,
  } = useModelProviders({
    workspacePath,
    connectivityWorkspacePath,
    connectivityWorkspaceRequired,
    connectivityUnavailableMessage: intl.formatMessage({
      id: "settings.modelProvider.testModel.localWorkspaceUnavailable",
    }),
  });
  const entitledAccountProviderIds = useMemo<ReadonlySet<string>>(() => {
    return new Set(
      (providerSettingsView?.providers ?? [])
        .filter(
          (provider) =>
            provider.effectiveConfig.access?.type === "zhipu-account" &&
            provider.effectiveConfig.access.entitled === true,
        )
        .map((provider) => provider.providerId),
    );
  }, [providerSettingsView]);
  const providerConnectionRefreshSignal = providerSettingsView?.revision;
  const [initialModelProviderTarget] = useState(() => consumePendingSettingsModelProviderTarget());
  const [invalidProviderTarget, setInvalidProviderTarget] = useState(() =>
    Boolean(
      initialModelProviderTarget && !resolveCodingPlanIntentProviderId(initialModelProviderTarget),
    ),
  );
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(() => {
    const providerId = resolveCodingPlanIntentProviderId(initialModelProviderTarget);
    return providerId ? resolveProviderFamilySideNodeKey(providerId) : null;
  });
  const [presetSubscriptionProviderId, setPresetSubscriptionProviderId] =
    useState<BuiltinModelProviderId | null>(null);
  const [codingPlanStatusSyncProviderId, setCodingPlanStatusSyncProviderId] =
    useState<BuiltinModelProviderId | null>(null);
  const [codingPlanDisconnectProviderId, setCodingPlanDisconnectProviderId] =
    useState<BuiltinModelProviderId | null>(null);
  // 死代码清理：refreshToken 只被已下线的原生购买面板消费，这里仅保留 setter 供
  // 登录/解绑后的 refreshCodingPlanProducts 契约调用（保持共享 helper 签名不变）。
  const [, setCodingPlanProductsRefreshToken] = useState(0);
  const [pendingCreatedProviderId, setPendingCreatedProviderId] = useState<string | null>(null);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [creatingProvider, setCreatingProvider] = useState(false);
  const [opencodeLoginOpen, setOpencodeLoginOpen] = useState(false);
  const [deepseekLoginOpen, setDeepseekLoginOpen] = useState(false);
  const [openaiLoginMethod, setOpenaiLoginMethod] = useState<OpenaiAccountMethod | null>(null);
  const [anthropicLoginOpen, setAnthropicLoginOpen] = useState(false);
  const [githubCopilotLoginOpen, setGithubCopilotLoginOpen] = useState(false);
  const [googleAiPlanLoginOpen, setGoogleAiPlanLoginOpen] = useState(false);
  const [externalAccountLogin, setExternalAccountLogin] = useState<ExternalAccountProviderKey | null>(null);
  // 用户在“添加供应商”里主动展开的智谱品牌入口；登录对应族后由 family domain 接管常驻。
  const [revealedPresetIds, setRevealedPresetIds] = useState<ReadonlySet<BuiltinModelProviderId>>(
    () => new Set(),
  );

  useEffect(() => {
    if (
      !pendingCreatedProviderId ||
      !modelProviders.some((provider) => provider.providerId === pendingCreatedProviderId)
    ) {
      return;
    }
    // saveProvider 会先发布共享快照，再异步落盘；React 在高负载下可能先提交
    // selectedNodeKey、后提交 provider 列表。导航校正会把暂时不存在的 custom key 回退，
    // 新 provider 随后出现也不会再自动选中。只在列表事实可见后完成选中与草稿清理。
    setSelectedNodeKey(createCustomProviderNodeKey(pendingCreatedProviderId));
    setPendingCreatedProviderId(null);
  }, [modelProviders, pendingCreatedProviderId]);

  const applyModelProviderTarget = useCallback(
    (target: SettingsModelProviderTarget | undefined) => {
      if (!target) return false;
      const providerId = resolveCodingPlanIntentProviderId(target);
      if (!providerId) {
        // 未知 ID 不能只静默忽略：pending 指令不消费的话，外部输入错误会困住导航。
        // 仅显示错误，保留当前可操作页面和持久连接，后续合法导航/手动选择可恢复。
        logger.warn("[ModelProviderSection] 无法打开目标供应商", { providerId: target.providerId });
        setInvalidProviderTarget(true);
        setTemplatePickerOpen(false);
        return true;
      }

      setInvalidProviderTarget(false);
      setTemplatePickerOpen(false);
      setSelectedNodeKey(resolveProviderFamilySideNodeKey(providerId));
      return true;
    },
    [],
  );

  useEffect(() => {
    if (!pendingModelProviderTarget) {
      return;
    }
    if (applyModelProviderTarget(pendingModelProviderTarget)) {
      onConsumePendingModelProviderTarget?.();
    }
  }, [applyModelProviderTarget, onConsumePendingModelProviderTarget, pendingModelProviderTarget]);

  useEffect(
    () =>
      addPendingSettingsSectionListener((section, detail) => {
        if (section !== "modelProvider") {
          return;
        }
        applyModelProviderTarget(
          detail?.modelProviderId
            ? {
                providerId: detail.modelProviderId,
              }
            : undefined,
        );
      }),
    [applyModelProviderTarget],
  );
  const [accountAvailability, setAccountAvailability] = useState<OAuthAccountAvailability | null>(
    null,
  );
  const activeOAuthProvider = accountAvailability?.loginProvider ?? null;
  const codingPlanPurchaseTokenAuthenticatedByProviderId = useMemo(
    () => readCodingPlanPurchaseTokenState(accountAvailability),
    [accountAvailability],
  );
  const purchaseAuthReadSequence = useRef(0);
  const [pendingConnectionSelections, setPendingConnectionSelections] =
    useState<ProviderFamilyConnectionSelectionSettings>({});
  const presetSubscriptionCompletionProviderIdRef = useRef<BuiltinModelProviderId | null>(null);
  const codingPlanStatusSyncAttemptsRef = useRef(
    new Map<string, "inFlight" | "succeeded" | "failed">(),
  );
  const requestLoginEntry = useZCodeStore((state) => state.requestLoginEntry);
  const setUser = useZCodeStore((state) => state.setUser);
  const oauthError = useZCodeStore((state) => state.oauthError);
  const setOAuthError = useZCodeStore((state) => state.setOAuthError);
  const {
    settings: sharedSettings,
    loading: sharedSettingsLoading,
    error: sharedSettingsError,
    update: updateSharedSettings,
  } = useSettings();
  const authenticatedEnterpriseProducts = useEnterpriseCodingPlanProducts({
    enabled:
      codingPlanPurchaseTokenAuthenticatedByProviderId[
        BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan
      ] === true,
    authenticated: true,
    family: "bigmodel",
  });
  // zai 与 bigmodel Team Plan 对称化。原仅 bigmodel 调 hook，
  // zai 团队订阅永远拉不到、也无法展示对应团队。
  // zai 独立调 hook（zai family 走 zai provider），下游合并两 family 的订阅产品。
  const authenticatedZaiEnterpriseProducts = useEnterpriseCodingPlanProducts({
    enabled:
      codingPlanPurchaseTokenAuthenticatedByProviderId[
        BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan
      ] === true,
    authenticated: true,
    family: "zai",
  });
  const refreshAuthenticatedEnterpriseProducts = useCallback(async () => {
    await Promise.all([
      authenticatedEnterpriseProducts.refresh(),
      authenticatedZaiEnterpriseProducts.refresh(),
    ]);
  }, [authenticatedEnterpriseProducts, authenticatedZaiEnterpriseProducts]);
  const subscribedTeamProducts = useMemo(
    () => [
      ...(authenticatedEnterpriseProducts.snapshot?.productList.filter(
        (product) => product.subscribed === true,
      ) ?? []),
      ...(authenticatedZaiEnterpriseProducts.snapshot?.productList.filter(
        (product) => product.subscribed === true,
      ) ?? []),
    ],
    [
      authenticatedEnterpriseProducts.snapshot?.productList,
      authenticatedZaiEnterpriseProducts.snapshot?.productList,
    ],
  );
  const connectionSelections = sharedSettings?.providerFamilyConnectionSelections ?? {};
  const familyConnectionSettingsFailed = sharedSettingsError !== null && sharedSettings === null;
  const effectiveConnectionSelections = useMemo(
    () => ({
      ...connectionSelections,
      ...pendingConnectionSelections,
    }),
    [connectionSelections, pendingConnectionSelections],
  );
  // 原仅检查 bigmodel selectedKey 是否为 team plan，zai team key
  // 永远不会触发已购团队 fallback（断裂）。改为任一 family 有持久化 team key 即显示。
  const showPurchasedTeamPlanFallback = Boolean(
    effectiveConnectionSelections.bigmodel?.kind === "team-coding-plan" ||
    effectiveConnectionSelections.zai?.kind === "team-coding-plan",
  );
  const effectiveProviderFamilyDomain =
    sharedSettings?.providerFamilyDomain ??
    resolveProviderFamilyDomainFromOAuthProvider(activeOAuthProvider);
  // Start 与 Host 共用登录渠道映射：国内登录（zai_cn）未关联时付费家族为空，Start 仍属于 BigModel。
  const startPlanFamilyDomain =
    sharedSettings?.providerFamilyDomain ??
    resolveStartPlanFamilyFromOAuthProvider(activeOAuthProvider);
  const { entitlements: codingPlanEntitlements, refresh: refreshCodingPlanEntitlements } =
    useCodingPlanEntitlements({
      providerSettingsView,
      connectionSelections: effectiveConnectionSelections,
      suppressProviderFingerprintAutoRefresh: codingPlanStatusSyncProviderId !== null,
    });
  useEffect(() => {
    setPendingConnectionSelections((current) => {
      let next = current;
      for (const [familyId, selection] of Object.entries(current) as Array<
        [ProviderFamilyDomain, ProviderFamilyConnectionSelection]
      >) {
        if (JSON.stringify(connectionSelections[familyId]) !== JSON.stringify(selection)) {
          continue;
        }
        // API Key/Coding Plan tab 点击后 settings 落盘和 hook 刷新是异步的。
        // 等持久化快照真的追上再清 pending，避免旧 mode 把选中项短暂纠偏回去造成闪烁。
        next = clearPendingProviderFamilyConnectionSelection(next, familyId, selection);
      }
      return next;
    });
  }, [connectionSelections]);

  const refreshCodingPlanProducts = useCallback(() => {
    setCodingPlanProductsRefreshToken((current) => current + 1);
  }, []);

  const refreshCodingPlanPurchaseTokenState = useCallback(
    async (
      options: {
        clearUserWhenLoggedOut?: boolean;
        shouldApply?: () => boolean;
      } = {},
    ) => {
      const sequence = ++purchaseAuthReadSequence.current;
      const availability = await oauthService.getAccountAvailability();
      if (
        sequence !== purchaseAuthReadSequence.current ||
        (options.shouldApply && !options.shouldApply())
      )
        return null;
      setAccountAvailability(availability);
      if (!availability.loginProvider && options.clearUserWhenLoggedOut) {
        setUser(null);
        setOAuthError(null);
      }
      return availability.loginProvider;
    },
    [oauthService, setOAuthError, setUser],
  );

  const refreshProviderPanelAfterAuthChange = useCallback(
    async ({
      refreshPlanSnapshots = true,
      refreshReason = "auth",
    }: {
      refreshPlanSnapshots?: boolean;
      refreshReason?: "auth" | "purchase";
    }) => {
      await refreshModelProviderPanelAfterAuthChange({
        refreshModelProviders: refresh,
        refreshCodingPlanEntitlements: () =>
          refreshCodingPlanEntitlements({ force: true, reason: refreshReason }),
        refreshTeamPlanProducts: refreshAuthenticatedEnterpriseProducts,
        refreshCodingPlanProducts,
        refreshPurchaseTokenState: refreshCodingPlanPurchaseTokenState,
        refreshPlanSnapshots,
      });
    },
    [
      refresh,
      refreshAuthenticatedEnterpriseProducts,
      refreshCodingPlanEntitlements,
      refreshCodingPlanProducts,
      refreshCodingPlanPurchaseTokenState,
      refreshModelProviderPanelAfterAuthChange,
    ],
  );

  const syncCodingPlanProviderOnce = useCallback(
    async (
      item: CodingPlanConnectionNavItem,
      options: { userTransition?: boolean; refreshPlanSnapshots?: boolean } = {},
    ) => {
      const attemptKey = resolveCodingPlanProviderSyncAttemptKey({
        accountAvailability,
        oauthProviderId: item.oauthProviderId,
        providerId: item.presetId,
      });
      if (!attemptKey) {
        return;
      }
      if (
        options.userTransition !== true &&
        codingPlanStatusSyncAttemptsRef.current.has(attemptKey)
      ) {
        return;
      }
      codingPlanStatusSyncAttemptsRef.current.set(attemptKey, "inFlight");
      setCodingPlanStatusSyncProviderId(item.presetId);
      try {
        await refreshProviderPanelAfterAuthChange({
          refreshPlanSnapshots: options.refreshPlanSnapshots,
        });
        codingPlanStatusSyncAttemptsRef.current.set(attemptKey, "succeeded");
      } catch (error) {
        // 失败状态必须显式保留。自动水合看到 failed 后不循环重试，
        // 用户再次点击同一连接项时则可以按 failed 状态主动恢复。
        codingPlanStatusSyncAttemptsRef.current.set(attemptKey, "failed");
        throw error;
      } finally {
        setCodingPlanStatusSyncProviderId((current) =>
          current === item.presetId ? null : current,
        );
      }
    },
    [accountAvailability, refreshProviderPanelAfterAuthChange],
  );

  useEffect(() => {
    let disposed = false;

    void refreshCodingPlanPurchaseTokenState({
      shouldApply: () => !disposed,
    });

    return () => {
      disposed = true;
    };
  }, [providerConnectionRefreshSignal, refreshCodingPlanPurchaseTokenState]);

  const presetProviders = useMemo(
    () =>
      PRESET_PROVIDER_SPECS.flatMap((preset) => {
        const provider =
          modelProviders.find((candidate) => candidate.providerId === preset.id) ?? null;
        if (!revealedPresetIds.has(preset.id) && !isPresetProviderConnected(preset.id, provider)) {
          return [];
        }
        return [{ ...preset, provider }];
      }),
    [modelProviders, revealedPresetIds],
  );

  const presetPickerEntries = useMemo(
    () =>
      PRESET_PROVIDER_SPECS.map((preset) => ({
        id: preset.id,
        label: preset.displayName,
        logo: modelProviders.find(
          (provider) =>
            provider.providerId ===
            resolveModelProviderFamilySpecByProviderId(preset.id)?.individualCodingPlanProviderId,
        )?.config.logo,
      })),
    [modelProviders],
  );

  useEffect(() => {
    if (!presetSubscriptionProviderId) {
      return;
    }

    const accountEntitled = Boolean(
      resolveEntitledAccountProviderAccess(providerSettingsView, presetSubscriptionProviderId),
    );
    if (accountEntitled) {
      if (presetSubscriptionCompletionProviderIdRef.current === presetSubscriptionProviderId) {
        return;
      }

      presetSubscriptionCompletionProviderIdRef.current = presetSubscriptionProviderId;
      void (async () => {
        void reportPresetSubscriptionSuccess({
          platform,
          presetId: presetSubscriptionProviderId,
        });
        try {
          // Bugfix: 连接/重新授权成功后账号连接状态会先于本轮权益接口结果就绪。
          // pending 必须等本轮权益刷新完成后再清，否则 Plan Card 会短暂显示旧套餐态或非 loading 状态。
          await refreshProviderPanelAfterAuthChange({});
        } finally {
          presetSubscriptionCompletionProviderIdRef.current = null;
          setCodingPlanStatusSyncProviderId((current) =>
            current === presetSubscriptionProviderId ? null : current,
          );
          setPresetSubscriptionProviderId((current) =>
            current === presetSubscriptionProviderId ? null : current,
          );
        }
      })();
    }
  }, [
    platform,
    presetSubscriptionProviderId,
    providerSettingsView,
    refreshProviderPanelAfterAuthChange,
  ]);

  useEffect(() => {
    if (!presetSubscriptionProviderId) {
      return;
    }

    const timeoutId = setTimeout(() => {
      setCodingPlanStatusSyncProviderId((current) =>
        current === presetSubscriptionProviderId ? null : current,
      );
      setPresetSubscriptionProviderId((current) => {
        if (current !== presetSubscriptionProviderId) {
          return current;
        }
        return null;
      });
    }, PRESET_SUBSCRIPTION_TIMEOUT_MS);

    return () => {
      clearTimeout(timeoutId);
    };
  }, [presetSubscriptionProviderId]);

  const { navigationGroups, navigationItems, selectedNavItem, navigationUnavailable } =
    useModelProviderNavigation({
      presetProviders,
      modelProviders,
      entitledAccountProviderIds,
      modelProvidersLoading: loading,
      displayOrder,
      codingPlanEntitlements,
      subscribedTeamProducts,
      providerFamilyDomain: effectiveProviderFamilyDomain,
      startPlanFamilyDomain,
      availableFamilies: accountAvailability?.families,
      connectionSelections: effectiveConnectionSelections,
      pendingConnectionSelections,
      showPurchasedTeamPlanFallback,
      familyConnectionSettingsLoading: sharedSettingsLoading && sharedSettings === null,
      familyConnectionSettingsFailed,
      selectedNodeKey,
      setSelectedNodeKey,
      intl,
    });
  const selectedPlanAccessKey =
    selectedNavItem?.type === "codingPlan" || selectedNavItem?.type === "teamPlan"
      ? selectedNavItem.key
      : null;
  // 套餐卡每次被用户打开时按需校正；共享 freshness window 保证一分钟内切换返回
  // 不会放大 quota 请求。权益展示更新不等于用户重新打开套餐。
  useCodingPlanAccessRefresh({
    refresh: refreshCodingPlanEntitlements,
    selectedPlanKey: selectedPlanAccessKey,
  });

  useEffect(() => {
    if (selectedNavItem?.type !== "codingPlan" && selectedNavItem?.type !== "teamPlan") {
      return;
    }
    if (
      codingPlanPurchaseTokenAuthenticatedByProviderId[selectedNavItem.presetId] !== true ||
      presetSubscriptionProviderId === selectedNavItem.presetId ||
      codingPlanDisconnectProviderId === selectedNavItem.presetId
    ) {
      return;
    }

    const accountEntitled = selectedNavItem.accountEntitled === true;
    if (accountEntitled) {
      return;
    }

    // 这是首次水合校正，不是由详情 status 驱动的状态机。
    // 同一 provider/OAuth 组合只执行一次，checking 与最终状态来回切换不能重启刷新。
    void syncCodingPlanProviderOnce(selectedNavItem).catch((error) => {
      logger.warn("[ModelProviderSection] 自动同步 Coding Plan provider 失败", {
        providerId: selectedNavItem.presetId,
        error,
      });
    });
  }, [
    codingPlanPurchaseTokenAuthenticatedByProviderId,
    codingPlanDisconnectProviderId,
    presetSubscriptionProviderId,
    selectedNavItem,
    syncCodingPlanProviderOnce,
  ]);

  const handleSave = useCallback(
    async (config: ProviderSettingsFormProvider) => {
      try {
        const previousProvider = modelProviders.find(
          (provider) => provider.providerId === config.providerId,
        );
        // 配置不可执行不是用户退出账号；保存不得顺带清空账号域，否则套餐再选也无法就绪。
        await saveProvider(config);
        if (shouldRefreshCodingPlanEntitlementsAfterSave(previousProvider, config)) {
          refreshCodingPlanEntitlements();
        }
      } catch (error) {
        logger.error("[ModelProviderSection] 保存模型供应商失败", error);
        throw error;
      }
    },
    [modelProviders, refreshCodingPlanEntitlements, saveProvider],
  );

  const handleDelete = useCallback(
    async (provider: ProviderSettingsFormProvider) => {
      await confirmAndDeleteModelProvider({
        provider,
        confirmDialog,
        intl,
        deleteProvider,
      });
    },
    [confirmDialog, deleteProvider, intl],
  );

  const handleOpenApiKeyUrl = useCallback(
    (url: string) => {
      const normalizedUrl = url.trim();
      if (!normalizedUrl) {
        return;
      }
      platform.openExternal(normalizedUrl);
    },
    [platform],
  );

  const handleCodingPlanLogin = useCallback(
    (
      presetId: BuiltinModelProviderId,
      providerId: OAuthProviderId,
      providerName: string,
      status: CodingPlanStatus,
      options?: CodingPlanLoginOptions,
    ) => {
      setPresetSubscriptionProviderId(presetId);
      setCodingPlanStatusSyncProviderId(presetId);
      logger.info("[ModelProviderSection] 请求通过统一登录入口登录并连接 Coding Plan", {
        presetId,
        providerId,
        providerName,
        status,
        forceOAuth: options?.forceOAuth === true,
      });
      void (async () => {
        let availability = accountAvailability;
        const family = resolveProviderFamilyDomainFromOAuthProvider(providerId);
        if (
          options?.forceOAuth !== true &&
          family &&
          !availability?.families.includes(family) &&
          availability?.loginProvider
        ) {
          try {
            availability = await oauthService.refreshAccountProfile();
            setAccountAvailability(availability);
          } catch (error) {
            logger.warn("[ModelProviderSection] 补关联失败，保留当前登录", {
              name: error instanceof Error ? error.name : "unknown",
            });
          }
        }
        if (options?.forceOAuth !== true && family && availability?.families.includes(family)) {
          try {
            await refreshProviderPanelAfterAuthChange({});
          } finally {
            setPresetSubscriptionProviderId((current) => (current === presetId ? null : current));
            setCodingPlanStatusSyncProviderId((current) => (current === presetId ? null : current));
          }
          return;
        }
        const provider = availability?.loginProvider;
        requestLoginEntry(provider && isZaiOAuthProvider(provider) ? provider : undefined);
      })().catch((error) =>
        logger.warn("[ModelProviderSection] 连接套餐失败", {
          name: error instanceof Error ? error.name : "unknown",
        }),
      );
    },
    [accountAvailability, oauthService, refreshProviderPanelAfterAuthChange, requestLoginEntry],
  );

  const handleCodingPlanDisconnect = useCallback(
    async (presetId: BuiltinModelProviderId, providerId: OAuthProviderId, providerName: string) => {
      if (providerId !== BIGMODEL_PROVIDER_ID && providerId !== ZAI_PROVIDER_ID) {
        return;
      }

      setCodingPlanDisconnectProviderId(presetId);
      setCodingPlanStatusSyncProviderId(presetId);
      try {
        logger.info("[ModelProviderSection] 请求解绑 Coding Plan provider", {
          presetId,
          providerId,
          providerName,
        });
        // ZAI/BigModel provider 已恢复为 App 登录镜像。
        // 这里的 Unlink 必须走 provider logout，退出当前 active provider 并触发另一组 provider 恢复 Connect。
        const nextProviderFamilyDomain = resolveLogoutProviderFamilyDomain({
          currentDomain: sharedSettings?.providerFamilyDomain,
        });
        await oauthService.logout();
        // Coding Plan 官网 webview 使用独立持久 partition，provider Unlink 也属于账号边界。
        if (typeof platform.executeDesktopCommand === "function") {
          await platform.executeDesktopCommand(DesktopCommandIds.ClearCodingPlanWebviewStorage);
        }
        await updateSharedSettings({
          providerFamilyDomain: (nextProviderFamilyDomain ?? "") as never,
          providerFamilyDomainUpdatedAt: Date.now(),
          providerFamilyDomainMigrated: true,
        });
        await refreshCodingPlanPurchaseTokenState({ clearUserWhenLoggedOut: true });
        await refresh();
        // 解绑后 batch-preview 的订阅/鉴权态已经失效，套餐卡片内部缓存必须刷新，
        // 否则按钮会继续沿用解绑前的 purchased 或 authenticated 状态。
        refreshCodingPlanProducts();
        // unlink 前的 React 闭包里仍可能保留旧 Start/Coding provider key。
        // 解绑按钮只等待本地 logout 和 provider 列表刷新；权益 hook 会在新 provider 快照落地后清空旧状态。
      } catch (error) {
        logger.error("[ModelProviderSection] 解绑 Coding Plan provider 失败", {
          presetId,
          providerId,
          providerName,
          error,
        });
      } finally {
        setCodingPlanDisconnectProviderId((current) => (current === presetId ? null : current));
        setCodingPlanStatusSyncProviderId((current) => (current === presetId ? null : current));
      }
    },
    [
      oauthService,
      platform,
      updateSharedSettings,
      sharedSettings?.providerFamilyDomain,
      modelSelectionService,
      refresh,
      refreshCodingPlanEntitlements,
      refreshCodingPlanProducts,
      refreshCodingPlanPurchaseTokenState,
    ],
  );

  const persistProviderFamilyModeForNavItem = useCallback(
    async (item: (typeof navigationItems)[number]) => {
      if (item.type !== "preset" && item.type !== "codingPlan" && item.type !== "teamPlan") {
        return;
      }
      const familySpec = resolveModelProviderFamilySpecByProviderId(item.presetId);
      if (!familySpec) {
        return;
      }
      const selection = resolveConnectionSelectionForNavItem(item);
      if (!selection) return;
      const selectionUnchanged =
        JSON.stringify(connectionSelections[familySpec.id]) === JSON.stringify(selection);
      // 同套餐仍可能缺少持久账号域；用户重选必须补齐，不能用页面展示兜底值去重。
      const modeUnchanged = sharedSettings?.providerFamilyDomain === familySpec.id;
      const selectedKeyUnchanged = selectionUnchanged;
      const planSyncAttemptKey =
        item.type === "codingPlan" || item.type === "teamPlan"
          ? resolveCodingPlanProviderSyncAttemptKey({
              accountAvailability,
              oauthProviderId: item.oauthProviderId,
              providerId: item.presetId,
            })
          : null;
      if (modeUnchanged && selectedKeyUnchanged) {
        const isPlanItem = item.type === "codingPlan" || item.type === "teamPlan";
        const planSyncAttemptStatus = planSyncAttemptKey
          ? codingPlanStatusSyncAttemptsRef.current.get(planSyncAttemptKey)
          : undefined;
        if (
          isPlanItem &&
          shouldRetryUnchangedCodingPlanProviderSync({
            attemptKey: planSyncAttemptKey,
            attemptStatus: planSyncAttemptStatus,
            modeUnchanged,
            selectedKeyUnchanged,
          })
        ) {
          try {
            await syncCodingPlanProviderOnce(item, {
              userTransition: true,
              refreshPlanSnapshots: false,
            });
          } catch (error) {
            logger.warn("[ModelProviderSection] 重试同步 Coding Plan provider 失败", {
              providerId: item.presetId,
              error,
            });
          }
        }
        return;
      }
      setPendingConnectionSelections((current) => ({
        ...current,
        [familySpec.id]: selection,
      }));
      if (planSyncAttemptKey) {
        // pending state 会先触发渲染；先占位，避免水合 effect 在设置落盘前重复发起同步。
        codingPlanStatusSyncAttemptsRef.current.set(planSyncAttemptKey, "inFlight");
      }
      try {
        await updateSharedSettings(
          {
            providerFamilyDomain: familySpec.id,
            providerFamilyDomainUpdatedAt: Date.now(),
            providerFamilyDomainMigrated: true,
            providerFamilyConnectionSelections: {
              ...sharedSettings?.providerFamilyConnectionSelections,
              [familySpec.id]: selection,
            },
          },
          {
            // 原因：页面快照可能落后其它窗口；不能把展示/待提交映射当作锁内预期。
            providerFamilyDomain: sharedSettings?.providerFamilyDomain,
            providerFamilyConnectionSelections: sharedSettings?.providerFamilyConnectionSelections,
            providerFamilyDomainUpdatedAt: sharedSettings?.providerFamilyDomainUpdatedAt ?? 0,
          },
        );
        if (item.type === "codingPlan" || item.type === "teamPlan") {
          // 用户动作拥有连接方式 transition：设置落盘后只刷新一次目标 Plan provider。
          await syncCodingPlanProviderOnce(item, {
            userTransition: true,
            refreshPlanSnapshots: false,
          });
        }
      } catch (error) {
        if (planSyncAttemptKey) {
          // 设置落盘或后续 provider 同步失败时必须允许同项重试。
          codingPlanStatusSyncAttemptsRef.current.set(planSyncAttemptKey, "failed");
        }
        logger.warn("[ModelProviderSection] 保存模型供应商连接方式失败", {
          familyId: familySpec.id,
          error,
        });
        setPendingConnectionSelections((current) =>
          clearPendingProviderFamilyConnectionSelection(current, familySpec.id, selection),
        );
      }
    },
    [
      accountAvailability,
      connectionSelections,
      sharedSettings,
      syncCodingPlanProviderOnce,
      updateSharedSettings,
    ],
  );

  const handleSelectNavItem = useCallback((item: (typeof navigationItems)[number]) => {
    setInvalidProviderTarget(false);
    setSelectedNodeKey(resolveModelProviderSideSelectionKey(item));
    setTemplatePickerOpen(false);
  }, []);

  const handleSelectConnectionItem = useCallback(
    (item: (typeof navigationItems)[number]) => {
      handleSelectNavItem(item);
      void persistProviderFamilyModeForNavItem(item);
    },
    [handleSelectNavItem, persistProviderFamilyModeForNavItem],
  );

  const handleCreateProvider = useCallback(
    async (input: { templateId?: string; providerName?: string }) => {
      setCreatingProvider(true);
      try {
        // Provider 模板名只有中英两套，非中文界面语言用英文名。
        const created = await createPersonalProvider({ ...input, locale: toZhOrEnLocale(locale) });
        setPendingCreatedProviderId(created.providerId);
        setSelectedNodeKey(createCustomProviderNodeKey(created.providerId));
        setTemplatePickerOpen(false);
      } catch (error) {
        setPendingCreatedProviderId(null);
        throw error;
      } finally {
        setCreatingProvider(false);
      }
    },
    [createPersonalProvider, locale],
  );

  // “添加供应商”里的智谱登录入口：展开对应品牌并直接打开其连接/登录详情。
  const handleSelectPresetFromPicker = useCallback((presetId: BuiltinModelProviderId) => {
    setInvalidProviderTarget(false);
    setRevealedPresetIds((current) => {
      if (current.has(presetId)) {
        return current;
      }
      const next = new Set(current);
      next.add(presetId);
      return next;
    });
    setSelectedNodeKey(createPresetProviderNodeKey(presetId));
    setTemplatePickerOpen(false);
  }, []);
  const marketingRequest = useStore(marketingNavigation, (state) => state.request);
  useEffect(() => {
    if (marketingRequest?.target.page !== "settings" || !marketingRequest.target.provider_id)
      return;
    if (
      loading ||
      modelProvidersRefreshing ||
      sharedSettingsLoading ||
      navigationItems.some((item) => item.type === "codingPlanLoading")
    )
      return;
    const providerId = marketingRequest.target.provider_id;
    const item = navigationItems.find((item) =>
      item.type === "custom"
        ? // 当前表单契约使用 providerId；旧 id 会让所有自定义提供商被误判为不存在。
          item.provider.providerId === providerId
        : "presetId" in item &&
          item.presetId === providerId &&
          (!isStartPlanModelProviderId(providerId) || item.type === "codingPlan"),
    );
    if (!item) {
      finishMarketingNavigation(marketingRequest.id, new Error("marketing_provider_unavailable"));
      return;
    }
    const key = resolveModelProviderSideSelectionKey(item);
    if (selectedNodeKey !== key) {
      // 只定位侧栏节点；禁止复用带 mode 的选择路径，避免营销导航修改套餐连接。
      setSelectedNodeKey(key);
    } else if (selectedNavItem) {
      finishMarketingNavigation(marketingRequest.id);
    }
  }, [
    marketingRequest,
    loading,
    modelProvidersRefreshing,
    sharedSettingsLoading,
    navigationItems,
    selectedNodeKey,
    selectedNavItem,
  ]);

  const handleReorderProviderIds = useCallback(
    async (orderedGroupProviderIds: string[]) => {
      const groupProviderIdSet = new Set(orderedGroupProviderIds);
      const currentProviderIds = sortModelProvidersForDisplay(modelProviders, displayOrder).map(
        (provider) => provider.providerId,
      );
      const insertionIndex = currentProviderIds.findIndex((providerId) =>
        groupProviderIdSet.has(providerId),
      );
      if (insertionIndex < 0) {
        return;
      }
      const nextProviderIds = currentProviderIds.filter(
        (providerId) => !groupProviderIdSet.has(providerId),
      );
      nextProviderIds.splice(insertionIndex, 0, ...orderedGroupProviderIds);
      await saveDisplayOrder({
        providerIds: nextProviderIds,
      });
    },
    [displayOrder, modelProviders, saveDisplayOrder],
  );

  const handleTestModel = useCallback(
    async (providerId: string, modelId: string): Promise<ModelConnectivityResult> => {
      return testModelConnectivity(providerId, modelId);
    },
    [testModelConnectivity],
  );

  // 首屏慢网时之前直接 return null，导致整块模型供应商页空白，
  // 已有的左侧分组 loading 和刷新按钮 loading 都没有机会渲染。
  // 这里改为始终先渲染布局壳子，再按分组展示 loading，避免用户误以为页面坏了。
  const presetLoading = loading || modelProvidersRefreshing;
  const customLoading = loading || modelProvidersRefreshing;

  if (loadError) {
    return (
      <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-ui-base">
        <p className="text-destructive">{loadError.message}</p>
        <Button type="button" variant="outline" onClick={reload}>
          {intl.formatMessage({ id: "common.retry" })}
        </Button>
      </div>
    );
  }

  return (
    <ModelProviderSectionLayout
      description={intl.formatMessage({ id: "settings.modelProviderDescription" })}
      refreshLabel={intl.formatMessage({ id: "settings.modelProvider.refresh" })}
      loadingLabel={intl.formatMessage({ id: "common.loading" })}
      presetLoading={presetLoading}
      customLoading={customLoading}
      onRefresh={() => {
        void (async () => {
          try {
            await oauthService.refreshAccountProfile();
          } catch (error) {
            logger.warn("[ModelProviderSection] 补关联失败，继续刷新已有套餐", {
              name: error instanceof Error ? error.name : "unknown",
            });
          }
          await refreshCodingPlanPurchaseTokenState();
          await refreshModelProviderSection({
            refresh,
            refreshTeamPlanProducts: refreshAuthenticatedEnterpriseProducts,
          });
          await refreshCodingPlanEntitlements();
        })().catch((error) =>
          logger.warn("[ModelProviderSection] 刷新套餐失败", {
            name: error instanceof Error ? error.name : "unknown",
          }),
        );
      }}
      addProviderLabel={intl.formatMessage({ id: "settings.modelProvider.addProviderAction" })}
      onAddProvider={() => setTemplatePickerOpen(true)}
      navigationGroups={navigationGroups}
      selectedNodeKey={selectedNodeKey}
      onSelectNavItem={handleSelectNavItem}
      onReorderProviderIds={handleReorderProviderIds}
      reorderableProviderIds={reorderableProviderIds}
    >
      {(invalidProviderTarget || navigationUnavailable) && !templatePickerOpen ? (
        <p role="alert" className="mb-3 text-ui-base text-destructive">
          {intl.formatMessage({
            id: invalidProviderTarget
              ? "settings.modelProvider.navigationUnavailable"
              : "settings.modelProvider.connectionUnavailable",
          })}
        </p>
      ) : null}
      {templatePickerOpen ? (
        <ProviderTemplatePicker
          templates={providerTemplates}
          presets={presetPickerEntries}
          creating={creatingProvider}
          onSelectPreset={handleSelectPresetFromPicker}
          onBack={() => setTemplatePickerOpen(false)}
          onConnectOpencode={() => setOpencodeLoginOpen(true)}
          onConnectDeepseek={() => setDeepseekLoginOpen(true)}
          onConnectOpenai={(method) => setOpenaiLoginMethod(method)}
          onConnectAnthropic={() => setAnthropicLoginOpen(true)}
          onConnectGithubCopilot={() => setGithubCopilotLoginOpen(true)}
          onConnectGoogleAiPlan={() => setGoogleAiPlanLoginOpen(true)}
          onConnectExternalAccount={(providerKey) => {
            setExternalAccountLogin(providerKey as ExternalAccountProviderKey);
          }}
          onCreateFromTemplate={(templateId) => {
            return handleCreateProvider({ templateId });
          }}
          onCreateCustom={(label) => {
            return handleCreateProvider({ providerName: label });
          }}
        />
      ) : (
        <ModelProviderSectionDetail
          connectionSelections={effectiveConnectionSelections}
          activeProviderFamily={effectiveProviderFamilyDomain}
          providerSettingsView={providerSettingsView}
          selectedNavItem={selectedNavItem}
          navigationItems={navigationItems}
          connectionSettingsFailed={familyConnectionSettingsFailed}
          startPlanSubscriptionCount={(() => {
            const providerId =
              selectedNavItem && "presetId" in selectedNavItem ? selectedNavItem.presetId : null;
            const family = providerId
              ? resolveModelProviderFamilySpecByProviderId(providerId)
              : null;
            const entitlement = family ? codingPlanEntitlements[family.startPlanProviderId] : null;
            // 只展示当前 Family 已查询到的权益，不用当前是否选中 Start 代替拥有数量。
            return entitlement?.error
              ? 0
              : (entitlement?.snapshot?.subscription?.details.length ?? 0);
          })()}
          presetLoading={presetLoading}
          codingPlanAuthError={oauthError}
          codingPlanPurchaseTokenAuthenticatedByProviderId={
            codingPlanPurchaseTokenAuthenticatedByProviderId
          }
          presetSubscriptionProviderId={presetSubscriptionProviderId}
          codingPlanStatusSyncProviderId={codingPlanStatusSyncProviderId}
          codingPlanDisconnectProviderId={codingPlanDisconnectProviderId}
          onSave={handleSave}
          onAddPersonalModel={addPersonalModel}
          onSavePersonalModelDraft={savePersonalModelDraft}
          onSetPersonalModelEnabled={setPersonalModelEnabled}
          onDeletePersonalModel={deletePersonalModel}
          onDelete={handleDelete}
          // Provider 的左栏排序权限被误复用成模型排序门禁，导致 Built-in / Account
          // Provider 的 Effective 模型无法写入 Personal modelOrder。模型调序独立于成员来源。
          onReorderProviderModels={reorderProviderModels}
          onTestModel={handleTestModel}
          onCodingPlanLogin={handleCodingPlanLogin}
          onRetryCodingPlan={() => {
            // 取 Key 失败不等于登录失效；沿用 Host 手动刷新，不清除 OAuth 或重新登录。
            logger.info("[ModelProviderSection] 重试获取套餐状态");
            return refresh().then(() =>
              refreshCodingPlanEntitlements({ force: true, reason: "manual" }),
            );
          }}
          onCodingPlanDisconnect={handleCodingPlanDisconnect}
          onOpenApiKeyUrl={handleOpenApiKeyUrl}
          onSelectNavItem={handleSelectConnectionItem}
          onOpenBigModelRegistration={() => {
            // 未注册提示来自一次失败的 OAuth checking 状态；跳转注册后要恢复普通状态，避免提示卡住。
            setOAuthError(null);
            setPresetSubscriptionProviderId((current) =>
              current === BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan ? null : current,
            );
            platform.openExternal(BIGMODEL_REGISTRATION_URL);
          }}
          onCodingPlanPurchaseComplete={async () => {
            await refreshProviderPanelAfterAuthChange({ refreshReason: "purchase" });
          }}
        />
      )}
      <OpencodeLoginDialog
        open={opencodeLoginOpen}
        onOpenChange={setOpencodeLoginOpen}
        onConnected={(providerId) => {
          setTemplatePickerOpen(false);
          void refreshProviderPanelAfterAuthChange({ refreshReason: "auth" }).finally(() => {
            setSelectedNodeKey(createCustomProviderNodeKey(providerId));
          });
        }}
      />
      <DeepseekLoginDialog
        open={deepseekLoginOpen}
        onOpenChange={setDeepseekLoginOpen}
        onConnected={(providerId) => {
          setTemplatePickerOpen(false);
          void refreshProviderPanelAfterAuthChange({ refreshReason: "auth" }).finally(() => {
            setSelectedNodeKey(createCustomProviderNodeKey(providerId));
          });
        }}
      />
      <OpenaiLoginDialog
        open={openaiLoginMethod !== null}
        method={openaiLoginMethod}
        onOpenChange={(open) => {
          if (!open) setOpenaiLoginMethod(null);
        }}
        onConnected={(providerId) => {
          setTemplatePickerOpen(false);
          void refreshProviderPanelAfterAuthChange({ refreshReason: "auth" }).finally(() => {
            setSelectedNodeKey(createCustomProviderNodeKey(providerId));
          });
        }}
      />
      <AnthropicLoginDialog
        open={anthropicLoginOpen}
        onOpenChange={setAnthropicLoginOpen}
        onConnected={(providerId) => {
          setTemplatePickerOpen(false);
          void refreshProviderPanelAfterAuthChange({ refreshReason: "auth" }).finally(() => {
            setSelectedNodeKey(createCustomProviderNodeKey(providerId));
          });
        }}
      />
      <GithubCopilotLoginDialog
        open={githubCopilotLoginOpen}
        onOpenChange={setGithubCopilotLoginOpen}
        onConnected={(providerId) => {
          setTemplatePickerOpen(false);
          void refreshProviderPanelAfterAuthChange({ refreshReason: "auth" }).finally(() => {
            setSelectedNodeKey(createCustomProviderNodeKey(providerId));
          });
        }}
      />
      <GoogleAiPlanLoginDialog
        open={googleAiPlanLoginOpen}
        onOpenChange={setGoogleAiPlanLoginOpen}
        onConnected={(providerId) => {
          setTemplatePickerOpen(false);
          void refreshProviderPanelAfterAuthChange({ refreshReason: "auth" }).finally(() => {
            setSelectedNodeKey(createCustomProviderNodeKey(providerId));
          });
        }}
      />
      <ExternalAccountLoginDialog
        providerKey={externalAccountLogin}
        onOpenChange={(open) => {
          if (!open) setExternalAccountLogin(null);
        }}
        onConnected={(providerId) => {
          setTemplatePickerOpen(false);
          setExternalAccountLogin(null);
          void refreshProviderPanelAfterAuthChange({ refreshReason: "auth" }).finally(() => {
            setSelectedNodeKey(createCustomProviderNodeKey(providerId));
          });
        }}
      />
    </ModelProviderSectionLayout>
  );
}

type OpencodeLoginPhase = "idle" | "starting" | "pending" | "error";

function OpencodeLoginDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: (providerId: string) => void;
}) {
  const { intl } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [phase, setPhase] = useState<OpencodeLoginPhase>("idle");
  const [login, setLogin] = useState<{
    userCode: string;
    verificationUri: string;
    intervalMs: number;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const onConnectedRef = useRef(onConnected);
  const onOpenChangeRef = useRef(onOpenChange);
  onConnectedRef.current = onConnected;
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    if (!open) {
      setPhase("idle");
      setLogin(null);
      setMessage(null);
      return;
    }
    const beginLogin = providerSettingsService.beginOpencodeLogin;
    if (!beginLogin) {
      setPhase("error");
      setMessage(intl.formatMessage({ id: "settings.modelProvider.opencodeAccount.unsupported" }));
      return;
    }
    let cancelled = false;
    setPhase("starting");
    setMessage(null);
    void (async () => {
      try {
        const result = await beginLogin(false);
        if (cancelled) return;
        if (result.status === "already-connected") {
          const status = await providerSettingsService.getOpencodeAccountStatus?.();
          const providerId = result.providerId ?? status?.providerId;
          if (providerId) {
            onConnectedRef.current(providerId);
            onOpenChangeRef.current(false);
          } else {
            setPhase("error");
            setMessage(
              intl.formatMessage({ id: "settings.modelProvider.opencodeAccount.unsupported" }),
            );
          }
          return;
        }
        if (!result.userCode || !result.verificationUri || !result.intervalMs) {
          setPhase("error");
          setMessage(
            intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.invalidResponse" }),
          );
          return;
        }
        setLogin({
          userCode: result.userCode,
          verificationUri: result.verificationUri,
          intervalMs: result.intervalMs,
        });
        setPhase("pending");
        platform.openExternal(result.verificationUri);
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] 启动 OpenCode 登录失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.opencodeLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, providerSettingsService, platform, intl]);

  useEffect(() => {
    if (!open || phase !== "pending" || !login) return;
    const pollLogin = providerSettingsService.pollOpencodeLogin;
    if (!pollLogin) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await pollLogin();
        if (cancelled) return;
        if (result.status === "success") {
          onConnectedRef.current(result.providerId);
          onOpenChangeRef.current(false);
          return;
        }
        if (result.status === "pending") {
          timer = setTimeout(poll, result.intervalMs);
          return;
        }
        setPhase("error");
        if (result.status === "not-entitled") {
          setMessage(
            intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.notEntitled" }),
          );
          return;
        }
        setMessage(
          result.status === "expired"
            ? intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.expired" })
            : result.status === "access_denied"
              ? intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.denied" })
              : (result.message ??
                intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.genericError" })),
        );
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] OpenCode 登录轮询失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.opencodeLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    };
    timer = setTimeout(poll, login.intervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [open, phase, login, providerSettingsService, intl]);

  const copyLink = async () => {
    if (!login) return;
    try {
      await navigator.clipboard.writeText(login.verificationUri);
    } catch (error) {
      logger.warn("[ModelProviderSection] 复制 OpenCode 授权链接失败", error);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogTitle>
          {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.title" })}
        </DialogTitle>
        <DialogDescription>
          {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.description" })}
        </DialogDescription>
        {phase === "starting" ? (
          <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.starting" })}
          </div>
        ) : null}
        {phase === "pending" && login ? (
          <div className="space-y-4">
            <div>
              <p className="mb-1 text-ui-base text-foreground-subtle">
                {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.codeLabel" })}
              </p>
              <p className="rounded-lg border border-border bg-surface-muted px-3 py-2 text-center font-mono text-2xl tracking-widest">
                {login.userCode}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => platform.openExternal(login.verificationUri)}
              >
                <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                {intl.formatMessage({
                  id: "settings.modelProvider.opencodeLogin.openBrowser",
                })}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => void copyLink()}>
                <CopyIcon className="size-3.5" aria-hidden="true" />
                {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.copyLink" })}
              </Button>
            </div>
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.waiting" })}
            </p>
          </div>
        ) : null}
        {phase === "error" && message ? (
          <p role="alert" className="text-ui-base text-destructive">
            {message}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.close" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AnthropicLoginDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: (providerId: string) => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [phase, setPhase] = useState<"idle" | "starting" | "pending" | "error">("idle");
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const onConnectedRef = useRef(onConnected);
  const onOpenChangeRef = useRef(onOpenChange);
  onConnectedRef.current = onConnected;
  onOpenChangeRef.current = onOpenChange;
  const providerLocale = toZhOrEnLocale(locale);

  const close = () => {
    void providerSettingsService.cancelAnthropicLogin?.();
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) {
      setPhase("idle");
      setAuthorizeUrl(null);
      setCode("");
      setSubmitting(false);
      setMessage(null);
      return;
    }
    const beginLogin = providerSettingsService.beginAnthropicLogin;
    if (!beginLogin) {
      setPhase("error");
      setMessage(intl.formatMessage({ id: "settings.modelProvider.anthropicAccount.unsupported" }));
      return;
    }
    let cancelled = false;
    setPhase("starting");
    setAuthorizeUrl(null);
    setCode("");
    setMessage(null);
    void (async () => {
      try {
        const result = await beginLogin({ force: false, locale: providerLocale });
        if (cancelled) return;
        if (result.status === "already-connected") {
          const status = await providerSettingsService.getAnthropicAccountStatus?.();
          const providerId = result.providerId ?? status?.providerId;
          if (providerId) {
            onConnectedRef.current(providerId);
            onOpenChangeRef.current(false);
          } else {
            setPhase("error");
            setMessage(
              intl.formatMessage({ id: "settings.modelProvider.anthropicAccount.unsupported" }),
            );
          }
          return;
        }
        if (!result.authorizeUrl) {
          setPhase("error");
          setMessage(
            intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.invalidResponse" }),
          );
          return;
        }
        setAuthorizeUrl(result.authorizeUrl);
        setPhase("pending");
        platform.openExternal(result.authorizeUrl);
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] 启动 Anthropic 登录失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.anthropicLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, providerSettingsService, platform, intl, providerLocale]);

  const submit = async () => {
    const submitCode = providerSettingsService.submitAnthropicLoginCode;
    const trimmed = code.trim();
    if (!submitCode || !trimmed || submitting) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const result = await submitCode(trimmed);
      if (result.status === "success") {
        onConnectedRef.current(result.providerId);
        onOpenChangeRef.current(false);
        return;
      }
      setMessage(
        result.message ??
          intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.genericError" }),
      );
    } catch (error) {
      logger.error("[ModelProviderSection] 提交 Anthropic 授权码失败", error);
      setMessage(
        intl.formatMessage(
          { id: "settings.modelProvider.anthropicLogin.error" },
          { error: error instanceof Error ? error.message : String(error) },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(next);
        else close();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogTitle>
          {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.title" })}
        </DialogTitle>
        <DialogDescription>
          {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.description" })}
        </DialogDescription>
        {phase === "starting" ? (
          <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.starting" })}
          </div>
        ) : null}
        {phase === "pending" && authorizeUrl ? (
          <div className="space-y-3">
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.waiting" })}
            </p>
            <Button type="button" size="sm" onClick={() => platform.openExternal(authorizeUrl)}>
              <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.openBrowser" })}
            </Button>
            <div className="space-y-2">
              <label
                htmlFor="anthropic-login-code"
                className="block text-ui-sm text-foreground-subtle"
              >
                {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.codeLabel" })}
              </label>
              <Input
                id="anthropic-login-code"
                type="text"
                value={code}
                placeholder={intl.formatMessage({
                  id: "settings.modelProvider.anthropicLogin.codePlaceholder",
                })}
                onChange={(event) => setCode(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    void submit();
                  }
                }}
              />
              <Button
                type="button"
                size="sm"
                disabled={submitting || code.trim().length === 0}
                onClick={() => void submit()}
              >
                {submitting ? (
                  <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
                ) : null}
                {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.submit" })}
              </Button>
            </div>
          </div>
        ) : null}
        {message ? (
          <p role="alert" className="text-ui-base text-destructive">
            {message}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={close}>
            {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.close" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function GithubCopilotLoginDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: (providerId: string) => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [phase, setPhase] = useState<OpencodeLoginPhase>("idle");
  const [login, setLogin] = useState<{
    userCode: string;
    verificationUri: string;
    intervalMs: number;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const onConnectedRef = useRef(onConnected);
  const onOpenChangeRef = useRef(onOpenChange);
  onConnectedRef.current = onConnected;
  onOpenChangeRef.current = onOpenChange;
  const providerLocale = toZhOrEnLocale(locale);

  const close = () => {
    void providerSettingsService.cancelGithubCopilotLogin?.();
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) {
      setPhase("idle");
      setLogin(null);
      setMessage(null);
      return;
    }
    const beginLogin = providerSettingsService.beginGithubCopilotLogin;
    if (!beginLogin) {
      setPhase("error");
      setMessage(
        intl.formatMessage({ id: "settings.modelProvider.githubCopilotAccount.unsupported" }),
      );
      return;
    }
    let cancelled = false;
    setPhase("starting");
    setLogin(null);
    setMessage(null);
    void (async () => {
      try {
        const result = await beginLogin({ force: false, locale: providerLocale });
        if (cancelled) return;
        if (result.status === "already-connected") {
          const status = await providerSettingsService.getGithubCopilotAccountStatus?.();
          const providerId = result.providerId ?? status?.providerId;
          if (providerId) {
            onConnectedRef.current(providerId);
            onOpenChangeRef.current(false);
          } else {
            setPhase("error");
            setMessage(
              intl.formatMessage({ id: "settings.modelProvider.githubCopilotAccount.unsupported" }),
            );
          }
          return;
        }
        if (!result.userCode || !result.verificationUri || !result.intervalMs) {
          setPhase("error");
          setMessage(
            intl.formatMessage({
              id: "settings.modelProvider.githubCopilotLogin.invalidResponse",
            }),
          );
          return;
        }
        setLogin({
          userCode: result.userCode,
          verificationUri: result.verificationUri,
          intervalMs: result.intervalMs,
        });
        setPhase("pending");
        platform.openExternal(result.verificationUri);
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] 启动 GitHub Copilot 登录失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.githubCopilotLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, providerSettingsService, platform, intl, providerLocale]);

  useEffect(() => {
    if (!open || phase !== "pending" || !login) return;
    const pollLogin = providerSettingsService.pollGithubCopilotLogin;
    if (!pollLogin) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await pollLogin();
        if (cancelled) return;
        if (result.status === "success") {
          onConnectedRef.current(result.providerId);
          onOpenChangeRef.current(false);
          return;
        }
        if (result.status === "pending") {
          timer = setTimeout(poll, result.intervalMs);
          return;
        }
        setPhase("error");
        setMessage(
          result.status === "not-entitled"
            ? (result.message ??
                intl.formatMessage({
                  id: "settings.modelProvider.githubCopilotLogin.notEntitled",
                }))
            : result.status === "expired"
              ? intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.expired" })
              : result.status === "access_denied"
                ? intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.denied" })
                : result.status === "cancelled"
                  ? intl.formatMessage({
                      id: "settings.modelProvider.githubCopilotLogin.cancelled",
                    })
                  : (result.message ??
                    intl.formatMessage({
                      id: "settings.modelProvider.githubCopilotLogin.genericError",
                    })),
        );
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] GitHub Copilot 登录轮询失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.githubCopilotLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    };
    timer = setTimeout(poll, login.intervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [open, phase, login, providerSettingsService, intl]);

  const copyCode = async () => {
    if (!login) return;
    try {
      await navigator.clipboard.writeText(login.userCode);
    } catch (error) {
      logger.warn("[ModelProviderSection] 复制 GitHub Copilot 设备码失败", error);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(next);
        else close();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogTitle>
          {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.title" })}
        </DialogTitle>
        <DialogDescription>
          {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.description" })}
        </DialogDescription>
        {phase === "starting" ? (
          <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.starting" })}
          </div>
        ) : null}
        {phase === "pending" && login ? (
          <div className="space-y-4">
            <div>
              <p className="mb-1 text-ui-base text-foreground-subtle">
                {intl.formatMessage({
                  id: "settings.modelProvider.githubCopilotLogin.codeLabel",
                })}
              </p>
              <p className="rounded-lg border border-border bg-surface-muted px-3 py-2 text-center font-mono text-2xl tracking-widest">
                {login.userCode}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => platform.openExternal(login.verificationUri)}
              >
                <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                {intl.formatMessage({
                  id: "settings.modelProvider.githubCopilotLogin.openBrowser",
                })}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => void copyCode()}>
                <CopyIcon className="size-3.5" aria-hidden="true" />
                {intl.formatMessage({
                  id: "settings.modelProvider.githubCopilotLogin.copyCode",
                })}
              </Button>
            </div>
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.waiting" })}
            </p>
          </div>
        ) : null}
        {phase === "error" && message ? (
          <p role="alert" className="text-ui-base text-destructive">
            {message}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={close}>
            {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.close" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function GoogleAiPlanLoginDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: (providerId: string) => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [phase, setPhase] = useState<OpencodeLoginPhase>("idle");
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const onConnectedRef = useRef(onConnected);
  const onOpenChangeRef = useRef(onOpenChange);
  onConnectedRef.current = onConnected;
  onOpenChangeRef.current = onOpenChange;
  const providerLocale = toZhOrEnLocale(locale);

  const close = () => {
    void providerSettingsService.cancelGoogleAiPlanLogin?.();
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) {
      setPhase("idle");
      setAuthorizeUrl(null);
      setMessage(null);
      return;
    }
    const beginLogin = providerSettingsService.beginGoogleAiPlanLogin;
    if (!beginLogin) {
      setPhase("error");
      setMessage(
        intl.formatMessage({ id: "settings.modelProvider.googleAiPlanAccount.unsupported" }),
      );
      return;
    }
    let cancelled = false;
    setPhase("starting");
    setAuthorizeUrl(null);
    setMessage(null);
    void (async () => {
      try {
        const result = await beginLogin({ force: false, locale: providerLocale });
        if (cancelled) return;
        if (result.status === "already-connected") {
          const status = await providerSettingsService.getGoogleAiPlanAccountStatus?.();
          const providerId = result.providerId ?? status?.providerId;
          if (providerId) {
            onConnectedRef.current(providerId);
            onOpenChangeRef.current(false);
          } else {
            setPhase("error");
            setMessage(
              intl.formatMessage({ id: "settings.modelProvider.googleAiPlanAccount.unsupported" }),
            );
          }
          return;
        }
        if (!result.authorizeUrl) {
          setPhase("error");
          setMessage(
            intl.formatMessage({
              id: "settings.modelProvider.googleAiPlanLogin.invalidResponse",
            }),
          );
          return;
        }
        setAuthorizeUrl(result.authorizeUrl);
        setPhase("pending");
        platform.openExternal(result.authorizeUrl);
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] 启动 Google AI Ultra 登录失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.googleAiPlanLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, providerSettingsService, platform, intl, providerLocale]);

  useEffect(() => {
    if (!open || phase !== "pending") return;
    const pollLogin = providerSettingsService.pollGoogleAiPlanLogin;
    if (!pollLogin) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await pollLogin();
        if (cancelled) return;
        if (result.status === "pending") {
          timer = setTimeout(poll, 1_000);
          return;
        }
        if (result.status === "success") {
          onConnectedRef.current(result.providerId);
          onOpenChangeRef.current(false);
          return;
        }
        setPhase("error");
        setMessage(
          result.status === "expired"
            ? intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.expired" })
            : result.status === "denied"
              ? intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.denied" })
              : result.status === "cancelled"
                ? intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.cancelled" })
                : (result.message ??
                  intl.formatMessage({
                    id: "settings.modelProvider.googleAiPlanLogin.genericError",
                  })),
        );
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] Google AI Ultra 登录轮询失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.googleAiPlanLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    };
    timer = setTimeout(poll, 1_000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [open, phase, providerSettingsService, intl]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(next);
        else close();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogTitle>
          {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.title" })}
        </DialogTitle>
        <DialogDescription>
          {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.description" })}
        </DialogDescription>
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.notice" })}
        </p>
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              platform.openExternal("https://ai.google.dev/gemini-api/terms#unpaid-services")
            }
          >
            {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.viewTerms" })}
          </Button>
        </div>
        {phase === "starting" ? (
          <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.starting" })}
          </div>
        ) : null}
        {phase === "pending" && authorizeUrl ? (
          <div className="space-y-3">
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.waiting" })}
            </p>
            <Button type="button" size="sm" onClick={() => platform.openExternal(authorizeUrl)}>
              <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.openBrowser" })}
            </Button>
          </div>
        ) : null}
        {phase === "error" && message ? (
          <p role="alert" className="text-ui-base text-destructive">
            {message}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={close}>
            {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.close" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type OpenaiDialogLogin =
  | { readonly kind: "browser"; readonly authorizeUrl: string; readonly intervalMs: number }
  | {
      readonly kind: "code";
      readonly userCode: string;
      readonly verificationUri: string;
      readonly intervalMs: number;
    };

function OpenaiLoginDialog({
  open,
  method,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  method: OpenaiAccountMethod | null;
  onOpenChange: (open: boolean) => void;
  onConnected: (providerId: string) => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [phase, setPhase] = useState<"idle" | "starting" | "pending" | "error">("idle");
  const [login, setLogin] = useState<OpenaiDialogLogin | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const onConnectedRef = useRef(onConnected);
  const onOpenChangeRef = useRef(onOpenChange);
  onConnectedRef.current = onConnected;
  onOpenChangeRef.current = onOpenChange;
  const providerLocale = toZhOrEnLocale(locale);

  const close = () => {
    void providerSettingsService.cancelOpenaiLogin?.();
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open || !method) {
      setPhase("idle");
      setLogin(null);
      setMessage(null);
      return;
    }
    const beginLogin = providerSettingsService.beginOpenaiLogin;
    if (!beginLogin) {
      setPhase("error");
      setMessage(intl.formatMessage({ id: "settings.modelProvider.openaiAccount.unsupported" }));
      return;
    }
    let cancelled = false;
    setPhase("starting");
    setMessage(null);
    setLogin(null);
    void (async () => {
      try {
        const result = await beginLogin({ method, force: false, locale: providerLocale });
        if (cancelled) return;
        if (result.status === "already-connected") {
          const status = await providerSettingsService.getOpenaiAccountStatus?.(method);
          const providerId = result.providerId ?? status?.providerId;
          if (providerId) {
            onConnectedRef.current(providerId);
            onOpenChangeRef.current(false);
          } else {
            setPhase("error");
            setMessage(
              intl.formatMessage({ id: "settings.modelProvider.openaiAccount.unsupported" }),
            );
          }
          return;
        }
        if (result.authorizeUrl) {
          setLogin({
            kind: "browser",
            authorizeUrl: result.authorizeUrl,
            intervalMs: result.intervalMs ?? 1_000,
          });
          setPhase("pending");
          platform.openExternal(result.authorizeUrl);
          return;
        }
        if (result.userCode && result.verificationUri) {
          setLogin({
            kind: "code",
            userCode: result.userCode,
            verificationUri: result.verificationUri,
            intervalMs: result.intervalMs ?? 8_000,
          });
          setPhase("pending");
          platform.openExternal(result.verificationUri);
          return;
        }
        setPhase("error");
        setMessage(
          intl.formatMessage({ id: "settings.modelProvider.openaiLogin.invalidResponse" }),
        );
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] 启动 OpenAI 登录失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.openaiLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, method, providerSettingsService, platform, intl, providerLocale]);

  useEffect(() => {
    if (!open || phase !== "pending" || !login) return;
    const pollLogin = providerSettingsService.pollOpenaiLogin;
    if (!pollLogin) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let intervalMs = login.intervalMs;
    const poll = async () => {
      try {
        const result = await pollLogin();
        if (cancelled) return;
        if (result.status === "pending") {
          intervalMs = result.intervalMs ?? intervalMs;
          timer = setTimeout(poll, intervalMs);
          return;
        }
        if (result.status === "success") {
          onConnectedRef.current(result.providerId);
          onOpenChangeRef.current(false);
          return;
        }
        setPhase("error");
        setMessage(
          result.status === "expired"
            ? intl.formatMessage({ id: "settings.modelProvider.openaiLogin.expired" })
            : result.status === "denied"
              ? intl.formatMessage({ id: "settings.modelProvider.openaiLogin.denied" })
              : result.status === "cancelled"
                ? intl.formatMessage({ id: "settings.modelProvider.openaiLogin.cancelled" })
                : (result.message ??
                  intl.formatMessage({
                    id: "settings.modelProvider.openaiLogin.genericError",
                  })),
        );
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] OpenAI 登录轮询失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.openaiLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    };
    timer = setTimeout(poll, intervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [open, phase, login, providerSettingsService, intl]);

  const copyLink = async () => {
    if (!login) return;
    const link = login.kind === "browser" ? login.authorizeUrl : login.verificationUri;
    try {
      await navigator.clipboard.writeText(link);
    } catch (error) {
      logger.warn("[ModelProviderSection] 复制 OpenAI 授权链接失败", error);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(next);
        else close();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogTitle>
          {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.title" })}
        </DialogTitle>
        <DialogDescription>
          {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.description" })}
        </DialogDescription>
        {phase === "starting" ? (
          <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.starting" })}
          </div>
        ) : null}
        {phase === "pending" && login ? (
          <div className="space-y-3">
            {login.kind === "code" ? (
              <div>
                <p className="mb-1 text-ui-base text-foreground-subtle">
                  {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.codeLabel" })}
                </p>
                <p className="rounded-lg border border-border bg-surface-muted px-3 py-2 text-center font-mono text-2xl tracking-widest">
                  {login.userCode}
                </p>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() =>
                  platform.openExternal(
                    login.kind === "browser" ? login.authorizeUrl : login.verificationUri,
                  )
                }
              >
                <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.openBrowser" })}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => void copyLink()}>
                <CopyIcon className="size-3.5" aria-hidden="true" />
                {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.copyLink" })}
              </Button>
            </div>
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.waiting" })}
            </p>
          </div>
        ) : null}
        {phase === "error" && message ? (
          <p role="alert" className="text-ui-base text-destructive">
            {message}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={close}>
            {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.close" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DeepseekLoginDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: (providerId: string) => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [phase, setPhase] = useState<"idle" | "starting" | "pending" | "error">("idle");
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const onConnectedRef = useRef(onConnected);
  const onOpenChangeRef = useRef(onOpenChange);
  onConnectedRef.current = onConnected;
  onOpenChangeRef.current = onOpenChange;
  const deepseekLocale = locale.toLowerCase().startsWith("zh") ? "zh_CN" : "en_US";

  const close = () => {
    void providerSettingsService.cancelDeepseekLogin?.();
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) {
      setPhase("idle");
      setAuthorizeUrl(null);
      setMessage(null);
      return;
    }
    const beginLogin = providerSettingsService.beginDeepseekLogin;
    if (!beginLogin) {
      setPhase("error");
      setMessage(intl.formatMessage({ id: "settings.modelProvider.deepseekAccount.unsupported" }));
      return;
    }
    let cancelled = false;
    setPhase("starting");
    setMessage(null);
    void (async () => {
      try {
        const result = await beginLogin({ force: false, locale: deepseekLocale });
        if (cancelled) return;
        if (result.status === "already-connected") {
          const status = await providerSettingsService.getDeepseekAccountStatus?.();
          const providerId = result.providerId ?? status?.providerId;
          if (providerId) {
            onConnectedRef.current(providerId);
            onOpenChangeRef.current(false);
          } else {
            setPhase("error");
            setMessage(
              intl.formatMessage({ id: "settings.modelProvider.deepseekAccount.unsupported" }),
            );
          }
          return;
        }
        if (!result.authorizeUrl) {
          setPhase("error");
          setMessage(
            intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.invalidResponse" }),
          );
          return;
        }
        setAuthorizeUrl(result.authorizeUrl);
        setPhase("pending");
        platform.openExternal(result.authorizeUrl);
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] 启动 DeepSeek 登录失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.deepseekLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, providerSettingsService, platform, intl, deepseekLocale]);

  useEffect(() => {
    if (!open || phase !== "pending") return;
    const pollLogin = providerSettingsService.pollDeepseekLogin;
    if (!pollLogin) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await pollLogin();
        if (cancelled) return;
        if (result.status === "pending") {
          timer = setTimeout(poll, 1_000);
          return;
        }
        if (result.status === "success") {
          onConnectedRef.current(result.providerId);
          onOpenChangeRef.current(false);
          return;
        }
        setPhase("error");
        setMessage(
          result.status === "expired"
            ? intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.expired" })
            : result.status === "denied"
              ? intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.denied" })
              : result.status === "cancelled"
                ? intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.cancelled" })
                : (result.message ??
                  intl.formatMessage({
                    id: "settings.modelProvider.deepseekLogin.genericError",
                  })),
        );
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] DeepSeek 登录轮询失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.deepseekLogin.error" },
            { error: error instanceof Error ? error.message : String(error) },
          ),
        );
      }
    };
    timer = setTimeout(poll, 1_000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [open, phase, providerSettingsService, intl]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(next);
        else close();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogTitle>
          {intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.title" })}
        </DialogTitle>
        <DialogDescription>
          {intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.description" })}
        </DialogDescription>
        {phase === "starting" ? (
          <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.starting" })}
          </div>
        ) : null}
        {phase === "pending" && authorizeUrl ? (
          <div className="space-y-3">
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.waiting" })}
            </p>
            <Button type="button" size="sm" onClick={() => platform.openExternal(authorizeUrl)}>
              <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.openBrowser" })}
            </Button>
          </div>
        ) : null}
        {phase === "error" && message ? (
          <p role="alert" className="text-ui-base text-destructive">
            {message}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={close}>
            {intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.close" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}


function ExternalAccountLoginDialog({
  providerKey,
  onOpenChange,
  onConnected,
}: {
  providerKey: ExternalAccountProviderKey | null;
  onOpenChange: (open: boolean) => void;
  onConnected: (providerId: string) => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [phase, setPhase] = useState<OpencodeLoginPhase>("idle");
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<{
    authorizeUrl?: string;
    userCode?: string;
    verificationUri?: string;
    instructions?: string;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;
  const providerLocale = toZhOrEnLocale(locale);
  const fields = providerKey ? EXTERNAL_ACCOUNT_FIELDS[providerKey] : [];

  useEffect(() => {
    if (!providerKey) {
      setPhase("idle");
      setFieldValues({});
      setPending(null);
      setMessage(null);
      setApiKeyInput("");
      return;
    }
    setPhase("idle");
    setFieldValues(initialExternalAccountFields(providerKey));
    setPending(null);
    setMessage(null);
    setApiKeyInput("");
  }, [providerKey]);

  useEffect(() => {
    if (!providerKey || phase !== "pending") return;
    const pollLogin = providerSettingsService.pollExternalAccountLogin;
    if (!pollLogin) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await pollLogin(providerKey);
        if (cancelled) return;
        if (result.status === "pending") {
          timer = setTimeout(poll, 1_000);
          return;
        }
        if (result.status === "success") {
          onConnectedRef.current(result.providerId);
          return;
        }
        setPhase("error");
        setMessage(
          result.status === "expired"
            ? intl.formatMessage({ id: "settings.modelProvider.externalAccount.expired" })
            : result.status === "denied"
              ? intl.formatMessage({ id: "settings.modelProvider.externalAccount.denied" })
              : result.status === "cancelled"
                ? intl.formatMessage({ id: "settings.modelProvider.externalAccount.cancelled" })
                : (result.message ??
                  intl.formatMessage({
                    id: "settings.modelProvider.externalAccount.genericError",
                  })),
        );
      } catch (error) {
        if (cancelled) return;
        logger.error("[ModelProviderSection] 外部账号登录轮询失败", error);
        setPhase("error");
        setMessage(
          intl.formatMessage(
            { id: "settings.modelProvider.externalAccount.error" },
            {
              provider: providerKey,
              error: error instanceof Error ? error.message : String(error),
            },
          ),
        );
      }
    };
    timer = setTimeout(poll, 1_000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [phase, intl, providerKey, providerSettingsService]);

  const close = () => {
    if (providerKey) {
      void providerSettingsService.cancelExternalAccountLogin?.(providerKey);
    }
    onOpenChange(false);
  };

  const startLogin = async () => {
    if (!providerKey) return;
    const beginLogin = providerSettingsService.beginExternalAccountLogin;
    if (!beginLogin) {
      setPhase("error");
      setMessage(
        intl.formatMessage({ id: "settings.modelProvider.externalAccount.unsupported" }),
      );
      return;
    }
    setPhase("starting");
    setMessage(null);
    try {
      const result = await beginLogin(providerKey, {
        force: false,
        locale: providerLocale,
        fields: normalizeExternalAccountFields(providerKey, fieldValues),
      });
      if (result.status === "already-connected") {
        const status = await providerSettingsService.getExternalAccountStatus?.(providerKey);
        const providerId = result.providerId ?? status?.providerId;
        if (providerId) {
          onConnectedRef.current(providerId);
        } else {
          setPhase("error");
          setMessage(
            intl.formatMessage({ id: "settings.modelProvider.externalAccount.unsupported" }),
          );
        }
        return;
      }
      setPending({
        ...(result.authorizeUrl ? { authorizeUrl: result.authorizeUrl } : {}),
        ...(result.userCode ? { userCode: result.userCode } : {}),
        ...(result.verificationUri ? { verificationUri: result.verificationUri } : {}),
        ...(result.instructions ? { instructions: result.instructions } : {}),
      });
      setPhase("pending");
      const target = result.authorizeUrl ?? result.verificationUri;
      if (target) platform.openExternal(target);
    } catch (error) {
      setPhase("error");
      setMessage(
        intl.formatMessage(
          { id: "settings.modelProvider.externalAccount.error" },
          {
            provider: providerKey,
            error: error instanceof Error ? error.message : String(error),
          },
        ),
      );
    }
  };

  const saveKey = async () => {
    if (!providerKey || !apiKeyInput.trim()) return;
    const save = providerSettingsService.saveExternalAccountApiKey;
    if (!save) {
      setPhase("error");
      setMessage(
        intl.formatMessage({ id: "settings.modelProvider.externalAccount.unsupported" }),
      );
      return;
    }
    setPhase("starting");
    setMessage(null);
    try {
      const status = await save(providerKey, {
        apiKey: apiKeyInput.trim(),
        fields: normalizeExternalAccountFields(providerKey, fieldValues),
      });
      if (status.providerId) {
        onConnectedRef.current(status.providerId);
        return;
      }
      const read = await providerSettingsService.getExternalAccountStatus?.(providerKey);
      if (read?.providerId) {
        onConnectedRef.current(read.providerId);
        return;
      }
      setPhase("error");
      setMessage(
        intl.formatMessage({ id: "settings.modelProvider.externalAccount.unsupported" }),
      );
    } catch (error) {
      setPhase("error");
      setMessage(
        intl.formatMessage(
          { id: "settings.modelProvider.externalAccount.error" },
          {
            provider: providerKey,
            error: error instanceof Error ? error.message : String(error),
          },
        ),
      );
    }
  };

  return (
    <Dialog
      open={providerKey !== null}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogTitle>
          {providerKey ? EXTERNAL_ACCOUNT_PROVIDER_NAMES[providerKey] : ""}
        </DialogTitle>
        <DialogDescription>
          {intl.formatMessage(
            { id: "settings.modelProvider.externalAccount.loginDescription" },
            {
              provider: providerKey ? EXTERNAL_ACCOUNT_PROVIDER_NAMES[providerKey] : "",
            },
          )}
        </DialogDescription>
        {fields.map((field) => (
          <div key={field.key}>
            <label className="mb-1 block text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: field.labelId })}
            </label>
            <Input
              type="text"
              value={fieldValues[field.key] ?? ""}
              placeholder={field.placeholder}
              onChange={(event) =>
                setFieldValues((current) => ({ ...current, [field.key]: event.target.value }))
              }
            />
          </div>
        ))}
        {phase === "starting" ? (
          <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.modelProvider.externalAccount.waiting" })}
          </div>
        ) : null}
        {phase === "pending" && pending ? (
          <div className="space-y-2 rounded-lg border border-border bg-surface-muted px-3 py-2">
            <p className="text-ui-sm text-foreground-subtle">
              {pending.instructions ??
                intl.formatMessage({ id: "settings.modelProvider.externalAccount.waiting" })}
            </p>
            {pending.userCode ? (
              <p className="text-ui-base font-medium text-foreground">
                {intl.formatMessage(
                  { id: "settings.modelProvider.externalAccount.userCode" },
                  { code: pending.userCode },
                )}
              </p>
            ) : null}
            {pending.authorizeUrl || pending.verificationUri ? (
              <Button
                type="button"
                size="sm"
                onClick={() =>
                  platform.openExternal(pending.authorizeUrl ?? pending.verificationUri ?? "")
                }
              >
                <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                {intl.formatMessage({
                  id: "settings.modelProvider.externalAccount.openBrowser",
                })}
              </Button>
            ) : null}
          </div>
        ) : null}
        {phase === "error" && message ? (
          <p role="alert" className="text-ui-base text-destructive">
            {message}
          </p>
        ) : null}
        {providerKey && EXTERNAL_ACCOUNT_SUPPORTS_KEY[providerKey] ? (
          <div className="space-y-2 border-t border-border pt-3">
            <label className="block text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.externalAccount.apiKey" })}
            </label>
            <div className="flex items-center gap-2">
              <Input
                type="password"
                value={apiKeyInput}
                placeholder={intl.formatMessage({
                  id: "settings.modelProvider.externalAccount.apiKeyPlaceholder",
                })}
                onChange={(event) => setApiKeyInput(event.target.value)}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={phase === "starting" || apiKeyInput.trim().length === 0}
                onClick={() => void saveKey()}
              >
                {intl.formatMessage({
                  id: "settings.modelProvider.externalAccount.saveApiKey",
                })}
              </Button>
            </div>
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          {phase !== "pending" ? (
            <Button
              type="button"
              size="sm"
              disabled={phase === "starting"}
              onClick={() => void startLogin()}
            >
              {intl.formatMessage({ id: "settings.modelProvider.externalAccount.login" })}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={close}>
            {intl.formatMessage({ id: "settings.modelProvider.externalAccount.close" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
