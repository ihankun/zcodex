import type {
  ApiClient,
  AppUsageRequest,
  AppUsageSnapshot,
  CodingPlanUsageRequest,
  CodingPlanUsageSnapshot,
  CodingPlanRegularTpsRequest,
  CodingPlanResetOpportunityRequest,
  CodingPlanResetOpportunityResult,
  CodingPlanResetScopeRequest,
  CodingPlanResetStatusSnapshot,
  CodingPlanResetUseRequest,
  CodingPlanResetUseResult,
  UsageEntitlementRequest,
  UsageEntitlementSnapshot,
  UsageProviderMoneyBalance,
  UsageStatsRequest,
  UsageStatsSnapshot,
} from "@zcode/shared";
import { isCodingPlanModelProviderId, providerSupportsBalanceQuery } from "@zcode/shared";
import type { OAuthAccountMaterial } from "#src/oauth/repo/oauthCredentialRepo.js";
import { DeepseekAccountError } from "#src/model-provider/deepseekAccountService.js";
import type { IAccountRequestAuthService } from "../model-provider/accountRequestAuthService.js";
import type { IProviderSettingsService } from "../model-provider/providerFacadeServices.js";
import type { IZCodeAgentService } from "../zcode-agent/zcodeAgent.js";
import type { IUsageStatsService } from "./usageStats.js";
import {
  BigModelUsageQuotaProvider,
  type UsageApiAuthorizationRequest,
  type UsageApiAuthorization,
} from "./providers/bigmodelUsageQuotaProvider.js";
import { queryProviderBalance } from "./providers/providerBalanceRegistry.js";
import { buildProviderBalanceSnapshot } from "./providers/providerBalanceSupport.js";
import type { OfficialMcpCredentialSource } from "./providers/zcodeMcpQuotaProvider.js";

interface UsageStatsServiceDependencies {
  apiClient: ApiClient;
  loadOAuthAccountMaterial(family: "zai" | "bigmodel"): Promise<OAuthAccountMaterial | null>;
  accountRequestAuthService: Pick<
    IAccountRequestAuthService,
    "resolveAccessCurrent" | "resolveCurrent"
  >;
  resolveApiAuthorization?: (
    request: UsageApiAuthorizationRequest,
  ) => Promise<UsageApiAuthorization | null>;
  env?: NodeJS.ProcessEnv;
  /** App Usage 经 ZCode Protocol 读取 agent 数据库真实统计。 */
  zcodeAgentService: Pick<IZCodeAgentService, "getAppUsageStats">;
  /**
   * 官方 Server MCP 额度的凭证来源（与 server MCP 调用同一套 5 个身份头）。
   * 缺省时 entitlement 快照不含 MCP 额度。
   */
  officialMcpCredentialSource?: OfficialMcpCredentialSource;
  /**
   * 第三方 provider（DeepSeek / OpenCode Go）余量查询需要读该 provider 配置里的 API Key。
   * 缺省时这些 provider 一律回「未配置」，既有装配（含单测）行为不变。
   */
  providerSettingsService?: Pick<IProviderSettingsService, "getView">;
  /** OpenCode Go 浏览器登录 Provider 的余量查询使用 Host 的 OAuth access token。 */
  resolveOpencodeAccessToken?: () => Promise<string | null>;
  /** DeepSeek 账户余额由 Host 的 DeepSeekAccountService 用 x-dsh-auth-token 查询。 */
  loadDeepseekAccountBalance?: () => Promise<UsageProviderMoneyBalance | null>;
}

const CODING_PLAN_REGULAR_TPS_CACHE_MS = 5 * 60_000;

function isCodingPlanProviderId(providerId: string | undefined): boolean {
  return Boolean(providerId && isCodingPlanModelProviderId(providerId));
}

/**
 * 读取第三方 provider 余量查询所需的凭据与展示名。
 *
 * 普通 `api-key` 与 OpenCode Go 浏览器登录（`opencode-account`）允许查询；
 * `zhipu-account` / `zhipu-coding-plan-api-key` 属于 GLM 账号体系，拿它们的凭据去请求
 * 第三方余额接口既语义错误，也会把账号 token 发给别的 host。
 * 读设置视图失败时用 `lookupFailed` 区分「确实没配」与「暂时读不到」——两者的用户文案不同。
 */
async function resolveProviderBalanceCredentials(
  providerSettingsService: Pick<IProviderSettingsService, "getView"> | undefined,
  providerId: string,
  resolveOpencodeAccessToken: (() => Promise<string | null>) | undefined,
): Promise<{
  apiKey: string | null;
  providerName: string | null;
  lookupFailed: boolean;
  credentialKind: "api-key" | "opencode-account" | "deepseek-account" | null;
  tokenError?: boolean;
}> {
  if (!providerSettingsService) {
    return { apiKey: null, providerName: null, lookupFailed: true, credentialKind: null };
  }

  try {
    const view = await providerSettingsService.getView();
    const provider = view.providers.find((candidate) => candidate.providerId === providerId);
    if (!provider) {
      return { apiKey: null, providerName: null, lookupFailed: false, credentialKind: null };
    }
    const access = provider.effectiveConfig.access;
    const providerName = provider.providerName ?? null;
    if (access?.type === "opencode-account") {
      if (!resolveOpencodeAccessToken) {
        return {
          apiKey: null,
          providerName,
          lookupFailed: false,
          credentialKind: "opencode-account",
        };
      }
      try {
        const token = (await resolveOpencodeAccessToken())?.trim() || null;
        return {
          apiKey: token,
          providerName,
          lookupFailed: false,
          credentialKind: "opencode-account",
        };
      } catch {
        // 登录失效/刷新失败不能当成「未配置」，否则用户会去检查一个不存在的 API Key。
        return {
          apiKey: null,
          providerName,
          lookupFailed: false,
          credentialKind: "opencode-account",
          tokenError: true,
        };
      }
    }
    const apiKey = access?.type === "api-key" ? (access.apiKey?.trim() ?? "") || null : null;
    if (access?.type === "deepseek-account") {
      // 余额查询由 DeepseekAccountService 读取 Host token；这里只做 Provider 识别。
      return {
        apiKey: null,
        providerName,
        lookupFailed: false,
        credentialKind: "deepseek-account",
      };
    }
    return {
      apiKey,
      providerName,
      lookupFailed: false,
      credentialKind: apiKey ? "api-key" : null,
    };
  } catch {
    return { apiKey: null, providerName: null, lookupFailed: true, credentialKind: null };
  }
}

export function createUsageStatsService(
  dependencies: UsageStatsServiceDependencies,
): IUsageStatsService {
  const quotaProvider = new BigModelUsageQuotaProvider({
    apiClient: dependencies.apiClient,
    loadOAuthAccountMaterial: dependencies.loadOAuthAccountMaterial,
    accountRequestAuthService: dependencies.accountRequestAuthService,
    resolveApiAuthorization: dependencies.resolveApiAuthorization,
    env: dependencies.env,
    ...(dependencies.officialMcpCredentialSource
      ? { officialMcpCredentialSource: dependencies.officialMcpCredentialSource }
      : {}),
  });
  const regularTpsCache = new Map<string, { expiresAt: number; value: number | undefined }>();
  const regularTpsInFlight = new Map<string, Promise<number | undefined>>();

  function regularTpsCacheKey(request: CodingPlanRegularTpsRequest): string {
    return JSON.stringify([
      request.preferredProviderId,
      // Team scope（organizationId/projectId）已内含在 accountAccess 里，整体入 key，
      // 避免同一 provider 下不同账号或不同团队项目共用同一条 TPS 缓存。
      request.accountAccess,
      request.timeZone ?? null,
    ]);
  }

  return {
    getCodingPlanCredits: (request) => quotaProvider.getCodingPlanCredits(request),
    async getAppUsageSnapshot(request: AppUsageRequest): Promise<AppUsageSnapshot> {
      // App Usage 现读取 agent 数据库真实统计（model_usage/turn_usage/tool_usage），
      // 经 ZCode Protocol usage/stats 取回。不再读本地 session JSON 估算。
      return dependencies.zcodeAgentService.getAppUsageStats({
        range: request.range,
        timeZone: request.timeZone,
      });
    },
    async getCodingPlanUsageSnapshot(
      request: CodingPlanUsageRequest,
    ): Promise<CodingPlanUsageSnapshot> {
      if (!isCodingPlanProviderId(request.preferredProviderId)) {
        // Coding Plan 页面只允许预置的 Z.AI/BigModel Coding Plan 账号。
        // 普通 provider id 不能进入 monitor 链路，避免误读 API Key 或环境变量。
        throw new Error("no_bigmodel_api_key");
      }
      return quotaProvider.getCodingPlanUsageSnapshot(request);
    },
    async getCodingPlanRegularTps(
      request: CodingPlanRegularTpsRequest,
    ): Promise<number | undefined> {
      if (!isCodingPlanProviderId(request.preferredProviderId)) {
        throw new Error("no_bigmodel_api_key");
      }
      const key = regularTpsCacheKey(request);
      const cached = regularTpsCache.get(key);
      if (cached && cached.expiresAt > Date.now()) return cached.value;
      const existing = regularTpsInFlight.get(key);
      if (existing) return existing;

      const requestPromise = quotaProvider
        .getCodingPlanRegularTps(request)
        .then((value) => {
          regularTpsCache.set(key, {
            expiresAt: Date.now() + CODING_PLAN_REGULAR_TPS_CACHE_MS,
            value,
          });
          return value;
        })
        .finally(() => {
          regularTpsInFlight.delete(key);
        });
      regularTpsInFlight.set(key, requestPromise);
      return requestPromise;
    },
    async getCodingPlanResetStatus(
      request: CodingPlanResetScopeRequest,
    ): Promise<CodingPlanResetStatusSnapshot> {
      if (!isCodingPlanProviderId(request.preferredProviderId)) {
        throw new Error("no_bigmodel_api_key");
      }
      return quotaProvider.getCodingPlanResetStatus(request);
    },
    async requestCodingPlanResetOpportunity(
      request: CodingPlanResetOpportunityRequest,
    ): Promise<CodingPlanResetOpportunityResult> {
      if (!isCodingPlanProviderId(request.preferredProviderId)) {
        throw new Error("no_bigmodel_api_key");
      }
      return quotaProvider.requestCodingPlanResetOpportunity(request);
    },
    async useCodingPlanReset(
      request: CodingPlanResetUseRequest,
    ): Promise<CodingPlanResetUseResult> {
      if (!isCodingPlanProviderId(request.preferredProviderId)) {
        throw new Error("no_bigmodel_api_key");
      }
      return quotaProvider.useCodingPlanReset(request);
    },
    async markCodingPlanResetHistoryRead(request: CodingPlanResetScopeRequest): Promise<void> {
      if (!isCodingPlanProviderId(request.preferredProviderId)) {
        throw new Error("no_bigmodel_api_key");
      }
      await quotaProvider.markCodingPlanResetHistoryRead(request);
    },
    async getSnapshot(request: UsageStatsRequest): Promise<UsageStatsSnapshot> {
      // App Usage 已迁移到 getAppUsageSnapshot（agent 数据库）。getSnapshot 仅服务 Coding Plan monitor 链路。
      // 任何 monitor 失败都不能回退本地数据，保持数据源隔离。
      return quotaProvider.getUsageStatsSnapshot(request);
    },
    async getEntitlementSnapshot(
      request: UsageEntitlementRequest = {},
    ): Promise<UsageEntitlementSnapshot> {
      const preferredProviderId = request.preferredProviderId?.trim();
      // 第三方 provider（DeepSeek / OpenCode Go）走独立的派发表：普通 API Key 与
      // OpenCode 浏览器登录的 Host token 都与 GLM 账号体系不共用；名单只有一份真相
      // （shared 的 PROVIDER_BALANCE_SOURCES）。
      if (preferredProviderId && providerSupportsBalanceQuery(preferredProviderId)) {
        const credentials = await resolveProviderBalanceCredentials(
          dependencies.providerSettingsService,
          preferredProviderId,
          dependencies.resolveOpencodeAccessToken,
        );
        if (credentials.lookupFailed) {
          return buildProviderBalanceSnapshot({
            providerId: preferredProviderId,
            providerName: credentials.providerName,
            authenticated: false,
            unavailableReason: "unavailable",
          });
        }
        if (credentials.credentialKind === "opencode-account" && !credentials.apiKey) {
          return buildProviderBalanceSnapshot({
            providerId: preferredProviderId,
            providerName: credentials.providerName,
            authenticated: false,
            unavailableReason: credentials.tokenError ? "unavailable" : "not_signed_in",
          });
        }
        if (credentials.credentialKind === "deepseek-account") {
          if (!dependencies.loadDeepseekAccountBalance) {
            return buildProviderBalanceSnapshot({
              providerId: preferredProviderId,
              providerName: credentials.providerName,
              authenticated: false,
              unavailableReason: "unavailable",
            });
          }
          try {
            const balance = await dependencies.loadDeepseekAccountBalance();
            if (!balance) {
              return buildProviderBalanceSnapshot({
                providerId: preferredProviderId,
                providerName: credentials.providerName,
                authenticated: true,
                unavailableReason: "unavailable",
              });
            }
            return buildProviderBalanceSnapshot({
              providerId: preferredProviderId,
              providerName: credentials.providerName,
              authenticated: true,
              balance,
            });
          } catch (error) {
            const notSignedIn =
              error instanceof DeepseekAccountError && error.reason === "not-authenticated";
            return buildProviderBalanceSnapshot({
              providerId: preferredProviderId,
              providerName: credentials.providerName,
              authenticated: false,
              unavailableReason: notSignedIn ? "not_signed_in" : "unavailable",
            });
          }
        }
        return queryProviderBalance({
          apiClient: dependencies.apiClient,
          providerId: preferredProviderId,
          providerName: credentials.providerName,
          apiKey: credentials.apiKey,
        });
      }

      return quotaProvider.getSnapshotForRequest(request);
    },
  };
}
