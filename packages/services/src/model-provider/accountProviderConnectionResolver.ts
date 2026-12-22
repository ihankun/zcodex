import {
  isSameOAuthAccountMaterial,
  type OAuthAccountMaterial,
  type OAuthStartPlanMaterial,
} from "#src/oauth/repo/oauthCredentialRepo.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  AccountProviderUnavailableReason,
  AccountProviderConnectionResolver,
  AccountProviderConnectionResult,
  ProviderConfigSnapshot,
  ProviderSource,
} from "@zcode/provider";
import { AccountProviderService, createAccountProviderConfigResolver } from "@zcode/provider";
import {
  resolveStartPlanFamilyFromOAuthProvider,
  type ApiClient,
  type OpenaiAccountMethod,
  type ProviderFamilyConnectionSelectionSettings,
  type ProviderFamilyDomain,
  type ZCodeAccountAccess,
  type ZCodeProviderAccountAccess,
} from "@zcode/shared";
import type {
  CodingPlanAvailabilityProvider,
  CodingPlanAvailabilityResult,
  CodingPlanUnavailableReason,
} from "#src/model-provider/codingPlanProviderAvailability.js";
import {
  validateBigModelAccountProviderAvailability,
  validateZaiAccountProviderAvailability,
} from "#src/model-provider/codingPlanProviderAvailability.js";

export interface AccountProviderConnectionSettings {
  readonly providerFamilyDomain: ProviderFamilyDomain | null;
  readonly selections: ProviderFamilyConnectionSelectionSettings;
  /** Host 旧连接导入尚不能确定身份；仅运行时事实，不写入配置或协议。 */
  readonly unresolvedFamilies?: readonly ProviderFamilyDomain[];
}

export interface AccountProviderFamilyAvailabilityInput {
  readonly family: ProviderFamilyDomain;
  readonly providers: readonly CodingPlanAvailabilityProvider[];
  readonly selections: ProviderFamilyConnectionSelectionSettings;
}

export type AccountProviderFamilyAvailabilityResolver = (
  input: AccountProviderFamilyAvailabilityInput,
) => Promise<Partial<Record<string, CodingPlanAvailabilityResult>>>;

export interface AccountProviderConnectionResolverOptions {
  readonly loadSessionRevision: () => Promise<string | null>;
  readonly readSettings: () => Promise<AccountProviderConnectionSettings>;
  readonly loadCodingPlanApiKey: (
    providerId: string,
    family: ProviderFamilyDomain,
    accountIdentity: string,
    forceRefresh: boolean,
  ) => Promise<string | null>;
  readonly loadAccountIdentity: (family: ProviderFamilyDomain) => Promise<string | null>;
  /** Start 身份与付费套餐分开：国内无关联账号只有 Start 材料。 */
  readonly loadStartPlanMaterial: (
    family: ProviderFamilyDomain,
  ) => Promise<OAuthStartPlanMaterial | null>;
  readonly resolveFamilyAvailability: AccountProviderFamilyAvailabilityResolver;
  /** OpenCode Go 登录 Provider 的账号事实；未装配时只能 fail-closed。 */
  readonly opencodeAccount?: {
    getStatus(): Promise<{
      readonly availability: "available" | "unavailable" | "unknown";
      readonly unavailableReason?: AccountProviderUnavailableReason;
      readonly orgId?: string;
    }>;
  };
  /** DeepSeek 账户登录 Provider 的账号事实；未装配时只能 fail-closed。 */
  readonly deepseekAccount?: {
    getStatus(): Promise<{
      readonly availability: "available" | "unavailable";
      readonly unavailableReason?: AccountProviderUnavailableReason;
      readonly userId?: string;
    }>;
  };
  /** OpenAI ChatGPT / Codex 账户登录 Provider 的账号事实；按登录方法隔离。 */
  readonly openaiAccount?: {
    getStatus(method: OpenaiAccountMethod): Promise<{
      readonly availability: "available" | "unavailable";
      readonly unavailableReason?: AccountProviderUnavailableReason;
      readonly accountID?: string;
      readonly email?: string;
    }>;
  };
  /** Anthropic Claude 浏览器 OAuth 登录 Provider 的账号事实；未装配时 fail-closed。 */
  readonly anthropicAccount?: {
    getStatus(): Promise<{
      readonly availability: "available" | "unavailable";
      readonly unavailableReason?: AccountProviderUnavailableReason;
    }>;
  };
  /** GitHub Copilot 设备码登录 Provider 的账号事实；未装配时 fail-closed。 */
  readonly githubCopilotAccount?: {
    getStatus(): Promise<{
      readonly availability: "available" | "unavailable";
      readonly unavailableReason?: AccountProviderUnavailableReason;
      readonly login?: string;
    }>;
  };
  /** Google AI Ultra 套餐 Google OAuth 登录 Provider 的账号事实；未装配时 fail-closed。 */
  readonly googleAiPlanAccount?: {
    getStatus(): Promise<{
      readonly availability: "available" | "unavailable";
      readonly unavailableReason?: AccountProviderUnavailableReason;
      readonly email?: string;
    }>;
  };
  /** 独立外部账号 Provider（OAuth/设备码/外部 CLI/密钥）的账号事实；按 Provider 标识查询。 */
  readonly externalAccount?: {
    getStatus(provider: string): Promise<{
      readonly availability: "available" | "unavailable" | "unknown";
      readonly unavailableReason?: AccountProviderUnavailableReason;
      readonly connectionKey?: string;
    }>;
  };
}

export interface CodingPlanFamilyAvailabilityResolverOptions {
  readonly apiClient: ApiClient;
  readonly loadOAuthAccountMaterial: (
    family: ProviderFamilyDomain,
  ) => Promise<OAuthAccountMaterial | null>;
  readonly loadStartPlanMaterial: (
    family: ProviderFamilyDomain,
  ) => Promise<OAuthStartPlanMaterial | null>;
  readonly credentialService?: {
    load(key: string): Promise<string | null>;
  };
}

export interface AccountProviderConfigSourceOptions extends AccountProviderConnectionResolverOptions {
  readonly configSource: ProviderSource<ProviderConfigSnapshot>;
}

/**
 * off-peak 与 highspeed 都不是独立套餐，而是「已连接的个人/团队 Coding Plan」派生出的
 * 执行入口：请求期鉴权分别来自 ticket 与加速卡 JWT，本身没有可校验的套餐 Key。
 * 因此它们既不进入 Coding Plan availability 校验，也不按 selection.kind 直接比对模式。
 */
function isCodingPlanDerivedMode(mode: string | undefined): mode is "off-peak" | "highspeed" {
  return mode === "off-peak" || mode === "highspeed";
}

/**
 * Start 是否属于当前账号访问上下文。已初始化家族时仍按 providerFamilyDomain。
 * Bug 原因：国内登录未关联 BigModel 时 providerFamilyDomain 一直为空，Start 永远不是 current，
 * Registry 不发布其模型。此时按登录渠道对应的 Start 家族判断，同一时刻只有一个 Start 为当前。
 */
function isStartPlanFamilyCurrent(
  providerFamilyDomain: ProviderFamilyDomain | null,
  family: ProviderFamilyDomain,
  material: OAuthStartPlanMaterial | null,
): boolean {
  if (!material?.accountIdentity.trim()) return false;
  return (
    (providerFamilyDomain ?? resolveStartPlanFamilyFromOAuthProvider(material.loginProvider)) ===
    family
  );
}

/**
 * 把现有账号域、连接模式和套餐权益统一投影为领域层 Connection Result。
 *
 * 该适配器不保存凭据。Personal Coding Plan Key 的物理来源由注入端决定；
 * Start/Team 的动态凭据继续由现有 availability 依赖按请求读取。
 */
export function createAccountProviderConnectionResolver(
  options: AccountProviderConnectionResolverOptions,
): AccountProviderConnectionResolver {
  let previousScopes = new Map<string, string>();
  return async ({ configuredProviders, reasons = [] }) => {
    const sessionRevision = await options.loadSessionRevision();
    const settings = structuredClone(await options.readSettings());
    const forceCredentialRefresh = reasons.some(isCredentialRefreshReason);
    const accountIdentityByFamily = new Map<ProviderFamilyDomain, Promise<string | null>>();
    const loadAccountIdentity = (family: ProviderFamilyDomain) => {
      const existing = accountIdentityByFamily.get(family);
      if (existing) return existing;
      const pending = options.loadAccountIdentity(family).then((identity) => {
        const normalized = identity?.trim() ?? "";
        return normalized || null;
      });
      accountIdentityByFamily.set(family, pending);
      return pending;
    };
    const startPlanMaterialByFamily = new Map<
      ProviderFamilyDomain,
      Promise<OAuthStartPlanMaterial | null>
    >();
    const loadStartPlanMaterial = (family: ProviderFamilyDomain) => {
      const existing = startPlanMaterialByFamily.get(family);
      if (existing) return existing;
      const pending = options.loadStartPlanMaterial(family);
      startPlanMaterialByFamily.set(family, pending);
      return pending;
    };
    const availabilityByProviderId = new Map<string, CodingPlanAvailabilityResult>();

    for (const family of ["zai", "bigmodel"] as const) {
      const configured = configuredProviders
        .entries()
        .flatMap(([providerId, config]) =>
          config.access?.type === "zhipu-account" &&
          config.access.accountType === family &&
          config.access.mode &&
          !isCodingPlanDerivedMode(config.access.mode)
            ? [{ providerId, config, planKind: config.access.mode }]
            : [],
        );
      if (configured.length === 0) continue;

      // 旧团队身份补全只限制付费访问，Start 只依赖当前登录账号。
      const queryable = configured.filter(({ providerId, planKind }) => {
        if (settings.unresolvedFamilies?.includes(family) && planKind !== "start-plan") {
          availabilityByProviderId.set(providerId, { kind: "unknown" });
          return false;
        }
        return true;
      });
      if (queryable.length === 0) continue;

      const accountIdentity = await loadAccountIdentity(family);
      const startPlanIdentity =
        (await loadStartPlanMaterial(family))?.accountIdentity.trim() || null;
      // Bug 原因：Start 曾与付费套餐共用家族身份，国内无关联账号整个家族都被判未连接。
      // Start 只看自己的材料；付费套餐仍要求直登或关联材料。
      const identityOf = (planKind: string) =>
        planKind === "start-plan" ? startPlanIdentity : accountIdentity;
      const connected = queryable.filter(({ planKind }) => identityOf(planKind));
      for (const { providerId, planKind } of queryable) {
        if (identityOf(planKind)) continue;
        availabilityByProviderId.set(providerId, {
          kind: "unavailable",
          reason: "coding_plan_not_connected",
        });
      }
      if (connected.length === 0) continue;

      const availabilityProviders = await Promise.all(
        connected.map(async ({ providerId, planKind }) => ({
          providerId,
          family,
          planKind,
          apiKey:
            planKind !== "team-coding-plan" && accountIdentity
              ? await options
                  .loadCodingPlanApiKey(providerId, family, accountIdentity, forceCredentialRefresh)
                  .catch(() => null)
              : null,
        })),
      );
      const resolved = await options.resolveFamilyAvailability({
        family,
        providers: availabilityProviders,
        selections: settings.selections,
      });
      for (const { providerId } of connected) {
        availabilityByProviderId.set(providerId, resolved[providerId] ?? { kind: "unknown" });
      }
    }

    const connections: AccountProviderConnectionResult[] = [];
    const scopes = new Map<string, string>();
    for (const [providerId, config] of configuredProviders.entries()) {
      const access = config.access;
      if (access?.type !== "zhipu-account") continue;
      if (!access.accountType || !access.mode) {
        connections.push({ providerId, status: "unavailable" });
        continue;
      }
      const selection = settings.selections[access.accountType];
      const startPlanMaterial =
        access.mode === "start-plan" ? await loadStartPlanMaterial(access.accountType) : null;
      // Start 的作用域与连接键用 Start 身份；国内无关联账号付费身份为空，不能让两个新账号共用作用域。
      const identity =
        access.mode === "start-plan"
          ? (startPlanMaterial?.accountIdentity ?? null)
          : await loadAccountIdentity(access.accountType);
      // last-known-good 只对同账号、同 Team 身份成立。切账号后的网络失败不能复活旧权益。
      const scope = JSON.stringify([
        identity,
        // 派生入口跟随当前套餐；它的 last-known-good 作用域也必须包含完整 Team 身份。
        // 否则切 Team 后母体会 fail-closed，派生入口却可能沿用旧 Team 权益。
        (access.mode === "team-coding-plan" || isCodingPlanDerivedMode(access.mode)) &&
        selection?.kind === "team-coding-plan"
          ? [selection.organizationId, selection.projectId, selection.productId]
          : null,
      ]);
      scopes.set(providerId, scope);
      const resetPrevious =
        previousScopes.has(providerId) && previousScopes.get(providerId) !== scope;
      if (isCodingPlanDerivedMode(access.mode)) {
        const selectedPlanKind = selection?.kind;
        const entitlementSource =
          settings.providerFamilyDomain === access.accountType &&
          (selectedPlanKind === "individual-coding-plan" || selectedPlanKind === "team-coding-plan")
            ? configuredProviders
                .entries()
                .find(
                  ([, candidate]) =>
                    candidate.access?.type === "zhipu-account" &&
                    candidate.access.accountType === access.accountType &&
                    candidate.access.mode === selectedPlanKind,
                )
            : undefined;
        const sourceProviderId = entitlementSource?.[0];
        const availability = sourceProviderId
          ? (availabilityByProviderId.get(sourceProviderId) ?? { kind: "unknown" as const })
          : undefined;
        connections.push({
          providerId,
          status: availability?.kind ?? "unavailable",
          ...(sourceProviderId ? { entitlementSourceProviderId: sourceProviderId } : {}),
          ...(resetPrevious ? { resetPrevious: true } : {}),
        });
        continue;
      }
      const availability = availabilityByProviderId.get(providerId) ?? {
        kind: "unknown" as const,
      };
      connections.push({
        providerId,
        status: availability.kind,
        // 原因必须随连接结果一起发布。UI 拿不到原因时只能把"已登录但无套餐"
        // 也显示成"未连接"。
        ...(availability.kind === "unavailable"
          ? {
              unavailableReason: resolveAccountUnavailableReason(availability.reason),
            }
          : {}),
        // Start 跟随登录身份，付费套餐跟随连接选择；两者可同时 current，不改写权益或配置。
        current:
          access.mode === "start-plan"
            ? isStartPlanFamilyCurrent(
                settings.providerFamilyDomain,
                access.accountType,
                startPlanMaterial,
              )
            : settings.providerFamilyDomain === access.accountType &&
              selection?.kind === access.mode,
        // 两个 Team 共用 Provider ID，观察器必须按同一快照中的完整身份比较，
        // 不能把手动换套餐/账号误当成原套餐失效。它只进入 Account State，不进入 Config。
        connectionKey: createHash("sha256")
          .update(
            JSON.stringify([
              identity,
              access.accountType,
              access.mode === "start-plan" ? { kind: "start-plan" } : (selection ?? null),
            ]),
          )
          .digest("hex"),
        ...("models" in availability ? { models: availability.models } : {}),
        ...("effectiveAt" in availability ? { effectiveAt: availability.effectiveAt } : {}),
        ...(resetPrevious ? { resetPrevious: true } : {}),
      });
    }

    // OpenCode Go 登录不是 Zhipu 套餐：只要 Host 有有效凭据就 entitled；刷新失败
    // 必须显式 unavailable，让 Registry 撤回模型并让设置页提示重新登录。
    const opencodeProviders = configuredProviders
      .entries()
      .filter(([, config]) => config.access?.type === "opencode-account");
    if (opencodeProviders.length > 0) {
      const status = await options.opencodeAccount?.getStatus();
      for (const [providerId] of opencodeProviders) {
        if (!status || status.availability === "unknown") {
          connections.push({ providerId, status: "unknown" });
          continue;
        }
        if (status.availability === "available") {
          connections.push({
            providerId,
            status: "available",
            ...(status.orgId ? { connectionKey: status.orgId } : {}),
            current: true,
          });
          continue;
        }
        connections.push({
          providerId,
          status: "unavailable",
          unavailableReason: status.unavailableReason ?? "not-authenticated",
        });
      }
    }

    // DeepSeek 账户登录同样只看 Host token；token 没有 refresh，失效后只能重新登录。
    const deepseekProviders = configuredProviders
      .entries()
      .filter(([, config]) => config.access?.type === "deepseek-account");
    if (deepseekProviders.length > 0) {
      const status = await options.deepseekAccount?.getStatus();
      for (const [providerId] of deepseekProviders) {
        if (!status) {
          connections.push({ providerId, status: "unknown" });
          continue;
        }
        if (status.availability === "available") {
          connections.push({
            providerId,
            status: "available",
            ...(status.userId ? { connectionKey: status.userId } : {}),
            current: true,
          });
          continue;
        }
        connections.push({
          providerId,
          status: "unavailable",
          unavailableReason: status.unavailableReason ?? "not-authenticated",
        });
      }
    }

    // OpenAI 账户登录按方法使用独立 Host 凭据；同一方法只查询一次状态。
    const openaiProviders = configuredProviders
      .entries()
      .filter(([, config]) => config.access?.type === "openai-account");
    if (openaiProviders.length > 0) {
      const statusByMethod = new Map<
        OpenaiAccountMethod,
        Awaited<ReturnType<NonNullable<typeof options.openaiAccount>["getStatus"]>> | undefined
      >();
      for (const [providerId, config] of openaiProviders) {
        const method = config.access?.type === "openai-account" ? config.access.method : undefined;
        if (!method) {
          connections.push({
            providerId,
            status: "unavailable",
            unavailableReason: "not-authenticated",
          });
          continue;
        }
        let status = statusByMethod.get(method);
        if (!statusByMethod.has(method)) {
          status = await options.openaiAccount?.getStatus(method);
          statusByMethod.set(method, status);
        }
        if (!status) {
          connections.push({ providerId, status: "unknown" });
          continue;
        }
        if (status.availability === "available") {
          connections.push({
            providerId,
            status: "available",
            ...(status.email || status.accountID
              ? { connectionKey: status.email ?? status.accountID }
              : {}),
            current: true,
          });
          continue;
        }
        connections.push({
          providerId,
          status: "unavailable",
          unavailableReason: status.unavailableReason ?? "not-authenticated",
        });
      }
    }

    // Anthropic Claude 浏览器 OAuth 账户同样只看 Host token；失效时撤回模型。
    const anthropicProviders = configuredProviders
      .entries()
      .filter(([, config]) => config.access?.type === "anthropic-account");
    if (anthropicProviders.length > 0) {
      const status = await options.anthropicAccount?.getStatus();
      for (const [providerId] of anthropicProviders) {
        if (!status) {
          connections.push({ providerId, status: "unknown" });
          continue;
        }
        if (status.availability === "available") {
          connections.push({ providerId, status: "available", current: true });
          continue;
        }
        connections.push({
          providerId,
          status: "unavailable",
          unavailableReason: status.unavailableReason ?? "not-authenticated",
        });
      }
    }

    // GitHub Copilot 设备码登录账户同样只看 Host 凭据；失效时撤回模型。
    const githubCopilotProviders = configuredProviders
      .entries()
      .filter(([, config]) => config.access?.type === "github-copilot-account");
    if (githubCopilotProviders.length > 0) {
      const status = await options.githubCopilotAccount?.getStatus();
      for (const [providerId] of githubCopilotProviders) {
        if (!status) {
          connections.push({ providerId, status: "unknown" });
          continue;
        }
        if (status.availability === "available") {
          connections.push({
            providerId,
            status: "available",
            ...(status.login ? { connectionKey: status.login } : {}),
            current: true,
          });
          continue;
        }
        connections.push({
          providerId,
          status: "unavailable",
          unavailableReason: status.unavailableReason ?? "not-authenticated",
        });
      }
    }

    // Google AI Ultra 套餐只看 Host OAuth 凭据；失效时撤回模型。
    const googleAiPlanProviders = configuredProviders
      .entries()
      .filter(([, config]) => config.access?.type === "google-ai-plan-account");
    if (googleAiPlanProviders.length > 0) {
      const status = await options.googleAiPlanAccount?.getStatus();
      for (const [providerId] of googleAiPlanProviders) {
        if (!status) {
          connections.push({ providerId, status: "unknown" });
          continue;
        }
        if (status.availability === "available") {
          connections.push({
            providerId,
            status: "available",
            ...(status.email ? { connectionKey: status.email } : {}),
            current: true,
          });
          continue;
        }
        connections.push({
          providerId,
          status: "unavailable",
          unavailableReason: status.unavailableReason ?? "not-authenticated",
        });
      }
    }

    // 独立外部账号 Provider 按 provider 标识查询同一份 Host 凭据/密钥事实。
    const externalAccountProviders = configuredProviders
      .entries()
      .filter(
        (entry): entry is [string, (typeof entry)[1] & { access: { provider: string } }] =>
          entry[1].access?.type === "external-account" &&
          typeof entry[1].access.provider === "string",
      );
    if (externalAccountProviders.length > 0) {
      const statusByProvider = new Map<
        string,
        Awaited<ReturnType<NonNullable<typeof options.externalAccount>["getStatus"]>>
      >();
      for (const [providerId, config] of externalAccountProviders) {
        const providerKey = config.access.provider;
        let status = statusByProvider.get(providerKey);
        if (!status) {
          status = (await options.externalAccount?.getStatus(providerKey)) ?? {
            availability: "unknown" as const,
          };
          statusByProvider.set(providerKey, status);
        }
        if (status.availability === "unknown") {
          connections.push({ providerId, status: "unknown" });
          continue;
        }
        if (status.availability === "available") {
          connections.push({
            providerId,
            status: "available",
            ...(status.connectionKey ? { connectionKey: status.connectionKey } : {}),
            current: true,
          });
          continue;
        }
        connections.push({
          providerId,
          status: "unavailable",
          unavailableReason: status.unavailableReason ?? "not-authenticated",
        });
      }
    }

    // 权益查询可能跨越切账号/套餐，旧设置与新身份会被拼成可发布结果。
    // 发布前核对本轮作用域；失败时也不能推进 previousScopes，否则下一轮会把
    // 未发布的账号误认作 last-known-good。重试继续由现有刷新事件驱动。
    const identitiesUnchanged = await Promise.all(
      [...accountIdentityByFamily].map(
        async ([family, captured]) =>
          (await captured) === ((await options.loadAccountIdentity(family))?.trim() || null),
      ),
    );
    const startPlanMaterialsUnchanged = await Promise.all(
      [...startPlanMaterialByFamily].map(async ([family, captured]) =>
        isSameOAuthAccountMaterial(await captured, await options.loadStartPlanMaterial(family)),
      ),
    );
    const latestSettings = await options.readSettings();
    const latestSessionRevision = await options.loadSessionRevision();
    if (
      sessionRevision !== latestSessionRevision ||
      identitiesUnchanged.some((unchanged) => !unchanged) ||
      startPlanMaterialsUnchanged.some((unchanged) => !unchanged) ||
      !isDeepStrictEqual(settings, latestSettings)
    ) {
      throw new Error("账号查询期间连接或身份发生变化，丢弃过期结果");
    }
    previousScopes = scopes;
    return Object.freeze(connections);
  };
}

function isCredentialRefreshReason(reason: string): boolean {
  // ProviderSettingsFacade 会给登录刷新原因添加 settings: 前缀；漏匹配会在
  // 同账号重新登录后继续复用失效 Key。按原因末段精确匹配，普通刷新仍复用缓存。
  return (
    reason.includes("oauth-callback") || reason.split(":").at(-1) === "oauth-login-entitlement"
  );
}

/**
 * 把 Coding Plan 可用性原因投影为账号域原因。
 * Account State 是跨 family 的通用事实，不直接沿用 Coding Plan 内部枚举；
 * UI 只依赖这里的稳定语义，不认识套餐查询实现。
 */
function resolveAccountUnavailableReason(
  reason: CodingPlanUnavailableReason,
): AccountProviderUnavailableReason {
  switch (reason) {
    case "coding_plan_not_authenticated":
      return "not-authenticated";
    case "coding_plan_not_connected":
      return "not-connected";
    case "coding_plan_auth_failed":
      return "credential-failed";
    case "coding_plan_not_entitled":
      return "not-entitled";
  }
}

/** 组装 Config、账号连接解析与第三层 Account Provider Config Source。 */
export function createAccountProviderConfigSource(
  options: AccountProviderConfigSourceOptions,
): AccountProviderService {
  return new AccountProviderService({
    configSource: options.configSource,
    resolve: createAccountProviderConfigResolver(createAccountProviderConnectionResolver(options)),
  });
}

/** 用当前稳定的 Plan 查询实现生产 Family Availability Port。 */
export function createCodingPlanFamilyAvailabilityResolver(
  options: CodingPlanFamilyAvailabilityResolverOptions,
): AccountProviderFamilyAvailabilityResolver {
  return async ({ family, providers, selections }) => {
    const accountMaterial = await options.loadOAuthAccountMaterial(family);
    const startPlanMaterial = await options.loadStartPlanMaterial(family);
    const context = {
      apiClient: options.apiClient,
      credentialService: options.credentialService,
      accountMaterial,
      startPlanMaterial,
      providerFamilyConnectionSelections: selections,
    };
    const result = await (family === "zai"
      ? validateZaiAccountProviderAvailability(providers, context)
      : validateBigModelAccountProviderAvailability(providers, context));
    if (
      !isSameOAuthAccountMaterial(
        accountMaterial,
        await options.loadOAuthAccountMaterial(family),
      ) ||
      !isSameOAuthAccountMaterial(startPlanMaterial, await options.loadStartPlanMaterial(family))
    )
      throw new Error("project_token_scope_invalidated");
    return result;
  };
}

/**
 * 把 Active Model 的静态 Access 约束投影到当前账号连接。
 *
 * Team scope 和账号版本不能冻结进 Model：账号切换后旧 Model 会错误失效。
 * 每次请求重新读取当前选择；只有 family 与 mode 兼容时才返回动态访问事实。
 */
export async function resolveCurrentAccountAccess(input: {
  readonly access: ZCodeProviderAccountAccess;
  readonly readSettings: () => Promise<AccountProviderConnectionSettings>;
  readonly loadAccountIdentity: (family: ProviderFamilyDomain) => Promise<string | null>;
  readonly loadStartPlanMaterial: (
    family: ProviderFamilyDomain,
  ) => Promise<OAuthStartPlanMaterial | null>;
}): Promise<ZCodeAccountAccess | null> {
  const settings = await input.readSettings();
  const { accountType, mode } = input.access;
  if (mode === "start-plan") {
    // 与 Account State 的 current 同一判定，模型调用与额度查询才不会和设置页分叉。
    if (
      !isStartPlanFamilyCurrent(
        settings.providerFamilyDomain,
        accountType,
        await input.loadStartPlanMaterial(accountType),
      )
    )
      return null;
    return { type: "zhipu-account", family: accountType, planKind: "start-plan" };
  }
  if (settings.providerFamilyDomain !== accountType) return null;
  const selection = settings.selections[accountType];
  if (!selection) return null;
  if (isCodingPlanDerivedMode(mode)) {
    if (selection.kind !== "individual-coding-plan" && selection.kind !== "team-coding-plan") {
      return null;
    }
  } else if (selection.kind !== mode) {
    return null;
  }
  if (!(await input.loadAccountIdentity(accountType))?.trim()) return null;
  if (selection.kind === "team-coding-plan") {
    return {
      type: "zhipu-account",
      family: accountType,
      planKind: selection.kind,
      productId: selection.productId,
      organizationId: selection.organizationId,
      projectId: selection.projectId,
    };
  }
  return {
    type: "zhipu-account",
    family: accountType,
    planKind: selection.kind,
  };
}
