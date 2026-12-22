/* eslint-disable max-lines -- Google AI Ultra 的 loopback OAuth、DPoP proof、token 刷新与 pending 状态共享同一凭据边界，拆开会让回调与刷新时序更难追踪。 */
import {
  createHash,
  randomBytes,
  timingSafeEqual,
  webcrypto as nodeWebcrypto,
  type webcrypto,
} from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { withFileLock } from "@zcode/shared/node";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { getCredentialsFilePath } from "#src/paths.js";
import type { ICredentialService } from "../credential/credential.js";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const CLIENT_ID = "680186431664-n77kagmc2shlutibutg718vdv027dpl1.apps.googleusercontent.com";
/**
 * Google Desktop OAuth 公开客户端的 client secret（RFC 8252：桌面客户端密钥不是机密）。
 * 与 opencodex 的 Google AI Ultra plan 集成保持一致，不能写进日志。
 */
const CLIENT_SECRET = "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";
const QUOTA_SCOPE = "https://www.googleapis.com/auth/generative-language.peruserquota";
const AUTH_SCOPE = `openid email profile ${QUOTA_SCOPE}`;
const CALLBACK_PATH = "/oauth2callback";
const OAUTH_CREDENTIAL_KEY = "google-ai-plan-account:oauth";
const RECONSENT_KEY = "google-ai-plan-account:reconsent";
const REQUEST_TIMEOUT_MS = 30_000;
const REVOKE_TIMEOUT_MS = 5_000;
const LOGIN_EXPIRES_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 60_000;
const DPOP_ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
const DPOP_SIGN_ALGORITHM = { name: "ECDSA", hash: "SHA-256" } as const;
const log = createServiceLogger("googleAiPlanAccount");

export type GoogleAiPlanUnavailableReason = "not-authenticated" | "credential-failed";

export class GoogleAiPlanAccountError extends Error {
  readonly reason: GoogleAiPlanUnavailableReason;

  constructor(
    reason: GoogleAiPlanUnavailableReason,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "GoogleAiPlanAccountError";
    this.reason = reason;
  }
}

export interface GoogleAiPlanDpopKey {
  readonly kty: "EC";
  readonly crv: "P-256";
  readonly x: string;
  readonly y: string;
  readonly d: string;
}

export interface GoogleAiPlanCredential {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly dpopKey: GoogleAiPlanDpopKey;
  readonly dpopNonce?: string;
  readonly email?: string;
  readonly sub: string;
  readonly updatedAt: number;
}

export interface GoogleAiPlanAccountStatus {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: GoogleAiPlanUnavailableReason;
  readonly email?: string;
}

export interface GoogleAiPlanLoginBegin {
  readonly status: "pending";
  readonly authorizeUrl: string;
  readonly expiresAt: number;
}

export type GoogleAiPlanLoginBeginResult =
  | GoogleAiPlanLoginBegin
  | { readonly status: "already-connected" };

export type GoogleAiPlanLoginPollResult =
  | { readonly status: "pending" }
  | { readonly status: "success"; readonly email?: string }
  | {
      readonly status: "expired" | "denied" | "cancelled" | "error";
      readonly message?: string;
    };

export interface GoogleAiPlanAccountService {
  readonly onDidChange: (listener: () => void) => () => void;
  beginLogin(options?: { readonly force?: boolean }): Promise<GoogleAiPlanLoginBeginResult>;
  pollLogin(): Promise<GoogleAiPlanLoginPollResult>;
  cancelLogin(): Promise<void>;
  getStatus(): Promise<GoogleAiPlanAccountStatus>;
  resolveRequestAuth(): Promise<{
    readonly apiKey: string;
    readonly headers: Record<string, string>;
  }>;
  logout(): Promise<void>;
  dispose(): void;
}

export interface GoogleAiPlanAccountServiceOptions {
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
  readonly nonce: string;
  readonly redirectUri: string;
  readonly dpopKey: GoogleAiPlanDpopKey;
  readonly expiresAt: number;
  phase: "pending" | "exchanging" | "success" | "expired" | "denied" | "cancelled" | "error";
  message?: string;
  email?: string;
  callbackReceived: boolean;
  callbackResponse?: ServerResponse;
  timer?: NodeJS.Timeout;
}

interface TokenPayload {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly expiresIn: number;
  readonly idToken?: string;
  readonly scope?: string;
}

interface TokenResponse {
  readonly status: number;
  readonly tokens?: TokenPayload;
  readonly error?: string;
  readonly nonce?: string;
  readonly serverTime?: number;
}

interface IdTokenClaims {
  readonly iss?: unknown;
  readonly aud?: unknown;
  readonly exp?: unknown;
  readonly sub?: unknown;
  readonly email?: unknown;
  readonly nonce?: unknown;
}

interface TokenProofInput {
  readonly key: GoogleAiPlanDpopKey;
  readonly jti: string;
  readonly iat?: number;
  readonly nonce?: string;
}

export function createGoogleAiPlanAccountService(
  options: GoogleAiPlanAccountServiceOptions,
): GoogleAiPlanAccountService {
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
        log.warn(undefined, "Google AI Ultra account change listener failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const assertNotDisposed = () => {
    if (disposed) throw new Error("Google AI Ultra account service is disposed");
  };

  const loadCredential = async (): Promise<GoogleAiPlanCredential | null> => {
    const raw = await options.credentialService.load(OAUTH_CREDENTIAL_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const accessToken = readNonEmptyString(parsed.accessToken);
      const refreshToken = readNonEmptyString(parsed.refreshToken);
      const expiresAt = readPositiveNumber(parsed.expiresAt);
      const updatedAt = readPositiveNumber(parsed.updatedAt);
      const sub = readNonEmptyString(parsed.sub);
      const dpopKey = parseDpopKey(parsed.dpopKey);
      if (
        !accessToken ||
        !refreshToken ||
        expiresAt === undefined ||
        updatedAt === undefined ||
        !sub ||
        !dpopKey
      ) {
        log.warn(undefined, "Google AI Ultra credential is incomplete; treating as signed out");
        return null;
      }
      const dpopNonce = readNonEmptyString(parsed.dpopNonce);
      const email = readNonEmptyString(parsed.email);
      return {
        accessToken,
        refreshToken,
        expiresAt,
        dpopKey,
        ...(dpopNonce ? { dpopNonce } : {}),
        ...(email ? { email } : {}),
        sub,
        updatedAt,
      };
    } catch (error) {
      log.warn(undefined, "Google AI Ultra credential JSON is invalid; treating as signed out", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const saveCredential = async (credential: GoogleAiPlanCredential): Promise<void> => {
    await options.credentialService.save(OAUTH_CREDENTIAL_KEY, JSON.stringify(credential));
  };

  const isReconsentRequired = async (): Promise<boolean> =>
    (await options.credentialService.load(RECONSENT_KEY)) === "true";

  const refreshCredential = async (
    credential: GoogleAiPlanCredential,
  ): Promise<GoogleAiPlanCredential> => {
    const proofState: { iat?: number; nonce?: string } = credential.dpopNonce
      ? { nonce: credential.dpopNonce }
      : {};
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: credential.refreshToken,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });
    const requestToken = async (): Promise<TokenResponse> =>
      postToken(form, {
        key: credential.dpopKey,
        jti: randomToken(24),
        ...(proofState.iat === undefined ? {} : { iat: proofState.iat }),
        ...(proofState.nonce ? { nonce: proofState.nonce } : {}),
      });
    let result = await requestToken();
    // Google 的两个 DPoP 失败形态各自可修正一次：use_dpop_nonce 换 nonce，
    // invalid_dpop_proof 用响应 Date 校正本机时钟。最多额外重试两次。
    for (let retry = 0; retry < 2; retry += 1) {
      if (result.error === "use_dpop_nonce" && result.nonce && proofState.nonce !== result.nonce) {
        proofState.nonce = result.nonce;
      } else if (
        result.error === "invalid_dpop_proof" &&
        proofState.iat === undefined &&
        result.serverTime !== undefined
      ) {
        proofState.iat = result.serverTime;
      } else {
        break;
      }
      result = await requestToken();
    }
    if (result.error === "invalid_grant" || result.error === "unauthorized_client") {
      throw new GoogleAiPlanAccountError(
        "not-authenticated",
        "Google AI Ultra sign-in expired. Sign in again in Model Settings.",
      );
    }
    if (result.status === 200 && !result.tokens) {
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        "Google token refresh returned invalid credentials. Sign in again.",
      );
    }
    if (result.status !== 200 || !result.tokens) {
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        result.error
          ? `Google token refresh failed: ${result.error}`
          : `Google token refresh failed (HTTP ${result.status}).`,
      );
    }
    const tokens = result.tokens;
    const refreshToken = tokens.refreshToken ?? credential.refreshToken;
    const dpopNonce = result.nonce ?? proofState.nonce;
    return {
      ...credential,
      accessToken: tokens.accessToken,
      refreshToken,
      expiresAt: now() + tokens.expiresIn * 1000,
      ...(dpopNonce ? { dpopNonce } : {}),
      updatedAt: now(),
    };
  };

  const ensureCredential = async (): Promise<GoogleAiPlanCredential> => {
    const current = await loadCredential();
    if (!current) {
      throw new GoogleAiPlanAccountError(
        "not-authenticated",
        "Google AI Ultra is not signed in. Sign in in Model Settings.",
      );
    }
    if (current.expiresAt > now() + REFRESH_MARGIN_MS) return current;
    return withFileLock(`${getCredentialsFilePath()}.google-ai-plan-refresh`, async () => {
      const latest = await loadCredential();
      if (!latest) {
        throw new GoogleAiPlanAccountError(
          "not-authenticated",
          "Google AI Ultra is not signed in. Sign in in Model Settings.",
        );
      }
      if (latest.expiresAt > now() + REFRESH_MARGIN_MS) return latest;
      try {
        const refreshed = await refreshCredential(latest);
        await saveCredential(refreshed);
        return refreshed;
      } catch (error) {
        if (error instanceof GoogleAiPlanAccountError && error.reason === "not-authenticated") {
          await options.credentialService.delete(OAUTH_CREDENTIAL_KEY);
          emitChange();
        }
        throw error;
      }
    });
  };

  const exchangeCode = async (
    code: string,
    current: PendingLogin,
  ): Promise<GoogleAiPlanCredential> => {
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: current.verifier,
      redirect_uri: current.redirectUri,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });
    const result = await postToken(form, {
      key: current.dpopKey,
      jti: sha256Base64Url(code),
    });
    if (result.status === 200 && !result.tokens) {
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        "Google returned invalid credentials. Sign in again.",
      );
    }
    if (result.status !== 200 || !result.tokens) {
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        result.error
          ? `Google sign-in failed: ${result.error}`
          : `Google sign-in failed (HTTP ${result.status}).`,
      );
    }
    const tokens = result.tokens;
    if (!tokens.refreshToken) {
      await options.credentialService.save(RECONSENT_KEY, "true");
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        "Google didn't return a refresh token. Sign in again to approve access.",
      );
    }
    if (!tokens.idToken) {
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        "Google didn't return the expected tokens. Sign in again.",
      );
    }
    if (!tokens.scope?.split(/\s+/).includes(QUOTA_SCOPE)) {
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        "Google didn't grant access to your plan. Sign in again and approve access.",
      );
    }
    const claims = decodeIdTokenClaims(tokens.idToken);
    if (
      !claims ||
      !isValidGoogleIssuer(claims.iss) ||
      claims.aud !== CLIENT_ID ||
      claims.nonce !== current.nonce ||
      typeof claims.exp !== "number" ||
      claims.exp * 1000 < now() - 60_000 ||
      typeof claims.sub !== "string" ||
      !claims.sub.trim()
    ) {
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        "Google returned an unexpected identity. Sign in again.",
      );
    }
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: now() + tokens.expiresIn * 1000,
      dpopKey: current.dpopKey,
      ...(readNonEmptyString(claims.email) ? { email: readNonEmptyString(claims.email)! } : {}),
      sub: claims.sub,
      updatedAt: now(),
    };
  };

  const completeLogin = async (current: PendingLogin, code: string): Promise<void> => {
    try {
      const exchanged = await exchangeCode(code, current);
      if (pending !== current) return;
      // Google 指导在首次取票后立即刷新一次，尽早验证 refresh token 与 DPoP key。
      const verified = await refreshCredential(exchanged);
      if (pending !== current) return;
      await saveCredential(verified);
      await options.credentialService.delete(RECONSENT_KEY);
      current.phase = "success";
      current.email = verified.email;
      emitChange();
      log.info(undefined, "Google AI Ultra sign-in completed", {
        email: verified.email ?? null,
      });
      await finishCallback(current, 200, callbackPage("Google sign-in complete"));
    } catch (error) {
      if (pending !== current) return;
      current.phase = "error";
      current.message =
        error instanceof Error ? error.message : "Google sign-in failed. Try again.";
      log.warn(undefined, "Google AI Ultra sign-in failed", {
        reason: error instanceof Error ? error.message : String(error),
      });
      await finishCallback(current, 400, callbackPage("Google sign-in failed"));
    } finally {
      if (current.timer) clearTimeout(current.timer);
      current.callbackResponse = undefined;
      await closeServer(current.server);
    }
  };

  const handleCallback = (current: PendingLogin, requestUrl: string): void => {
    if (current.callbackReceived) {
      respondCallback(current, 410, callbackPage("Sign-in callback already received"));
      return;
    }
    const url = new URL(requestUrl, current.redirectUri);
    if (url.pathname !== CALLBACK_PATH) {
      respondCallback(current, 404, callbackPage("Not found"));
      current.callbackResponse = undefined;
      return;
    }
    const receivedState = url.searchParams.get("state")?.trim() ?? "";
    if (!timingSafeEqualString(receivedState, current.state)) {
      // 过期标签页/预取等 stray 回调不能结束仍在等待的当前登录。
      respondCallback(current, 400, callbackPage("Invalid OAuth state"));
      current.callbackResponse = undefined;
      return;
    }
    current.callbackReceived = true;
    const errorCode = readNonEmptyString(url.searchParams.get("error"));
    if (errorCode) {
      if (current.timer) clearTimeout(current.timer);
      current.phase = errorCode === "access_denied" ? "denied" : "error";
      current.message =
        errorCode === "access_denied"
          ? "Google sign-in was cancelled."
          : "Google sign-in didn't finish. Try again.";
      void finishCallback(
        current,
        400,
        callbackPage(
          current.phase === "denied" ? "Authorization cancelled" : "Authorization failed",
        ),
      ).finally(() => {
        current.callbackResponse = undefined;
        void closeServer(current.server);
      });
      return;
    }
    const code = url.searchParams.get("code")?.trim() ?? "";
    if (!code) {
      if (current.timer) clearTimeout(current.timer);
      current.phase = "error";
      current.message = "Missing authorization code";
      void finishCallback(current, 400, callbackPage("Missing authorization code")).finally(() => {
        current.callbackResponse = undefined;
        void closeServer(current.server);
      });
      return;
    }
    current.phase = "exchanging";
    void completeLogin(current, code);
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
      if (
        !pendingCurrent ||
        pendingCurrent.phase === "success" ||
        pendingCurrent.phase === "cancelled"
      ) {
        response.writeHead(410, { "cache-control": "no-store" }).end();
        return;
      }
      if (pendingCurrent.callbackResponse) {
        response.writeHead(409, { "cache-control": "no-store" }).end();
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
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        "Unable to start Google sign-in callback listener.",
      );
    }
    const port = address.port;
    return {
      server,
      port,
      redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}`,
    };
  };

  const beginLogin = async (
    beginOptions: { readonly force?: boolean } = {},
  ): Promise<GoogleAiPlanLoginBeginResult> => {
    assertNotDisposed();
    if (!beginOptions.force) {
      const status = await getStatus();
      if (status.connected) return { status: "already-connected" };
    }
    await clearPending();
    const verifier = randomToken(32);
    const state = randomToken(32);
    const nonce = randomToken(32);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const dpopKey = await createDpopKey();
    const promptConsent = await isReconsentRequired();
    const draft: Omit<PendingLogin, "server" | "port" | "redirectUri"> = {
      state,
      verifier,
      nonce,
      dpopKey,
      expiresAt: now() + LOGIN_EXPIRES_MS,
      phase: "pending",
      callbackReceived: false,
    };
    const loopback = await startLoopbackServer();
    const expiresAt = draft.expiresAt;
    const current: PendingLogin = {
      ...draft,
      ...loopback,
      expiresAt,
    };
    pending = current;
    const url = new URL(AUTH_URL);
    url.searchParams.set("client_id", CLIENT_ID);
    url.searchParams.set("redirect_uri", loopback.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", AUTH_SCOPE);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    if (promptConsent) url.searchParams.set("prompt", "consent");
    current.timer = setTimeout(
      () => {
        if (pending !== current || current.phase !== "pending") return;
        current.phase = "expired";
        current.message = "Google sign-in expired. Start sign-in again.";
        void finishCallback(current, 410, callbackPage("Google sign-in expired")).then(async () => {
          current.callbackResponse = undefined;
          await closeServer(current.server);
        });
      },
      Math.max(1, LOGIN_EXPIRES_MS),
    );
    current.timer.unref?.();
    log.info(undefined, "Google AI Ultra sign-in started", { expiresAt });
    return { status: "pending", authorizeUrl: url.toString(), expiresAt };
  };

  const pollLogin = async (): Promise<GoogleAiPlanLoginPollResult> => {
    assertNotDisposed();
    const current = pending;
    if (!current) {
      return (await loadCredential())
        ? { status: "success" }
        : { status: "error", message: "Google sign-in is not in progress." };
    }
    switch (current.phase) {
      case "pending":
      case "exchanging":
        return { status: "pending" };
      case "success":
        return { status: "success", ...(current.email ? { email: current.email } : {}) };
      case "expired":
      case "denied":
      case "cancelled":
      case "error":
        return {
          status: current.phase,
          ...(current.message ? { message: current.message } : {}),
        };
    }
  };

  const getStatus = async (): Promise<GoogleAiPlanAccountStatus> => {
    assertNotDisposed();
    try {
      const credential = await ensureCredential();
      return {
        connected: true,
        availability: "available",
        ...(credential.email ? { email: credential.email } : {}),
      };
    } catch (error) {
      return {
        connected: false,
        availability: "unavailable",
        unavailableReason:
          error instanceof GoogleAiPlanAccountError ? error.reason : "credential-failed",
      };
    }
  };

  const resolveRequestAuth = async (): Promise<{
    readonly apiKey: string;
    readonly headers: Record<string, string>;
  }> => {
    assertNotDisposed();
    const credential = await ensureCredential();
    return {
      apiKey: credential.accessToken,
      headers: {
        "User-Agent": `zcodex/${appVersion}`,
      },
    };
  };

  const cancelLogin = async (): Promise<void> => {
    const current = pending;
    if (!current) return;
    if (current.phase === "pending" || current.phase === "exchanging") {
      current.phase = "cancelled";
      current.message = "Google sign-in was cancelled.";
    }
    if (current.timer) clearTimeout(current.timer);
    await finishCallback(current, 410, callbackPage("Google sign-in cancelled"));
    current.callbackResponse = undefined;
    await closeServer(current.server);
    if (pending === current) pending = null;
  };

  const logout = async (): Promise<void> => {
    assertNotDisposed();
    const current = pending;
    pending = null;
    if (current) {
      if (current.timer) clearTimeout(current.timer);
      await closeServer(current.server);
    }
    const credential = await loadCredential();
    if (credential) {
      try {
        const response = await fetchImpl(REVOKE_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": `zcodex/${appVersion}`,
          },
          body: new URLSearchParams({ token: credential.refreshToken }).toString(),
          redirect: "error",
          signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
        });
        if (!response.ok) {
          log.warn(undefined, "Google AI Ultra token revoke failed", {
            status: response.status,
          });
        }
      } catch (error) {
        log.warn(undefined, "Google AI Ultra token revoke request failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await options.credentialService.delete(OAUTH_CREDENTIAL_KEY);
    await options.credentialService.delete(RECONSENT_KEY);
    emitChange();
  };

  const clearPending = async (): Promise<void> => {
    const current = pending;
    if (!current) return;
    pending = null;
    if (current.timer) clearTimeout(current.timer);
    await finishCallback(current, 410, callbackPage("Google sign-in replaced"));
    current.callbackResponse = undefined;
    await closeServer(current.server);
  };

  const postToken = async (
    form: URLSearchParams,
    proof: TokenProofInput,
  ): Promise<TokenResponse> => {
    const dpop = await createDpopProof(TOKEN_URL, proof, now());
    try {
      const response = await fetchImpl(TOKEN_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
          DPoP: dpop,
          "User-Agent": `zcodex/${appVersion}`,
        },
        body: form.toString(),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const payload = await readJsonObject(response);
      const nonce = response.headers.get("dpop-nonce")?.trim() || undefined;
      const serverTime = parseServerTime(response.headers.get("date"));
      return {
        status: response.status,
        ...(response.status === 200 ? { tokens: parseTokenPayload(payload) } : {}),
        ...(readNonEmptyString(payload.error) ? { error: readNonEmptyString(payload.error)! } : {}),
        ...(nonce ? { nonce } : {}),
        ...(serverTime !== undefined ? { serverTime } : {}),
      };
    } catch (error) {
      throw new GoogleAiPlanAccountError(
        "credential-failed",
        "Couldn't reach Google. Check your connection and try again.",
        { cause: error },
      );
    }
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
      if (current) {
        if (current.timer) clearTimeout(current.timer);
        current.server.close();
        current.server.closeAllConnections?.();
      }
      listeners.clear();
    },
  };
}

async function createDpopKey(): Promise<GoogleAiPlanDpopKey> {
  const pair = await nodeWebcrypto.subtle.generateKey(DPOP_ALGORITHM, true, ["sign", "verify"]);
  const jwk = await nodeWebcrypto.subtle.exportKey("jwk", pair.privateKey);
  if (
    jwk.kty !== "EC" ||
    jwk.crv !== "P-256" ||
    typeof jwk.x !== "string" ||
    typeof jwk.y !== "string" ||
    typeof jwk.d !== "string"
  ) {
    throw new GoogleAiPlanAccountError(
      "credential-failed",
      "Unable to create Google sign-in device key.",
    );
  }
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d };
}

async function createDpopProof(
  url: string,
  proof: TokenProofInput,
  nowMs: number,
): Promise<string> {
  const target = new URL(url);
  const jwk = { kty: proof.key.kty, crv: proof.key.crv, x: proof.key.x, y: proof.key.y };
  const header = base64UrlJson({ typ: "dpop+jwt", alg: "ES256", jwk });
  const payload = base64UrlJson({
    jti: proof.jti,
    htm: "POST",
    htu: `${target.origin}${target.pathname}`,
    iat: proof.iat ?? Math.floor(nowMs / 1000),
    ...(proof.nonce ? { nonce: proof.nonce } : {}),
  });
  const signing = `${header}.${payload}`;
  const key = await nodeWebcrypto.subtle.importKey(
    "jwk",
    proof.key as unknown as webcrypto.JsonWebKey,
    DPOP_ALGORITHM,
    false,
    ["sign"],
  );
  const signature = await nodeWebcrypto.subtle.sign(
    DPOP_SIGN_ALGORITHM,
    key,
    new TextEncoder().encode(signing),
  );
  return `${signing}.${Buffer.from(signature).toString("base64url")}`;
}

function parseTokenPayload(payload: Record<string, unknown>): TokenPayload | undefined {
  const accessToken = readNonEmptyString(payload.access_token);
  const expiresIn = readPositiveNumber(payload.expires_in);
  if (!accessToken || expiresIn === undefined) return undefined;
  const refreshToken = readNonEmptyString(payload.refresh_token);
  const idToken = readNonEmptyString(payload.id_token);
  const scope = readNonEmptyString(payload.scope);
  return {
    accessToken,
    expiresIn,
    ...(refreshToken ? { refreshToken } : {}),
    ...(idToken ? { idToken } : {}),
    ...(scope ? { scope } : {}),
  };
}

function decodeIdTokenClaims(idToken: string): IdTokenClaims | undefined {
  const parts = idToken.split(".");
  if (parts.length < 2 || !parts[1]) return undefined;
  try {
    const decoded = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as unknown;
    return isRecord(decoded) ? (decoded as IdTokenClaims) : undefined;
  } catch {
    return undefined;
  }
}

function isValidGoogleIssuer(iss: unknown): boolean {
  return iss === "https://accounts.google.com" || iss === "accounts.google.com";
}

function parseDpopKey(value: unknown): GoogleAiPlanDpopKey | undefined {
  if (!isRecord(value)) return undefined;
  if (
    value.kty !== "EC" ||
    value.crv !== "P-256" ||
    typeof value.x !== "string" ||
    typeof value.y !== "string" ||
    typeof value.d !== "string"
  ) {
    return undefined;
  }
  return { kty: "EC", crv: "P-256", x: value.x, y: value.y, d: value.d };
}

function parseServerTime(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : Math.floor(parsed / 1000);
}

function callbackPage(title: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><p>${title}. You can return to ZCodex.</p>`;
}

function respondCallback(current: PendingLogin, status: number, html: string): void {
  const response = current.callbackResponse;
  if (!response || response.writableEnded) return;
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(html);
}

function finishCallback(current: PendingLogin, status: number, html: string): Promise<void> {
  return new Promise((resolve) => {
    const response = current.callbackResponse;
    if (!response || response.writableEnded) {
      resolve();
      return;
    }
    response.once("finish", resolve);
    response.once("close", resolve);
    respondCallback(current, status, html);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function timingSafeEqualString(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

function randomToken(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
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
  const number =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number > 0 ? number : undefined;
}
