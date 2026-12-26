/* eslint-disable max-lines -- DeepSeek Platform 登录、loopback 回调与 token 生命周期共享同一 pending 状态，拆开会让回调时序更难追踪。 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { release as osRelease } from "node:os";
import type { UsageProviderMoneyBalance } from "@zcode/shared";
import type { ModelBadgeData } from "@zcode/shared/model-config";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type { ICredentialService } from "../credential/credential.js";

const PLATFORM_ORIGIN = "https://platform.deepseek.com";
const PUBLIC_API_ORIGIN = "https://api.deepseek.com";
const MODELS_URL = `${PUBLIC_API_ORIGIN}/models`;
const AUTH_INIT_URL = `${PLATFORM_ORIGIN}/auth-api/v0/dsh/auth_init`;
const AUTH_EXCHANGE_URL = `${PLATFORM_ORIGIN}/auth-api/v0/dsh/auth_exchange`;
const AUTH_CANCEL_URL = `${PLATFORM_ORIGIN}/auth-api/v0/dsh/auth_cancel`;
const LOGOUT_URL = `${PLATFORM_ORIGIN}/auth-api/v0/users/logout`;
const PROFILE_URL = `${PLATFORM_ORIGIN}/auth-api/v0/users/current`;
const BALANCE_URL = `${PLATFORM_ORIGIN}/api/v0/users/get_user_summary`;
const ACCOUNT_TOKEN_HEADER = "x-dsh-auth-token";
const OAUTH_CREDENTIAL_KEY = "deepseek-account:oauth";
const DEVICE_CREDENTIAL_KEY = "deepseek-account:device-id";
const REQUEST_TIMEOUT_MS = 30_000;
const MODELS_TIMEOUT_MS = 5_000;
const MODELS_MAX_AGE_MS = 600_000;
const STATUS_VALIDATE_TTL_MS = 60_000;
const OFFICIAL_MODEL_CONTEXT_WINDOW = 1_048_576;
const FALLBACK_MODEL_CONTEXT_WINDOW = 1_000_000;
const FALLBACK_MODEL_MAX_OUTPUT_TOKENS = 384_000;
const MAX_BADGE_TEXT_GRAPHEMES = 12;
const DEEPSEEK_CLIENT_KEYS = ["zcodex", "deepseek-harness"] as const;
const log = createServiceLogger("deepseekAccount");

export type DeepseekUnavailableReason = "not-authenticated" | "credential-failed";

export class DeepseekAccountError extends Error {
  readonly reason: DeepseekUnavailableReason;

  constructor(reason: DeepseekUnavailableReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DeepseekAccountError";
    this.reason = reason;
  }
}

export interface DeepseekCredential {
  readonly token: string;
  readonly issuer: string;
  readonly locale: DeepseekLocale;
  readonly userId?: string;
  readonly accountName?: string;
  readonly updatedAt: number;
}

export type DeepseekLocale = "zh_CN" | "en_US";

export interface DeepseekAccountStatus {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: DeepseekUnavailableReason;
  readonly userId?: string;
  readonly accountName?: string;
}

export interface DeepseekLoginBegin {
  readonly status: "pending";
  readonly authorizeUrl: string;
  readonly expiresAt: number;
}

export type DeepseekLoginBeginResult =
  | DeepseekLoginBegin
  | { readonly status: "already-connected" };

export type DeepseekLoginPollResult =
  | { readonly status: "pending" }
  | { readonly status: "success"; readonly userId?: string }
  | {
      readonly status: "expired" | "denied" | "cancelled" | "error";
      readonly message?: string;
    };

export type DeepseekModelModality = "text" | "image";

export interface DeepseekModelEntry {
  readonly id: string;
  readonly name?: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly inputModalities: readonly DeepseekModelModality[];
  readonly systemPromptUpdate: "in-history" | "leading-only";
  readonly toolUpdate: "in-history" | "addition-only" | "leading-only";
  readonly badge?: ModelBadgeData;
}

export interface DeepseekModelCatalog {
  readonly source: "bundled" | "listing";
  readonly models: readonly DeepseekModelEntry[];
}

const BUNDLED_DEEPSEEK_MODELS: readonly DeepseekModelEntry[] = Object.freeze([
  Object.freeze({
    id: "deepseek-flash",
    name: "DeepSeek-V4.1-Flash",
    contextWindow: OFFICIAL_MODEL_CONTEXT_WINDOW,
    maxOutputTokens: FALLBACK_MODEL_MAX_OUTPUT_TOKENS,
    inputModalities: Object.freeze(["text", "image"] as const),
    systemPromptUpdate: "in-history" as const,
    toolUpdate: "addition-only" as const,
  }),
  Object.freeze({
    id: "deepseek-v4-pro",
    name: "DeepSeek-V4-Pro",
    contextWindow: OFFICIAL_MODEL_CONTEXT_WINDOW,
    maxOutputTokens: FALLBACK_MODEL_MAX_OUTPUT_TOKENS,
    inputModalities: Object.freeze(["text"] as const),
    systemPromptUpdate: "leading-only" as const,
    toolUpdate: "leading-only" as const,
  }),
]);

export interface DeepseekAccountService {
  readonly onDidChange: (listener: () => void) => () => void;
  readonly onModelsDidChange: (listener: () => void) => () => void;
  beginLogin(options?: {
    readonly force?: boolean;
    readonly locale?: DeepseekLocale;
  }): Promise<DeepseekLoginBeginResult>;
  pollLogin(): Promise<DeepseekLoginPollResult>;
  getStatus(): Promise<DeepseekAccountStatus>;
  getBalance(): Promise<UsageProviderMoneyBalance | null>;
  getModels(options?: { readonly forceRefresh?: boolean }): Promise<DeepseekModelCatalog>;
  resolveRequestAuth(): Promise<{ readonly headers: Record<string, string> }>;
  cancelLogin(): Promise<void>;
  logout(): Promise<void>;
  dispose(): void;
}

export interface DeepseekAccountServiceOptions {
  readonly credentialService: Pick<ICredentialService, "load" | "save" | "delete">;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly appVersion?: string;
}

interface PendingLogin {
  readonly server: Server;
  readonly port: number;
  readonly state: string;
  readonly verifier: string;
  readonly redirectUri: string;
  authorizeId: string;
  authorizeUrl: string;
  expiresAt: number;
  readonly clientHeaders: Record<string, string>;
  readonly locale: DeepseekLocale;
  phase: "pending" | "exchanging" | "success" | "error" | "expired" | "cancelled";
  message?: string;
  userId?: string;
  callbackResponse?: ServerResponse;
  timer?: NodeJS.Timeout;
}

interface PlatformEnvelope {
  readonly code?: unknown;
  readonly data?: {
    readonly biz_code?: unknown;
    readonly biz_data?: unknown;
  };
}

interface AuthInitData {
  readonly authorize_url: string;
  readonly authorize_id: string;
  readonly expires_in: number;
}

interface AuthExchangeData {
  readonly token: string;
  readonly authorized_url: string;
  readonly user?: unknown;
}

export function createDeepseekAccountService(
  options: DeepseekAccountServiceOptions,
): DeepseekAccountService {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  const appVersion = options.appVersion?.trim() || "unknown";
  const listeners = new Set<() => void>();
  const modelListeners = new Set<() => void>();
  let pending: PendingLogin | null = null;
  let lastValidatedAt = 0;
  let disposed = false;
  let listingScope: string | undefined;
  let listingModels: readonly DeepseekModelEntry[] | undefined;
  let listingSettledAt: number | undefined;
  let listingInflight: Promise<void> | undefined;
  let listingTimer: NodeJS.Timeout | undefined;
  let listingFailing = false;
  let listingRequest: AbortController | undefined;

  const emitChange = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        log.warn(undefined, "DeepSeek account change listener failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const emitModelsChange = () => {
    for (const listener of modelListeners) {
      try {
        listener();
      } catch (error) {
        log.warn(undefined, "DeepSeek model change listener failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const clearListingState = (abortInflight = true) => {
    if (listingTimer) clearTimeout(listingTimer);
    listingTimer = undefined;
    if (abortInflight) listingRequest?.abort();
    listingRequest = undefined;
    listingScope = undefined;
    listingModels = undefined;
    listingSettledAt = undefined;
    listingInflight = undefined;
    listingFailing = false;
  };

  const assertNotDisposed = () => {
    if (disposed) throw new Error("DeepSeek account service is disposed");
  };

  const loadCredential = async (): Promise<DeepseekCredential | null> => {
    const raw = await options.credentialService.load(OAUTH_CREDENTIAL_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const token = readNonEmptyString(parsed.token);
      const locale = parsed.locale === "en_US" ? "en_US" : "zh_CN";
      const issuer = readNonEmptyString(parsed.issuer);
      const updatedAt = readPositiveNumber(parsed.updatedAt);
      if (!token || !issuer || updatedAt === undefined) {
        log.warn(undefined, "DeepSeek credential is incomplete; treating as signed out");
        return null;
      }
      return {
        token,
        issuer,
        locale,
        ...(readNonEmptyString(parsed.userId)
          ? { userId: readNonEmptyString(parsed.userId)! }
          : {}),
        ...(readNonEmptyString(parsed.accountName)
          ? { accountName: readNonEmptyString(parsed.accountName)! }
          : {}),
        updatedAt,
      };
    } catch (error) {
      log.warn(undefined, "DeepSeek credential JSON is invalid; treating as signed out", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const saveCredential = async (credential: DeepseekCredential): Promise<void> => {
    await options.credentialService.save(OAUTH_CREDENTIAL_KEY, JSON.stringify(credential));
  };

  const loadOrCreateDeviceId = async (): Promise<string> => {
    const existing = (await options.credentialService.load(DEVICE_CREDENTIAL_KEY))?.trim();
    if (existing) return existing;
    const created = randomUUID();
    await options.credentialService.save(DEVICE_CREDENTIAL_KEY, created);
    return created;
  };

  const clientHeaders = (locale: DeepseekLocale): Record<string, string> => ({
    "x-client-bundle-id": "",
    "x-client-platform":
      process.platform === "win32"
        ? "desktop-win"
        : process.platform === "darwin"
          ? "desktop-mac"
          : "web",
    "x-client-version": appVersion,
    "x-client-locale": locale,
    "x-client-timezone-offset": String(-new Date().getTimezoneOffset() * 60),
    "user-agent": "node",
  });

  const requestPlatformRaw = async (
    url: string,
    method: "GET" | "POST",
    body: Record<string, unknown> | undefined,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly payload: Record<string, unknown>;
  }> => {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await fetchImpl(url, {
      method,
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return {
      ok: response.ok,
      status: response.status,
      payload: await readJsonObject(response),
    };
  };

  const requestPlatform = async (
    url: string,
    method: "GET" | "POST",
    body: Record<string, unknown> | undefined,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    const result = await requestPlatformRaw(url, method, body, headers, signal);
    if (!result.ok) {
      throw new DeepseekAccountError(
        "credential-failed",
        `DeepSeek Platform request failed (HTTP ${result.status}).`,
      );
    }
    return result.payload;
  };

  const readBizData = (
    payload: Record<string, unknown>,
    stage: string,
  ): Record<string, unknown> => {
    const envelope = payload as PlatformEnvelope;
    if (
      envelope.code !== 0 ||
      typeof envelope.data !== "object" ||
      envelope.data === null ||
      envelope.data.biz_code !== 0 ||
      typeof envelope.data.biz_data !== "object" ||
      envelope.data.biz_data === null
    ) {
      throw new DeepseekAccountError(
        "credential-failed",
        `DeepSeek Platform ${stage} returned an invalid response.`,
      );
    }
    return envelope.data.biz_data as Record<string, unknown>;
  };

  const parseAuthInit = (payload: Record<string, unknown>): AuthInitData => {
    const data = readBizData(payload, "sign-in initialization");
    const authorizeUrl = readNonEmptyString(data.authorize_url);
    const authorizeId = readNonEmptyString(data.authorize_id);
    const expiresIn = readPositiveNumber(data.expires_in);
    if (!authorizeUrl || !authorizeId || expiresIn === undefined) {
      throw new DeepseekAccountError(
        "credential-failed",
        "DeepSeek Platform returned invalid authorization data.",
      );
    }
    const url = URL.parse(authorizeUrl);
    if (
      !url ||
      url.origin !== PLATFORM_ORIGIN ||
      url.pathname !== "/dsh/authorize" ||
      url.username ||
      url.password ||
      url.hash
    ) {
      throw new DeepseekAccountError(
        "credential-failed",
        "DeepSeek Platform returned an invalid authorization URL.",
      );
    }
    return { authorize_url: url.href, authorize_id: authorizeId, expires_in: expiresIn };
  };

  const parseAuthExchange = (payload: Record<string, unknown>): AuthExchangeData => {
    const data = readBizData(payload, "sign-in exchange");
    const token = readNonEmptyString(data.token);
    const authorizedUrl = readNonEmptyString(data.authorized_url);
    if (!token || !/^[\x21-\x7e]+$/.test(token) || !authorizedUrl) {
      throw new DeepseekAccountError(
        "credential-failed",
        "DeepSeek Platform returned invalid account credentials.",
      );
    }
    const url = URL.parse(authorizedUrl);
    if (
      !url ||
      url.origin !== PLATFORM_ORIGIN ||
      url.pathname !== "/dsh/authorized" ||
      url.username ||
      url.password ||
      url.hash
    ) {
      throw new DeepseekAccountError(
        "credential-failed",
        "DeepSeek Platform returned an invalid completion URL.",
      );
    }
    return {
      token,
      authorized_url: url.href,
      ...(data.user === undefined ? {} : { user: data.user }),
    };
  };

  const isUnauthorizedResult = (result: {
    readonly status: number;
    readonly payload: Record<string, unknown>;
  }): boolean => {
    if (result.status === 401) return true;
    if (result.payload.code === 40003) return true;
    const data = isRecord(result.payload.data) ? result.payload.data : null;
    return data?.biz_code === 40003;
  };

  const invalidateCredential = async (): Promise<void> => {
    await options.credentialService.delete(OAUTH_CREDENTIAL_KEY);
    lastValidatedAt = 0;
    clearListingState();
    emitChange();
  };

  /**
   * Platform 401/40003 是唯一可信的失效信号；网络/协议失败保留本地登录，
   * 避免离线或临时故障把用户登出。成功后 60 秒内不再重复校验。
   */
  const validateCredential = async (credential: DeepseekCredential): Promise<boolean> => {
    try {
      const result = await requestPlatformRaw(PROFILE_URL, "GET", undefined, {
        ...clientHeaders(credential.locale),
        [ACCOUNT_TOKEN_HEADER]: credential.token,
      });
      lastValidatedAt = now();
      if (isUnauthorizedResult(result)) {
        await invalidateCredential();
        return false;
      }
      return true;
    } catch {
      lastValidatedAt = now();
      return true;
    }
  };

  const tokenScope = (token: string): string => createHash("sha256").update(token).digest("hex");

  const requestDeepseekModelListing = async (
    credential: DeepseekCredential,
  ): Promise<readonly DeepseekModelEntry[]> => {
    const controller = new AbortController();
    listingRequest = controller;
    const timeout = AbortSignal.timeout(MODELS_TIMEOUT_MS);
    const signal = AbortSignal.any([controller.signal, timeout]);
    try {
      const response = await fetchImpl(MODELS_URL, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": `zcodex/${appVersion}`,
          [ACCOUNT_TOKEN_HEADER]: credential.token,
        },
        redirect: "error",
        signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new Error("response is not valid JSON");
      }
      const parsed = parseDeepseekModelListing(body, { appVersion });
      for (const problem of parsed.problems) {
        log.warn(undefined, `DeepSeek model listing: ${problem}`);
      }
      if (parsed.models.length === 0) {
        throw new Error("listing contains no offered model");
      }
      return parsed.models;
    } finally {
      if (listingRequest === controller) listingRequest = undefined;
    }
  };

  const scheduleListingRefresh = (scope: string): void => {
    if (listingTimer) clearTimeout(listingTimer);
    listingTimer = undefined;
    if (disposed || listingScope !== scope) return;
    listingTimer = setTimeout(() => {
      listingTimer = undefined;
      void refreshListingInBackground(scope);
    }, MODELS_MAX_AGE_MS);
    listingTimer.unref?.();
  };

  const refreshListingInBackground = async (scope: string): Promise<void> => {
    if (disposed || listingScope !== scope) return;
    const credential = await loadCredential();
    if (!credential) {
      if (listingScope === scope) clearListingState();
      return;
    }
    if (tokenScope(credential.token) !== scope) {
      if (listingScope === scope) clearListingState();
      return;
    }
    await loadListing(credential, scope);
  };

  const loadListing = async (credential: DeepseekCredential, scope: string): Promise<void> => {
    if (listingInflight) return listingInflight;
    const previousSignature = serializeDeepseekModelEntries(
      listingModels ?? BUNDLED_DEEPSEEK_MODELS,
    );
    let task: Promise<void> | undefined;
    task = (async () => {
      try {
        const models = await requestDeepseekModelListing(credential);
        if (disposed || listingScope !== scope) return;
        const changed = previousSignature !== serializeDeepseekModelEntries(models);
        listingModels = models;
        listingSettledAt = now();
        listingFailing = false;
        if (changed) emitModelsChange();
      } catch (error) {
        if (disposed || listingScope !== scope) return;
        const firstFailure = !listingFailing;
        listingFailing = true;
        listingSettledAt = now();
        if (firstFailure) {
          log.warn(
            undefined,
            `DeepSeek model listing failed; ${listingModels ? "keeping previous catalog" : "using bundled catalog"}`,
            { error: error instanceof Error ? error.message : String(error) },
          );
        }
      } finally {
        if (listingInflight === task) listingInflight = undefined;
        if (!disposed && listingScope === scope) scheduleListingRefresh(scope);
      }
    })();
    listingInflight = task;
    await task;
  };

  const getModels = async (
    input: { readonly forceRefresh?: boolean } = {},
  ): Promise<DeepseekModelCatalog> => {
    assertNotDisposed();
    const credential = await loadCredential();
    if (!credential || credential.issuer !== PLATFORM_ORIGIN) {
      throw new DeepseekAccountError(
        "not-authenticated",
        "DeepSeek account is not signed in. Sign in in Model Settings.",
      );
    }
    const scope = tokenScope(credential.token);
    if (listingScope !== scope) {
      clearListingState();
      listingScope = scope;
    }
    const force = input.forceRefresh === true;
    if (force) {
      await loadListing(credential, scope);
    } else if (listingModels === undefined && listingSettledAt === undefined) {
      await loadListing(credential, scope);
    } else if (
      listingModels !== undefined &&
      listingInflight === undefined &&
      listingTimer === undefined &&
      now() - (listingSettledAt ?? 0) >= MODELS_MAX_AGE_MS
    ) {
      void loadListing(credential, scope).catch(() => undefined);
    }
    const models = listingModels ?? BUNDLED_DEEPSEEK_MODELS;
    return { source: listingModels ? "listing" : "bundled", models };
  };

  const getBalance = async (): Promise<UsageProviderMoneyBalance | null> => {
    const credential = await loadCredential();
    if (!credential) {
      throw new DeepseekAccountError(
        "not-authenticated",
        "DeepSeek account is not signed in. Sign in in Model Settings.",
      );
    }
    const result = await requestPlatformRaw(BALANCE_URL, "GET", undefined, {
      ...clientHeaders(credential.locale),
      [ACCOUNT_TOKEN_HEADER]: credential.token,
    });
    if (isUnauthorizedResult(result)) {
      await invalidateCredential();
      throw new DeepseekAccountError(
        "not-authenticated",
        "DeepSeek sign-in expired. Sign in again in Model Settings.",
      );
    }
    if (!result.ok) {
      throw new DeepseekAccountError(
        "credential-failed",
        `DeepSeek balance request failed (HTTP ${result.status}).`,
      );
    }
    lastValidatedAt = now();
    return normalizeDeepseekAccountBalance(readBizData(result.payload, "balance"));
  };

  const closeServer = async (server: Server): Promise<void> => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      // 已建立但未完成的回调连接不应让 close 永远等待。
      server.closeAllConnections?.();
    });
  };

  const clearPending = async (nextPhase?: PendingLogin["phase"], message?: string) => {
    const current = pending;
    if (!current) return;
    if (current.timer) clearTimeout(current.timer);
    if (nextPhase) {
      current.phase = nextPhase;
      current.message = message;
    }
    await closeServer(current.server);
    if (pending === current && nextPhase !== "success") pending = null;
  };

  const finishCallback = (
    current: PendingLogin,
    status: number,
    headers: Record<string, string>,
    body?: string,
  ): Promise<void> => {
    const response = current.callbackResponse;
    if (!response) return Promise.resolve();
    return new Promise<void>((resolve) => {
      response.once("finish", resolve);
      response.once("close", resolve);
      response.writeHead(status, { "cache-control": "no-store", ...headers });
      response.end(body);
    });
  };

  const exchange = async (current: PendingLogin, code: string): Promise<void> => {
    try {
      current.phase = "exchanging";
      const deviceId = await loadOrCreateDeviceId();
      const payload = await requestPlatform(
        AUTH_EXCHANGE_URL,
        "POST",
        {
          code,
          code_verifier: current.verifier,
          redirect_uri: current.redirectUri,
          device_id: deviceId,
          device_model: `${process.platform}-${process.arch}`,
          os_version: osRelease(),
        },
        { ...current.clientHeaders, "Content-Type": "application/json" },
      );
      if (pending !== current) return;
      const exchanged = parseAuthExchange(payload);
      const user = readProfile(exchanged.user);
      await saveCredential({
        token: exchanged.token,
        issuer: PLATFORM_ORIGIN,
        locale: current.locale,
        ...(user.id ? { userId: user.id } : {}),
        ...(user.name ? { accountName: user.name } : {}),
        updatedAt: now(),
      });
      current.phase = "success";
      current.userId = user.id;
      lastValidatedAt = now();
      emitChange();
      log.info(undefined, "DeepSeek account sign-in completed", {
        userId: user.id ?? null,
      });
      const completion = new URL(exchanged.authorized_url);
      completion.searchParams.set("login_source", "desktop");
      await finishCallback(current, 302, { location: completion.href });
      current.callbackResponse = undefined;
      if (current.timer) clearTimeout(current.timer);
      await closeServer(current.server);
    } catch (error) {
      if (pending !== current) return;
      current.phase = "error";
      current.message =
        error instanceof DeepseekAccountError
          ? error.message
          : "DeepSeek sign-in failed. Close this page and retry.";
      log.warn(undefined, "DeepSeek account sign-in exchange failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      await finishCallback(
        current,
        200,
        { "content-type": "text/html; charset=utf-8" },
        '<!doctype html><meta charset="utf-8"><title>DeepSeek sign-in failed</title><p>DeepSeek sign-in failed. Close this page and try again.</p>',
      );
      current.callbackResponse = undefined;
      if (current.timer) clearTimeout(current.timer);
      await closeServer(current.server);
    }
  };

  const handleCallback = (current: PendingLogin, requestUrl: string): void => {
    const url = URL.parse(requestUrl, current.redirectUri);
    if (!url || url.pathname !== "/oauth/callback") {
      void finishCallback(current, 404, {});
      return;
    }
    const codes = url.searchParams.getAll("code");
    const states = url.searchParams.getAll("state");
    if (codes.length !== 1 || states.length !== 1) {
      void finishCallback(current, 400, {});
      return;
    }
    const receivedState = states[0]!;
    const expectedState = current.state;
    if (
      Buffer.byteLength(receivedState) !== Buffer.byteLength(expectedState) ||
      !timingSafeEqual(Buffer.from(receivedState), Buffer.from(expectedState))
    ) {
      void finishCallback(current, 400, {});
      return;
    }
    // 重复回调由 loopback server 在写入 callbackResponse 前拒绝；这里只检查登录阶段。
    // 不能再用 callbackResponse 判断，因为当前响应已经挂到 pending 上。
    if (current.phase !== "pending") {
      void finishCallback(current, 410, {});
      return;
    }
    const code = codes[0]!;
    if (!code.trim()) {
      void finishCallback(current, 400, {});
      return;
    }
    void exchange(current, code);
  };

  const startLoopbackServer = async (): Promise<{
    server: Server;
    port: number;
    redirectUri: string;
  }> => {
    const server = createServer((request, response) => {
      const host = request.headers.host?.trim();
      if (host !== `127.0.0.1:${(server.address() as { port: number }).port}`) {
        response.writeHead(400, { "cache-control": "no-store" }).end();
        return;
      }
      if (request.method !== "GET") {
        response.writeHead(405, { "cache-control": "no-store" }).end();
        return;
      }
      const pendingCurrent = pending;
      if (!pendingCurrent) {
        response.writeHead(410, { "cache-control": "no-store" }).end();
        return;
      }
      if (pendingCurrent.callbackResponse) {
        response.writeHead(410, { "cache-control": "no-store" }).end();
        return;
      }
      pendingCurrent.callbackResponse = response;
      handleCallback(pendingCurrent, request.url ?? "/");
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      await closeServer(server);
      throw new DeepseekAccountError("credential-failed", "Unable to start loopback callback.");
    }
    return {
      server,
      port: address.port,
      redirectUri: `http://127.0.0.1:${address.port}/oauth/callback`,
    };
  };

  const beginLogin = async (
    beginOptions: { readonly force?: boolean; readonly locale?: DeepseekLocale } = {},
  ): Promise<DeepseekLoginBeginResult> => {
    assertNotDisposed();
    if (!beginOptions.force && (await loadCredential())) {
      return { status: "already-connected" };
    }
    await clearPending();
    const locale = beginOptions.locale === "en_US" ? "en_US" : "zh_CN";
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const client = clientHeaders(locale);
    const loopback = await startLoopbackServer();
    const current: PendingLogin = {
      ...loopback,
      state,
      verifier,
      authorizeId: "",
      authorizeUrl: "",
      expiresAt: 0,
      clientHeaders: client,
      locale,
      phase: "pending",
      callbackResponse: undefined,
    };
    pending = current;
    try {
      const payload = await requestPlatform(
        AUTH_INIT_URL,
        "POST",
        {
          code_challenge: challenge,
          code_challenge_method: "S256",
          state,
          redirect_uri: loopback.redirectUri,
          locale,
          login_source: "desktop",
        },
        { ...client, "Content-Type": "application/json" },
      );
      const initialized = parseAuthInit(payload);
      if (pending !== current) return { status: "already-connected" };
      const expiresAt = now() + Math.max(1, Math.floor(initialized.expires_in * 1000));
      current.authorizeId = initialized.authorize_id;
      current.authorizeUrl = initialized.authorize_url;
      current.expiresAt = expiresAt;
      current.timer = setTimeout(
        () => {
          if (pending !== current || current.phase !== "pending") return;
          current.phase = "expired";
          current.message = "DeepSeek sign-in expired. Start sign-in again.";
          void finishCallback(
            current,
            200,
            {
              "content-type": "text/html; charset=utf-8",
            },
            '<!doctype html><meta charset="utf-8"><title>DeepSeek sign-in expired</title><p>The sign-in expired. Return to ZCodex and try again.</p>',
          ).then(async () => {
            current.callbackResponse = undefined;
            await closeServer(current.server);
          });
        },
        Math.max(1, expiresAt - now()),
      );
      log.info(undefined, "DeepSeek account sign-in started", { expiresAt });
      return { status: "pending", authorizeUrl: initialized.authorize_url, expiresAt };
    } catch (error) {
      pending = null;
      await closeServer(loopback.server);
      throw error;
    }
  };

  const pollLogin = async (): Promise<DeepseekLoginPollResult> => {
    assertNotDisposed();
    const current = pending;
    if (!current) {
      return (await loadCredential())
        ? { status: "success" }
        : { status: "error", message: "DeepSeek sign-in is not in progress." };
    }
    switch (current.phase) {
      case "pending":
      case "exchanging":
        return { status: "pending" };
      case "success":
        return { status: "success", ...(current.userId ? { userId: current.userId } : {}) };
      case "expired":
        return { status: "expired", message: current.message };
      case "cancelled":
        return { status: "cancelled", message: current.message };
      case "error":
        return { status: "error", message: current.message };
    }
  };

  const getStatus = async (): Promise<DeepseekAccountStatus> => {
    const credential = await loadCredential();
    if (!credential) {
      return {
        connected: false,
        availability: "unavailable",
        unavailableReason: "not-authenticated",
      };
    }
    if (now() - lastValidatedAt > STATUS_VALIDATE_TTL_MS) {
      const valid = await validateCredential(credential);
      if (!valid) {
        return {
          connected: false,
          availability: "unavailable",
          unavailableReason: "not-authenticated",
        };
      }
    }
    return {
      connected: true,
      availability: "available",
      ...(credential.userId ? { userId: credential.userId } : {}),
      ...(credential.accountName ? { accountName: credential.accountName } : {}),
    };
  };

  const resolveRequestAuth = async (): Promise<{
    readonly headers: Record<string, string>;
  }> => {
    const credential = await loadCredential();
    if (!credential || credential.issuer !== PLATFORM_ORIGIN) {
      throw new DeepseekAccountError(
        "not-authenticated",
        "DeepSeek account is not signed in. Sign in in Model Settings.",
      );
    }
    // 推理前最多每 60 秒校验一次 Profile：token 被吊销时本轮直接失败并提示重新登录，
    // 而不是把过期 token 发给推理接口换回一个裸 401。网络失败仍保留本地登录。
    if (now() - lastValidatedAt > STATUS_VALIDATE_TTL_MS) {
      const valid = await validateCredential(credential);
      if (!valid) {
        throw new DeepseekAccountError(
          "not-authenticated",
          "DeepSeek sign-in expired. Sign in again in Model Settings.",
        );
      }
    }
    return { headers: { [ACCOUNT_TOKEN_HEADER]: credential.token } };
  };

  const cancelLogin = async (): Promise<void> => {
    const current = pending;
    if (!current) return;
    const wasActive = current.phase === "pending" || current.phase === "exchanging";
    if (wasActive) {
      current.phase = "cancelled";
      current.message = "DeepSeek sign-in was cancelled.";
      await finishCallback(current, 410, {});
      current.callbackResponse = undefined;
    }
    if (current.timer) clearTimeout(current.timer);
    await closeServer(current.server);
    if (current.authorizeId && wasActive) {
      void requestPlatform(
        AUTH_CANCEL_URL,
        "POST",
        { authorize_id: current.authorizeId, code_verifier: current.verifier },
        { ...current.clientHeaders, "Content-Type": "application/json" },
      ).catch(() => undefined);
    }
    if (pending === current) pending = null;
  };

  const logout = async (): Promise<void> => {
    assertNotDisposed();
    const credential = await loadCredential();
    await clearPending();
    if (credential) {
      await requestPlatform(LOGOUT_URL, "POST", undefined, {
        ...clientHeaders(credential.locale),
        [ACCOUNT_TOKEN_HEADER]: credential.token,
      }).catch((error) => {
        log.warn(undefined, "DeepSeek sign-out request failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    await options.credentialService.delete(OAUTH_CREDENTIAL_KEY);
    lastValidatedAt = 0;
    clearListingState();
    emitChange();
  };

  return {
    onDidChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onModelsDidChange(listener) {
      modelListeners.add(listener);
      return () => modelListeners.delete(listener);
    },
    beginLogin,
    pollLogin,
    getStatus,
    getBalance,
    getModels,
    resolveRequestAuth,
    cancelLogin,
    logout,
    dispose() {
      disposed = true;
      clearListingState();
      if (pending) {
        if (pending.timer) clearTimeout(pending.timer);
        pending.server.close();
        pending.server.closeAllConnections?.();
        pending = null;
      }
      listeners.clear();
      modelListeners.clear();
    },
  };
}

const DEEPSEEK_MODEL_MODALITIES = ["text", "image"] as const;
const BADGE_LANGUAGE_ID = /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/u;
const UNREADABLE_BADGE_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
const VISIBLE_BADGE_CHARACTER = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u;
const BADGE_GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface ParsedDeepseekModelListing {
  readonly models: readonly DeepseekModelEntry[];
  readonly problems: readonly string[];
}

type DeepseekClientRequirement =
  | { readonly kind: "none" }
  | { readonly kind: "min-version"; readonly version: string }
  | { readonly kind: "invalid" };

type AnthropicCapabilitiesResult =
  | { readonly kind: "available"; readonly messages: Record<string, unknown> }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" };

interface ParsedModelBadgeResult {
  readonly badge?: ModelBadgeData;
  readonly problems: readonly string[];
}

function parseDeepseekModelListing(
  body: unknown,
  options: { readonly appVersion: string },
): ParsedDeepseekModelListing {
  const data = isRecord(body) ? body.data : undefined;
  if (!Array.isArray(data)) throw new Error('DeepSeek model listing has no "data" array');
  const bundled = new Map(BUNDLED_DEEPSEEK_MODELS.map((model) => [model.id, model]));
  const currentVersion = parseSemver(options.appVersion);
  const problems: string[] = [];
  const models: DeepseekModelEntry[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const rawRow of data) {
    if (!isRecord(rawRow)) {
      skipped += 1;
      continue;
    }
    const id = readNonEmptyString(rawRow.id);
    if (!id || seen.has(id)) {
      skipped += 1;
      continue;
    }
    seen.add(id);
    const base = bundled.get(id);
    const rowProblems: string[] = [];
    const contextWindow = readOptionalPositiveInteger(rawRow.context_window);
    if (contextWindow === false) rowProblems.push("declares an invalid context_window");
    const maxOutputTokens = readOptionalPositiveInteger(rawRow.max_output_tokens);
    if (maxOutputTokens === false) rowProblems.push("declares an invalid max_output_tokens");
    const inputModalities = parseInputModalities(rawRow.input_modalities);
    if (inputModalities.length === 0) {
      rowProblems.push("declares no input modality DeepSeek supports");
    }
    const outputModalities = parseOutputModalities(rawRow.output_modalities);
    if (!outputModalities.includes("text")) rowProblems.push("declares no text output");
    const capabilities = parseAnthropicMessageCapabilities(rawRow.api_capabilities);
    if (capabilities.kind === "invalid") {
      rowProblems.push("declares unreadable api_capabilities.anthropic_messages");
    } else if (capabilities.kind === "missing" && !base) {
      rowProblems.push("declares no api_capabilities.anthropic_messages");
    }
    const requirement = parseClientRequirement(rawRow.client_requirements);
    if (requirement.kind === "invalid")
      rowProblems.push("declares an unreadable client requirement");
    if (rowProblems.length > 0) {
      problems.push(`model "${id}" ${rowProblems.join("; ")}`);
      continue;
    }
    const refusal = resolveListingRefusal({
      id,
      known: base !== undefined,
      requirement,
      currentVersion,
      appVersion: options.appVersion,
    });
    if (refusal) {
      problems.push(refusal);
      continue;
    }
    const messages = capabilities.kind === "available" ? capabilities.messages : undefined;
    const systemPromptUpdate = resolveSystemPromptUpdate(
      messages?.system_prompt_update,
      base?.systemPromptUpdate,
    );
    const toolUpdate = resolveToolUpdate(messages?.tool_update, base?.toolUpdate);
    const badgeResult = parseModelBadge(rawRow.client_metadata);
    for (const problem of badgeResult.problems) problems.push(problem);
    const name = readNonEmptyString(rawRow.name) ?? base?.name;
    models.push(
      Object.freeze({
        id,
        ...(name ? { name } : {}),
        contextWindow:
          typeof contextWindow === "number"
            ? contextWindow
            : (base?.contextWindow ?? FALLBACK_MODEL_CONTEXT_WINDOW),
        maxOutputTokens:
          typeof maxOutputTokens === "number"
            ? maxOutputTokens
            : (base?.maxOutputTokens ?? FALLBACK_MODEL_MAX_OUTPUT_TOKENS),
        inputModalities: Object.freeze([...inputModalities]),
        systemPromptUpdate,
        toolUpdate,
        ...(badgeResult.badge ? { badge: badgeResult.badge } : {}),
      }),
    );
  }
  if (skipped > 0) problems.push(`skipped ${skipped} row(s) without a usable id`);
  return { models: Object.freeze(models), problems: Object.freeze(problems) };
}

function resolveListingRefusal(input: {
  readonly id: string;
  readonly known: boolean;
  readonly requirement: DeepseekClientRequirement;
  readonly currentVersion: ParsedSemver | undefined;
  readonly appVersion: string;
}): string | undefined {
  if (input.requirement.kind === "min-version") {
    const required = parseSemver(input.requirement.version);
    if (
      required === undefined ||
      input.currentVersion === undefined ||
      compareSemver(input.currentVersion, required) < 0
    ) {
      return `model "${input.id}" requires client version ${input.requirement.version} or later (current ${input.appVersion})`;
    }
    return undefined;
  }
  if (!input.known) return `model "${input.id}" is not supported by this client`;
  return undefined;
}

function parseInputModalities(value: unknown): DeepseekModelModality[] {
  if (value === undefined) return ["text"];
  if (!Array.isArray(value)) return [];
  const listed = value.filter(
    (item): item is DeepseekModelModality => item === "text" || item === "image",
  );
  return DEEPSEEK_MODEL_MODALITIES.filter((modality) => listed.includes(modality)).sort(
    (left, right) => listed.indexOf(left) - listed.indexOf(right),
  );
}

function parseOutputModalities(value: unknown): DeepseekModelModality[] {
  if (value === undefined) return ["text"];
  if (!Array.isArray(value)) return [];
  return DEEPSEEK_MODEL_MODALITIES.filter((modality) => value.includes(modality));
}

function parseAnthropicMessageCapabilities(value: unknown): AnthropicCapabilitiesResult {
  if (value === undefined || value === null) return { kind: "missing" };
  if (!isRecord(value)) return { kind: "invalid" };
  const messages = value.anthropic_messages;
  if (messages === undefined || messages === null) return { kind: "missing" };
  if (!isRecord(messages)) return { kind: "invalid" };
  return { kind: "available", messages };
}

function parseClientRequirement(value: unknown): DeepseekClientRequirement {
  if (value === undefined || value === null) return { kind: "none" };
  if (!isRecord(value)) return { kind: "invalid" };
  for (const key of DEEPSEEK_CLIENT_KEYS) {
    const declared = value[key];
    if (declared === undefined || declared === null) continue;
    if (!isRecord(declared)) return { kind: "invalid" };
    if (declared.min_version === undefined) return { kind: "none" };
    return typeof declared.min_version === "string" && declared.min_version.length > 0
      ? { kind: "min-version", version: declared.min_version }
      : { kind: "invalid" };
  }
  return { kind: "none" };
}

function resolveSystemPromptUpdate(
  value: unknown,
  bundled: "in-history" | "leading-only" | undefined,
): "in-history" | "leading-only" {
  if (value === "in-history") return "in-history";
  if (value === undefined || value === null) return bundled ?? "leading-only";
  return "leading-only";
}

function resolveToolUpdate(
  value: unknown,
  bundled: "in-history" | "addition-only" | "leading-only" | undefined,
): "in-history" | "addition-only" | "leading-only" {
  if (value === "in-history" || value === "addition-only") return value;
  if (value === undefined || value === null) return bundled ?? "leading-only";
  return "leading-only";
}

function parseModelBadge(value: unknown): ParsedModelBadgeResult {
  if (value === undefined || value === null) return { problems: [] };
  if (!isRecord(value)) return { problems: ["client_metadata is not an object"] };
  const problems: string[] = [];
  for (const key of DEEPSEEK_CLIENT_KEYS) {
    const own = value[key];
    if (own === undefined || own === null) continue;
    if (!isRecord(own)) {
      problems.push(`client_metadata["${key}"] is not an object`);
      continue;
    }
    const rawBadge = own.badge;
    if (rawBadge === undefined || rawBadge === null) continue;
    if (!isRecord(rawBadge)) {
      problems.push(`client_metadata["${key}"].badge is not an object`);
      continue;
    }
    const text = parseBadgeText(rawBadge.text);
    if (text === undefined) {
      problems.push(`client_metadata["${key}"].badge.text is not a valid badge text`);
      continue;
    }
    const tone =
      rawBadge.tone === "neutral" ||
      rawBadge.tone === "info" ||
      rawBadge.tone === "success" ||
      rawBadge.tone === "warning"
        ? rawBadge.tone
        : "neutral";
    return { badge: Object.freeze({ text, tone }), problems };
  }
  return { problems };
}

function parseBadgeText(value: unknown): ModelBadgeData["text"] | undefined {
  if (typeof value === "string") return normalizeBadgeText(value);
  if (!isRecord(value)) return undefined;
  const entries: [string, string][] = [];
  for (const [language, variant] of Object.entries(value)) {
    const text = normalizeBadgeText(variant);
    if (!BADGE_LANGUAGE_ID.test(language) || text === undefined) return undefined;
    entries.push([language, text]);
  }
  const translations = Object.fromEntries(entries);
  if (translations.en === undefined) return undefined;
  return Object.freeze(translations);
}

function normalizeBadgeText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const graphemes = Array.from(BADGE_GRAPHEMES.segment(text)).length;
  if (graphemes < 1 || graphemes > MAX_BADGE_TEXT_GRAPHEMES) return undefined;
  if (!VISIBLE_BADGE_CHARACTER.test(text) || UNREADABLE_BADGE_CHARACTER.test(value)) {
    return undefined;
  }
  return text;
}

function serializeDeepseekModelEntries(models: readonly DeepseekModelEntry[]): string {
  return JSON.stringify(
    models.map((model) => ({
      id: model.id,
      name: model.name ?? null,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      inputModalities: model.inputModalities,
      systemPromptUpdate: model.systemPromptUpdate,
      toolUpdate: model.toolUpdate,
      badge: model.badge
        ? {
            tone: model.badge.tone,
            text:
              typeof model.badge.text === "string"
                ? model.badge.text
                : Object.fromEntries(
                    Object.entries(model.badge.text).sort(([left], [right]) =>
                      left.localeCompare(right),
                    ),
                  ),
          }
        : null,
    })),
  );
}

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (number | string)[];
}

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemver(value: string): ParsedSemver | undefined {
  const match = SEMVER_PATTERN.exec(value.trim());
  if (!match) return undefined;
  const prereleaseText = match[4];
  const prerelease: (number | string)[] = [];
  if (prereleaseText !== undefined) {
    for (const part of prereleaseText.split(".")) {
      if (!part) return undefined;
      prerelease.push(/^\d+$/.test(part) ? Number(part) : part);
    }
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

function compareSemver(left: ParsedSemver, right: ParsedSemver): number {
  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    if (typeof leftPart === "number" && typeof rightPart === "number") {
      return leftPart < rightPart ? -1 : 1;
    }
    if (typeof leftPart === "number") return -1;
    if (typeof rightPart === "number") return 1;
    return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

function readOptionalPositiveInteger(value: unknown): number | false | undefined {
  if (value === undefined || value === null) return undefined;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : false;
}

interface DeepseekAccountWallet {
  readonly currency: string;
  readonly balance: string;
}

const DECIMAL_PATTERN = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** Platform get_user_summary 的 normal/bonus wallets → 现有金额余额模型。 */
function normalizeDeepseekAccountBalance(
  data: Record<string, unknown>,
): UsageProviderMoneyBalance | null {
  const normal = readWallets(data.normal_wallets);
  const bonus = readWallets(data.bonus_wallets);
  const primary = normal[0] ?? bonus[0];
  if (!primary) return null;
  const currency = primary.currency;
  const normalTotal = sumDecimalStrings(
    normal.filter((wallet) => wallet.currency === currency).map((wallet) => wallet.balance),
  );
  const bonusTotal = sumDecimalStrings(
    bonus.filter((wallet) => wallet.currency === currency).map((wallet) => wallet.balance),
  );
  return {
    currency,
    total: sumDecimalStrings([normalTotal, bonusTotal]),
    ...(bonusTotal !== "0" ? { granted: bonusTotal } : {}),
    ...(normalTotal !== "0" ? { toppedUp: normalTotal } : {}),
    isAvailable: true,
  };
}

function readWallets(value: unknown): DeepseekAccountWallet[] {
  if (!Array.isArray(value)) return [];
  const wallets: DeepseekAccountWallet[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const currency = readNonEmptyString(entry.currency);
    const balance = readNonEmptyString(entry.balance);
    if (!currency || !balance || !DECIMAL_PATTERN.test(balance)) continue;
    wallets.push({ currency: currency.toUpperCase(), balance });
  }
  return wallets;
}

interface ParsedDecimal {
  readonly units: bigint;
  readonly scale: number;
}

/** 金额不做浮点求和；按最大小数位转 BigInt 后相加。 */
function sumDecimalStrings(values: readonly string[]): string {
  if (values.length === 0) return "0";
  const parsed = values.map(parseDecimal);
  const scale = Math.max(...parsed.map((value) => value.scale));
  const units = parsed.reduce(
    (total, value) => total + value.units * 10n ** BigInt(scale - value.scale),
    0n,
  );
  return formatDecimalUnits(units, scale);
}

function parseDecimal(value: string): ParsedDecimal {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(value.trim());
  if (!match || (!match[2] && !match[3])) {
    throw new Error("Invalid decimal balance");
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const integer = match[2] ?? "";
  const fraction = match[3] ?? "";
  const exponent = Number.parseInt(match[4] ?? "0", 10);
  let digits = `${integer}${fraction}`.replace(/^0+(?=\d)/, "") || "0";
  let scale = fraction.length - exponent;
  if (scale < 0) {
    digits += "0".repeat(-scale);
    scale = 0;
  }
  return { units: sign * BigInt(digits), scale };
}

function formatDecimalUnits(units: bigint, scale: number): string {
  const negative = units < 0n;
  let digits = (negative ? -units : units).toString();
  if (scale > 0) {
    digits = digits.padStart(scale + 1, "0");
    digits = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
    digits = digits.replace(/0+$/, "").replace(/\.$/, "");
  }
  return `${negative ? "-" : ""}${digits || "0"}`;
}

function readProfile(value: unknown): { id?: string; name?: string } {
  if (!isRecord(value)) return {};
  const id = readNonEmptyString(value.id);
  const name =
    readNonEmptyString(value.name) ??
    readNonEmptyString(value.nickname) ??
    readNonEmptyString(value.display_name) ??
    readNonEmptyString(value.email);
  return {
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
  };
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json();
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
