/* eslint-disable max-lines -- OpenAI ChatGPT/Codex 三种登录流程共享同一 pending 与凭据刷新边界，拆开会让回调时序更难追踪。 */
import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  timingSafeEqual,
  type webcrypto,
  verify as verifySignature,
} from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { OpenaiAccountMethod } from "@zcode/shared";
import { withFileLock } from "@zcode/shared/node";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { getCredentialsFilePath } from "#src/paths.js";
import type { ICredentialService } from "../credential/credential.js";

const ISSUER = "https://auth.openai.com";
const RESOURCE = "https://api.openai.com/v1";
const TOKEN_SHARING_CLIENT_ID = "dynamic_agent_client";
const LEGACY_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const TOKEN_SHARING_SCOPE = "chatgpt.tokens.use.direct";
const LEGACY_REDIRECT_PATH = "/auth/callback";
const LEGACY_CALLBACK_PORTS = [1455, 1457] as const;
const LEGACY_PORT_ATTEMPTS = 10;
const LEGACY_PORT_RETRY_MS = 200;
const LOGIN_EXPIRES_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const REFRESH_MARGIN_MS = 60_000;
const DEVICE_VERIFICATION_URI = `${ISSUER}/codex/device`;
const HOST_ID_KEY = "openai-account:host-id";
const EXPIRED_CLIENTS_KEY = "openai-account:expired-clients";
const log = createServiceLogger("openaiAccount");

const OAUTH_SCOPES = "openid profile email offline_access";
const TOKEN_SHARING_SCOPES = `${OAUTH_SCOPES} resource.invoke ${TOKEN_SHARING_SCOPE}`;

export type OpenaiUnavailableReason = "not-authenticated" | "credential-failed";

export class OpenaiAccountError extends Error {
  readonly reason: OpenaiUnavailableReason;

  constructor(reason: OpenaiUnavailableReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OpenaiAccountError";
    this.reason = reason;
  }
}

export interface OpenaiCredential {
  readonly method: OpenaiAccountMethod;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly clientID?: string;
  readonly accountID?: string;
  readonly email?: string;
  readonly scopes?: readonly string[];
  readonly updatedAt: number;
}

export interface OpenaiAccountStatus {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: OpenaiUnavailableReason;
  readonly accountID?: string;
  readonly email?: string;
}

export interface OpenaiLoginBegin {
  readonly status: "pending";
  readonly method: OpenaiAccountMethod;
  readonly authorizeUrl?: string;
  readonly userCode?: string;
  readonly verificationUri?: string;
  readonly expiresAt: number;
  readonly intervalMs: number;
}

export type OpenaiLoginBeginResult = OpenaiLoginBegin | { readonly status: "already-connected" };

export type OpenaiLoginPollResult =
  | { readonly status: "pending"; readonly intervalMs: number }
  | {
      readonly status: "success";
      readonly method: OpenaiAccountMethod;
      readonly accountID?: string;
      readonly email?: string;
    }
  | {
      readonly status: "expired" | "denied" | "cancelled" | "error";
      readonly message?: string;
    };

export interface OpenaiAccountService {
  readonly onDidChange: (listener: () => void) => () => void;
  beginLogin(options: {
    readonly method: OpenaiAccountMethod;
    readonly force?: boolean;
  }): Promise<OpenaiLoginBeginResult>;
  pollLogin(): Promise<OpenaiLoginPollResult>;
  cancelLogin(): Promise<void>;
  getStatus(method: OpenaiAccountMethod): Promise<OpenaiAccountStatus>;
  resolveRequestAuth(options: {
    readonly method: OpenaiAccountMethod;
    readonly sessionId?: string;
  }): Promise<{ readonly apiKey: string; readonly headers: Record<string, string> }>;
  logout(method: OpenaiAccountMethod): Promise<void>;
  dispose(): void;
}

export interface OpenaiAccountServiceOptions {
  readonly credentialService: Pick<ICredentialService, "load" | "save" | "delete">;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly appVersion?: string;
}

interface TokenResponse {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly idToken?: string;
  readonly expiresIn?: number;
  readonly scope?: string;
}

interface PendingLogin {
  method: OpenaiAccountMethod;
  phase: "pending" | "exchanging" | "success" | "error" | "expired" | "cancelled" | "denied";
  message?: string;
  expiresAt: number;
  intervalMs: number;
  server?: Server;
  timer?: NodeJS.Timeout;
  callbackResponse?: ServerResponse;
  state?: string;
  verifier?: string;
  redirectUri?: string;
  nonce?: string;
  savedClientId?: string;
  deviceAuthId?: string;
  userCode?: string;
  pollInFlight?: Promise<OpenaiLoginPollResult>;
  accountID?: string;
  email?: string;
}

export function createOpenaiAccountService(
  options: OpenaiAccountServiceOptions,
): OpenaiAccountService {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  const appVersion = options.appVersion?.trim() || "unknown";
  const listeners = new Set<() => void>();
  let pending: PendingLogin | null = null;
  let disposed = false;

  const emitChange = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        log.warn(undefined, "OpenAI account change listener failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const assertNotDisposed = () => {
    if (disposed) throw new Error("OpenAI account service is disposed");
  };

  const credentialKey = (method: OpenaiAccountMethod) => `openai-account:${method}:oauth`;

  const loadCredential = async (method: OpenaiAccountMethod): Promise<OpenaiCredential | null> => {
    const raw = await options.credentialService.load(credentialKey(method));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const accessToken = readNonEmptyString(parsed.accessToken);
      const refreshToken = readNonEmptyString(parsed.refreshToken);
      const expiresAt = readPositiveNumber(parsed.expiresAt);
      const updatedAt = readPositiveNumber(parsed.updatedAt);
      if (!accessToken || !refreshToken || expiresAt === undefined || updatedAt === undefined) {
        log.warn(undefined, "OpenAI credential is incomplete; treating as signed out", { method });
        return null;
      }
      const scopes = Array.isArray(parsed.scopes)
        ? parsed.scopes.filter((value): value is string => typeof value === "string")
        : undefined;
      return {
        method,
        accessToken,
        refreshToken,
        expiresAt,
        ...(readNonEmptyString(parsed.clientID)
          ? { clientID: readNonEmptyString(parsed.clientID)! }
          : {}),
        ...(readNonEmptyString(parsed.accountID)
          ? { accountID: readNonEmptyString(parsed.accountID)! }
          : {}),
        ...(readNonEmptyString(parsed.email) ? { email: readNonEmptyString(parsed.email)! } : {}),
        ...(scopes ? { scopes } : {}),
        updatedAt,
      };
    } catch (error) {
      log.warn(undefined, "OpenAI credential JSON is invalid; treating as signed out", {
        method,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const saveCredential = async (credential: OpenaiCredential): Promise<void> => {
    await options.credentialService.save(
      credentialKey(credential.method),
      JSON.stringify(credential),
    );
  };

  const loadOrCreateHostId = async (): Promise<string> => {
    const existing = readNonEmptyString(await options.credentialService.load(HOST_ID_KEY));
    if (existing) return existing;
    const created = `urn:uuid:${randomUUID()}`;
    await options.credentialService.save(HOST_ID_KEY, created);
    return created;
  };

  const loadExpiredClients = async (): Promise<string[]> => {
    const raw = await options.credentialService.load(EXPIRED_CLIENTS_KEY);
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((value): value is string => typeof value === "string" && !!value.trim())
        : [];
    } catch {
      return [];
    }
  };

  const markExpiredClient = async (clientID: string): Promise<boolean> => {
    const current = await loadExpiredClients();
    if (current.includes(clientID)) return false;
    await options.credentialService.save(
      EXPIRED_CLIENTS_KEY,
      JSON.stringify([...current, clientID]),
    );
    return true;
  };

  const clearExpiredClient = async (clientID: string): Promise<void> => {
    const current = await loadExpiredClients();
    if (!current.includes(clientID)) return;
    await options.credentialService.save(
      EXPIRED_CLIENTS_KEY,
      JSON.stringify(current.filter((id) => id !== clientID)),
    );
  };

  const requestToken = async (
    url: string,
    params: URLSearchParams,
  ): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly payload: Record<string, unknown>;
  }> => {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": `zcodex/${appVersion}`,
      },
      body: params.toString(),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { ok: response.ok, status: response.status, payload: await readJsonObject(response) };
  };

  const postJson = async (
    url: string,
    body: Record<string, unknown>,
  ): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly payload: Record<string, unknown>;
  }> => {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": `zcodex/${appVersion}`,
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { ok: response.ok, status: response.status, payload: await readJsonObject(response) };
  };

  const parseTokenResponse = (payload: Record<string, unknown>): TokenResponse => {
    const accessToken = readNonEmptyString(payload.access_token);
    const refreshToken = readNonEmptyString(payload.refresh_token);
    const expiresIn = readPositiveNumber(payload.expires_in);
    if (!accessToken || !refreshToken) {
      throw new OpenaiAccountError(
        "credential-failed",
        "OpenAI sign-in returned invalid credentials. Sign in again.",
      );
    }
    return {
      accessToken,
      refreshToken,
      ...(readNonEmptyString(payload.id_token)
        ? { idToken: readNonEmptyString(payload.id_token)! }
        : {}),
      ...(expiresIn === undefined ? {} : { expiresIn }),
      ...(readNonEmptyString(payload.scope) ? { scope: payload.scope as string } : {}),
    };
  };

  const refreshCredential = async (credential: OpenaiCredential): Promise<OpenaiCredential> => {
    if (credential.method === "chatgpt-token-sharing") {
      if (!credential.clientID) {
        throw new OpenaiAccountError(
          "credential-failed",
          "This ChatGPT connection has no registered client ID. Connect again.",
        );
      }
      const result = await requestToken(
        `${ISSUER}/api/accounts/oauth/token`,
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: credential.clientID,
          refresh_token: credential.refreshToken,
          resource: RESOURCE,
        }),
      );
      if (!result.ok) {
        if (result.status === 400 && readNonEmptyString(result.payload.error) === "invalid_grant") {
          // 不删除客户端元数据：重新登录时才能复用同一 client_id 重连原账号。
          if (await markExpiredClient(credential.clientID)) emitChange();
          throw new OpenaiAccountError(
            "not-authenticated",
            "This ChatGPT sign-in has expired or was revoked. Connect again.",
          );
        }
        throw new OpenaiAccountError(
          "credential-failed",
          `ChatGPT token refresh failed (HTTP ${result.status}).`,
        );
      }
      const tokens = parseTokenResponse(result.payload);
      const next: OpenaiCredential = {
        ...credential,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: now() + (tokens.expiresIn ?? 3600) * 1000,
        ...(tokens.scope
          ? { scopes: tokens.scope.split(/\s+/).filter(Boolean) }
          : credential.scopes
            ? { scopes: credential.scopes }
            : {}),
        updatedAt: now(),
      };
      await saveCredential(next);
      return next;
    }

    const result = await requestToken(
      `${ISSUER}/oauth/token`,
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: credential.refreshToken,
        client_id: LEGACY_CLIENT_ID,
      }),
    );
    if (!result.ok) {
      if (result.status === 400 && readNonEmptyString(result.payload.error) === "invalid_grant") {
        await options.credentialService.delete(credentialKey(credential.method));
        emitChange();
        throw new OpenaiAccountError(
          "not-authenticated",
          "Codex sign-in has expired or was revoked. Sign in again.",
        );
      }
      throw new OpenaiAccountError(
        "credential-failed",
        `Codex token refresh failed (HTTP ${result.status}).`,
      );
    }
    const tokens = parseTokenResponse(result.payload);
    const accountID =
      extractAccountId(tokens.idToken) ??
      extractAccountId(tokens.accessToken) ??
      credential.accountID;
    const next: OpenaiCredential = {
      ...credential,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: now() + (tokens.expiresIn ?? 3600) * 1000,
      ...(accountID ? { accountID } : {}),
      updatedAt: now(),
    };
    await saveCredential(next);
    return next;
  };

  const ensureCredential = async (method: OpenaiAccountMethod): Promise<OpenaiCredential> => {
    const current = await loadCredential(method);
    if (!current) {
      throw new OpenaiAccountError(
        "not-authenticated",
        "OpenAI account is not signed in. Sign in in Model Settings.",
      );
    }
    if (current.expiresAt > now() + REFRESH_MARGIN_MS) return current;
    return withFileLock(
      `${getCredentialsFilePath()}.openai-account-refresh-${method}`,
      async () => {
        const latest = await loadCredential(method);
        if (!latest) {
          throw new OpenaiAccountError(
            "not-authenticated",
            "OpenAI account is not signed in. Sign in in Model Settings.",
          );
        }
        if (latest.expiresAt > now() + REFRESH_MARGIN_MS) return latest;
        return refreshCredential(latest);
      },
    );
  };

  const closeServer = async (server: Server): Promise<void> => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  };

  const clearPending = async (): Promise<void> => {
    const current = pending;
    pending = null;
    if (!current) return;
    if (current.timer) clearTimeout(current.timer);
    if (current.callbackResponse) {
      try {
        current.callbackResponse.writeHead(410, { "cache-control": "no-store" }).end();
      } catch {
        // 回调连接可能已断开。
      }
      current.callbackResponse = undefined;
    }
    if (current.server) await closeServer(current.server);
  };

  const respondCallback = async (
    current: PendingLogin,
    status: number,
    body: string,
    headers: Record<string, string> = {},
  ): Promise<void> => {
    const response = current.callbackResponse;
    current.callbackResponse = undefined;
    if (!response) return;
    await new Promise<void>((resolve) => {
      response.once("finish", resolve);
      response.once("close", resolve);
      response.writeHead(status, {
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
        ...headers,
      });
      response.end(body);
    });
  };

  const failBrowserLogin = async (
    current: PendingLogin,
    status: "error" | "denied" | "expired" | "cancelled",
    message: string,
    httpStatus: number,
  ): Promise<void> => {
    if (pending !== current) return;
    current.phase = status;
    current.message = message;
    if (current.timer) clearTimeout(current.timer);
    await respondCallback(
      current,
      httpStatus,
      callbackPage("error", "OpenAI sign-in failed", message),
    );
    if (current.server) await closeServer(current.server);
    log.warn(undefined, "OpenAI sign-in failed", { method: current.method, status });
  };

  const exchangeTokenSharing = async (
    current: PendingLogin,
    code: string,
    returnedClientID: string | undefined,
  ): Promise<void> => {
    try {
      current.phase = "exchanging";
      if (current.savedClientId && returnedClientID && returnedClientID !== current.savedClientId) {
        throw new OpenaiAccountError(
          "credential-failed",
          "ChatGPT returned a different client than this connection. Connect again.",
        );
      }
      const clientID = current.savedClientId ?? returnedClientID;
      if (!clientID) {
        throw new OpenaiAccountError(
          "credential-failed",
          "ChatGPT sign-in did not return a client ID. Connect again.",
        );
      }
      const result = await requestToken(
        `${ISSUER}/api/accounts/oauth/token`,
        new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientID,
          code,
          code_verifier: current.verifier!,
          redirect_uri: current.redirectUri!,
          resource: RESOURCE,
        }),
      );
      if (!result.ok) {
        throw new OpenaiAccountError(
          "credential-failed",
          `ChatGPT sign-in exchange failed (HTTP ${result.status}).`,
        );
      }
      const tokens = parseTokenResponse(result.payload);
      const scopes = tokens.scope?.split(/\s+/).filter(Boolean) ?? [];
      if (!scopes.includes(TOKEN_SHARING_SCOPE)) {
        throw new OpenaiAccountError(
          "credential-failed",
          "ChatGPT sign-in finished without token sharing. Sign in again and allow token sharing, or connect OpenAI with an API key.",
        );
      }
      if (!tokens.idToken) {
        throw new OpenaiAccountError(
          "credential-failed",
          "ChatGPT sign-in did not return an ID token.",
        );
      }
      const email = await verifyIdToken(tokens.idToken, clientID, current.nonce!, {
        fetchImpl,
        now,
      });
      if (pending !== current) return;
      await clearExpiredClient(clientID);
      await saveCredential({
        method: "chatgpt-token-sharing",
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: now() + (tokens.expiresIn ?? 3600) * 1000,
        clientID,
        ...(email ? { email } : {}),
        scopes,
        updatedAt: now(),
      });
      current.phase = "success";
      current.email = email;
      if (current.timer) clearTimeout(current.timer);
      emitChange();
      log.info(undefined, "OpenAI ChatGPT sign-in completed", { method: current.method });
      await respondCallback(
        current,
        200,
        callbackPage(
          "success",
          "ChatGPT connected",
          "OpenAI is now connected. You can close this window.",
        ),
      );
      if (current.server) await closeServer(current.server);
    } catch (error) {
      if (pending !== current) return;
      const message =
        error instanceof OpenaiAccountError
          ? error.message
          : "OpenAI sign-in failed. Close this page and try again.";
      current.phase = "error";
      current.message = message;
      if (current.timer) clearTimeout(current.timer);
      log.warn(undefined, "OpenAI ChatGPT sign-in exchange failed", {
        method: current.method,
        error: error instanceof Error ? error.message : String(error),
      });
      await respondCallback(current, 400, callbackPage("error", "ChatGPT sign-in failed", message));
      if (current.server) await closeServer(current.server);
    }
  };

  const exchangeLegacyBrowser = async (current: PendingLogin, code: string): Promise<void> => {
    try {
      current.phase = "exchanging";
      const result = await requestToken(
        `${ISSUER}/oauth/token`,
        new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: current.redirectUri!,
          client_id: LEGACY_CLIENT_ID,
          code_verifier: current.verifier!,
        }),
      );
      if (!result.ok) {
        throw new OpenaiAccountError(
          "credential-failed",
          `Codex sign-in exchange failed (HTTP ${result.status}).`,
        );
      }
      const tokens = parseTokenResponse(result.payload);
      const accountID = extractAccountId(tokens.idToken) ?? extractAccountId(tokens.accessToken);
      if (pending !== current) return;
      await saveCredential({
        method: "chatgpt-browser",
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: now() + (tokens.expiresIn ?? 3600) * 1000,
        ...(accountID ? { accountID } : {}),
        updatedAt: now(),
      });
      current.phase = "success";
      current.accountID = accountID;
      if (current.timer) clearTimeout(current.timer);
      emitChange();
      log.info(undefined, "OpenAI Codex browser sign-in completed", {
        method: current.method,
        accountID: accountID ?? null,
      });
      await respondCallback(
        current,
        200,
        callbackPage(
          "success",
          "Codex connected",
          "OpenAI Codex is now connected. You can close this window.",
        ),
      );
      if (current.server) await closeServer(current.server);
    } catch (error) {
      if (pending !== current) return;
      const message =
        error instanceof OpenaiAccountError
          ? error.message
          : "Codex sign-in failed. Close this page and try again.";
      current.phase = "error";
      current.message = message;
      if (current.timer) clearTimeout(current.timer);
      log.warn(undefined, "OpenAI Codex browser sign-in exchange failed", {
        method: current.method,
        error: error instanceof Error ? error.message : String(error),
      });
      await respondCallback(current, 400, callbackPage("error", "Codex sign-in failed", message));
      if (current.server) await closeServer(current.server);
    }
  };

  const handleBrowserCallback = async (current: PendingLogin, url: URL): Promise<void> => {
    const error = url.searchParams.get("error_description") ?? url.searchParams.get("error");
    if (error) {
      const stateMatches = stateEquals(url.searchParams.get("state"), current.state!);
      const denied = stateMatches && url.searchParams.get("error") === "access_denied";
      await failBrowserLogin(
        current,
        denied ? "denied" : "error",
        denied ? "OpenAI sign-in was cancelled." : error,
        400,
      );
      return;
    }
    const codes = url.searchParams.getAll("code");
    const states = url.searchParams.getAll("state");
    if (codes.length !== 1 || states.length !== 1 || !stateEquals(states[0]!, current.state!)) {
      await failBrowserLogin(
        current,
        "error",
        "Invalid OAuth state or missing authorization code.",
        400,
      );
      return;
    }
    const code = codes[0]!.trim();
    if (!code) {
      await failBrowserLogin(current, "error", "Missing authorization code.", 400);
      return;
    }
    if (current.method === "chatgpt-token-sharing") {
      await exchangeTokenSharing(current, code, url.searchParams.get("client_id") ?? undefined);
      return;
    }
    await exchangeLegacyBrowser(current, code);
  };

  const startBrowserLogin = async (
    method: "chatgpt-token-sharing" | "chatgpt-browser",
  ): Promise<OpenaiLoginBegin> => {
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const nonce =
      method === "chatgpt-token-sharing" ? randomBytes(32).toString("base64url") : undefined;
    const loopback =
      method === "chatgpt-token-sharing"
        ? await startEphemeralLoopback(LEGACY_REDIRECT_PATH)
        : await startLegacyLoopback(LEGACY_REDIRECT_PATH);
    const expiresAt = now() + LOGIN_EXPIRES_MS;
    const current: PendingLogin = {
      method,
      phase: "pending",
      expiresAt,
      intervalMs: 1_000,
      server: loopback.server,
      state,
      verifier,
      redirectUri: loopback.redirectUri,
      ...(nonce ? { nonce } : {}),
    };
    pending = current;
    current.timer = setTimeout(() => {
      if (pending !== current || current.phase !== "pending") return;
      void failBrowserLogin(
        current,
        "expired",
        "OpenAI sign-in expired. Start sign-in again.",
        200,
      );
    }, LOGIN_EXPIRES_MS);
    try {
      let authorizeUrl: string;
      if (method === "chatgpt-token-sharing") {
        const hostID = await loadOrCreateHostId();
        const active = await loadCredential(method);
        const expired = await loadExpiredClients();
        const savedID =
          active?.clientID && expired.includes(active.clientID) ? active.clientID : undefined;
        current.savedClientId = savedID;
        authorizeUrl = buildTokenSharingAuthorizeUrl({
          redirectUri: loopback.redirectUri,
          state,
          nonce: nonce!,
          challenge,
          savedClientId: savedID,
          hostID,
          ...(savedID && active?.email ? { loginHint: active.email } : {}),
        });
      } else {
        authorizeUrl = buildLegacyAuthorizeUrl({
          redirectUri: loopback.redirectUri,
          state,
          challenge,
        });
      }
      log.info(undefined, "OpenAI sign-in started", { method, expiresAt });
      return {
        status: "pending",
        method,
        authorizeUrl,
        expiresAt,
        intervalMs: current.intervalMs,
      };
    } catch (error) {
      pending = null;
      if (current.timer) clearTimeout(current.timer);
      await closeServer(loopback.server);
      throw error;
    }
  };

  const startEphemeralLoopback = async (callbackPath: string) => {
    const server = createServer((request, response) => {
      handleLoopbackRequest(server, request, response, callbackPath);
    });
    await listenOnce(server, 0, "127.0.0.1");
    const address = server.address() as AddressInfo | null;
    if (!address) {
      await closeServer(server);
      throw new OpenaiAccountError("credential-failed", "Unable to start loopback callback.");
    }
    return {
      server,
      port: address.port,
      redirectUri: `http://127.0.0.1:${address.port}${callbackPath}`,
    };
  };

  const startLegacyLoopback = async (callbackPath: string) => {
    const server = createServer((request, response) => {
      handleLoopbackRequest(server, request, response, callbackPath);
    });
    let port: number | undefined;
    for (const candidate of LEGACY_CALLBACK_PORTS) {
      try {
        await bindWithRetry(
          server,
          candidate,
          "localhost",
          LEGACY_PORT_ATTEMPTS,
          candidate === LEGACY_CALLBACK_PORTS[0],
        );
        port = candidate;
        break;
      } catch (error) {
        if (!isAddressInUse(error)) {
          await closeServer(server);
          throw error;
        }
      }
    }
    if (port === undefined) {
      await closeServer(server);
      throw new OpenaiAccountError(
        "credential-failed",
        `OpenAI browser login needs local port ${LEGACY_CALLBACK_PORTS.join(" or ")}, but both are already in use. Stop the processes using those ports or choose Codex device code, then try again.`,
      );
    }
    return {
      server,
      port,
      redirectUri: `http://localhost:${port}${callbackPath}`,
    };
  };

  const handleLoopbackRequest = (
    server: Server,
    request: IncomingMessage,
    response: ServerResponse,
    callbackPath: string,
  ): void => {
    const address = server.address() as AddressInfo | null;
    const expectedHosts =
      address === null ? [] : [`127.0.0.1:${address.port}`, `localhost:${address.port}`];
    const host = request.headers.host?.trim();
    if (!host || !expectedHosts.includes(host)) {
      response.writeHead(400, { "cache-control": "no-store" }).end();
      return;
    }
    if (request.method !== "GET") {
      response.writeHead(405, { "cache-control": "no-store" }).end();
      return;
    }
    const url = URL.parse(request.url ?? "/", `http://${host}`);
    if (!url || url.pathname !== callbackPath) {
      response.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    const current = pending;
    if (
      !current ||
      (current.method !== "chatgpt-token-sharing" && current.method !== "chatgpt-browser")
    ) {
      response.writeHead(410, { "cache-control": "no-store" }).end();
      return;
    }
    if (current.callbackResponse) {
      response.writeHead(410, { "cache-control": "no-store" }).end();
      return;
    }
    current.callbackResponse = response;
    if (current.phase !== "pending") {
      void respondCallback(
        current,
        410,
        callbackPage("error", "Sign-in expired", "Start sign-in again."),
      );
      return;
    }
    void handleBrowserCallback(current, url);
  };

  const startHeadlessLogin = async (): Promise<OpenaiLoginBegin> => {
    const result = await postJson(`${ISSUER}/api/accounts/deviceauth/usercode`, {
      client_id: LEGACY_CLIENT_ID,
    });
    if (!result.ok) {
      throw new OpenaiAccountError(
        "credential-failed",
        `Codex device sign-in request failed (HTTP ${result.status}). Retry sign-in.`,
      );
    }
    const deviceAuthId = readNonEmptyString(result.payload.device_auth_id);
    const userCode = readNonEmptyString(result.payload.user_code);
    if (!deviceAuthId || !userCode) {
      throw new OpenaiAccountError(
        "credential-failed",
        "Codex device sign-in returned an invalid response.",
      );
    }
    const intervalSeconds = readPositiveNumber(result.payload.interval) ?? 5;
    const lifetimeSeconds =
      readPositiveNumber(result.payload.expires_in) ?? LOGIN_EXPIRES_MS / 1000;
    const expiresAt = now() + Math.max(1, Math.floor(lifetimeSeconds * 1000));
    const intervalMs = Math.max(1_000, Math.floor(intervalSeconds * 1000)) + 3_000;
    pending = {
      method: "chatgpt-headless",
      phase: "pending",
      expiresAt,
      intervalMs,
      deviceAuthId,
      userCode,
    };
    log.info(undefined, "OpenAI Codex device sign-in started", { expiresAt });
    return {
      status: "pending",
      method: "chatgpt-headless",
      userCode,
      verificationUri: DEVICE_VERIFICATION_URI,
      expiresAt,
      intervalMs,
    };
  };

  const beginLogin = async (beginOptions: {
    readonly method: OpenaiAccountMethod;
    readonly force?: boolean;
  }): Promise<OpenaiLoginBeginResult> => {
    assertNotDisposed();
    const { method } = beginOptions;
    if (!OPENAI_METHODS.has(method)) {
      throw new OpenaiAccountError("credential-failed", "Unsupported OpenAI sign-in method.");
    }
    if (!beginOptions.force) {
      const status = await getStatus(method);
      if (status.connected) return { status: "already-connected" };
    }
    await clearPending();
    if (method === "chatgpt-headless") {
      return startHeadlessLogin();
    }
    return startBrowserLogin(method);
  };

  const pollHeadless = async (current: PendingLogin): Promise<OpenaiLoginPollResult> => {
    if (now() >= current.expiresAt) {
      current.phase = "expired";
      current.message = "Codex sign-in code expired. Start sign-in again.";
      return { status: "expired", message: current.message };
    }
    const result = await postJson(`${ISSUER}/api/accounts/deviceauth/token`, {
      device_auth_id: current.deviceAuthId,
      user_code: current.userCode,
    });
    if (result.ok) {
      const code = readNonEmptyString(result.payload.authorization_code);
      const verifier = readNonEmptyString(result.payload.code_verifier);
      if (!code || !verifier) {
        current.phase = "error";
        current.message = "Codex device sign-in returned invalid credentials.";
        return { status: "error", message: current.message };
      }
      const tokenResult = await requestToken(
        `${ISSUER}/oauth/token`,
        new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: `${ISSUER}/deviceauth/callback`,
          client_id: LEGACY_CLIENT_ID,
          code_verifier: verifier,
        }),
      );
      if (!tokenResult.ok) {
        current.phase = "error";
        current.message = `Codex sign-in exchange failed (HTTP ${tokenResult.status}).`;
        return { status: "error", message: current.message };
      }
      const tokens = parseTokenResponse(tokenResult.payload);
      const accountID = extractAccountId(tokens.idToken) ?? extractAccountId(tokens.accessToken);
      await saveCredential({
        method: "chatgpt-headless",
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: now() + (tokens.expiresIn ?? 3600) * 1000,
        ...(accountID ? { accountID } : {}),
        updatedAt: now(),
      });
      current.phase = "success";
      current.accountID = accountID;
      emitChange();
      log.info(undefined, "OpenAI Codex device sign-in completed", {
        accountID: accountID ?? null,
      });
      return {
        status: "success",
        method: "chatgpt-headless",
        ...(accountID ? { accountID } : {}),
      };
    }
    if (result.status === 403 || result.status === 404) {
      return { status: "pending", intervalMs: current.intervalMs };
    }
    const message =
      readNonEmptyString(result.payload.error_description) ??
      readNonEmptyString(result.payload.error) ??
      `Codex device sign-in failed (HTTP ${result.status}).`;
    current.phase = "error";
    current.message = message;
    return { status: "error", message };
  };

  const pollLogin = async (): Promise<OpenaiLoginPollResult> => {
    assertNotDisposed();
    const current = pending;
    if (!current) {
      return { status: "error", message: "OpenAI sign-in is not in progress." };
    }
    if (current.method === "chatgpt-headless" && current.phase === "pending") {
      if (current.pollInFlight) return current.pollInFlight;
      const inFlight = pollHeadless(current).catch((error) => {
        current.phase = "error";
        current.message = error instanceof Error ? error.message : "Codex device sign-in failed.";
        return { status: "error" as const, message: current.message };
      });
      current.pollInFlight = inFlight;
      try {
        return await inFlight;
      } finally {
        if (pending === current) current.pollInFlight = undefined;
      }
    }
    switch (current.phase) {
      case "pending":
      case "exchanging":
        return { status: "pending", intervalMs: current.intervalMs };
      case "success":
        return {
          status: "success",
          method: current.method,
          ...(current.accountID ? { accountID: current.accountID } : {}),
          ...(current.email ? { email: current.email } : {}),
        };
      case "expired":
        return { status: "expired", ...(current.message ? { message: current.message } : {}) };
      case "cancelled":
        return { status: "cancelled", ...(current.message ? { message: current.message } : {}) };
      case "denied":
        return { status: "denied", ...(current.message ? { message: current.message } : {}) };
      case "error":
        return { status: "error", ...(current.message ? { message: current.message } : {}) };
    }
  };

  const cancelLogin = async (): Promise<void> => {
    const current = pending;
    if (!current) return;
    if (current.phase === "pending" || current.phase === "exchanging") {
      current.phase = "cancelled";
      current.message = "OpenAI sign-in was cancelled.";
    }
    await clearPending();
  };

  const getStatus = async (method: OpenaiAccountMethod): Promise<OpenaiAccountStatus> => {
    assertNotDisposed();
    const credential = await loadCredential(method);
    if (!credential) {
      return {
        connected: false,
        availability: "unavailable",
        unavailableReason: "not-authenticated",
      };
    }
    try {
      const current = await ensureCredential(method);
      return {
        connected: true,
        availability: "available",
        ...(current.accountID ? { accountID: current.accountID } : {}),
        ...(current.email ? { email: current.email } : {}),
      };
    } catch (error) {
      return {
        connected: false,
        availability: "unavailable",
        unavailableReason: error instanceof OpenaiAccountError ? error.reason : "credential-failed",
      };
    }
  };

  const resolveRequestAuth = async (input: {
    readonly method: OpenaiAccountMethod;
    readonly sessionId?: string;
  }): Promise<{ readonly apiKey: string; readonly headers: Record<string, string> }> => {
    assertNotDisposed();
    const credential = await ensureCredential(input.method);
    const headers: Record<string, string> = {};
    const sessionId = input.sessionId?.trim();
    if (sessionId) {
      if (input.method === "chatgpt-token-sharing") {
        headers["session-id"] = sessionId;
        headers["thread-id"] = sessionId;
        headers["x-client-request-id"] = sessionId;
      } else {
        headers["session-id"] = sessionId;
      }
    }
    if (input.method !== "chatgpt-token-sharing" && credential.accountID) {
      headers["chatgpt-account-id"] = credential.accountID;
    }
    return { apiKey: credential.accessToken, headers };
  };

  const logout = async (method: OpenaiAccountMethod): Promise<void> => {
    assertNotDisposed();
    if (pending?.method === method) await clearPending();
    const credential = await loadCredential(method);
    if (credential && method === "chatgpt-token-sharing" && credential.clientID) {
      try {
        await fetchImpl(`${ISSUER}/api/accounts/oauth/revoke`, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": `zcodex/${appVersion}`,
          },
          body: new URLSearchParams({
            token: credential.refreshToken,
            token_type_hint: "refresh_token",
            client_id: credential.clientID,
          }).toString(),
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
      } catch (error) {
        log.warn(undefined, "OpenAI token revocation failed", {
          method,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (credential?.clientID) await clearExpiredClient(credential.clientID);
    await options.credentialService.delete(credentialKey(method));
    emitChange();
  };

  return {
    onDidChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    beginLogin,
    pollLogin,
    cancelLogin,
    getStatus,
    resolveRequestAuth,
    logout,
    dispose() {
      disposed = true;
      const current = pending;
      pending = null;
      if (!current) return;
      if (current.timer) clearTimeout(current.timer);
      if (current.server) {
        current.server.close();
        current.server.closeAllConnections?.();
      }
      listeners.clear();
    },
  };
}

const OPENAI_METHODS: ReadonlySet<string> = new Set([
  "chatgpt-token-sharing",
  "chatgpt-browser",
  "chatgpt-headless",
]);

function buildTokenSharingAuthorizeUrl(input: {
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  readonly challenge: string;
  readonly savedClientId?: string;
  readonly hostID: string;
  readonly loginHint?: string;
}): string {
  const params = new URLSearchParams({
    client_id: input.savedClientId ?? TOKEN_SHARING_CLIENT_ID,
    ...(input.savedClientId ? {} : { agent_name_hint: "ZCodex" }),
    ext_agent_host_id: input.hostID,
    ...(input.loginHint ? { login_hint: input.loginHint } : {}),
    response_type: "code",
    redirect_uri: input.redirectUri,
    scope: TOKEN_SHARING_SCOPES,
    resource: RESOURCE,
    state: input.state,
    nonce: input.nonce,
    code_challenge_method: "S256",
    code_challenge: input.challenge,
  });
  return `${ISSUER}/api/accounts/authorize?${params.toString()}`;
}

function buildLegacyAuthorizeUrl(input: {
  readonly redirectUri: string;
  readonly state: string;
  readonly challenge: string;
}): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: LEGACY_CLIENT_ID,
    redirect_uri: input.redirectUri,
    scope: OAUTH_SCOPES,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true",
    state: input.state,
    originator: "zcodex",
  });
  return `${ISSUER}/oauth/authorize?${params.toString()}`;
}

function listenOnce(server: Server, port: number, host: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

async function bindWithRetry(
  server: Server,
  port: number,
  host: string,
  attempts: number,
  cancelOccupied: boolean,
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await listenOnce(server, port, host);
      return;
    } catch (error) {
      if (!isAddressInUse(error) || attempt === attempts - 1) throw error;
      if (cancelOccupied) {
        await fetch(`http://localhost:${port}/cancel`, {
          signal: AbortSignal.timeout(2_000),
        }).catch(() => undefined);
      }
      await new Promise((resolve) => setTimeout(resolve, LEGACY_PORT_RETRY_MS));
    }
  }
}

function isAddressInUse(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EADDRINUSE"
  );
}

function extractAccountId(token: string | undefined): string | undefined {
  if (!token) return undefined;
  const part = token.split(".")[1];
  if (!part) return undefined;
  const claims = decodeJwtPart(part);
  if (!claims) return undefined;
  const direct = readNonEmptyString(claims.chatgpt_account_id);
  if (direct) return direct;
  const auth = isRecord(claims["https://api.openai.com/auth"])
    ? claims["https://api.openai.com/auth"]
    : undefined;
  const fromAuth = auth ? readNonEmptyString(auth.chatgpt_account_id) : undefined;
  if (fromAuth) return fromAuth;
  const organizations = Array.isArray(claims.organizations) ? claims.organizations : [];
  for (const organization of organizations) {
    if (!isRecord(organization)) continue;
    const id = readNonEmptyString(organization.id);
    if (id) return id;
  }
  return undefined;
}

async function verifyIdToken(
  token: string,
  clientID: string,
  nonce: string,
  context: { readonly fetchImpl: typeof globalThis.fetch; readonly now: () => number },
): Promise<string | undefined> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new OpenaiAccountError(
      "credential-failed",
      "ChatGPT sign-in returned an invalid ID token.",
    );
  }
  const header = decodeJwtPart(parts[0]!);
  const payload = decodeJwtPart(parts[1]!);
  if (!header || !payload || header.alg !== "RS256") {
    throw new OpenaiAccountError(
      "credential-failed",
      "ChatGPT sign-in returned an invalid ID token.",
    );
  }
  if (payload.iss !== ISSUER || !audienceMatches(payload.aud, clientID)) {
    throw new OpenaiAccountError(
      "credential-failed",
      "ChatGPT sign-in returned an invalid ID token.",
    );
  }
  const nowSeconds = Math.floor(context.now() / 1000);
  if (
    typeof payload.exp !== "number" ||
    payload.exp <= nowSeconds ||
    payload.nonce !== nonce ||
    typeof payload.sub !== "string" ||
    !payload.sub.trim()
  ) {
    throw new OpenaiAccountError(
      "credential-failed",
      "ChatGPT sign-in returned an invalid ID token.",
    );
  }
  const response = await context.fetchImpl(`${ISSUER}/.well-known/jwks.json`, {
    headers: { Accept: "application/json", "User-Agent": "zcodex" },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new OpenaiAccountError(
      "credential-failed",
      `ChatGPT sign-in key lookup failed (HTTP ${response.status}).`,
    );
  }
  const document = await readJsonObject(response);
  const keys = Array.isArray(document.keys)
    ? document.keys.filter((value): value is Record<string, unknown> => isRecord(value))
    : [];
  const candidates = header.kid ? keys.filter((key) => key.kid === header.kid) : keys;
  const signatureData = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2]!, "base64url");
  const verified = candidates.some((jwk) => {
    if (typeof jwk.kty !== "string") return false;
    try {
      const publicKey = createPublicKey({
        key: jwk as webcrypto.JsonWebKey,
        format: "jwk",
      });
      return verifySignature("RSA-SHA256", signatureData, publicKey, signature);
    } catch {
      return false;
    }
  });
  if (!verified) {
    throw new OpenaiAccountError(
      "credential-failed",
      "ChatGPT sign-in returned an invalid ID token.",
    );
  }
  return typeof payload.email === "string" && payload.email.trim() ? payload.email : undefined;
}

function audienceMatches(aud: unknown, clientID: string): boolean {
  if (typeof aud === "string") return aud === clientID;
  return Array.isArray(aud) && aud.some((value) => value === clientID);
}

function decodeJwtPart(part: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function stateEquals(received: string | null, expected: string): boolean {
  if (!received) return false;
  const left = Buffer.from(received);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function callbackPage(status: "success" | "error", title: string, message: string): string {
  const color = status === "success" ? "#2dba26" : "#ed4831";
  return `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title><main style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1.5rem;text-align:center"><h1 style="color:${color}">${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  const number =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json();
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}
