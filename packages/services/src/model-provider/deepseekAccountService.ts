/* eslint-disable max-lines -- DeepSeek Platform 登录、loopback 回调与 token 生命周期共享同一 pending 状态，拆开会让回调时序更难追踪。 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { release as osRelease } from "node:os";
import type { UsageProviderMoneyBalance } from "@zcode/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type { ICredentialService } from "../credential/credential.js";

const PLATFORM_ORIGIN = "https://platform.deepseek.com";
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
const STATUS_VALIDATE_TTL_MS = 60_000;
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

export interface DeepseekAccountService {
  readonly onDidChange: (listener: () => void) => () => void;
  beginLogin(options?: {
    readonly force?: boolean;
    readonly locale?: DeepseekLocale;
  }): Promise<DeepseekLoginBeginResult>;
  pollLogin(): Promise<DeepseekLoginPollResult>;
  getStatus(): Promise<DeepseekAccountStatus>;
  getBalance(): Promise<UsageProviderMoneyBalance | null>;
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
  let pending: PendingLogin | null = null;
  let lastValidatedAt = 0;
  let disposed = false;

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
    emitChange();
  };

  return {
    onDidChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    beginLogin,
    pollLogin,
    getStatus,
    getBalance,
    resolveRequestAuth,
    cancelLogin,
    logout,
    dispose() {
      disposed = true;
      if (pending) {
        if (pending.timer) clearTimeout(pending.timer);
        pending.server.close();
        pending.server.closeAllConnections?.();
        pending = null;
      }
      listeners.clear();
    },
  };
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
