/* eslint-disable max-lines -- 账号与 Provider 设置服务类型和装配集中定义，拆分会把同一公开接口分散到多个文件。 */
import type { Event } from "@zcode/rpc";
import { ServiceChannels, type OpenaiAccountMethod } from "@zcode/shared";
import {
  type ModelConfigObject,
  type ModelId,
  type ModelSelection,
  type ModelSelectionFacade,
  type ModelSelectionView,
  type ModelSelectionViewInput,
  type ProviderConfigObject,
  type ProviderId,
  type ProviderSettingsFacade,
  type ProviderSettingsCreationResult,
  type ModelConfigResolution,
  type ProviderSettingsView,
  type ResolveModelConfigInput,
  type SavePersonalModelDraftInput,
} from "@zcode/provider";
import { createServiceDescriptor } from "../descriptors.js";
import type {
  ExternalAccountFieldValues,
  ExternalAccountProviderKey,
} from "./externalAccountTypes.js";
import type { ModelConnectivityResult } from "@zcode/shared";
import { createServiceLogger } from "../logger/serviceLogger.js";

export type {
  ProviderSettingsProviderView,
  ModelSelectionView,
  ModelSelectionViewInput,
  ProviderSettingsView,
} from "@zcode/provider";

export interface OpencodeLoginBeginView {
  readonly status: "pending" | "already-connected";
  readonly providerId?: ProviderId;
  readonly userCode?: string;
  readonly verificationUri?: string;
  readonly expiresAt?: number;
  readonly intervalMs?: number;
}

export type OpencodeLoginPollView =
  | { readonly status: "pending"; readonly intervalMs: number }
  | {
      readonly status: "success";
      readonly providerId: ProviderId;
      readonly modelCount: number;
    }
  | {
      readonly status: "access_denied" | "expired" | "error" | "not-entitled";
      readonly message?: string;
    };

export interface OpencodeAccountStatusView {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable" | "unknown";
  readonly unavailableReason?: "not-authenticated" | "credential-failed" | "not-entitled";
  readonly orgId?: string;
  readonly expiresAt?: number;
  readonly providerId?: ProviderId;
  readonly modelCount: number;
}

/** Host 内部的 OpenCode 登录编排；Renderer 只能看到设备码与状态，不接触 token。 */
export interface IOpencodeAccountControl {
  begin(force?: boolean): Promise<OpencodeLoginBeginView>;
  poll(): Promise<OpencodeLoginPollView>;
  status(): Promise<OpencodeAccountStatusView>;
  logout(): Promise<OpencodeAccountStatusView>;
  refreshModels(providerId?: ProviderId): Promise<OpencodeAccountStatusView>;
}

export interface DeepseekLoginBeginView {
  readonly status: "pending" | "already-connected";
  readonly providerId?: ProviderId;
  readonly authorizeUrl?: string;
  readonly expiresAt?: number;
}

export type DeepseekLoginPollView =
  | { readonly status: "pending" }
  | {
      readonly status: "success";
      readonly providerId: ProviderId;
      readonly modelCount: number;
    }
  | {
      readonly status: "expired" | "denied" | "cancelled" | "error";
      readonly message?: string;
    };

export interface DeepseekAccountStatusView {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: "not-authenticated" | "credential-failed";
  readonly userId?: string;
  readonly accountName?: string;
  readonly providerId?: ProviderId;
  readonly modelCount: number;
}

/** Host 内部的 DeepSeek 浏览器登录编排；Renderer 不接触 token。 */
export interface IDeepseekAccountControl {
  begin(options?: {
    readonly force?: boolean;
    readonly locale?: "zh_CN" | "en_US";
  }): Promise<DeepseekLoginBeginView>;
  poll(): Promise<DeepseekLoginPollView>;
  status(): Promise<DeepseekAccountStatusView>;
  logout(): Promise<DeepseekAccountStatusView>;
  cancel(): Promise<void>;
  refreshModels(providerId?: ProviderId): Promise<DeepseekAccountStatusView>;
}

export interface OpenaiLoginBeginView {
  readonly status: "pending" | "already-connected";
  readonly method: OpenaiAccountMethod;
  readonly providerId?: ProviderId;
  readonly authorizeUrl?: string;
  readonly userCode?: string;
  readonly verificationUri?: string;
  readonly expiresAt?: number;
  readonly intervalMs?: number;
}

export type OpenaiLoginPollView =
  | { readonly status: "pending"; readonly intervalMs?: number }
  | {
      readonly status: "success";
      readonly method: OpenaiAccountMethod;
      readonly providerId: ProviderId;
      readonly modelCount: number;
    }
  | {
      readonly status: "expired" | "denied" | "cancelled" | "error";
      readonly message?: string;
    };

export interface OpenaiAccountStatusView {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: "not-authenticated" | "credential-failed";
  readonly accountID?: string;
  readonly email?: string;
  readonly providerId?: ProviderId;
  readonly modelCount: number;
}

/** Host 内部的 OpenAI ChatGPT/Codex 登录编排；Renderer 不接触 token。 */
export interface IOpenaiAccountControl {
  begin(options: {
    readonly method: OpenaiAccountMethod;
    readonly force?: boolean;
    readonly locale?: "zh-CN" | "en-US";
  }): Promise<OpenaiLoginBeginView>;
  poll(): Promise<OpenaiLoginPollView>;
  status(method: OpenaiAccountMethod): Promise<OpenaiAccountStatusView>;
  logout(method: OpenaiAccountMethod): Promise<OpenaiAccountStatusView>;
  cancel(): Promise<void>;
}

export interface AnthropicLoginBeginView {
  readonly status: "pending" | "already-connected";
  readonly providerId?: ProviderId;
  readonly authorizeUrl?: string;
  readonly expiresAt?: number;
}

export type AnthropicLoginSubmitView =
  | {
      readonly status: "success";
      readonly providerId: ProviderId;
      readonly modelCount: number;
    }
  | { readonly status: "error"; readonly message?: string };

export interface AnthropicAccountStatusView {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: "not-authenticated" | "credential-failed";
  readonly providerId?: ProviderId;
  readonly modelCount: number;
}

/** Host 内部的 Anthropic Claude 浏览器 OAuth 登录编排；Renderer 不接触 token。 */
export interface IAnthropicAccountControl {
  begin(options?: {
    readonly force?: boolean;
    readonly locale?: "zh-CN" | "en-US";
  }): Promise<AnthropicLoginBeginView>;
  submit(code: string): Promise<AnthropicLoginSubmitView>;
  status(): Promise<AnthropicAccountStatusView>;
  logout(): Promise<AnthropicAccountStatusView>;
  cancel(): Promise<void>;
}

export interface GithubCopilotLoginBeginView {
  readonly status: "pending" | "already-connected";
  readonly providerId?: ProviderId;
  readonly userCode?: string;
  readonly verificationUri?: string;
  readonly expiresAt?: number;
  readonly intervalMs?: number;
}

export type GithubCopilotLoginPollView =
  | { readonly status: "pending"; readonly intervalMs: number }
  | {
      readonly status: "success";
      readonly providerId: ProviderId;
      readonly modelCount: number;
    }
  | {
      readonly status: "access_denied" | "expired" | "cancelled" | "not-entitled" | "error";
      readonly message?: string;
    };

export interface GithubCopilotAccountStatusView {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: "not-authenticated" | "credential-failed" | "not-entitled";
  readonly login?: string;
  readonly providerId?: ProviderId;
  readonly modelCount: number;
}

/** Host 内部的 GitHub Copilot 设备码登录编排；Renderer 只看到设备码和状态，不接触 token。 */
export interface IGithubCopilotAccountControl {
  begin(options?: {
    readonly force?: boolean;
    readonly locale?: "zh-CN" | "en-US";
  }): Promise<GithubCopilotLoginBeginView>;
  poll(): Promise<GithubCopilotLoginPollView>;
  status(): Promise<GithubCopilotAccountStatusView>;
  logout(): Promise<GithubCopilotAccountStatusView>;
  cancel(): Promise<void>;
  refreshModels(providerId?: ProviderId): Promise<GithubCopilotAccountStatusView>;
}

export interface GoogleAiPlanLoginBeginView {
  readonly status: "pending" | "already-connected";
  readonly providerId?: ProviderId;
  readonly authorizeUrl?: string;
  readonly expiresAt?: number;
}

export type GoogleAiPlanLoginPollView =
  | { readonly status: "pending" }
  | {
      readonly status: "success";
      readonly providerId: ProviderId;
      readonly modelCount: number;
    }
  | {
      readonly status: "expired" | "denied" | "cancelled" | "error";
      readonly message?: string;
    };

export interface GoogleAiPlanAccountStatusView {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: "not-authenticated" | "credential-failed";
  readonly email?: string;
  readonly providerId?: ProviderId;
  readonly modelCount: number;
}

/** Host 内部的 Google AI Ultra Google OAuth 登录编排；Renderer 不接触 token 或 DPoP 密钥。 */
export interface IGoogleAiPlanAccountControl {
  begin(options?: {
    readonly force?: boolean;
    readonly locale?: "zh-CN" | "en-US";
  }): Promise<GoogleAiPlanLoginBeginView>;
  poll(): Promise<GoogleAiPlanLoginPollView>;
  status(): Promise<GoogleAiPlanAccountStatusView>;
  logout(): Promise<GoogleAiPlanAccountStatusView>;
  cancel(): Promise<void>;
}

export interface ExternalAccountLoginBeginView {
  readonly status: "pending" | "already-connected";
  readonly providerId?: ProviderId;
  readonly authorizeUrl?: string;
  readonly userCode?: string;
  readonly verificationUri?: string;
  readonly expiresAt?: number;
  readonly intervalMs?: number;
  readonly instructions?: string;
  readonly modelCount?: number;
}

export type ExternalAccountLoginPollView =
  | { readonly status: "pending"; readonly intervalMs?: number }
  | {
      readonly status: "success";
      readonly providerId: ProviderId;
      readonly modelCount: number;
      readonly accountLabel?: string;
    }
  | {
      readonly status: "expired" | "denied" | "cancelled" | "error";
      readonly message?: string;
    };

export interface ExternalAccountStatusView {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable" | "unknown";
  readonly unavailableReason?: "not-authenticated" | "credential-failed" | "not-entitled";
  readonly accountLabel?: string;
  readonly supportsKey: boolean;
  readonly hasKey: boolean;
  readonly providerId?: ProviderId;
  readonly modelCount: number;
}

/** Host 内部的独立外部账号登录/凭据编排；Renderer 不接触 token 或外部凭据。 */
export interface IExternalAccountControl {
  begin(
    provider: ExternalAccountProviderKey,
    options?: {
      readonly force?: boolean;
      readonly locale?: "zh-CN" | "en-US";
      readonly fields?: ExternalAccountFieldValues;
    },
  ): Promise<ExternalAccountLoginBeginView>;
  poll(provider: ExternalAccountProviderKey): Promise<ExternalAccountLoginPollView>;
  status(provider: ExternalAccountProviderKey): Promise<ExternalAccountStatusView>;
  logout(provider: ExternalAccountProviderKey): Promise<ExternalAccountStatusView>;
  cancel(provider: ExternalAccountProviderKey): Promise<void>;
  saveApiKey(
    provider: ExternalAccountProviderKey,
    input: { readonly apiKey: string; readonly fields?: ExternalAccountFieldValues },
  ): Promise<ExternalAccountStatusView>;
}

export interface IProviderSettingsService {
  readonly onDidChange: Event<ProviderSettingsView>;
  getView(): Promise<ProviderSettingsView>;
  refresh(reason: string): Promise<ProviderSettingsView>;
  createPersonalProvider(
    input?: Parameters<ProviderSettingsFacade["createPersonalProvider"]>[0],
  ): Promise<ProviderSettingsCreationResult>;
  resolveModelConfig(input: ResolveModelConfigInput): Promise<ModelConfigResolution>;
  savePersonalProviderOverlay(
    providerId: ProviderId,
    config: ProviderConfigObject,
    metadata?: Parameters<ProviderSettingsFacade["savePersonalProviderOverlay"]>[2],
  ): Promise<ProviderSettingsView>;
  deletePersonalProvider(providerId: ProviderId): Promise<ProviderSettingsView>;
  reorderPersonalProviders(providerIds: readonly ProviderId[]): Promise<ProviderSettingsView>;
  reorderPersonalModels(
    providerId: ProviderId,
    modelIds: readonly ModelId[],
  ): Promise<ProviderSettingsView>;
  addPersonalModel(
    providerId: ProviderId,
    modelId: ModelId,
    config: ModelConfigObject,
    useRecommendedConfig?: boolean,
  ): Promise<ProviderSettingsView>;
  renamePersonalModel(
    providerId: ProviderId,
    currentModelId: ModelId,
    nextModelId: ModelId,
  ): Promise<ProviderSettingsView>;
  deletePersonalModel(providerId: ProviderId, modelId: ModelId): Promise<ProviderSettingsView>;
  savePersonalModelDraft(input: SavePersonalModelDraftInput): Promise<ProviderSettingsView>;
  setPersonalModelEnabled(
    providerId: ProviderId,
    modelId: ModelId,
    enabled: boolean,
  ): Promise<ProviderSettingsView>;
  /** 测试已经保存并进入目标 Environment Registry 的正式 Model。 */
  testModelConnectivity(
    input: ProviderSettingsConnectivityRequest,
  ): Promise<ModelConnectivityResult>;
  /** OpenCode Go 浏览器登录；仅 Host 装配了账号能力时提供。 */
  beginOpencodeLogin?(force?: boolean): Promise<OpencodeLoginBeginView>;
  pollOpencodeLogin?(): Promise<OpencodeLoginPollView>;
  getOpencodeAccountStatus?(): Promise<OpencodeAccountStatusView>;
  logoutOpencodeAccount?(): Promise<OpencodeAccountStatusView>;
  refreshOpencodeModels?(providerId?: ProviderId): Promise<OpencodeAccountStatusView>;
  /** DeepSeek 账户浏览器登录；仅桌面 Host 装配。 */
  beginDeepseekLogin?(options?: {
    readonly force?: boolean;
    readonly locale?: "zh_CN" | "en_US";
  }): Promise<DeepseekLoginBeginView>;
  pollDeepseekLogin?(): Promise<DeepseekLoginPollView>;
  getDeepseekAccountStatus?(): Promise<DeepseekAccountStatusView>;
  logoutDeepseekAccount?(): Promise<DeepseekAccountStatusView>;
  cancelDeepseekLogin?(): Promise<void>;
  refreshDeepseekModels?(providerId?: ProviderId): Promise<DeepseekAccountStatusView>;
  /** OpenAI ChatGPT / Codex 账户登录；仅装配了 OpenAI 账户能力的 Host 提供。 */
  beginOpenaiLogin?(options: {
    readonly method: OpenaiAccountMethod;
    readonly force?: boolean;
    readonly locale?: "zh-CN" | "en-US";
  }): Promise<OpenaiLoginBeginView>;
  pollOpenaiLogin?(): Promise<OpenaiLoginPollView>;
  getOpenaiAccountStatus?(method: OpenaiAccountMethod): Promise<OpenaiAccountStatusView>;
  logoutOpenaiAccount?(method: OpenaiAccountMethod): Promise<OpenaiAccountStatusView>;
  cancelOpenaiLogin?(): Promise<void>;
  /** Anthropic Claude 浏览器 OAuth 登录；仅装配了 Anthropic 账户能力的 Host 提供。 */
  beginAnthropicLogin?(options?: {
    readonly force?: boolean;
    readonly locale?: "zh-CN" | "en-US";
  }): Promise<AnthropicLoginBeginView>;
  submitAnthropicLoginCode?(code: string): Promise<AnthropicLoginSubmitView>;
  getAnthropicAccountStatus?(): Promise<AnthropicAccountStatusView>;
  logoutAnthropicAccount?(): Promise<AnthropicAccountStatusView>;
  cancelAnthropicLogin?(): Promise<void>;
  /** GitHub Copilot 设备码登录；仅装配了 GitHub Copilot 账户能力的 Host 提供。 */
  beginGithubCopilotLogin?(options?: {
    readonly force?: boolean;
    readonly locale?: "zh-CN" | "en-US";
  }): Promise<GithubCopilotLoginBeginView>;
  pollGithubCopilotLogin?(): Promise<GithubCopilotLoginPollView>;
  getGithubCopilotAccountStatus?(): Promise<GithubCopilotAccountStatusView>;
  logoutGithubCopilotAccount?(): Promise<GithubCopilotAccountStatusView>;
  cancelGithubCopilotLogin?(): Promise<void>;
  refreshGithubCopilotModels?(providerId?: ProviderId): Promise<GithubCopilotAccountStatusView>;
  /** Google AI Ultra Google OAuth 登录；仅装配了 Google AI Ultra 账户能力的 Host 提供。 */
  beginGoogleAiPlanLogin?(options?: {
    readonly force?: boolean;
    readonly locale?: "zh-CN" | "en-US";
  }): Promise<GoogleAiPlanLoginBeginView>;
  pollGoogleAiPlanLogin?(): Promise<GoogleAiPlanLoginPollView>;
  getGoogleAiPlanAccountStatus?(): Promise<GoogleAiPlanAccountStatusView>;
  logoutGoogleAiPlanAccount?(): Promise<GoogleAiPlanAccountStatusView>;
  cancelGoogleAiPlanLogin?(): Promise<void>;
  /** 独立外部账号 Provider 的登录与凭据控制；Host 未装配时不可用。 */
  beginExternalAccountLogin?(
    provider: ExternalAccountProviderKey,
    options?: {
      readonly force?: boolean;
      readonly locale?: "zh-CN" | "en-US";
      readonly fields?: ExternalAccountFieldValues;
    },
  ): Promise<ExternalAccountLoginBeginView>;
  pollExternalAccountLogin?(
    provider: ExternalAccountProviderKey,
  ): Promise<ExternalAccountLoginPollView>;
  getExternalAccountStatus?(
    provider: ExternalAccountProviderKey,
  ): Promise<ExternalAccountStatusView>;
  logoutExternalAccount?(provider: ExternalAccountProviderKey): Promise<ExternalAccountStatusView>;
  cancelExternalAccountLogin?(provider: ExternalAccountProviderKey): Promise<void>;
  saveExternalAccountApiKey?(
    provider: ExternalAccountProviderKey,
    input: { readonly apiKey: string; readonly fields?: ExternalAccountFieldValues },
  ): Promise<ExternalAccountStatusView>;
}

export const IProviderSettingsService = createServiceDescriptor<IProviderSettingsService>(
  ServiceChannels.ProviderSettings,
);

export interface ProviderSettingsConnectivityTestInput {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly providerId: ProviderId;
  readonly modelId: ModelId;
}

export interface ProviderSettingsConnectivityRequest {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly providerId: ProviderId;
  readonly modelId: ModelId;
}

export type ProviderSettingsConnectivityTester = (
  input: ProviderSettingsConnectivityTestInput,
) => Promise<ModelConnectivityResult>;

export interface IModelSelectionService {
  readonly onDidChange: Event<ModelSelectionView>;
  getView(input?: ModelSelectionViewInput): Promise<ModelSelectionView>;
}

export interface ModelSelectionConfiguredDefaultSource {
  read(): Promise<ModelSelection | undefined>;
  onDidChange?(listener: () => void): () => void;
}

export const IModelSelectionService = createServiceDescriptor<IModelSelectionService>(
  ServiceChannels.ModelSelection,
);

export function createProviderSettingsService(
  facade: ProviderSettingsFacade,
  ensureReady: () => Promise<void> = async () => {},
  testConnectivity?: ProviderSettingsConnectivityTester,
  opencodeAccount?: IOpencodeAccountControl,
  deepseekAccount?: IDeepseekAccountControl,
  openaiAccount?: IOpenaiAccountControl,
  anthropicAccount?: IAnthropicAccountControl,
  githubCopilotAccount?: IGithubCopilotAccountControl,
  googleAiPlanAccount?: IGoogleAiPlanAccountControl,
  externalAccount?: IExternalAccountControl,
): IProviderSettingsService {
  return {
    onDidChange: toEvent((listener) => facade.onDidChange(listener)),
    getView: async () => {
      await ensureReady();
      return facade.getView();
    },
    refresh: async (reason) => {
      await ensureReady();
      return facade.refresh(reason);
    },
    createPersonalProvider: async (input) => {
      await ensureReady();
      return facade.createPersonalProvider(input);
    },
    resolveModelConfig: async (input) => {
      await ensureReady();
      return facade.resolveModelConfig(input);
    },
    savePersonalProviderOverlay: async (providerId, config, metadata) => {
      await ensureReady();
      return facade.savePersonalProviderOverlay(providerId, config, metadata);
    },
    deletePersonalProvider: async (providerId) => {
      await ensureReady();
      return facade.deletePersonalProvider(providerId);
    },
    reorderPersonalProviders: async (providerIds) => {
      await ensureReady();
      return facade.reorderPersonalProviders(providerIds);
    },
    reorderPersonalModels: async (providerId, modelIds) => {
      await ensureReady();
      return facade.reorderPersonalModels(providerId, modelIds);
    },
    addPersonalModel: async (providerId, modelId, config, useRecommendedConfig) => {
      await ensureReady();
      return facade.addPersonalModel(providerId, modelId, config, useRecommendedConfig);
    },
    renamePersonalModel: async (providerId, currentModelId, nextModelId) => {
      await ensureReady();
      return facade.renamePersonalModel(providerId, currentModelId, nextModelId);
    },
    deletePersonalModel: async (providerId, modelId) => {
      await ensureReady();
      return facade.deletePersonalModel(providerId, modelId);
    },
    savePersonalModelDraft: async (input) => {
      await ensureReady();
      return facade.savePersonalModelDraft(input);
    },
    setPersonalModelEnabled: async (providerId, modelId, enabled) => {
      await ensureReady();
      return facade.setPersonalModelEnabled(providerId, modelId, enabled);
    },
    testModelConnectivity: async (input) => {
      await ensureReady();
      if (!testConnectivity) {
        throw new Error("当前 Environment 未装配模型连通性测试能力");
      }
      await facade.waitForProviderOperations(input.providerId);
      // 禁用对象仍存在于配置视图，但不进入执行 Registry；不能把未发布误报成配置丢失。
      // 只消费操作完成后的公共资格，不另查 Key、权益，也不替代目标 Environment 最终校验。
      const provider = facade
        .getView()
        .providers.find((item) => item.providerId === input.providerId);
      const model = provider?.models.find((item) => item.modelId === input.modelId);
      const unavailable =
        !provider || !provider.enabled
          ? "provider-unavailable"
          : !model || !model.enabled || model.issues.length > 0
            ? "model-unavailable"
            : !provider.executable
              ? "provider-unavailable"
              : !model.executable
                ? "model-unavailable"
                : undefined;
      if (unavailable) {
        return {
          success: false,
          error: {
            code: unavailable,
            message:
              unavailable === "provider-unavailable"
                ? "This provider is currently unavailable for connectivity testing."
                : "This model is currently unavailable for connectivity testing.",
          },
        };
      }
      return testConnectivity({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        providerId: input.providerId,
        modelId: input.modelId,
      });
    },
    ...(opencodeAccount
      ? {
          beginOpencodeLogin: async (force?: boolean) => {
            await ensureReady();
            return opencodeAccount.begin(force);
          },
          pollOpencodeLogin: async () => {
            await ensureReady();
            return opencodeAccount.poll();
          },
          getOpencodeAccountStatus: async () => {
            await ensureReady();
            return opencodeAccount.status();
          },
          logoutOpencodeAccount: async () => {
            await ensureReady();
            return opencodeAccount.logout();
          },
          refreshOpencodeModels: async (providerId?: ProviderId) => {
            await ensureReady();
            return opencodeAccount.refreshModels(providerId);
          },
        }
      : {}),
    ...(deepseekAccount
      ? {
          beginDeepseekLogin: async (options?: {
            readonly force?: boolean;
            readonly locale?: "zh_CN" | "en_US";
          }) => {
            await ensureReady();
            return deepseekAccount.begin(options);
          },
          pollDeepseekLogin: async () => {
            await ensureReady();
            return deepseekAccount.poll();
          },
          getDeepseekAccountStatus: async () => {
            await ensureReady();
            return deepseekAccount.status();
          },
          logoutDeepseekAccount: async () => {
            await ensureReady();
            return deepseekAccount.logout();
          },
          cancelDeepseekLogin: async () => {
            await ensureReady();
            return deepseekAccount.cancel();
          },
          refreshDeepseekModels: async (providerId?: ProviderId) => {
            await ensureReady();
            return deepseekAccount.refreshModels(providerId);
          },
        }
      : {}),
    ...(openaiAccount
      ? {
          beginOpenaiLogin: async (options: {
            readonly method: OpenaiAccountMethod;
            readonly force?: boolean;
            readonly locale?: "zh-CN" | "en-US";
          }) => {
            await ensureReady();
            return openaiAccount.begin(options);
          },
          pollOpenaiLogin: async () => {
            await ensureReady();
            return openaiAccount.poll();
          },
          getOpenaiAccountStatus: async (method: OpenaiAccountMethod) => {
            await ensureReady();
            return openaiAccount.status(method);
          },
          logoutOpenaiAccount: async (method: OpenaiAccountMethod) => {
            await ensureReady();
            return openaiAccount.logout(method);
          },
          cancelOpenaiLogin: async () => {
            await ensureReady();
            return openaiAccount.cancel();
          },
        }
      : {}),
    ...(anthropicAccount
      ? {
          beginAnthropicLogin: async (options?: {
            readonly force?: boolean;
            readonly locale?: "zh-CN" | "en-US";
          }) => {
            await ensureReady();
            return anthropicAccount.begin(options);
          },
          submitAnthropicLoginCode: async (code: string) => {
            await ensureReady();
            return anthropicAccount.submit(code);
          },
          getAnthropicAccountStatus: async () => {
            await ensureReady();
            return anthropicAccount.status();
          },
          logoutAnthropicAccount: async () => {
            await ensureReady();
            return anthropicAccount.logout();
          },
          cancelAnthropicLogin: async () => {
            await ensureReady();
            return anthropicAccount.cancel();
          },
        }
      : {}),
    ...(githubCopilotAccount
      ? {
          beginGithubCopilotLogin: async (options?: {
            readonly force?: boolean;
            readonly locale?: "zh-CN" | "en-US";
          }) => {
            await ensureReady();
            return githubCopilotAccount.begin(options);
          },
          pollGithubCopilotLogin: async () => {
            await ensureReady();
            return githubCopilotAccount.poll();
          },
          getGithubCopilotAccountStatus: async () => {
            await ensureReady();
            return githubCopilotAccount.status();
          },
          logoutGithubCopilotAccount: async () => {
            await ensureReady();
            return githubCopilotAccount.logout();
          },
          cancelGithubCopilotLogin: async () => {
            await ensureReady();
            return githubCopilotAccount.cancel();
          },
          refreshGithubCopilotModels: async (providerId?: ProviderId) => {
            await ensureReady();
            return githubCopilotAccount.refreshModels(providerId);
          },
        }
      : {}),
    ...(googleAiPlanAccount
      ? {
          beginGoogleAiPlanLogin: async (options?: {
            readonly force?: boolean;
            readonly locale?: "zh-CN" | "en-US";
          }) => {
            await ensureReady();
            return googleAiPlanAccount.begin(options);
          },
          pollGoogleAiPlanLogin: async () => {
            await ensureReady();
            return googleAiPlanAccount.poll();
          },
          getGoogleAiPlanAccountStatus: async () => {
            await ensureReady();
            return googleAiPlanAccount.status();
          },
          logoutGoogleAiPlanAccount: async () => {
            await ensureReady();
            return googleAiPlanAccount.logout();
          },
          cancelGoogleAiPlanLogin: async () => {
            await ensureReady();
            return googleAiPlanAccount.cancel();
          },
        }
      : {}),
    ...(externalAccount
      ? {
          beginExternalAccountLogin: async (
            provider: ExternalAccountProviderKey,
            options?: {
              readonly force?: boolean;
              readonly locale?: "zh-CN" | "en-US";
              readonly fields?: ExternalAccountFieldValues;
            },
          ) => {
            await ensureReady();
            return externalAccount.begin(provider, options);
          },
          pollExternalAccountLogin: async (provider: ExternalAccountProviderKey) => {
            await ensureReady();
            return externalAccount.poll(provider);
          },
          getExternalAccountStatus: async (provider: ExternalAccountProviderKey) => {
            await ensureReady();
            return externalAccount.status(provider);
          },
          logoutExternalAccount: async (provider: ExternalAccountProviderKey) => {
            await ensureReady();
            return externalAccount.logout(provider);
          },
          cancelExternalAccountLogin: async (provider: ExternalAccountProviderKey) => {
            await ensureReady();
            return externalAccount.cancel(provider);
          },
          saveExternalAccountApiKey: async (
            provider: ExternalAccountProviderKey,
            input: { readonly apiKey: string; readonly fields?: ExternalAccountFieldValues },
          ) => {
            await ensureReady();
            return externalAccount.saveApiKey(provider, input);
          },
        }
      : {}),
  };
}

export function createModelSelectionService(
  facade: ModelSelectionFacade,
  ensureReady: () => Promise<void> = async () => {},
  configuredDefaultSource?: ModelSelectionConfiguredDefaultSource,
): IModelSelectionService & { dispose(): void } {
  const log = createServiceLogger("model-selection");
  let revision = 0;
  let disposed = false;
  const listeners = new Set<(view: ModelSelectionView) => void>();
  const getView = async (input?: ModelSelectionViewInput): Promise<ModelSelectionView> => {
    await ensureReady();
    if (disposed) throw new Error("ModelSelectionService 已 dispose");
    const configuredDefault = await configuredDefaultSource?.read();
    if (disposed) throw new Error("ModelSelectionService 已 dispose");
    const base = facade.getView(configuredDefault);
    if (revision < base.revision) revision = base.revision;
    return facade.getView(configuredDefault, revision, input);
  };
  const emit = (): void => {
    if (disposed) return;
    revision += 1;
    void getView().then(
      (view) => {
        if (disposed) return;
        for (const listener of listeners) listener(view);
      },
      (error: unknown) => {
        // Registry 事件触发的异步 View 重建没有 owner；Host dispose 后它仍会继续
        // 读取已释放的配置仓库，并形成未处理 rejection。dispose 是明确的取消边界；仅在服务
        // 仍存活时记录真实读取失败。
        if (disposed) return;
        log.warn(undefined, `ModelSelection View 刷新失败: ${String(error)}`);
      },
    );
  };
  const disposeFacade = facade.onDidChange(emit);
  const disposeConfiguredDefault = configuredDefaultSource?.onDidChange?.(emit);

  return {
    onDidChange: (listener) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    getView,
    dispose() {
      if (disposed) return;
      disposed = true;
      disposeFacade();
      disposeConfiguredDefault?.();
      listeners.clear();
    },
  };
}

function toEvent<T>(subscribe: (listener: (event: T) => void) => () => void): Event<T> {
  return (listener) => {
    const dispose = subscribe(listener);
    return { dispose };
  };
}
