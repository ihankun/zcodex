/* eslint-disable max-lines -- ProviderRuntime 集中装配各账号登录回调、Provider 配置与 Registry 事件顺序，拆散会让登录后模型同步与凭据变更边界更难追踪。 */
import {
  NodeModelSelectionConfigRepository,
  createNodeModelSelectionFacade,
} from "@zcode/provider-node";
import {
  ProviderRegistryService,
  ProviderSettingsFacade,
  createFailClosedAccountProviderConfigSnapshot,
  type AccountProviderConfigSnapshot,
  type ModelConfigObject,
  type ProviderConfigSnapshot,
  type ProviderId,
  type ProviderSettingsMutationTarget,
  type ProviderSettingsView,
  type ProviderSource,
} from "@zcode/provider";
import {
  createProviderConfigRuntime,
  type ProviderConfigRuntime,
  type ProviderConfigRuntimeOptions,
} from "./providerConfigRuntime.js";
import {
  createModelSelectionService,
  createProviderSettingsService,
  type AnthropicAccountStatusView,
  type AnthropicLoginBeginView,
  type AnthropicLoginSubmitView,
  type DeepseekAccountStatusView,
  type DeepseekLoginBeginView,
  type DeepseekLoginPollView,
  type ExternalAccountStatusView,
  type ExternalAccountLoginBeginView,
  type ExternalAccountLoginPollView,
  type IAnthropicAccountControl,
  type IExternalAccountControl,
  type IGithubCopilotAccountControl,
  type IGoogleAiPlanAccountControl,
  type IDeepseekAccountControl,
  type IModelSelectionService,
  type IOpenaiAccountControl,
  type IOpencodeAccountControl,
  type IProviderSettingsService,
  type ModelSelectionConfiguredDefaultSource,
  type OpenaiAccountStatusView,
  type OpenaiLoginBeginView,
  type OpenaiLoginPollView,
  type GithubCopilotAccountStatusView,
  type GithubCopilotLoginBeginView,
  type GithubCopilotLoginPollView,
  type GoogleAiPlanAccountStatusView,
  type GoogleAiPlanLoginBeginView,
  type GoogleAiPlanLoginPollView,
  type OpencodeAccountStatusView,
  type OpencodeLoginBeginView,
  type OpencodeLoginPollView,
  type ProviderSettingsConnectivityTester,
} from "./providerFacadeServices.js";
import {
  OpencodeAccountError,
  type OpencodeAccountService,
  type OpencodeWorkspaceModel,
} from "./opencodeAccountService.js";
import type { DeepseekAccountService, DeepseekModelEntry } from "./deepseekAccountService.js";
import type { OpenaiAccountService } from "./openaiAccountService.js";
import type { AnthropicAccountService } from "./anthropicAccountService.js";
import {
  GithubCopilotAccountError,
  type GithubCopilotAccountService,
  type GithubCopilotModel,
} from "./githubCopilotAccountService.js";
import type { GoogleAiPlanAccountService } from "./googleAiPlanAccountService.js";
import type {
  ExternalAccountProviderKey,
  ExternalAccountService,
} from "./externalAccountShared.js";
import type { OpenaiAccountMethod } from "@zcode/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";

const log = createServiceLogger("provider-runtime");

export interface ProviderRuntimeOptions extends ProviderConfigRuntimeOptions {
  readonly accountSource?: RefreshableProviderSource<AccountProviderConfigSnapshot>;
  readonly testConnectivity?: ProviderSettingsConnectivityTester;
  readonly opencodeAccount?: OpencodeAccountService;
  readonly deepseekAccount?: DeepseekAccountService;
  readonly openaiAccount?: OpenaiAccountService;
  readonly anthropicAccount?: AnthropicAccountService;
  readonly githubCopilotAccount?: GithubCopilotAccountService;
  readonly googleAiPlanAccount?: GoogleAiPlanAccountService;
  readonly externalAccount?: ExternalAccountService;
}

export interface ProviderRuntimeDependencies {
  readonly configRuntime: ProviderConfigRuntime;
  readonly accountSource?: RefreshableProviderSource<AccountProviderConfigSnapshot>;
  readonly disposeAccountSource?: () => void;
  readonly testConnectivity?: ProviderSettingsConnectivityTester;
  readonly opencodeAccount?: OpencodeAccountService;
  readonly deepseekAccount?: DeepseekAccountService;
  readonly openaiAccount?: OpenaiAccountService;
  readonly anthropicAccount?: AnthropicAccountService;
  readonly githubCopilotAccount?: GithubCopilotAccountService;
  readonly googleAiPlanAccount?: GoogleAiPlanAccountService;
  readonly externalAccount?: ExternalAccountService;
  readonly modelSelectionConfiguredDefaultSource?: ModelSelectionConfiguredDefaultSource;
  readonly disposeModelSelectionConfiguredDefaultSource?: () => void;
}

interface RefreshableProviderSource<TSnapshot> extends ProviderSource<TSnapshot> {
  refresh?(reason: string): Promise<TSnapshot>;
}

/**
 * 普通 API Provider 可以在账号能力尚未装配时独立运行。
 * Account Provider 由当前 Built-in revision 对齐的 access.entitled=false Overlay 显式 fail-closed。
 */
export class EmptyAccountProviderConfigSource implements ProviderSource<AccountProviderConfigSnapshot> {
  constructor(readonly configSource: ProviderSource<ProviderConfigSnapshot>) {}

  async read(): Promise<AccountProviderConfigSnapshot> {
    return createFailClosedAccountProviderConfigSnapshot(await this.configSource.read());
  }

  onDidChange(): () => void {
    return () => {};
  }
}

/** 组装一个进程内共享的 Provider Config、Registry 与 Facade。 */
export class ProviderRuntime {
  readonly configService: ProviderConfigRuntime["configService"];
  readonly registryService: ProviderRegistryService;
  readonly providerSettings: IProviderSettingsService;
  readonly modelSelection: IModelSelectionService;
  readonly #configRuntime: ProviderConfigRuntime;
  readonly #disposeAccountSource?: () => void;
  readonly #disposeBuiltinRecovery: () => void;
  readonly #modelSelectionRuntime: IModelSelectionService & { dispose(): void };
  readonly #disposeModelSelectionConfiguredDefaultSource?: () => void;
  readonly #disposeOpencodeAccountChange?: () => void;
  readonly #disposeDeepseekAccountChange?: () => void;
  readonly #disposeDeepseekModelsChange?: () => void;
  readonly #initializeDeepseekModels?: () => void;
  readonly #disposeOpenaiAccountChange?: () => void;
  readonly #disposeAnthropicAccountChange?: () => void;
  readonly #disposeGithubCopilotAccountChange?: () => void;
  readonly #disposeGoogleAiPlanAccountChange?: () => void;
  readonly #disposeExternalAccountChange?: () => void;
  #startPromise: ReturnType<ProviderRegistryService["start"]> | null = null;
  #disposed = false;

  constructor(dependencies: ProviderRuntimeDependencies) {
    this.#configRuntime = dependencies.configRuntime;
    this.#disposeAccountSource = dependencies.disposeAccountSource;
    this.#disposeModelSelectionConfiguredDefaultSource =
      dependencies.disposeModelSelectionConfiguredDefaultSource;
    this.configService = this.#configRuntime.configService;
    const accountSource: RefreshableProviderSource<AccountProviderConfigSnapshot> =
      dependencies.accountSource ?? new EmptyAccountProviderConfigSource(this.configService);
    this.#disposeBuiltinRecovery = this.#configRuntime.onDidCheckZCodeBuiltin(async () => {
      const [config, account] = await Promise.all([
        this.configService.read(),
        accountSource.read(),
      ]);
      if (!this.#disposed && config.zcodeBuiltinRevision !== account.basedOnZCodeBuiltinRevision) {
        await accountSource.refresh?.("builtin-account-recovery");
      }
    });
    this.registryService = new ProviderRegistryService({
      configSource: this.configService,
      accountSource,
    });
    const mutations = createSettingsMutationTarget(
      this.#configRuntime,
      this.registryService,
      accountSource,
    );
    const ensureReady = () => this.start();
    const settingsFacade = new ProviderSettingsFacade(this.registryService, mutations);
    const opencodeAccountControl = dependencies.opencodeAccount
      ? createOpencodeAccountControl({
          account: dependencies.opencodeAccount,
          facade: settingsFacade,
          refreshAccountSource: () => accountSource.refresh?.("opencode-account"),
        })
      : undefined;
    // 登录、退出、请求期刷新都会改变账号事实；Account Overlay 必须跟同一份凭据更新。
    this.#disposeOpencodeAccountChange = dependencies.opencodeAccount?.onDidChange(() => {
      void Promise.resolve(accountSource.refresh?.("opencode-account")).catch(() => {
        // 刷新失败由 AccountProviderService 的 last-known-good 与错误事件处理。
      });
    });
    const deepseekAccountControl = dependencies.deepseekAccount
      ? createDeepseekAccountControl({
          account: dependencies.deepseekAccount,
          facade: settingsFacade,
          refreshAccountSource: () => accountSource.refresh?.("deepseek-account"),
        })
      : undefined;
    this.#disposeDeepseekModelsChange = deepseekAccountControl?.dispose;
    this.#initializeDeepseekModels = deepseekAccountControl?.initialize;
    this.#disposeDeepseekAccountChange = dependencies.deepseekAccount?.onDidChange(() => {
      void Promise.resolve(accountSource.refresh?.("deepseek-account")).catch(() => {
        // 刷新失败由 AccountProviderService 的 last-known-good 与错误事件处理。
      });
    });
    const openaiAccountControl = dependencies.openaiAccount
      ? createOpenaiAccountControl({
          account: dependencies.openaiAccount,
          facade: settingsFacade,
          refreshAccountSource: () => accountSource.refresh?.("openai-account"),
        })
      : undefined;
    this.#disposeOpenaiAccountChange = dependencies.openaiAccount?.onDidChange(() => {
      void Promise.resolve(accountSource.refresh?.("openai-account")).catch(() => {
        // 刷新失败由 AccountProviderService 的 last-known-good 与错误事件处理。
      });
    });
    const anthropicAccountControl = dependencies.anthropicAccount
      ? createAnthropicAccountControl({
          account: dependencies.anthropicAccount,
          facade: settingsFacade,
          refreshAccountSource: () => accountSource.refresh?.("anthropic-account"),
        })
      : undefined;
    this.#disposeAnthropicAccountChange = dependencies.anthropicAccount?.onDidChange(() => {
      void Promise.resolve(accountSource.refresh?.("anthropic-account")).catch(() => {
        // 刷新失败由 AccountProviderService 的 last-known-good 与错误事件处理。
      });
    });
    const githubCopilotAccountControl = dependencies.githubCopilotAccount
      ? createGithubCopilotAccountControl({
          account: dependencies.githubCopilotAccount,
          facade: settingsFacade,
          refreshAccountSource: () => accountSource.refresh?.("github-copilot-account"),
        })
      : undefined;
    this.#disposeGithubCopilotAccountChange = dependencies.githubCopilotAccount?.onDidChange(() => {
      void Promise.resolve(accountSource.refresh?.("github-copilot-account")).catch(() => {
        // 刷新失败由 AccountProviderService 的 last-known-good 与错误事件处理。
      });
    });
    const googleAiPlanAccountControl = dependencies.googleAiPlanAccount
      ? createGoogleAiPlanAccountControl({
          account: dependencies.googleAiPlanAccount,
          facade: settingsFacade,
          refreshAccountSource: () => accountSource.refresh?.("google-ai-plan-account"),
        })
      : undefined;
    this.#disposeGoogleAiPlanAccountChange = dependencies.googleAiPlanAccount?.onDidChange(() => {
      void Promise.resolve(accountSource.refresh?.("google-ai-plan-account")).catch(() => {
        // 刷新失败由 AccountProviderService 的 last-known-good 与错误事件处理。
      });
    });
    const externalAccountControl = dependencies.externalAccount
      ? createExternalAccountControl({
          account: dependencies.externalAccount,
          facade: settingsFacade,
          refreshAccountSource: () => accountSource.refresh?.("external-account"),
        })
      : undefined;
    this.#disposeExternalAccountChange = dependencies.externalAccount?.onDidChange(() => {
      void Promise.resolve(accountSource.refresh?.("external-account")).catch(() => {
        // 刷新失败由 AccountProviderService 的 last-known-good 与错误事件处理。
      });
    });
    this.providerSettings = createProviderSettingsService(
      settingsFacade,
      ensureReady,
      dependencies.testConnectivity,
      opencodeAccountControl,
      deepseekAccountControl?.control,
      openaiAccountControl,
      anthropicAccountControl,
      githubCopilotAccountControl,
      googleAiPlanAccountControl,
      externalAccountControl,
    );
    this.#modelSelectionRuntime = createModelSelectionService(
      createNodeModelSelectionFacade(this.registryService),
      ensureReady,
      dependencies.modelSelectionConfiguredDefaultSource,
    );
    this.modelSelection = this.#modelSelectionRuntime;
  }

  start(): Promise<void> {
    if (this.#disposed) throw new Error("ProviderRuntime 已 dispose");
    if (this.#startPromise) return this.#startPromise;
    const startPromise = this.#configRuntime
      .start()
      .then(() => this.registryService.start())
      .then(() => {
        this.#initializeDeepseekModels?.();
      });
    this.#startPromise = startPromise;
    void startPromise.catch(() => {
      if (this.#startPromise === startPromise) this.#startPromise = null;
    });
    return startPromise;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#disposeBuiltinRecovery();
    this.#disposeOpencodeAccountChange?.();
    this.#disposeDeepseekAccountChange?.();
    this.#disposeDeepseekModelsChange?.();
    this.#disposeOpenaiAccountChange?.();
    this.#disposeAnthropicAccountChange?.();
    this.#disposeGithubCopilotAccountChange?.();
    this.#disposeGoogleAiPlanAccountChange?.();
    this.#disposeExternalAccountChange?.();
    this.#modelSelectionRuntime.dispose();
    this.registryService.dispose();
    this.#disposeAccountSource?.();
    this.#disposeModelSelectionConfiguredDefaultSource?.();
    this.#configRuntime.dispose();
  }
}

const OPENCODE_GO_TEMPLATE_ID = "opencode-go-account";
const OPENCODE_GO_PROVIDER_NAME = "OpenCode Go";

/**
 * 把设备码登录、workspace 模型同步和 Provider 创建收在 Host 内。
 * Renderer 只拿到设备码/状态；token 与模型事实都不进入 UI 状态。
 */
function createOpencodeAccountControl(input: {
  readonly account: OpencodeAccountService;
  readonly facade: ProviderSettingsFacade;
  readonly refreshAccountSource: () => Promise<unknown> | unknown;
}): IOpencodeAccountControl {
  const findProvider = (view: ProviderSettingsView) =>
    view.providers.find((provider) => provider.templateId === OPENCODE_GO_TEMPLATE_ID);

  const syncProvider = async (): Promise<{ providerId: ProviderId; modelCount: number }> => {
    const models = await input.account.getWorkspaceModels();
    if (models.length === 0) {
      throw new OpencodeAccountError(
        "not-entitled",
        "This OpenCode workspace does not offer any Go models.",
      );
    }
    const view = input.facade.getView();
    let providerId = findProvider(view)?.providerId;
    let created = false;
    if (!providerId) {
      const result = await input.facade.createPersonalProvider({
        templateId: OPENCODE_GO_TEMPLATE_ID,
        providerName: OPENCODE_GO_PROVIDER_NAME,
        initialConfig: { access: { type: "opencode-account" } },
      });
      providerId = result.providerId;
      created = true;
    }
    try {
      await input.facade.syncPersonalModels(
        providerId,
        models.map((model) => ({
          modelId: model.id,
          config: toOpencodeModelConfig(model),
        })),
      );
    } catch (error) {
      // 首次创建后同步失败不留下空 Provider；已有 Provider 保留旧模型，等待重试。
      if (created) await input.facade.deletePersonalProvider(providerId).catch(() => {});
      throw error;
    }
    await input.refreshAccountSource();
    return { providerId, modelCount: models.length };
  };

  const status = async (): Promise<OpencodeAccountStatusView> => {
    const [accountStatus, view] = await Promise.all([
      input.account.getStatus(),
      Promise.resolve(input.facade.getView()),
    ]);
    const provider = findProvider(view);
    return {
      connected: accountStatus.connected,
      availability: accountStatus.availability,
      ...(accountStatus.unavailableReason
        ? { unavailableReason: accountStatus.unavailableReason }
        : {}),
      ...(accountStatus.orgId ? { orgId: accountStatus.orgId } : {}),
      ...(accountStatus.expiresAt ? { expiresAt: accountStatus.expiresAt } : {}),
      ...(provider ? { providerId: provider.providerId } : {}),
      modelCount: provider?.models.length ?? 0,
    };
  };

  return {
    async begin(force = false): Promise<OpencodeLoginBeginView> {
      const result = await input.account.beginLogin({ force });
      if (result.status === "already-connected") {
        const existing = findProvider(input.facade.getView());
        if (existing && existing.models.length > 0) {
          return { status: "already-connected", providerId: existing.providerId };
        }
        // 用户可能登录过但删除了 Provider，或上次同步失败留下空 Provider；
        // 凭据仍有效时直接恢复 Provider 与模型，不再要求重复走浏览器授权。
        const synced = await syncProvider();
        return { status: "already-connected", providerId: synced.providerId };
      }
      return {
        status: "pending",
        userCode: result.userCode,
        verificationUri: result.verificationUri,
        expiresAt: result.expiresAt,
        intervalMs: result.intervalMs,
      };
    },
    async poll(): Promise<OpencodeLoginPollView> {
      const result = await input.account.pollLogin();
      if (result.status !== "success") return result;
      try {
        const synced = await syncProvider();
        return { status: "success", ...synced };
      } catch (error) {
        if (error instanceof OpencodeAccountError && error.reason === "not-entitled") {
          return { status: "not-entitled", message: error.message };
        }
        return {
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    status,
    async logout(): Promise<OpencodeAccountStatusView> {
      await input.account.logout();
      await input.refreshAccountSource();
      return status();
    },
    async refreshModels(providerId?: ProviderId): Promise<OpencodeAccountStatusView> {
      const models = await input.account.getWorkspaceModels();
      const currentProviderId = providerId ?? findProvider(input.facade.getView())?.providerId;
      if (!currentProviderId) throw new Error("OpenCode Go provider is not created");
      await input.facade.syncPersonalModels(
        currentProviderId,
        models.map((model) => ({
          modelId: model.id,
          config: toOpencodeModelConfig(model),
        })),
      );
      await input.refreshAccountSource();
      return status();
    },
  };
}

function toOpencodeModelConfig(model: OpencodeWorkspaceModel): ModelConfigObject {
  return {
    enabled: true,
    ...(model.name ? { displayName: model.name } : {}),
    api: { type: model.api.type, baseUrl: model.api.baseUrl },
    properties: {
      requiresMfjsToolSchema: false,
      contextWindow: model.contextWindow,
      inputFormat: {
        supportsText: true,
        supportsImage: model.supportsImage,
        supportsVideo: model.supportsVideo,
        supportsAudio: model.supportsAudio,
        supportsPdf: model.supportsPdf,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: model.supportsToolCall,
      supportsJsonSchemaOutput: model.supportsJsonSchemaOutput,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: false,
    },
    optionSpecs: {
      reasoningLevel:
        model.reasoningEfforts.length > 0
          ? {
              values: [...model.reasoningEfforts],
              map: opencodeReasoningMap(model.api.type),
            }
          : { values: ["disabled"], map: "{}" },
      maxOutputTokens: {
        max: model.maxOutputTokens,
        map: opencodeMaxOutputMap(model.api.type),
      },
    },
  };
}

function opencodeReasoningMap(apiType: OpencodeWorkspaceModel["api"]["type"]): string {
  switch (apiType) {
    case "openai-chat-completions":
      return '{"reasoning_effort": reasoningLevel}';
    case "openai-responses":
      return '{"reasoning": {"effort": reasoningLevel}}';
    case "anthropic-messages":
      return '{"thinking": {"type": "enabled"}, "output_config": {"effort": reasoningLevel}}';
    case "google-generative-ai":
      return '{"generationConfig": {"thinkingConfig": {"thinkingLevel": reasoningLevel}}}';
    case "google-interactions":
      return '{"generation_config": {"thinking_level": reasoningLevel, "thinking_summaries": "auto"}}';
  }
}

function opencodeMaxOutputMap(apiType: OpencodeWorkspaceModel["api"]["type"]): string {
  switch (apiType) {
    case "openai-responses":
      return '{"max_output_tokens": maxOutputTokens}';
    case "google-generative-ai":
      return '{"generationConfig": {"maxOutputTokens": maxOutputTokens}}';
    case "google-interactions":
      return '{"generation_config": {"max_output_tokens": maxOutputTokens}}';
    default:
      return '{"max_tokens": maxOutputTokens}';
  }
}

const DEEPSEEK_ACCOUNT_TEMPLATE_ID = "deepseek-account";
const DEEPSEEK_ACCOUNT_PROVIDER_NAME = "DeepSeek";
const DEEPSEEK_REASONING_LEVELS = ["disabled", "low", "high", "max"] as const;
const DEEPSEEK_ANTHROPIC_REASONING_MAP =
  'reasoningLevel == "disabled"\n  ? {\n      "thinking": {\n        "type": "disabled"\n      }\n    }\n  : {\n      "thinking": {\n        "type": "enabled"\n      },\n      "output_config": {\n        "effort": reasoningLevel\n      }\n    }';

interface DeepseekAccountControlHandle {
  readonly control: IDeepseekAccountControl;
  readonly initialize: () => void;
  readonly dispose: () => void;
}

/**
 * DeepSeek 账户登录编排。token 与 loopback 回调都留在 Host，
 * Renderer 只拿到授权 URL 和状态；模型目录由 Host 从官方 `/models` 动态同步。
 */
function createDeepseekAccountControl(input: {
  readonly account: DeepseekAccountService;
  readonly facade: ProviderSettingsFacade;
  readonly refreshAccountSource: () => Promise<unknown> | unknown;
}): DeepseekAccountControlHandle {
  let disposed = false;
  let syncTail: Promise<unknown> = Promise.resolve();
  const findProvider = (view: ProviderSettingsView) =>
    view.providers.find((provider) => provider.templateId === DEEPSEEK_ACCOUNT_TEMPLATE_ID);

  const syncCatalogIntoProviderNow = async (
    forceRefresh = false,
    targetProviderId?: ProviderId,
  ): Promise<{
    providerId: ProviderId;
    modelCount: number;
  }> => {
    if (disposed) throw new Error("DeepSeek account control is disposed");
    const catalog = await input.account.getModels(
      forceRefresh ? { forceRefresh: true } : undefined,
    );
    if (catalog.models.length === 0) {
      throw new Error("DeepSeek account model catalog is empty");
    }
    const desiredModels = catalog.models.map((model) => ({
      modelId: model.id,
      config: toDeepseekModelConfig(model),
    }));
    const view = input.facade.getView();
    const existing = targetProviderId
      ? view.providers.find((provider) => provider.providerId === targetProviderId)
      : findProvider(view);
    if (targetProviderId && !existing) {
      throw new Error(`DeepSeek Provider 不存在: ${targetProviderId}`);
    }
    let providerId = existing?.providerId;
    let created = false;
    if (!providerId) {
      const result = await input.facade.createPersonalProvider({
        templateId: DEEPSEEK_ACCOUNT_TEMPLATE_ID,
        providerName: DEEPSEEK_ACCOUNT_PROVIDER_NAME,
        initialConfig: { access: { type: "deepseek-account" } },
      });
      providerId = result.providerId;
      created = true;
    }
    try {
      const current = input.facade
        .getView()
        .providers.find((provider) => provider.providerId === providerId);
      if (!current || !deepseekProviderModelsMatch(current.models, desiredModels)) {
        await input.facade.syncPersonalModels(providerId, desiredModels);
      }
    } catch (error) {
      // 首次创建后同步失败不留下空 Provider；已有 Provider 保留旧模型，等待重试。
      if (created) await input.facade.deletePersonalProvider(providerId).catch(() => {});
      throw error;
    }
    await input.refreshAccountSource();
    const next = input.facade
      .getView()
      .providers.find((provider) => provider.providerId === providerId);
    return { providerId, modelCount: next?.models.length ?? desiredModels.length };
  };

  const syncCatalogIntoProvider = (
    forceRefresh = false,
    targetProviderId?: ProviderId,
  ): Promise<{
    providerId: ProviderId;
    modelCount: number;
  }> => {
    const run = syncTail.then(
      () => syncCatalogIntoProviderNow(forceRefresh, targetProviderId),
      () => syncCatalogIntoProviderNow(forceRefresh, targetProviderId),
    );
    syncTail = run.catch(() => undefined);
    return run;
  };

  const ensureProvider = (): Promise<{ providerId: ProviderId; modelCount: number }> =>
    syncCatalogIntoProvider();

  const syncIfProviderExists = (reason: string): void => {
    if (disposed) return;
    void (async () => {
      const provider = findProvider(input.facade.getView());
      if (!provider) return;
      const accountStatus = await input.account.getStatus();
      if (disposed || accountStatus.availability !== "available") return;
      await syncCatalogIntoProvider();
    })().catch((error) => {
      log.warn(`[provider-runtime] DeepSeek 模型目录${reason}失败`, {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  const disposeModelsListener = input.account.onModelsDidChange(() => {
    syncIfProviderExists("刷新");
  });

  const status = async (): Promise<DeepseekAccountStatusView> => {
    const [accountStatus, view] = await Promise.all([
      input.account.getStatus(),
      Promise.resolve(input.facade.getView()),
    ]);
    const provider = findProvider(view);
    return {
      connected: accountStatus.connected,
      availability: accountStatus.availability,
      ...(accountStatus.unavailableReason
        ? { unavailableReason: accountStatus.unavailableReason }
        : {}),
      ...(accountStatus.userId ? { userId: accountStatus.userId } : {}),
      ...(accountStatus.accountName ? { accountName: accountStatus.accountName } : {}),
      ...(provider ? { providerId: provider.providerId } : {}),
      modelCount: provider?.models.length ?? 0,
    };
  };

  const control: IDeepseekAccountControl = {
    async begin(options = {}): Promise<DeepseekLoginBeginView> {
      const result = await input.account.beginLogin(options);
      if (result.status === "already-connected") {
        const ensured = await ensureProvider();
        await input.refreshAccountSource();
        return { status: "already-connected", providerId: ensured.providerId };
      }
      return {
        status: "pending",
        authorizeUrl: result.authorizeUrl,
        expiresAt: result.expiresAt,
      };
    },
    async poll(): Promise<DeepseekLoginPollView> {
      const result = await input.account.pollLogin();
      if (result.status !== "success") return result;
      const ensured = await ensureProvider();
      await input.refreshAccountSource();
      return { status: "success", ...ensured };
    },
    status,
    async logout(): Promise<DeepseekAccountStatusView> {
      await input.account.logout();
      await input.refreshAccountSource();
      return status();
    },
    async cancel(): Promise<void> {
      await input.account.cancelLogin();
    },
    async refreshModels(providerId?: ProviderId): Promise<DeepseekAccountStatusView> {
      const view = input.facade.getView();
      const provider = providerId
        ? view.providers.find(
            (candidate) =>
              candidate.providerId === providerId &&
              candidate.templateId === DEEPSEEK_ACCOUNT_TEMPLATE_ID,
          )
        : findProvider(view);
      if (!provider) {
        throw new Error("DeepSeek Provider 不存在，无法刷新模型");
      }
      await syncCatalogIntoProvider(true, provider.providerId);
      await input.refreshAccountSource();
      return status();
    },
  };

  return {
    control,
    initialize() {
      syncIfProviderExists("初始化");
    },
    dispose() {
      disposed = true;
      disposeModelsListener();
    },
  };
}

function toDeepseekModelConfig(model: DeepseekModelEntry): ModelConfigObject {
  const supportsImage = model.inputModalities.includes("image");
  return {
    enabled: true,
    ...(model.name ? { displayName: model.name } : {}),
    ...(model.badge ? { badge: model.badge } : {}),
    properties: {
      contextWindow: model.contextWindow,
      inputFormat: {
        supportsImage,
        supportsVideo: false,
        supportsPdf: false,
      },
      supportsJsonSchemaOutput: false,
      supportsNativeWebSearch: true,
      supportsMidConversationSystem: model.systemPromptUpdate === "in-history",
    },
    optionSpecs: {
      reasoningLevel: {
        values: [...DEEPSEEK_REASONING_LEVELS],
        map: DEEPSEEK_ANTHROPIC_REASONING_MAP,
      },
      maxOutputTokens: { max: model.maxOutputTokens },
    },
  };
}

function deepseekProviderModelsMatch(
  currentModels: ProviderSettingsView["providers"][number]["models"],
  desiredModels: readonly {
    readonly modelId: string;
    readonly config: ModelConfigObject;
  }[],
): boolean {
  if (currentModels.length !== desiredModels.length) return false;
  return desiredModels.every((desired, index) => {
    const current = currentModels[index];
    if (!current || current.modelId !== desired.modelId) return false;
    const effective = current.effectiveConfig;
    const desiredProperties = desired.config.properties;
    const desiredOptionSpecs = desired.config.optionSpecs;
    return (
      effective.displayName === desired.config.displayName &&
      serializeModelBadgeForCompare(effective.badge) ===
        serializeModelBadgeForCompare(desired.config.badge) &&
      effective.properties?.contextWindow === desiredProperties?.contextWindow &&
      effective.properties?.inputFormat?.supportsImage ===
        desiredProperties?.inputFormat?.supportsImage &&
      effective.properties?.supportsJsonSchemaOutput ===
        desiredProperties?.supportsJsonSchemaOutput &&
      effective.properties?.supportsNativeWebSearch ===
        desiredProperties?.supportsNativeWebSearch &&
      effective.properties?.supportsMidConversationSystem ===
        desiredProperties?.supportsMidConversationSystem &&
      effective.optionSpecs?.reasoningLevel?.values?.join("\u0000") ===
        desiredOptionSpecs?.reasoningLevel?.values?.join("\u0000") &&
      effective.optionSpecs?.reasoningLevel?.map === desiredOptionSpecs?.reasoningLevel?.map &&
      effective.optionSpecs?.maxOutputTokens?.max === desiredOptionSpecs?.maxOutputTokens?.max
    );
  });
}

function serializeModelBadgeForCompare(badge: ModelConfigObject["badge"] | undefined): string {
  if (!badge) return "null";
  const text =
    typeof badge.text === "string"
      ? badge.text
      : Object.fromEntries(
          Object.entries(badge.text).sort(([left], [right]) => left.localeCompare(right)),
        );
  return JSON.stringify({ text, tone: badge.tone });
}

const OPENAI_ACCOUNT_TEMPLATE_IDS: Readonly<Record<OpenaiAccountMethod, string>> = {
  "chatgpt-token-sharing": "openai-account",
  "chatgpt-browser": "openai-codex-browser",
  "chatgpt-headless": "openai-codex-headless",
};

/** OpenAI 三种登录方式共享 Host 服务，但各自对应独立模板与 Provider 实例。 */
function createOpenaiAccountControl(input: {
  readonly account: OpenaiAccountService;
  readonly facade: ProviderSettingsFacade;
  readonly refreshAccountSource: () => Promise<unknown> | unknown;
}): IOpenaiAccountControl {
  let preferredLocale: "zh-CN" | "en-US" = "en-US";

  const findProvider = (view: ProviderSettingsView, method: OpenaiAccountMethod) => {
    const templateId = OPENAI_ACCOUNT_TEMPLATE_IDS[method];
    return view.providers.find((provider) => provider.templateId === templateId);
  };

  const ensureProvider = async (
    method: OpenaiAccountMethod,
  ): Promise<{ providerId: ProviderId; modelCount: number }> => {
    const view = input.facade.getView();
    const existing = findProvider(view, method);
    if (existing) {
      return { providerId: existing.providerId, modelCount: existing.models.length };
    }
    const templateId = OPENAI_ACCOUNT_TEMPLATE_IDS[method];
    const created = await input.facade.createPersonalProvider({
      templateId,
      locale: preferredLocale,
      initialConfig: { access: { type: "openai-account", method } },
    });
    await input.refreshAccountSource();
    const next = input.facade.getView();
    const provider = next.providers.find(
      (candidate) => candidate.providerId === created.providerId,
    );
    return { providerId: created.providerId, modelCount: provider?.models.length ?? 0 };
  };

  const status = async (method: OpenaiAccountMethod): Promise<OpenaiAccountStatusView> => {
    const [accountStatus, view] = await Promise.all([
      input.account.getStatus(method),
      Promise.resolve(input.facade.getView()),
    ]);
    const provider = findProvider(view, method);
    return {
      connected: accountStatus.connected,
      availability: accountStatus.availability,
      ...(accountStatus.unavailableReason
        ? { unavailableReason: accountStatus.unavailableReason }
        : {}),
      ...(accountStatus.accountID ? { accountID: accountStatus.accountID } : {}),
      ...(accountStatus.email ? { email: accountStatus.email } : {}),
      ...(provider ? { providerId: provider.providerId } : {}),
      modelCount: provider?.models.length ?? 0,
    };
  };

  return {
    async begin(options): Promise<OpenaiLoginBeginView> {
      if (options.locale) preferredLocale = options.locale;
      const result = await input.account.beginLogin(options);
      if (result.status === "already-connected") {
        const ensured = await ensureProvider(options.method);
        await input.refreshAccountSource();
        return {
          status: "already-connected",
          method: options.method,
          providerId: ensured.providerId,
        };
      }
      return {
        status: "pending",
        method: result.method,
        ...(result.authorizeUrl ? { authorizeUrl: result.authorizeUrl } : {}),
        ...(result.userCode ? { userCode: result.userCode } : {}),
        ...(result.verificationUri ? { verificationUri: result.verificationUri } : {}),
        expiresAt: result.expiresAt,
        intervalMs: result.intervalMs,
      };
    },
    async poll(): Promise<OpenaiLoginPollView> {
      const result = await input.account.pollLogin();
      if (result.status !== "success") return result;
      const ensured = await ensureProvider(result.method);
      await input.refreshAccountSource();
      return { status: "success", method: result.method, ...ensured };
    },
    status,
    async logout(method): Promise<OpenaiAccountStatusView> {
      await input.account.logout(method);
      await input.refreshAccountSource();
      return status(method);
    },
    async cancel(): Promise<void> {
      await input.account.cancelLogin();
    },
  };
}

const ANTHROPIC_ACCOUNT_TEMPLATE_ID = "anthropic-account";

/** Anthropic Claude 浏览器 OAuth 登录编排；token 与授权码交换都留在 Host。 */
function createAnthropicAccountControl(input: {
  readonly account: AnthropicAccountService;
  readonly facade: ProviderSettingsFacade;
  readonly refreshAccountSource: () => Promise<unknown> | unknown;
}): IAnthropicAccountControl {
  let preferredLocale: "zh-CN" | "en-US" = "en-US";

  const findProvider = (view: ProviderSettingsView) =>
    view.providers.find((provider) => provider.templateId === ANTHROPIC_ACCOUNT_TEMPLATE_ID);

  const ensureProvider = async (): Promise<{
    providerId: ProviderId;
    modelCount: number;
  }> => {
    const view = input.facade.getView();
    const existing = findProvider(view);
    if (existing) {
      return { providerId: existing.providerId, modelCount: existing.models.length };
    }
    const created = await input.facade.createPersonalProvider({
      templateId: ANTHROPIC_ACCOUNT_TEMPLATE_ID,
      locale: preferredLocale,
      initialConfig: { access: { type: "anthropic-account" } },
    });
    await input.refreshAccountSource();
    const next = input.facade.getView();
    const provider = next.providers.find(
      (candidate) => candidate.providerId === created.providerId,
    );
    return { providerId: created.providerId, modelCount: provider?.models.length ?? 0 };
  };

  const status = async (): Promise<AnthropicAccountStatusView> => {
    const [accountStatus, view] = await Promise.all([
      input.account.getStatus(),
      Promise.resolve(input.facade.getView()),
    ]);
    const provider = findProvider(view);
    return {
      connected: accountStatus.connected,
      availability: accountStatus.availability,
      ...(accountStatus.unavailableReason
        ? { unavailableReason: accountStatus.unavailableReason }
        : {}),
      ...(provider ? { providerId: provider.providerId } : {}),
      modelCount: provider?.models.length ?? 0,
    };
  };

  return {
    async begin(options = {}): Promise<AnthropicLoginBeginView> {
      if (options.locale) preferredLocale = options.locale;
      const result = await input.account.beginLogin({ force: options.force });
      if (result.status === "already-connected") {
        const ensured = await ensureProvider();
        await input.refreshAccountSource();
        return { status: "already-connected", providerId: ensured.providerId };
      }
      return {
        status: "pending",
        authorizeUrl: result.authorizeUrl,
        expiresAt: result.expiresAt,
      };
    },
    async submit(code: string): Promise<AnthropicLoginSubmitView> {
      const result = await input.account.submitLoginCode(code);
      if (result.status !== "success") return result;
      const ensured = await ensureProvider();
      await input.refreshAccountSource();
      return { status: "success", ...ensured };
    },
    status,
    async logout(): Promise<AnthropicAccountStatusView> {
      await input.account.logout();
      await input.refreshAccountSource();
      return status();
    },
    async cancel(): Promise<void> {
      await input.account.cancelLogin();
    },
  };
}

const GITHUB_COPILOT_TEMPLATE_ID = "github-copilot-account";
const GITHUB_COPILOT_PROVIDER_NAME = "GitHub Copilot";

/** GitHub Copilot 设备码登录、模型发现与 Provider 创建/同步都收在 Host 内。 */
function createGithubCopilotAccountControl(input: {
  readonly account: GithubCopilotAccountService;
  readonly facade: ProviderSettingsFacade;
  readonly refreshAccountSource: () => Promise<unknown> | unknown;
}): IGithubCopilotAccountControl {
  let preferredLocale: "zh-CN" | "en-US" = "en-US";

  const findProvider = (view: ProviderSettingsView) =>
    view.providers.find((provider) => provider.templateId === GITHUB_COPILOT_TEMPLATE_ID);

  const syncModelsIntoProvider = async (
    providerId: ProviderId,
    models: readonly GithubCopilotModel[],
  ) => {
    await input.facade.syncPersonalModels(
      providerId,
      models.map((model) => ({
        modelId: model.id,
        config: toGithubCopilotModelConfig(model),
      })),
    );
  };

  const syncProvider = async (): Promise<{
    providerId: ProviderId;
    modelCount: number;
  }> => {
    const models = await input.account.getModels();
    if (models.length === 0) {
      throw new GithubCopilotAccountError(
        "not-entitled",
        "GitHub Copilot returned no chat models for this account.",
      );
    }
    const view = input.facade.getView();
    let providerId = findProvider(view)?.providerId;
    let created = false;
    if (!providerId) {
      const result = await input.facade.createPersonalProvider({
        templateId: GITHUB_COPILOT_TEMPLATE_ID,
        providerName: GITHUB_COPILOT_PROVIDER_NAME,
        locale: preferredLocale,
        initialConfig: { access: { type: "github-copilot-account" } },
      });
      providerId = result.providerId;
      created = true;
    }
    try {
      await syncModelsIntoProvider(providerId, models);
    } catch (error) {
      // 首次创建后同步失败不留下空 Provider；已有 Provider 保留旧模型，等待重试。
      if (created) await input.facade.deletePersonalProvider(providerId).catch(() => {});
      throw error;
    }
    await input.refreshAccountSource();
    return { providerId, modelCount: models.length };
  };

  const status = async (): Promise<GithubCopilotAccountStatusView> => {
    const [accountStatus, view] = await Promise.all([
      input.account.getStatus(),
      Promise.resolve(input.facade.getView()),
    ]);
    const provider = findProvider(view);
    return {
      connected: accountStatus.connected,
      availability: accountStatus.availability,
      ...(accountStatus.unavailableReason
        ? { unavailableReason: accountStatus.unavailableReason }
        : {}),
      ...(accountStatus.login ? { login: accountStatus.login } : {}),
      ...(provider ? { providerId: provider.providerId } : {}),
      modelCount: provider?.models.length ?? 0,
    };
  };

  return {
    async begin(options = {}): Promise<GithubCopilotLoginBeginView> {
      if (options.locale) preferredLocale = options.locale;
      const result = await input.account.beginLogin({ force: options.force });
      if (result.status === "already-connected") {
        const existing = findProvider(input.facade.getView());
        if (existing && existing.models.length > 0) {
          return { status: "already-connected", providerId: existing.providerId };
        }
        const synced = await syncProvider();
        return { status: "already-connected", providerId: synced.providerId };
      }
      return {
        status: "pending",
        userCode: result.userCode,
        verificationUri: result.verificationUri,
        expiresAt: result.expiresAt,
        intervalMs: result.intervalMs,
      };
    },
    async poll(): Promise<GithubCopilotLoginPollView> {
      const result = await input.account.pollLogin();
      if (result.status !== "success") return result;
      try {
        const synced = await syncProvider();
        return { status: "success", ...synced };
      } catch (error) {
        if (error instanceof GithubCopilotAccountError && error.reason === "not-entitled") {
          return { status: "not-entitled", message: error.message };
        }
        return {
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    status,
    async logout(): Promise<GithubCopilotAccountStatusView> {
      await input.account.logout();
      await input.refreshAccountSource();
      return status();
    },
    async cancel(): Promise<void> {
      await input.account.cancelLogin();
    },
    async refreshModels(providerId?: ProviderId): Promise<GithubCopilotAccountStatusView> {
      const models = await input.account.getModels();
      const currentProviderId = providerId ?? findProvider(input.facade.getView())?.providerId;
      if (!currentProviderId) throw new Error("GitHub Copilot provider is not created");
      await syncModelsIntoProvider(currentProviderId, models);
      await input.refreshAccountSource();
      return status();
    },
  };
}

function toGithubCopilotModelConfig(model: GithubCopilotModel): ModelConfigObject {
  const reasoning = resolveGithubCopilotReasoningOption(model);
  const maxOutputMap =
    model.api.type === "openai-responses"
      ? '{"max_output_tokens": maxOutputTokens}'
      : '{"max_tokens": maxOutputTokens}';
  return {
    enabled: true,
    ...(model.name ? { displayName: model.name } : {}),
    api: { type: model.api.type, baseUrl: model.api.baseUrl },
    properties: {
      requiresMfjsToolSchema: false,
      contextWindow: Math.max(1, Math.floor(model.contextWindow)),
      inputFormat: {
        supportsText: true,
        supportsImage: model.supportsImage,
        supportsVideo: false,
        supportsAudio: false,
        supportsPdf: model.supportsPdf,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: model.supportsToolCall,
      supportsJsonSchemaOutput: model.supportsJsonSchemaOutput,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: false,
    },
    optionSpecs: {
      reasoningLevel: reasoning,
      maxOutputTokens: {
        max: Math.max(1, Math.floor(model.maxOutputTokens)),
        map: maxOutputMap,
      },
    },
  };
}

function resolveGithubCopilotReasoningOption(model: GithubCopilotModel): {
  readonly values: string[];
  readonly map: string;
} {
  const disabled = { values: ["disabled"], map: "{}" };
  if (model.api.type === "anthropic-messages") {
    if (model.reasoningEfforts.length > 0 && model.adaptiveThinking) {
      return {
        values: [...model.reasoningEfforts],
        map: '{"thinking": {"type": "adaptive"}, "output_config": {"effort": reasoningLevel}}',
      };
    }
    if (model.maxThinkingBudget !== undefined && model.maxThinkingBudget > 1) {
      const maxBudget = Math.max(1, Math.floor(model.maxThinkingBudget) - 1);
      const highBudget = Math.max(1, Math.floor(model.maxThinkingBudget / 2));
      return {
        values: ["high", "max"],
        map: `reasoningLevel == "max" ? {"thinking": {"type": "enabled", "budget_tokens": ${maxBudget}}} : {"thinking": {"type": "enabled", "budget_tokens": ${highBudget}}}`,
      };
    }
    return disabled;
  }
  if (model.reasoningEfforts.length === 0) return disabled;
  return {
    values: [...model.reasoningEfforts],
    map:
      model.api.type === "openai-responses"
        ? '{"reasoning": {"effort": reasoningLevel}}'
        : '{"reasoning_effort": reasoningLevel}',
  };
}

const GOOGLE_AI_PLAN_TEMPLATE_ID = "google-ai-plan-account";
const GOOGLE_AI_PLAN_PROVIDER_NAME = "Google AI Ultra";

/** Google AI Ultra 套餐登录编排；OAuth/DPoP 凭据留在 Host，Provider 使用模板固定模型。 */
function createGoogleAiPlanAccountControl(input: {
  readonly account: GoogleAiPlanAccountService;
  readonly facade: ProviderSettingsFacade;
  readonly refreshAccountSource: () => Promise<unknown> | unknown;
}): IGoogleAiPlanAccountControl {
  let preferredLocale: "zh-CN" | "en-US" = "en-US";

  const findProvider = (view: ProviderSettingsView) =>
    view.providers.find((provider) => provider.templateId === GOOGLE_AI_PLAN_TEMPLATE_ID);

  const ensureProvider = async (): Promise<{
    providerId: ProviderId;
    modelCount: number;
  }> => {
    const view = input.facade.getView();
    const existing = findProvider(view);
    if (existing) {
      return { providerId: existing.providerId, modelCount: existing.models.length };
    }
    const created = await input.facade.createPersonalProvider({
      templateId: GOOGLE_AI_PLAN_TEMPLATE_ID,
      providerName: GOOGLE_AI_PLAN_PROVIDER_NAME,
      locale: preferredLocale,
      initialConfig: { access: { type: "google-ai-plan-account" } },
    });
    await input.refreshAccountSource();
    const next = input.facade.getView();
    const provider = next.providers.find(
      (candidate) => candidate.providerId === created.providerId,
    );
    return { providerId: created.providerId, modelCount: provider?.models.length ?? 0 };
  };

  const status = async (): Promise<GoogleAiPlanAccountStatusView> => {
    const [accountStatus, view] = await Promise.all([
      input.account.getStatus(),
      Promise.resolve(input.facade.getView()),
    ]);
    const provider = findProvider(view);
    return {
      connected: accountStatus.connected,
      availability: accountStatus.availability,
      ...(accountStatus.unavailableReason
        ? { unavailableReason: accountStatus.unavailableReason }
        : {}),
      ...(accountStatus.email ? { email: accountStatus.email } : {}),
      ...(provider ? { providerId: provider.providerId } : {}),
      modelCount: provider?.models.length ?? 0,
    };
  };

  return {
    async begin(options = {}): Promise<GoogleAiPlanLoginBeginView> {
      if (options.locale) preferredLocale = options.locale;
      const result = await input.account.beginLogin({ force: options.force });
      if (result.status === "already-connected") {
        const ensured = await ensureProvider();
        await input.refreshAccountSource();
        return { status: "already-connected", providerId: ensured.providerId };
      }
      return {
        status: "pending",
        authorizeUrl: result.authorizeUrl,
        expiresAt: result.expiresAt,
      };
    },
    async poll(): Promise<GoogleAiPlanLoginPollView> {
      const result = await input.account.pollLogin();
      if (result.status !== "success") return result;
      const ensured = await ensureProvider();
      await input.refreshAccountSource();
      return { status: "success", ...ensured };
    },
    status,
    async logout(): Promise<GoogleAiPlanAccountStatusView> {
      await input.account.logout();
      await input.refreshAccountSource();
      return status();
    },
    async cancel(): Promise<void> {
      await input.account.cancelLogin();
    },
  };
}

const EXTERNAL_ACCOUNT_BINDINGS: Readonly<
  Record<ExternalAccountProviderKey, { readonly templateId: string; readonly providerName: string }>
> = {
  "xai-supergrok": { templateId: "xai-supergrok", providerName: "xAI SuperGrok" },
  poe: { templateId: "poe-account", providerName: "Poe" },
  digitalocean: { templateId: "digitalocean-account", providerName: "DigitalOcean" },
  "gitlab-duo": { templateId: "gitlab-duo-account", providerName: "GitLab Duo" },
  "snowflake-cortex": { templateId: "snowflake-cortex-account", providerName: "Snowflake Cortex" },
  azure: { templateId: "azure-account", providerName: "Azure" },
  "google-vertex": { templateId: "google-vertex-account", providerName: "Google Vertex AI" },
  "amazon-bedrock": { templateId: "amazon-bedrock-account", providerName: "Amazon Bedrock" },
  litellm: { templateId: "litellm-account", providerName: "LiteLLM" },
  "claude-agent": { templateId: "claude-agent-account", providerName: "Claude Agent" },
};

function createExternalAccountControl(input: {
  readonly account: ExternalAccountService;
  readonly facade: ProviderSettingsFacade;
  readonly refreshAccountSource: () => Promise<unknown> | unknown;
}): IExternalAccountControl {
  let preferredLocale: "zh-CN" | "en-US" = "en-US";

  const bindingFor = (provider: ExternalAccountProviderKey) => EXTERNAL_ACCOUNT_BINDINGS[provider];
  const findProvider = (view: ProviderSettingsView, provider: ExternalAccountProviderKey) => {
    const binding = bindingFor(provider);
    return view.providers.find((item) => item.templateId === binding.templateId);
  };

  const ensureProvider = async (
    provider: ExternalAccountProviderKey,
  ): Promise<{ providerId: ProviderId; modelCount: number }> => {
    const binding = bindingFor(provider);
    const view = input.facade.getView();
    let existing = findProvider(view, provider);
    let created = false;
    if (!existing) {
      const result = await input.facade.createPersonalProvider({
        templateId: binding.templateId,
        providerName: binding.providerName,
        locale: preferredLocale,
        initialConfig: { access: { type: "external-account", provider } },
      });
      created = true;
      existing = input.facade
        .getView()
        .providers.find((item) => item.providerId === result.providerId);
    }
    if (!existing) throw new Error(`${binding.providerName} Provider is unavailable`);
    try {
      const models = await input.account.getModels(provider);
      await input.facade.syncPersonalModels(existing.providerId, models);
    } catch (error) {
      if (created) {
        await input.facade.deletePersonalProvider(existing.providerId).catch(() => {});
      }
      throw error;
    }
    await input.refreshAccountSource();
    const updated = input.facade
      .getView()
      .providers.find((item) => item.providerId === existing.providerId);
    return { providerId: existing.providerId, modelCount: updated?.models.length ?? 0 };
  };

  const status = async (
    provider: ExternalAccountProviderKey,
  ): Promise<ExternalAccountStatusView> => {
    const [accountStatus, view] = await Promise.all([
      input.account.getStatus(provider),
      Promise.resolve(input.facade.getView()),
    ]);
    const item = findProvider(view, provider);
    return {
      connected: accountStatus.connected,
      availability: accountStatus.availability,
      ...(accountStatus.unavailableReason
        ? { unavailableReason: accountStatus.unavailableReason }
        : {}),
      ...(accountStatus.accountLabel ? { accountLabel: accountStatus.accountLabel } : {}),
      supportsKey: accountStatus.supportsKey,
      hasKey: accountStatus.hasKey,
      ...(item ? { providerId: item.providerId } : {}),
      modelCount: item?.models.length ?? 0,
    };
  };

  return {
    async begin(provider, options = {}): Promise<ExternalAccountLoginBeginView> {
      if (options.locale) preferredLocale = options.locale;
      const result = await input.account.beginLogin(provider, {
        force: options.force,
        fields: options.fields,
      });
      if (result.status === "already-connected") {
        const ensured = await ensureProvider(provider);
        await input.refreshAccountSource();
        return { status: "already-connected", ...ensured };
      }
      return {
        status: "pending",
        ...(result.authorizeUrl ? { authorizeUrl: result.authorizeUrl } : {}),
        ...(result.userCode ? { userCode: result.userCode } : {}),
        ...(result.verificationUri ? { verificationUri: result.verificationUri } : {}),
        ...(result.expiresAt !== undefined ? { expiresAt: result.expiresAt } : {}),
        ...(result.intervalMs !== undefined ? { intervalMs: result.intervalMs } : {}),
        ...(result.instructions ? { instructions: result.instructions } : {}),
      };
    },
    async poll(provider): Promise<ExternalAccountLoginPollView> {
      const result = await input.account.pollLogin(provider);
      if (result.status !== "success") {
        return {
          status: result.status,
          ...("intervalMs" in result && result.intervalMs ? { intervalMs: result.intervalMs } : {}),
          ...("message" in result && result.message ? { message: result.message } : {}),
        };
      }
      const ensured = await ensureProvider(provider);
      await input.refreshAccountSource();
      return {
        status: "success",
        ...ensured,
        ...(result.accountLabel ? { accountLabel: result.accountLabel } : {}),
      };
    },
    status,
    async logout(provider): Promise<ExternalAccountStatusView> {
      await input.account.logout(provider);
      await input.refreshAccountSource();
      return status(provider);
    },
    async cancel(provider): Promise<void> {
      await input.account.cancelLogin(provider);
    },
    async saveApiKey(provider, apiKeyInput): Promise<ExternalAccountStatusView> {
      await input.account.saveApiKey(provider, apiKeyInput);
      await ensureProvider(provider);
      await input.refreshAccountSource();
      return status(provider);
    },
  };
}

function createSettingsMutationTarget(
  configRuntime: ProviderConfigRuntime,
  registryService: ProviderRegistryService,
  accountSource: RefreshableProviderSource<AccountProviderConfigSnapshot>,
): ProviderSettingsMutationTarget {
  const configService = configRuntime.configService;
  return {
    createPersonalProvider: (input) => configService.createPersonalProvider(input),
    savePersonalProviderOverlay: (providerId, config, membership, metadata) =>
      configService.savePersonalProviderOverlay(providerId, config, membership, metadata),
    deletePersonalProvider: (providerId) => configService.deletePersonalProvider(providerId),
    reorderPersonalProviders: (providerIds) => configService.reorderPersonalProviders(providerIds),
    reorderPersonalModels: (providerId, modelIds, membership) =>
      configService.reorderPersonalModels(providerId, modelIds, membership),
    // 手工四参数转发曾丢掉新增的配置模式；直接绑定完整签名，避免装配层截断写入意图。
    addPersonalModel: configService.addPersonalModel.bind(configService),
    syncPersonalModels: configService.syncPersonalModels.bind(configService),
    renamePersonalModel: (providerId, currentModelId, nextModelId, membership) =>
      configService.renamePersonalModel(providerId, currentModelId, nextModelId, membership),
    deletePersonalModel: (providerId, modelId, membership) =>
      configService.deletePersonalModel(providerId, modelId, membership),
    setPersonalModelEnabled: (providerId, modelId, enabled, membership) =>
      configService.setPersonalModelEnabled(providerId, modelId, enabled, membership),
    savePersonalModelDraft: (
      providerId,
      originalModelId,
      nextModelId,
      config,
      expectedPersonalRevision,
      useRecommendedConfig,
      membership,
    ) =>
      configService.savePersonalModelDraft(
        providerId,
        originalModelId,
        nextModelId,
        config,
        expectedPersonalRevision,
        useRecommendedConfig,
        membership,
      ),
    refresh: (reason) => registryService.refresh(reason),
    refreshSources: async (reason) => {
      const [builtinResult, accountResult] = await Promise.allSettled([
        configRuntime.refreshZCodeBuiltin({ force: true }),
        accountSource.refresh?.(reason) ?? Promise.resolve(),
      ]);
      // 远端更新失败不代表本地配置不可用；此前统一抛错会让套餐切换回滚，
      // 并掩盖真正的账号失败。只降级远端更新，Config/Registry 和权益错误仍保留。
      if (builtinResult.status === "rejected") {
        log.warn(undefined, "Builtin 远端更新失败，继续使用本地配置", {
          reason,
          error: builtinResult.reason,
        });
      }
      const snapshot = await registryService.refresh(reason);
      if (accountResult.status === "rejected") throw accountResult.reason;
      return snapshot;
    },
  };
}

export function createProviderRuntime(options: ProviderRuntimeOptions): ProviderRuntime {
  const { accountSource, testConnectivity, ...configRuntimeOptions } = options;
  const configRuntime = createProviderConfigRuntime(configRuntimeOptions);
  const modelSelectionConfiguredDefaultSource = new NodeModelSelectionConfigRepository({
    personalRepository: configRuntime.personalRepository,
  });
  return createProviderRuntimeFromConfigRuntime({
    configRuntime,
    accountSource,
    testConnectivity,
    modelSelectionConfiguredDefaultSource,
    disposeModelSelectionConfiguredDefaultSource: () =>
      modelSelectionConfiguredDefaultSource.dispose(),
  });
}

export function createProviderRuntimeFromConfigRuntime(
  dependencies: ProviderRuntimeDependencies,
): ProviderRuntime {
  return new ProviderRuntime(dependencies);
}
