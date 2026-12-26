/* eslint-disable max-lines -- 模型供应商卡片仍在迁移期集中维护多个紧耦合区块，后续拆分时再移除。 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type {
  ProviderSettingsFormProvider,
  ProviderSettingsFormModel,
} from "@/lib/providerSettingsFormTypes.js";
import type { ModelConnectivityResult, OpenaiAccountMethod } from "@zcode/shared";
import { toZhOrEnLocale } from "@zcode/shared";
import type { ExternalAccountProviderKey } from "@zcode/services";
import type { ProviderApiType } from "@zcode/provider";
import {
  TID_MODEL_PROVIDER_ADD_MODEL_BUTTON,
  TID_MODEL_PROVIDER_BASE_URL_INPUT,
  TID_MODEL_PROVIDER_MODEL_DELETE_BUTTON,
  TID_MODEL_PROVIDER_MODEL_INPUT,
  TID_MODEL_PROVIDER_NAME_EDIT_BUTTON,
  TID_MODEL_PROVIDER_NAME_INPUT,
  TID_MODEL_PROVIDER_PRESET_ITEM,
  TID_MODEL_PROVIDER_PRESET_TRIGGER,
  testId,
} from "@zcode/shared/test-ids";
import {
  CopyIcon,
  InfoIcon,
  LoaderCircleIcon,
  LockKeyholeIcon,
  Plus,
  Pencil,
  Trash2,
  MoreHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useServices } from "@/hooks/useServices.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { logger } from "@/logger.js";
import { TECHNICAL_INPUT_ATTRIBUTES } from "@/lib/technicalInputAttributes.js";
import { ApiKeyInput } from "./ApiKeyInput.js";
import { ModelRowInput } from "./ProviderFormControls.js";
import { PresetProviderApiKeyBanner } from "./PresetProviderApiKeyBanner.js";
import { type ProviderModelDraftValues } from "@/settings/model-provider-section/ProviderModelMetadata.js";
import { ProviderModelMetadataDialog } from "@/settings/model-provider-section/ProviderModelMetadataDialog.js";
import {
  PROVIDER_CONNECTION_API_FORMATS,
  ProviderApiFormatSelect,
  resolveProviderConnectionApiFormatDisplayLabel,
} from "@/settings/model-provider-section/ProviderApiFormatSelect.js";
import { SortableProviderModelList } from "@/settings/model-provider-section/SortableProviderModelList.js";
import { useProviderModelDraft } from "@/settings/model-provider-section/useProviderModelDraft.js";
import { ProviderLogo } from "@/settings/model-provider-section/ProviderLogo.js";
import {
  CUSTOM_PROVIDER_PRESET_ID,
  PROVIDER_PRESETS,
} from "@/settings/model-provider-section/providerPresets.js";
import {
  EXTERNAL_ACCOUNT_FIELDS,
  initialExternalAccountFields,
  normalizeExternalAccountFields,
} from "./externalAccountUi.js";
import type { ProviderConfigObject } from "@zcode/provider";

export {
  resolveProviderConnectionApiFormatDisplayLabel,
  resolveProviderConnectionApiFormatOptions,
} from "@/settings/model-provider-section/ProviderApiFormatSelect.js";
export { formatModelContextWindowLabel } from "@/lib/tokenNumberFormat.js";

export function resolveProviderApiFormatOptions(
  _provider: Pick<ProviderSettingsFormProvider, "config" | "models">,
): ProviderApiType[] {
  return [...PROVIDER_CONNECTION_API_FORMATS];
}

export function shouldShowProviderApiFormat(
  _provider: Pick<ProviderSettingsFormProvider, "providerId">,
): boolean {
  return true;
}

export function ProviderCardHeader({
  providerName,
  logo,
  editingName,
  nameValue,
  nameEditable = true,
  onNameChange,
  onNameBlur,
  onNameKeyDown,
  onNameCompositionEnd,
  onNameCompositionStart,
  onStartEditName,
  onDelete,
  actionsVisible = true,
  providerToggle,
}: {
  providerName: string;
  logo?: ProviderConfigObject["logo"];
  editingName: boolean;
  nameValue: string;
  nameEditable?: boolean;
  onNameChange: (value: string) => void;
  onNameBlur: () => void;
  onNameKeyDown: (event: ReactKeyboardEvent) => void;
  onNameCompositionEnd?: () => void;
  onNameCompositionStart?: () => void;
  onStartEditName: () => void;
  onDelete?: () => void;
  actionsVisible?: boolean;
  providerToggle?: ReactNode;
}) {
  const { intl } = useZCodeIntl();
  const renameRequestedRef = useRef(false);
  const secondaryActionsVisible = actionsVisible && (nameEditable || Boolean(onDelete));

  return (
    <div className="flex items-center justify-between gap-3" data-testid="model-provider-header">
      <div className="flex min-w-0 items-center gap-2">
        <ProviderLogo logo={logo} className="size-5" />
        {editingName ? (
          <Input
            {...TECHNICAL_INPUT_ATTRIBUTES}
            autoFocus
            data-testid={TID_MODEL_PROVIDER_NAME_INPUT}
            type="text"
            size="lg"
            className="w-auto min-w-0 text-ui-lg font-semibold"
            value={nameValue}
            onChange={(event) => onNameChange(event.target.value)}
            onCompositionEnd={onNameCompositionEnd}
            onCompositionStart={onNameCompositionStart}
            onBlur={onNameBlur}
            onKeyDown={onNameKeyDown}
          />
        ) : (
          <>
            <div className="min-w-0 truncate text-ui-lg font-semibold text-foreground">
              {providerName}
            </div>
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {providerToggle}
        {secondaryActionsVisible ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-testid="model-provider-actions-button"
                aria-label={intl.formatMessage({ id: "common.more" })}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(event) => {
                // 退场动画中的菜单仍会因鼠标移动抢焦点，必须关闭后再挂载并聚焦输入框。
                if (renameRequestedRef.current) {
                  event.preventDefault();
                  renameRequestedRef.current = false;
                  onStartEditName();
                }
              }}
            >
              {nameEditable ? (
                <DropdownMenuItem
                  data-testid={TID_MODEL_PROVIDER_NAME_EDIT_BUTTON}
                  onSelect={() => {
                    renameRequestedRef.current = true;
                  }}
                >
                  <Pencil className="size-3.5" />
                  {intl.formatMessage({ id: "settings.modelProvider.renameProvider" })}
                </DropdownMenuItem>
              ) : null}
              {nameEditable && onDelete ? <DropdownMenuSeparator /> : null}
              {onDelete ? (
                <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                  <Trash2 className="size-3.5" />
                  {intl.formatMessage({ id: "common.delete" })}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </div>
  );
}

export function ProviderConnectionSection({
  provider,
  readOnly,
  apiFormat,
  baseUrlValue,
  showProviderPresets,
  providerPresetId,
  onProviderPresetChange,
  onApiFormatChange,
  onBaseUrlChange,
  onBaseUrlBlur,
  onBaseUrlKeyDown,
  onBaseUrlCompositionStart,
  onBaseUrlCompositionEnd,
}: {
  provider: ProviderSettingsFormProvider;
  readOnly?: boolean;
  apiFormat: ProviderApiType;
  baseUrlValue: string;
  showProviderPresets?: boolean;
  providerPresetId?: string;
  onProviderPresetChange?: (presetId: string) => void;
  onApiFormatChange: (value: ProviderApiType) => void;
  onBaseUrlChange: (value: string) => void;
  onBaseUrlBlur: () => void;
  onBaseUrlKeyDown?: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  onBaseUrlCompositionStart?: () => void;
  onBaseUrlCompositionEnd?: () => void;
}) {
  const { intl } = useZCodeIntl();
  const showApiFormat = shouldShowProviderApiFormat(provider);
  const readOnlyBaseUrl = provider.config.api?.baseUrl ?? "";
  const resolvedApiFormat = provider.config.api?.type ?? "anthropic-messages";

  const renderReadOnlyField = (label: string, value: string) => (
    <div>
      <label className="mb-1 block text-ui-base text-foreground-subtle">{label}</label>
      <div className="flex min-h-8 items-center gap-2 rounded-lg border border-input-border bg-input px-3 py-1.5 text-ui-base text-foreground">
        <span className="min-w-0 flex-1 break-all">{value || "-"}</span>
        <span
          role="img"
          aria-label={intl.formatMessage(
            { id: "settings.modelProvider.readOnlyField" },
            { field: label },
          )}
          className="shrink-0 text-foreground-subtle"
        >
          <LockKeyholeIcon className="size-3.5" aria-hidden="true" />
        </span>
      </div>
    </div>
  );

  if (readOnly) {
    return (
      <>
        {renderReadOnlyField(
          intl.formatMessage({ id: "settings.modelProvider.baseUrl" }),
          readOnlyBaseUrl,
        )}
        {showApiFormat
          ? renderReadOnlyField(
              intl.formatMessage({ id: "settings.modelProvider.apiFormat" }),
              resolveProviderConnectionApiFormatDisplayLabel(intl, resolvedApiFormat),
            )
          : null}
      </>
    );
  }

  return (
    <>
      {showProviderPresets && onProviderPresetChange ? (
        <div>
          <label className="mb-1 block text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.providerPreset" })}
          </label>
          <Select
            value={providerPresetId ?? CUSTOM_PROVIDER_PRESET_ID}
            onValueChange={onProviderPresetChange}
          >
            <SelectTrigger
              data-testid={TID_MODEL_PROVIDER_PRESET_TRIGGER}
              size="lg"
              className="w-full justify-between"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem
                value={CUSTOM_PROVIDER_PRESET_ID}
                data-testid={testId(TID_MODEL_PROVIDER_PRESET_ITEM, CUSTOM_PROVIDER_PRESET_ID)}
              >
                {intl.formatMessage({ id: "settings.modelProvider.providerPreset.custom" })}
              </SelectItem>
              {PROVIDER_PRESETS.map((preset) => (
                <SelectItem
                  key={preset.id}
                  value={preset.id}
                  data-testid={testId(TID_MODEL_PROVIDER_PRESET_ITEM, preset.id)}
                >
                  {preset.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <div>
        <label className="mb-1 block text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.baseUrl" })}
        </label>
        <Input
          {...TECHNICAL_INPUT_ATTRIBUTES}
          type="text"
          size="lg"
          data-testid={TID_MODEL_PROVIDER_BASE_URL_INPUT}
          value={baseUrlValue}
          placeholder={intl.formatMessage({
            id: "settings.modelProvider.baseUrlPlaceholder",
          })}
          onChange={(event) => onBaseUrlChange(event.target.value)}
          onBlur={onBaseUrlBlur}
          onKeyDown={onBaseUrlKeyDown}
          onCompositionStart={onBaseUrlCompositionStart}
          onCompositionEnd={onBaseUrlCompositionEnd}
        />
      </div>
      {showApiFormat ? (
        <div>
          <label className="mb-1 block text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.apiFormat" })}
          </label>
          <ProviderApiFormatSelect value={apiFormat} onChange={onApiFormatChange} />
        </div>
      ) : null}
    </>
  );
}

/**
 * OpenCode Go 登录 Provider 的账号区块。登录码和 token 都在 Host 侧处理，
 * 卡片只展示状态、设备码和操作按钮。
 */
export function ProviderOpencodeAccountSection({ providerId }: { providerId: string }) {
  const { intl } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [status, setStatus] = useState<{
    connected: boolean;
    availability: "available" | "unavailable" | "unknown";
    unavailableReason?: string;
    orgId?: string;
    modelCount: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<{
    userCode: string;
    verificationUri: string;
    intervalMs: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    const read = providerSettingsService.getOpencodeAccountStatus;
    if (!read) return;
    try {
      setStatus(await read());
    } catch (readError) {
      logger.warn("[ProviderCardSections] 读取 OpenCode 账号状态失败", readError);
    }
  }, [providerSettingsService]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, providerId]);

  useEffect(() => {
    if (!login) return;
    const pollLogin = providerSettingsService.pollOpencodeLogin;
    if (!pollLogin) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await pollLogin();
        if (cancelled) return;
        if (result.status === "pending") {
          timer = setTimeout(poll, result.intervalMs);
          return;
        }
        setLogin(null);
        if (result.status === "success") {
          await refreshStatus();
          return;
        }
        setError(
          result.status === "not-entitled"
            ? intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.notEntitled" })
            : result.status === "expired"
              ? intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.expired" })
              : result.status === "access_denied"
                ? intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.denied" })
                : (result.message ??
                  intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.genericError" })),
        );
      } catch (pollError) {
        if (cancelled) return;
        logger.error("[ProviderCardSections] OpenCode 登录轮询失败", pollError);
        setLogin(null);
        setError(
          intl.formatMessage(
            { id: "settings.modelProvider.opencodeLogin.error" },
            { error: pollError instanceof Error ? pollError.message : String(pollError) },
          ),
        );
      }
    };
    timer = setTimeout(poll, login.intervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [login, providerSettingsService, refreshStatus, intl]);

  const startLogin = async () => {
    const beginLogin = providerSettingsService.beginOpencodeLogin;
    if (!beginLogin) {
      setError(intl.formatMessage({ id: "settings.modelProvider.opencodeAccount.unsupported" }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await beginLogin(true);
      if (result.status === "already-connected") {
        await refreshStatus();
        return;
      }
      if (!result.userCode || !result.verificationUri || !result.intervalMs) {
        setError(
          intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.invalidResponse" }),
        );
        return;
      }
      setLogin({
        userCode: result.userCode,
        verificationUri: result.verificationUri,
        intervalMs: result.intervalMs,
      });
      platform.openExternal(result.verificationUri);
    } catch (loginError) {
      logger.error("[ProviderCardSections] 启动 OpenCode 登录失败", loginError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.opencodeLogin.error" },
          { error: loginError instanceof Error ? loginError.message : String(loginError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const refreshModels = async () => {
    const refresh = providerSettingsService.refreshOpencodeModels;
    if (!refresh) return;
    setBusy(true);
    setError(null);
    try {
      await refresh(providerId);
      await refreshStatus();
    } catch (refreshError) {
      logger.error("[ProviderCardSections] 刷新 OpenCode 模型失败", refreshError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.opencodeAccount.refreshFailed" },
          { error: refreshError instanceof Error ? refreshError.message : String(refreshError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    const signOut = providerSettingsService.logoutOpencodeAccount;
    if (!signOut) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await signOut());
    } catch (logoutError) {
      logger.error("[ProviderCardSections] 退出 OpenCode 登录失败", logoutError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.opencodeAccount.logoutFailed" },
          { error: logoutError instanceof Error ? logoutError.message : String(logoutError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const connected = status?.connected === true;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <label className="shrink-0 whitespace-nowrap text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.opencodeAccount.title" })}
        </label>
        <span
          className="flex min-w-0 items-center gap-1.5 text-ui-sm"
          title={connected && status?.orgId ? status.orgId : undefined}
        >
          <span
            className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-success" : "bg-foreground-subtlest"}`}
            aria-hidden="true"
          />
          <span className="truncate">
            {connected
              ? intl.formatMessage(
                  { id: "settings.modelProvider.opencodeAccount.connected" },
                  { count: String(status?.modelCount ?? 0) },
                )
              : intl.formatMessage({ id: "settings.modelProvider.opencodeAccount.disconnected" })}
          </span>
        </span>
      </div>
      {login ? (
        <div className="space-y-2 rounded-lg border border-border bg-surface-muted px-3 py-2">
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.codeLabel" })}
          </p>
          <p className="text-center font-mono text-xl tracking-widest">{login.userCode}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => platform.openExternal(login.verificationUri)}
            >
              {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.openBrowser" })}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setLogin(null)}>
              {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.close" })}
            </Button>
          </div>
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.opencodeLogin.waiting" })}
          </p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={connected ? "outline" : "default"}
          disabled={busy || login !== null}
          onClick={() => void startLogin()}
        >
          {busy && !connected ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : null}
          {intl.formatMessage({
            id: connected
              ? "settings.modelProvider.opencodeAccount.relogin"
              : "settings.modelProvider.opencodeAccount.login",
          })}
        </Button>
        {connected ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void refreshModels()}
            >
              {intl.formatMessage({ id: "settings.modelProvider.opencodeAccount.refreshModels" })}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void logout()}
            >
              {intl.formatMessage({ id: "settings.modelProvider.opencodeAccount.logout" })}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** DeepSeek 账户区块：登录在 Host 的 loopback 回调里完成，卡片只展示状态和授权链接。 */
export function ProviderDeepseekAccountSection({ providerId }: { providerId: string }) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [status, setStatus] = useState<{
    connected: boolean;
    availability: "available" | "unavailable";
    unavailableReason?: string;
    userId?: string;
    accountName?: string;
    modelCount: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<{ authorizeUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const deepseekLocale = locale.toLowerCase().startsWith("zh") ? "zh_CN" : "en_US";

  const refreshStatus = useCallback(async () => {
    const read = providerSettingsService.getDeepseekAccountStatus;
    if (!read) return;
    try {
      setStatus(await read());
    } catch (readError) {
      logger.warn("[ProviderCardSections] 读取 DeepSeek 账户状态失败", readError);
    }
  }, [providerSettingsService]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, providerId]);

  useEffect(() => {
    // 余额/资料接口返回 401/40003 时 Host 会清 token 并刷新 Provider View；
    // 卡片跟随该事件刷新，才能从「已登录」切回登录按钮，而不是停在过期状态。
    const subscription = providerSettingsService.onDidChange(() => {
      void refreshStatus();
    });
    return () => subscription.dispose();
  }, [providerSettingsService, refreshStatus]);

  useEffect(() => {
    if (!login) return;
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
        setLogin(null);
        if (result.status === "success") {
          await refreshStatus();
          return;
        }
        setError(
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
      } catch (pollError) {
        if (cancelled) return;
        logger.error("[ProviderCardSections] DeepSeek 登录轮询失败", pollError);
        setLogin(null);
        setError(
          intl.formatMessage(
            { id: "settings.modelProvider.deepseekLogin.error" },
            { error: pollError instanceof Error ? pollError.message : String(pollError) },
          ),
        );
      }
    };
    timer = setTimeout(poll, 1_000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [login, providerSettingsService, refreshStatus, intl]);

  const startLogin = async () => {
    const beginLogin = providerSettingsService.beginDeepseekLogin;
    if (!beginLogin) {
      setError(intl.formatMessage({ id: "settings.modelProvider.deepseekAccount.unsupported" }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await beginLogin({ force: true, locale: deepseekLocale });
      if (result.status === "already-connected") {
        await refreshStatus();
        return;
      }
      if (!result.authorizeUrl) {
        setError(
          intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.invalidResponse" }),
        );
        return;
      }
      setLogin({ authorizeUrl: result.authorizeUrl });
      platform.openExternal(result.authorizeUrl);
    } catch (loginError) {
      logger.error("[ProviderCardSections] 启动 DeepSeek 登录失败", loginError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.deepseekLogin.error" },
          { error: loginError instanceof Error ? loginError.message : String(loginError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const cancelLogin = async () => {
    setLogin(null);
    await providerSettingsService.cancelDeepseekLogin?.();
  };

  const refreshModels = async () => {
    const refresh = providerSettingsService.refreshDeepseekModels;
    if (!refresh) return;
    setBusy(true);
    setError(null);
    try {
      await refresh(providerId);
      await refreshStatus();
    } catch (refreshError) {
      logger.error("[ProviderCardSections] 刷新 DeepSeek 模型失败", refreshError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.deepseekAccount.refreshFailed" },
          { error: refreshError instanceof Error ? refreshError.message : String(refreshError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    const signOut = providerSettingsService.logoutDeepseekAccount;
    if (!signOut) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await signOut());
    } catch (logoutError) {
      logger.error("[ProviderCardSections] 退出 DeepSeek 登录失败", logoutError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.deepseekAccount.logoutFailed" },
          { error: logoutError instanceof Error ? logoutError.message : String(logoutError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const connected = status?.connected === true;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <label className="shrink-0 whitespace-nowrap text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.deepseekAccount.title" })}
        </label>
        <span
          className="flex min-w-0 items-center gap-1.5 text-ui-sm"
          title={status?.accountName ?? status?.userId}
        >
          <span
            className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-success" : "bg-foreground-subtlest"}`}
            aria-hidden="true"
          />
          <span className="truncate">
            {connected
              ? intl.formatMessage(
                  { id: "settings.modelProvider.deepseekAccount.connected" },
                  { count: String(status?.modelCount ?? 0) },
                )
              : intl.formatMessage({
                  id: "settings.modelProvider.deepseekAccount.disconnected",
                })}
          </span>
        </span>
      </div>
      {login ? (
        <div className="space-y-2 rounded-lg border border-border bg-surface-muted px-3 py-2">
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.waiting" })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => platform.openExternal(login.authorizeUrl)}
            >
              {intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.openBrowser" })}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void cancelLogin()}>
              {intl.formatMessage({ id: "settings.modelProvider.deepseekLogin.close" })}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={connected ? "outline" : "default"}
          disabled={busy || login !== null}
          onClick={() => void startLogin()}
        >
          {busy && !connected ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : null}
          {intl.formatMessage({
            id: connected
              ? "settings.modelProvider.deepseekAccount.relogin"
              : "settings.modelProvider.deepseekAccount.login",
          })}
        </Button>
        {connected ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void refreshModels()}
            >
              {intl.formatMessage({ id: "settings.modelProvider.deepseekAccount.refreshModels" })}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void logout()}
            >
              {intl.formatMessage({ id: "settings.modelProvider.deepseekAccount.logout" })}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

type OpenaiCardLogin =
  | { readonly kind: "browser"; readonly authorizeUrl: string; readonly intervalMs: number }
  | {
      readonly kind: "code";
      readonly userCode: string;
      readonly verificationUri: string;
      readonly intervalMs: number;
    };

/** OpenAI 账户区块：ChatGPT / Codex 登录由 Host 完成，卡片只展示状态与授权入口。 */
export function ProviderOpenaiAccountSection({
  providerId,
  method,
}: {
  providerId: string;
  method: OpenaiAccountMethod;
}) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [status, setStatus] = useState<{
    connected: boolean;
    availability: "available" | "unavailable";
    unavailableReason?: string;
    accountID?: string;
    email?: string;
    modelCount: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<OpenaiCardLogin | null>(null);
  const [error, setError] = useState<string | null>(null);

  const providerLocale = locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";

  const refreshStatus = useCallback(async () => {
    const read = providerSettingsService.getOpenaiAccountStatus;
    if (!read) return;
    try {
      setStatus(await read(method));
    } catch (readError) {
      logger.warn("[ProviderCardSections] 读取 OpenAI 账户状态失败", readError);
    }
  }, [method, providerSettingsService]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, providerId]);

  useEffect(() => {
    // 凭据失效/刷新由 Host 更新账号事实并刷新 Provider View；卡片跟随同一事件源。
    const subscription = providerSettingsService.onDidChange(() => {
      void refreshStatus();
    });
    return () => subscription.dispose();
  }, [providerSettingsService, refreshStatus]);

  useEffect(() => {
    if (!login) return;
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
        setLogin(null);
        if (result.status === "success") {
          await refreshStatus();
          return;
        }
        setError(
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
      } catch (pollError) {
        if (cancelled) return;
        logger.error("[ProviderCardSections] OpenAI 登录轮询失败", pollError);
        setLogin(null);
        setError(
          intl.formatMessage(
            { id: "settings.modelProvider.openaiLogin.error" },
            { error: pollError instanceof Error ? pollError.message : String(pollError) },
          ),
        );
      }
    };
    timer = setTimeout(poll, intervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [login, providerSettingsService, refreshStatus, intl]);

  const startLogin = async () => {
    const beginLogin = providerSettingsService.beginOpenaiLogin;
    if (!beginLogin) {
      setError(intl.formatMessage({ id: "settings.modelProvider.openaiAccount.unsupported" }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await beginLogin({ method, force: true, locale: providerLocale });
      if (result.status === "already-connected") {
        await refreshStatus();
        return;
      }
      if (result.authorizeUrl) {
        const nextLogin: OpenaiCardLogin = {
          kind: "browser",
          authorizeUrl: result.authorizeUrl,
          intervalMs: result.intervalMs ?? 1_000,
        };
        setLogin(nextLogin);
        platform.openExternal(result.authorizeUrl);
        return;
      }
      if (result.userCode && result.verificationUri) {
        const nextLogin: OpenaiCardLogin = {
          kind: "code",
          userCode: result.userCode,
          verificationUri: result.verificationUri,
          intervalMs: result.intervalMs ?? 8_000,
        };
        setLogin(nextLogin);
        platform.openExternal(result.verificationUri);
        return;
      }
      setError(intl.formatMessage({ id: "settings.modelProvider.openaiLogin.invalidResponse" }));
    } catch (loginError) {
      logger.error("[ProviderCardSections] 启动 OpenAI 登录失败", loginError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.openaiLogin.error" },
          { error: loginError instanceof Error ? loginError.message : String(loginError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const cancelLogin = async () => {
    setLogin(null);
    await providerSettingsService.cancelOpenaiLogin?.();
  };

  const logout = async () => {
    const signOut = providerSettingsService.logoutOpenaiAccount;
    if (!signOut) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await signOut(method));
    } catch (logoutError) {
      logger.error("[ProviderCardSections] 退出 OpenAI 登录失败", logoutError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.openaiAccount.logoutFailed" },
          { error: logoutError instanceof Error ? logoutError.message : String(logoutError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const connected = status?.connected === true;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <label className="shrink-0 whitespace-nowrap text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.openaiAccount.title" })}
        </label>
        <span
          className="flex min-w-0 items-center gap-1.5 text-ui-sm"
          title={status?.email ?? status?.accountID}
        >
          <span
            className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-success" : "bg-foreground-subtlest"}`}
            aria-hidden="true"
          />
          <span className="truncate">
            {connected
              ? intl.formatMessage(
                  { id: "settings.modelProvider.openaiAccount.connected" },
                  { count: String(status?.modelCount ?? 0) },
                )
              : intl.formatMessage({
                  id: "settings.modelProvider.openaiAccount.disconnected",
                })}
          </span>
        </span>
      </div>
      {login ? (
        <div className="space-y-2 rounded-lg border border-border bg-surface-muted px-3 py-2">
          {login.kind === "code" ? (
            <>
              <p className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.codeLabel" })}
              </p>
              <p className="text-center font-mono text-xl tracking-widest">{login.userCode}</p>
            </>
          ) : null}
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.waiting" })}
          </p>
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
              {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.openBrowser" })}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void cancelLogin()}>
              {intl.formatMessage({ id: "settings.modelProvider.openaiLogin.close" })}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={connected ? "outline" : "default"}
          disabled={busy || login !== null}
          onClick={() => void startLogin()}
        >
          {busy && !connected ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : null}
          {intl.formatMessage({
            id: connected
              ? "settings.modelProvider.openaiAccount.relogin"
              : "settings.modelProvider.openaiAccount.login",
          })}
        </Button>
        {connected ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void logout()}
          >
            {intl.formatMessage({ id: "settings.modelProvider.openaiAccount.logout" })}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** GitHub Copilot 账户区块：设备码登录由 Host 完成权益检查与模型同步。 */
export function ProviderGithubCopilotAccountSection({ providerId }: { providerId: string }) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [status, setStatus] = useState<{
    connected: boolean;
    availability: "available" | "unavailable";
    unavailableReason?: string;
    login?: string;
    modelCount: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<{
    userCode: string;
    verificationUri: string;
    intervalMs: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const providerLocale = locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";

  const refreshStatus = useCallback(async () => {
    const read = providerSettingsService.getGithubCopilotAccountStatus;
    if (!read) return;
    try {
      setStatus(await read());
    } catch (readError) {
      logger.warn("[ProviderCardSections] 读取 GitHub Copilot 账户状态失败", readError);
    }
  }, [providerSettingsService]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, providerId]);

  useEffect(() => {
    const subscription = providerSettingsService.onDidChange(() => {
      void refreshStatus();
    });
    return () => subscription.dispose();
  }, [providerSettingsService, refreshStatus]);

  useEffect(() => {
    if (!login) return;
    const pollLogin = providerSettingsService.pollGithubCopilotLogin;
    if (!pollLogin) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await pollLogin();
        if (cancelled) return;
        if (result.status === "pending") {
          timer = setTimeout(poll, result.intervalMs);
          return;
        }
        setLogin(null);
        if (result.status === "success") {
          await refreshStatus();
          return;
        }
        setError(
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
      } catch (pollError) {
        if (cancelled) return;
        logger.error("[ProviderCardSections] GitHub Copilot 登录轮询失败", pollError);
        setLogin(null);
        setError(
          intl.formatMessage(
            { id: "settings.modelProvider.githubCopilotLogin.error" },
            { error: pollError instanceof Error ? pollError.message : String(pollError) },
          ),
        );
      }
    };
    timer = setTimeout(poll, login.intervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [login, providerSettingsService, refreshStatus, intl]);

  const startLogin = async () => {
    const beginLogin = providerSettingsService.beginGithubCopilotLogin;
    if (!beginLogin) {
      setError(
        intl.formatMessage({ id: "settings.modelProvider.githubCopilotAccount.unsupported" }),
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await beginLogin({ force: true, locale: providerLocale });
      if (result.status === "already-connected") {
        await refreshStatus();
        return;
      }
      if (!result.userCode || !result.verificationUri || !result.intervalMs) {
        setError(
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
      platform.openExternal(result.verificationUri);
    } catch (loginError) {
      logger.error("[ProviderCardSections] 启动 GitHub Copilot 登录失败", loginError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.githubCopilotLogin.error" },
          { error: loginError instanceof Error ? loginError.message : String(loginError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const copyCode = async () => {
    if (!login) return;
    try {
      await navigator.clipboard.writeText(login.userCode);
    } catch (copyError) {
      logger.warn("[ProviderCardSections] 复制 GitHub Copilot 设备码失败", copyError);
    }
  };

  const cancelLogin = async () => {
    setLogin(null);
    await providerSettingsService.cancelGithubCopilotLogin?.();
  };

  const refreshModels = async () => {
    const refresh = providerSettingsService.refreshGithubCopilotModels;
    if (!refresh) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await refresh(providerId));
    } catch (refreshError) {
      logger.error("[ProviderCardSections] 刷新 GitHub Copilot 模型失败", refreshError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.githubCopilotAccount.refreshFailed" },
          { error: refreshError instanceof Error ? refreshError.message : String(refreshError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    const signOut = providerSettingsService.logoutGithubCopilotAccount;
    if (!signOut) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await signOut());
    } catch (logoutError) {
      logger.error("[ProviderCardSections] 退出 GitHub Copilot 登录失败", logoutError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.githubCopilotAccount.logoutFailed" },
          { error: logoutError instanceof Error ? logoutError.message : String(logoutError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const connected = status?.connected === true;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <label className="shrink-0 whitespace-nowrap text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.githubCopilotAccount.title" })}
        </label>
        <span className="flex min-w-0 items-center gap-1.5 text-ui-sm" title={status?.login}>
          <span
            className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-success" : "bg-foreground-subtlest"}`}
            aria-hidden="true"
          />
          <span className="truncate">
            {connected
              ? intl.formatMessage(
                  { id: "settings.modelProvider.githubCopilotAccount.connected" },
                  { count: String(status?.modelCount ?? 0) },
                )
              : intl.formatMessage({
                  id: "settings.modelProvider.githubCopilotAccount.disconnected",
                })}
          </span>
        </span>
      </div>
      {login ? (
        <div className="space-y-2 rounded-lg border border-border bg-surface-muted px-3 py-2">
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.codeLabel" })}
          </p>
          <p className="text-center font-mono text-xl tracking-widest">{login.userCode}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => platform.openExternal(login.verificationUri)}
            >
              {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.openBrowser" })}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void copyCode()}>
              <CopyIcon className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.copyCode" })}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void cancelLogin()}>
              {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.close" })}
            </Button>
          </div>
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.githubCopilotLogin.waiting" })}
          </p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={connected ? "outline" : "default"}
          disabled={busy || login !== null}
          onClick={() => void startLogin()}
        >
          {busy && !connected ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : null}
          {intl.formatMessage({
            id: connected
              ? "settings.modelProvider.githubCopilotAccount.relogin"
              : "settings.modelProvider.githubCopilotAccount.login",
          })}
        </Button>
        {connected ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void refreshModels()}
            >
              {intl.formatMessage({
                id: "settings.modelProvider.githubCopilotAccount.refreshModels",
              })}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void logout()}
            >
              {intl.formatMessage({ id: "settings.modelProvider.githubCopilotAccount.logout" })}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Anthropic 账户区块：Claude 浏览器 OAuth 由 Host 交换授权码，卡片只展示状态和输入入口。 */
export function ProviderAnthropicAccountSection({ providerId }: { providerId: string }) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [status, setStatus] = useState<{
    connected: boolean;
    availability: "available" | "unavailable";
    unavailableReason?: string;
    modelCount: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<{ authorizeUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const providerLocale = locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";

  const refreshStatus = useCallback(async () => {
    const read = providerSettingsService.getAnthropicAccountStatus;
    if (!read) return;
    try {
      setStatus(await read());
    } catch (readError) {
      logger.warn("[ProviderCardSections] 读取 Anthropic 账户状态失败", readError);
    }
  }, [providerSettingsService]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, providerId]);

  useEffect(() => {
    const subscription = providerSettingsService.onDidChange(() => {
      void refreshStatus();
    });
    return () => subscription.dispose();
  }, [providerSettingsService, refreshStatus]);

  const startLogin = async () => {
    const beginLogin = providerSettingsService.beginAnthropicLogin;
    if (!beginLogin) {
      setError(intl.formatMessage({ id: "settings.modelProvider.anthropicAccount.unsupported" }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await beginLogin({ force: true, locale: providerLocale });
      if (result.status === "already-connected") {
        await refreshStatus();
        return;
      }
      if (!result.authorizeUrl) {
        setError(
          intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.invalidResponse" }),
        );
        return;
      }
      setLogin({ authorizeUrl: result.authorizeUrl });
      setCode("");
      platform.openExternal(result.authorizeUrl);
    } catch (loginError) {
      logger.error("[ProviderCardSections] 启动 Anthropic 登录失败", loginError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.anthropicLogin.error" },
          { error: loginError instanceof Error ? loginError.message : String(loginError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const submitLogin = async () => {
    const submit = providerSettingsService.submitAnthropicLoginCode;
    const trimmed = code.trim();
    if (!submit || !trimmed) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await submit(trimmed);
      if (result.status === "success") {
        setLogin(null);
        setCode("");
        await refreshStatus();
        return;
      }
      setError(
        result.message ??
          intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.genericError" }),
      );
    } catch (submitError) {
      logger.error("[ProviderCardSections] 提交 Anthropic 授权码失败", submitError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.anthropicLogin.error" },
          { error: submitError instanceof Error ? submitError.message : String(submitError) },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const cancelLogin = async () => {
    setLogin(null);
    setCode("");
    await providerSettingsService.cancelAnthropicLogin?.();
  };

  const logout = async () => {
    const signOut = providerSettingsService.logoutAnthropicAccount;
    if (!signOut) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await signOut());
    } catch (logoutError) {
      logger.error("[ProviderCardSections] 退出 Anthropic 登录失败", logoutError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.anthropicAccount.logoutFailed" },
          { error: logoutError instanceof Error ? logoutError.message : String(logoutError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const connected = status?.connected === true;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <label className="shrink-0 whitespace-nowrap text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.anthropicAccount.title" })}
        </label>
        <span className="flex min-w-0 items-center gap-1.5 text-ui-sm">
          <span
            className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-success" : "bg-foreground-subtlest"}`}
            aria-hidden="true"
          />
          <span className="truncate">
            {connected
              ? intl.formatMessage(
                  { id: "settings.modelProvider.anthropicAccount.connected" },
                  { count: String(status?.modelCount ?? 0) },
                )
              : intl.formatMessage({
                  id: "settings.modelProvider.anthropicAccount.disconnected",
                })}
          </span>
        </span>
      </div>
      {login ? (
        <div className="space-y-2 rounded-lg border border-border bg-surface-muted px-3 py-2">
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.waiting" })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="text"
              size="sm"
              value={code}
              placeholder={intl.formatMessage({
                id: "settings.modelProvider.anthropicLogin.codePlaceholder",
              })}
              aria-label={intl.formatMessage({
                id: "settings.modelProvider.anthropicLogin.codeLabel",
              })}
              onChange={(event) => setCode(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  void submitLogin();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              disabled={submitting || code.trim().length === 0}
              onClick={() => void submitLogin()}
            >
              {submitting ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.submit" })}
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => platform.openExternal(login.authorizeUrl)}
            >
              {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.openBrowser" })}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void cancelLogin()}>
              {intl.formatMessage({ id: "settings.modelProvider.anthropicLogin.close" })}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={connected ? "outline" : "default"}
          disabled={busy || login !== null}
          onClick={() => void startLogin()}
        >
          {busy && !connected ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : null}
          {intl.formatMessage({
            id: connected
              ? "settings.modelProvider.anthropicAccount.relogin"
              : "settings.modelProvider.anthropicAccount.login",
          })}
        </Button>
        {connected ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void logout()}
          >
            {intl.formatMessage({ id: "settings.modelProvider.anthropicAccount.logout" })}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Google AI Ultra 账户区块：Google OAuth/DPoP 由 Host 完成，卡片只展示状态与登录入口。 */
export function ProviderGoogleAiPlanAccountSection({ providerId }: { providerId: string }) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const [status, setStatus] = useState<{
    connected: boolean;
    availability: "available" | "unavailable";
    unavailableReason?: string;
    email?: string;
    modelCount: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<{ authorizeUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const providerLocale = locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";

  const refreshStatus = useCallback(async () => {
    const read = providerSettingsService.getGoogleAiPlanAccountStatus;
    if (!read) return;
    try {
      setStatus(await read());
    } catch (readError) {
      logger.warn("[ProviderCardSections] 读取 Google AI Ultra 账户状态失败", readError);
    }
  }, [providerSettingsService]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, providerId]);

  useEffect(() => {
    const subscription = providerSettingsService.onDidChange(() => {
      void refreshStatus();
    });
    return () => subscription.dispose();
  }, [providerSettingsService, refreshStatus]);

  useEffect(() => {
    if (!login) return;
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
        setLogin(null);
        if (result.status === "success") {
          await refreshStatus();
          return;
        }
        setError(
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
      } catch (pollError) {
        if (cancelled) return;
        logger.error("[ProviderCardSections] Google AI Ultra 登录轮询失败", pollError);
        setLogin(null);
        setError(
          intl.formatMessage(
            { id: "settings.modelProvider.googleAiPlanLogin.error" },
            { error: pollError instanceof Error ? pollError.message : String(pollError) },
          ),
        );
      }
    };
    timer = setTimeout(poll, 1_000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [login, providerSettingsService, refreshStatus, intl]);

  const startLogin = async () => {
    const beginLogin = providerSettingsService.beginGoogleAiPlanLogin;
    if (!beginLogin) {
      setError(
        intl.formatMessage({ id: "settings.modelProvider.googleAiPlanAccount.unsupported" }),
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await beginLogin({ force: true, locale: providerLocale });
      if (result.status === "already-connected") {
        await refreshStatus();
        return;
      }
      if (!result.authorizeUrl) {
        setError(
          intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.invalidResponse" }),
        );
        return;
      }
      setLogin({ authorizeUrl: result.authorizeUrl });
      platform.openExternal(result.authorizeUrl);
    } catch (loginError) {
      logger.error("[ProviderCardSections] 启动 Google AI Ultra 登录失败", loginError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.googleAiPlanLogin.error" },
          { error: loginError instanceof Error ? loginError.message : String(loginError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const cancelLogin = async () => {
    setLogin(null);
    await providerSettingsService.cancelGoogleAiPlanLogin?.();
  };

  const logout = async () => {
    const signOut = providerSettingsService.logoutGoogleAiPlanAccount;
    if (!signOut) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await signOut());
    } catch (logoutError) {
      logger.error("[ProviderCardSections] 退出 Google AI Ultra 登录失败", logoutError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.googleAiPlanAccount.logoutFailed" },
          { error: logoutError instanceof Error ? logoutError.message : String(logoutError) },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const connected = status?.connected === true;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <label className="shrink-0 whitespace-nowrap text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanAccount.title" })}
        </label>
        <span className="flex min-w-0 items-center gap-1.5 text-ui-sm" title={status?.email}>
          <span
            className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-success" : "bg-foreground-subtlest"}`}
            aria-hidden="true"
          />
          <span className="truncate">
            {connected
              ? intl.formatMessage(
                  { id: "settings.modelProvider.googleAiPlanAccount.connected" },
                  { count: String(status?.modelCount ?? 0) },
                )
              : intl.formatMessage({
                  id: "settings.modelProvider.googleAiPlanAccount.disconnected",
                })}
          </span>
        </span>
      </div>
      {login ? (
        <div className="space-y-2 rounded-lg border border-border bg-surface-muted px-3 py-2">
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.waiting" })}
          </p>
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.notice" })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => platform.openExternal(login.authorizeUrl)}
            >
              {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.openBrowser" })}
            </Button>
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
            <Button type="button" size="sm" variant="outline" onClick={() => void cancelLogin()}>
              {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanLogin.close" })}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={connected ? "outline" : "default"}
          disabled={busy || login !== null}
          onClick={() => void startLogin()}
        >
          {busy && !connected ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : null}
          {intl.formatMessage({
            id: connected
              ? "settings.modelProvider.googleAiPlanAccount.relogin"
              : "settings.modelProvider.googleAiPlanAccount.login",
          })}
        </Button>
        {connected ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void logout()}
          >
            {intl.formatMessage({ id: "settings.modelProvider.googleAiPlanAccount.logout" })}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** 独立外部账号 Provider 区块：Host 持有凭据；卡片只展示状态、字段、登录与可选 API Key。 */
export function ProviderExternalAccountSection({
  providerId,
  providerKey,
}: {
  providerId: string;
  providerKey: ExternalAccountProviderKey;
}) {
  const { intl, locale } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  const platform = usePlatform();
  const providerLocale = toZhOrEnLocale(locale);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(() =>
    initialExternalAccountFields(providerKey),
  );
  const [status, setStatus] = useState<{
    connected: boolean;
    availability: "available" | "unavailable" | "unknown";
    unavailableReason?: string;
    accountLabel?: string;
    supportsKey: boolean;
    hasKey: boolean;
    modelCount: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [login, setLogin] = useState<{
    instructions?: string;
    userCode?: string;
    verificationUri?: string;
    authorizeUrl?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFieldValues(initialExternalAccountFields(providerKey));
    setApiKey("");
    setLogin(null);
    setError(null);
  }, [providerKey]);

  const refreshStatus = useCallback(async () => {
    const read = providerSettingsService.getExternalAccountStatus;
    if (!read) {
      setStatus(null);
      return;
    }
    try {
      const next = await read(providerKey);
      setStatus({
        connected: next.connected,
        availability: next.availability,
        ...(next.unavailableReason ? { unavailableReason: next.unavailableReason } : {}),
        ...(next.accountLabel ? { accountLabel: next.accountLabel } : {}),
        supportsKey: next.supportsKey,
        hasKey: next.hasKey,
        modelCount: next.modelCount,
      });
    } catch (readError) {
      logger.warn("[ProviderCardSections] 读取外部账号状态失败", readError);
    }
  }, [providerKey, providerSettingsService]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, providerId]);

  useEffect(() => {
    const subscription = providerSettingsService.onDidChange(() => {
      void refreshStatus();
    });
    return () => subscription.dispose();
  }, [providerSettingsService, refreshStatus]);

  useEffect(() => {
    if (!login) return;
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
        setLogin(null);
        if (result.status === "success") {
          await refreshStatus();
          return;
        }
        setError(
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
      } catch (pollError) {
        if (cancelled) return;
        logger.error("[ProviderCardSections] 外部账号登录轮询失败", pollError);
        setLogin(null);
        setError(
          intl.formatMessage(
            { id: "settings.modelProvider.externalAccount.error" },
            {
              provider: providerKey,
              error: pollError instanceof Error ? pollError.message : String(pollError),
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
  }, [login, intl, providerKey, providerSettingsService, refreshStatus]);

  const fieldsPayload = () => normalizeExternalAccountFields(providerKey, fieldValues);

  const startLogin = async () => {
    const beginLogin = providerSettingsService.beginExternalAccountLogin;
    if (!beginLogin) {
      setError(intl.formatMessage({ id: "settings.modelProvider.externalAccount.unsupported" }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await beginLogin(providerKey, {
        force: true,
        locale: providerLocale,
        fields: fieldsPayload(),
      });
      if (result.status === "already-connected") {
        await refreshStatus();
        return;
      }
      setLogin({
        ...(result.instructions ? { instructions: result.instructions } : {}),
        ...(result.userCode ? { userCode: result.userCode } : {}),
        ...(result.verificationUri ? { verificationUri: result.verificationUri } : {}),
        ...(result.authorizeUrl ? { authorizeUrl: result.authorizeUrl } : {}),
      });
      const target = result.authorizeUrl ?? result.verificationUri;
      if (target) platform.openExternal(target);
    } catch (loginError) {
      logger.error("[ProviderCardSections] 启动外部账号登录失败", loginError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.externalAccount.error" },
          {
            provider: providerKey,
            error: loginError instanceof Error ? loginError.message : String(loginError),
          },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const cancelLogin = async () => {
    setLogin(null);
    await providerSettingsService.cancelExternalAccountLogin?.(providerKey);
  };

  const logout = async () => {
    const signOut = providerSettingsService.logoutExternalAccount;
    if (!signOut) return;
    setBusy(true);
    setError(null);
    try {
      await signOut(providerKey);
      await refreshStatus();
    } catch (logoutError) {
      logger.error("[ProviderCardSections] 退出外部账号失败", logoutError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.externalAccount.error" },
          {
            provider: providerKey,
            error: logoutError instanceof Error ? logoutError.message : String(logoutError),
          },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const saveApiKey = async () => {
    const save = providerSettingsService.saveExternalAccountApiKey;
    if (!save || !apiKey.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await save(providerKey, { apiKey: apiKey.trim(), fields: fieldsPayload() });
      setApiKey("");
      await refreshStatus();
    } catch (saveError) {
      logger.error("[ProviderCardSections] 保存外部账号 API Key 失败", saveError);
      setError(
        intl.formatMessage(
          { id: "settings.modelProvider.externalAccount.error" },
          {
            provider: providerKey,
            error: saveError instanceof Error ? saveError.message : String(saveError),
          },
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const connected = status?.connected === true;
  const fieldSpecs = EXTERNAL_ACCOUNT_FIELDS[providerKey];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <label className="shrink-0 whitespace-nowrap text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.externalAccount.title" })}
        </label>
        <span className="flex min-w-0 items-center gap-1.5 text-ui-sm" title={status?.accountLabel}>
          <span
            className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-success" : "bg-foreground-subtlest"}`}
            aria-hidden="true"
          />
          <span className="truncate">
            {connected
              ? `${status?.accountLabel ? `${status.accountLabel} · ` : ""}${intl.formatMessage(
                  { id: "settings.modelProvider.externalAccount.connected" },
                  { count: String(status?.modelCount ?? 0) },
                )}`
              : intl.formatMessage({
                  id: "settings.modelProvider.externalAccount.disconnected",
                })}
          </span>
        </span>
      </div>
      {fieldSpecs.map((field) => (
        <div key={field.key}>
          <label className="mb-1 block text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: field.labelId })}
          </label>
          <Input
            type="text"
            size="sm"
            value={fieldValues[field.key] ?? ""}
            placeholder={field.placeholder}
            onChange={(event) =>
              setFieldValues((current) => ({ ...current, [field.key]: event.target.value }))
            }
          />
        </div>
      ))}
      {login ? (
        <div className="space-y-2 rounded-lg border border-border bg-surface-muted px-3 py-2">
          <p className="text-ui-sm text-foreground-subtle">
            {login.instructions ??
              intl.formatMessage({ id: "settings.modelProvider.externalAccount.waiting" })}
          </p>
          {login.userCode ? (
            <p className="text-ui-base font-medium text-foreground">
              {intl.formatMessage(
                { id: "settings.modelProvider.externalAccount.userCode" },
                { code: login.userCode },
              )}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {login.authorizeUrl || login.verificationUri ? (
              <Button
                type="button"
                size="sm"
                onClick={() =>
                  platform.openExternal(login.authorizeUrl ?? login.verificationUri ?? "")
                }
              >
                {intl.formatMessage({
                  id: "settings.modelProvider.externalAccount.openBrowser",
                })}
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="outline" onClick={() => void cancelLogin()}>
              {intl.formatMessage({ id: "settings.modelProvider.externalAccount.close" })}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={connected ? "outline" : "default"}
          disabled={busy || login !== null}
          onClick={() => void startLogin()}
        >
          {busy ? <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" /> : null}
          {intl.formatMessage({
            id: connected
              ? "settings.modelProvider.externalAccount.relogin"
              : "settings.modelProvider.externalAccount.login",
          })}
        </Button>
        {connected ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void logout()}
          >
            {intl.formatMessage({ id: "settings.modelProvider.externalAccount.logout" })}
          </Button>
        ) : null}
      </div>
      {status?.supportsKey ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="password"
            size="sm"
            className="min-w-40 flex-1"
            value={apiKey}
            placeholder={intl.formatMessage({
              id: "settings.modelProvider.externalAccount.apiKeyPlaceholder",
            })}
            aria-label={intl.formatMessage({
              id: "settings.modelProvider.externalAccount.apiKey",
            })}
            onChange={(event) => setApiKey(event.target.value)}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || apiKey.trim().length === 0}
            onClick={() => void saveApiKey()}
          >
            {intl.formatMessage({ id: "settings.modelProvider.externalAccount.saveApiKey" })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function ProviderApiKeySection({
  apiKeyValue,
  apiKeyVisible,
  readOnly,
  presetApiKeyUrl,
  onOpenPresetApiKey,
  onApiKeyChange,
  onApiKeyBlur,
  onApiKeyKeyDown,
  onApiKeyCompositionStart,
  onApiKeyCompositionEnd,
  onToggleApiKeyVisibility,
}: {
  apiKeyValue: string;
  apiKeyVisible: boolean;
  readOnly?: boolean;
  presetApiKeyUrl?: string;
  onOpenPresetApiKey?: () => void;
  onApiKeyChange: (value: string) => void;
  onApiKeyBlur: () => void;
  onApiKeyKeyDown?: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  onApiKeyCompositionStart?: () => void;
  onApiKeyCompositionEnd?: () => void;
  onToggleApiKeyVisibility: () => void;
}) {
  const { intl } = useZCodeIntl();

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="block text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.apiKey" })}
        </label>
        {presetApiKeyUrl && onOpenPresetApiKey ? (
          <PresetProviderApiKeyBanner onOpenApiKey={onOpenPresetApiKey} />
        ) : null}
      </div>
      <ApiKeyInput
        value={apiKeyValue}
        visible={apiKeyVisible}
        readOnly={readOnly}
        onChange={onApiKeyChange}
        onBlur={onApiKeyBlur}
        onKeyDown={onApiKeyKeyDown}
        onCompositionStart={onApiKeyCompositionStart}
        onCompositionEnd={onApiKeyCompositionEnd}
        onToggleVisibility={onToggleApiKeyVisibility}
      />
    </div>
  );
}

function createEmptyModel(): ProviderSettingsFormModel {
  return {
    kind: "candidate",
    modelId: "",
    builtin: false,
    personalConfig: {},
    // 空 ID 尚未解析模型配置，硬编码档位会被误认为智能推荐。
    config: {
      properties: { supportsToolCall: true },
    },
    hasPersonalConfig: false,
    executable: false,
    selectable: false,
  };
}

export function ProviderModelsSection({
  providerId,
  providerName,
  providerEnabled = true,
  providerAccess,
  models,
  onTestModel,
  onModelCommit,
  onModelEnabledChange,
  onDeleteModel,
  onAddModel,
  onReorderModelIds,
  settingsRevision = 0,
}: {
  providerId: string;
  providerName?: string;
  providerEnabled?: boolean;
  providerAccess?: ProviderConfigObject["access"];
  models: ProviderSettingsFormModel[];
  onTestModel?: (model: string) => Promise<ModelConnectivityResult>;
  onModelCommit: (
    originalModelId: string,
    model: ProviderSettingsFormModel,
    basedOnRevision: number,
  ) => void | Promise<void>;
  onDeleteModel: (modelId: string) => void;
  onModelEnabledChange?: (modelId: string, enabled: boolean) => void | Promise<void>;
  onAddModel: (model: ProviderSettingsFormModel) => void | Promise<void>;
  onReorderModelIds?: (modelIds: string[]) => void;
  settingsRevision?: number;
}) {
  const { intl } = useZCodeIntl();
  const { providerSettingsService } = useServices();
  // 登录 Provider 的成员由 workspace 同步维护；手工增删会在下次刷新时被覆盖。
  const managedAccount =
    providerAccess?.type === "opencode-account" ||
    providerAccess?.type === "deepseek-account" ||
    providerAccess?.type === "openai-account" ||
    providerAccess?.type === "anthropic-account" ||
    providerAccess?.type === "github-copilot-account" ||
    providerAccess?.type === "google-ai-plan-account" ||
    providerAccess?.type === "external-account";
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [addSaving, setAddSaving] = useState(false);
  const addSavingRef = useRef(false);
  const [addCommitError, setAddCommitError] = useState<string | null>(null);
  const [addModel] = useState(createEmptyModel);
  const [addDraftErrorField, setAddDraftErrorField] = useState<
    | "id"
    | "contextWindow"
    | "maxOutputTokens"
    | "inputFormat"
    | "reasoningLevelValues"
    | "reasoningLevelMap"
    | null
  >(null);
  const resolveAddModelConfig = useCallback(
    (modelId: string) => providerSettingsService.resolveModelConfig({ providerId, modelId }),
    [providerId, providerSettingsService],
  );
  const editor = useProviderModelDraft({
    model: addModel,
    open: addDialogOpen,
    scopeKey: providerId,
    resolve: resolveAddModelConfig,
  });
  const { draft: addDraft } = editor;

  const openAddDialog = useCallback(() => {
    editor.reset(createEmptyModel());
    setAddDraftErrorField(null);
    setAddCommitError(null);
    setAddDialogOpen(true);
  }, [editor.reset]);

  const updateAddDraft = (patch: Partial<ProviderModelDraftValues>) => {
    editor.change(patch);
    setAddDraftErrorField(null);
  };

  const cancelAddDialog = () => {
    setAddDialogOpen(false);
    editor.reset(createEmptyModel());
    setAddDraftErrorField(null);
    editor.cancel();
  };

  const handleAddDialogOpenChange = useCallback(
    (open: boolean) => {
      // 保存中的关闭/再打开会让旧请求结束掉新草稿，等待本次提交完成再结束编辑。
      if (addSavingRef.current) return;
      if (!open) {
        cancelAddDialog();
        return;
      }
      setAddDialogOpen(true);
    },
    [cancelAddDialog],
  );

  const commitAddDraft = useCallback(async (): Promise<boolean> => {
    if (addSavingRef.current) return false;
    addSavingRef.current = true;
    setAddSaving(true);
    setAddCommitError(null);
    try {
      const result = await editor.commit();
      if (result.status === "invalid") {
        setAddDraftErrorField(result.field);
        return false;
      }
      // 过去只发起异步添加就关闭弹窗，失败后输入也丢了；以实际保存完成作为结束边界。
      await onAddModel(result.model);
      setAddDialogOpen(false);
      editor.reset(createEmptyModel());
      return true;
    } catch (error) {
      setAddCommitError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      addSavingRef.current = false;
      setAddSaving(false);
    }
  }, [editor, onAddModel]);
  const addDraftErrorMessage = addDraftErrorField
    ? intl.formatMessage({
        id: `settings.modelProvider.modelMetadata.invalid.${addDraftErrorField}`,
      })
    : null;

  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <span className="text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.models" })}
        </span>
        {managedAccount ? null : (
          <Button
            type="button"
            variant="secondary"
            size="default"
            className="rounded-lg"
            data-testid={TID_MODEL_PROVIDER_ADD_MODEL_BUTTON}
            onClick={openAddDialog}
          >
            <Plus data-icon="inline-start" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.modelProvider.addModel" })}
          </Button>
        )}
      </div>
      {models.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-input-border bg-input">
          <SortableProviderModelList
            modelIds={models.map((model) => model.modelId)}
            sortableModelIds={models.map((model) => model.modelId)}
            onReorder={onReorderModelIds}
            renderModel={(_modelId, index) => {
              const model = models[index]!;
              const inputFormat = model.config.properties?.inputFormat;
              const outputFormat = model.config.properties?.outputFormat;
              const completeProperties =
                model.config.properties?.contextWindow != null &&
                inputFormat?.supportsText != null &&
                inputFormat.supportsImage != null &&
                inputFormat.supportsVideo != null &&
                inputFormat.supportsAudio != null &&
                inputFormat.supportsPdf != null &&
                outputFormat?.supportsText != null;
              return (
                <>
                  <ModelRowInput
                    key={`${providerId}/${model.modelId}`}
                    providerId={providerId}
                    providerName={providerName}
                    providerEnabled={providerEnabled}
                    providerAccess={providerAccess}
                    inputTestId={testId(TID_MODEL_PROVIDER_MODEL_INPUT, String(index))}
                    deleteTestId={testId(TID_MODEL_PROVIDER_MODEL_DELETE_BUTTON, String(index))}
                    model={model}
                    onCommit={(value, basedOnRevision) =>
                      onModelCommit(model.modelId, value, basedOnRevision)
                    }
                    onResolveDraft={(nextModelId, personalConfig) =>
                      providerSettingsService.resolveModelConfig({
                        providerId,
                        originalModelId: model.modelId,
                        modelId: nextModelId,
                        personalConfig: structuredClone(personalConfig),
                      })
                    }
                    settingsRevision={settingsRevision}
                    onDelete={
                      !managedAccount && !model.builtin
                        ? () => onDeleteModel(model.modelId)
                        : undefined
                    }
                    onEnabledChange={(enabled) => {
                      void Promise.resolve(onModelEnabledChange?.(model.modelId, enabled)).catch(
                        () => undefined,
                      );
                    }}
                    onTest={onTestModel}
                  />
                  {!completeProperties && (
                    <div className="px-3 pb-2 text-ui-sm text-destructive">
                      {model.issues?.[0]?.message ??
                        intl.formatMessage({ id: "settings.modelProvider.modelConfigIncomplete" })}
                    </div>
                  )}
                </>
              );
            }}
          />
        </div>
      ) : (
        <div className="mt-1 flex h-12 items-center justify-start gap-2 rounded-lg border border-dashed border-border px-4 text-left text-ui-base text-foreground-subtle">
          <InfoIcon className="size-4 shrink-0" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.modelProvider.modelsEmpty" })}
        </div>
      )}
      <>
        <ProviderModelMetadataDialog
          onRestore={() => {
            setAddDraftErrorField(null);
            setAddCommitError(null);
            void editor
              .restore()
              .catch((error) =>
                setAddCommitError(error instanceof Error ? error.message : String(error)),
              );
          }}
          mode="add"
          open={addDialogOpen}
          draft={addDraft}
          draftErrorMessage={addCommitError ?? addDraftErrorMessage}
          draftErrorField={addDraftErrorField}
          inheritedConfig={editor.inheritedConfig}
          overrideFields={editor.overrides}
          onOpenChange={handleAddDialogOpenChange}
          onDraftChange={updateAddDraft}
          onCommit={commitAddDraft}
          saving={addSaving}
          modelConfigResolutionPending={editor.pending}
          modelDefaultsLoaded={editor.defaultsLoaded}
          onModelIdBlur={() => {
            void editor.flush().catch(() => undefined);
          }}
        />
      </>
    </div>
  );
}
