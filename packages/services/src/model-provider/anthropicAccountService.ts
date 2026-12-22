/* eslint-disable max-lines -- Anthropic Claude OAuth 的授权码交换、token 刷新与 pending 状态共享同一凭据边界。 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { withFileLock } from "@zcode/shared/node";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { getCredentialsFilePath } from "#src/paths.js";
import type { ICredentialService } from "../credential/credential.js";

/**
 * Claude Code 使用的公开 OAuth 客户端。授权页会把 code#state 显示给用户粘贴回设置页，
 * 与 opencodex 历史 Anthropic OAuth 流程一致。
 */
const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
const TOKEN_URL = "https://console.anthropic.com/v1/oauth/token";
const REDIRECT_URI = "https://console.anthropic.com/oauth/code/callback";
const SCOPES = "org:create_api_key user:profile user:inference";
const OAUTH_BETA =
  "oauth-2025-04-20,claude-code-20250219,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14";
const OAUTH_CREDENTIAL_KEY = "anthropic-account:oauth";
const REQUEST_TIMEOUT_MS = 30_000;
const LOGIN_EXPIRES_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 60_000;
const log = createServiceLogger("anthropicAccount");

export type AnthropicUnavailableReason = "not-authenticated" | "credential-failed";

export class AnthropicAccountError extends Error {
  readonly reason: AnthropicUnavailableReason;

  constructor(reason: AnthropicUnavailableReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AnthropicAccountError";
    this.reason = reason;
  }
}

export interface AnthropicCredential {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly updatedAt: number;
}

export interface AnthropicAccountStatus {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: AnthropicUnavailableReason;
}

export interface AnthropicLoginBegin {
  readonly status: "pending";
  readonly authorizeUrl: string;
  readonly expiresAt: number;
}

export type AnthropicLoginBeginResult =
  | AnthropicLoginBegin
  | { readonly status: "already-connected" };

export type AnthropicLoginSubmitResult =
  | { readonly status: "success" }
  | { readonly status: "error"; readonly message?: string };

export interface AnthropicAccountService {
  readonly onDidChange: (listener: () => void) => () => void;
  beginLogin(options?: { readonly force?: boolean }): Promise<AnthropicLoginBeginResult>;
  submitLoginCode(code: string): Promise<AnthropicLoginSubmitResult>;
  cancelLogin(): Promise<void>;
  getStatus(): Promise<AnthropicAccountStatus>;
  resolveRequestAuth(): Promise<{
    readonly apiKey: string;
    readonly headers: Record<string, string>;
  }>;
  logout(): Promise<void>;
  dispose(): void;
}

export interface AnthropicAccountServiceOptions {
  readonly credentialService: Pick<ICredentialService, "load" | "save" | "delete">;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly appVersion?: string;
}

interface PendingLogin {
  readonly verifier: string;
  readonly state: string;
  readonly authorizeUrl: string;
  readonly expiresAt: number;
}

export function createAnthropicAccountService(
  options: AnthropicAccountServiceOptions,
): AnthropicAccountService {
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
        log.warn(undefined, "Anthropic account change listener failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const assertNotDisposed = () => {
    if (disposed) throw new Error("Anthropic account service is disposed");
  };

  const loadCredential = async (): Promise<AnthropicCredential | null> => {
    const raw = await options.credentialService.load(OAUTH_CREDENTIAL_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const accessToken = readNonEmptyString(parsed.accessToken);
      const refreshToken = readNonEmptyString(parsed.refreshToken);
      const expiresAt = readPositiveNumber(parsed.expiresAt);
      const updatedAt = readPositiveNumber(parsed.updatedAt);
      if (!accessToken || !refreshToken || expiresAt === undefined || updatedAt === undefined) {
        log.warn(undefined, "Anthropic credential is incomplete; treating as signed out");
        return null;
      }
      return { accessToken, refreshToken, expiresAt, updatedAt };
    } catch (error) {
      log.warn(undefined, "Anthropic credential JSON is invalid; treating as signed out", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const saveCredential = async (credential: AnthropicCredential): Promise<void> => {
    await options.credentialService.save(OAUTH_CREDENTIAL_KEY, JSON.stringify(credential));
  };

  const postToken = async (
    body: Record<string, unknown>,
  ): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly payload: Record<string, unknown>;
  }> => {
    const response = await fetchImpl(TOKEN_URL, {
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

  const parseTokens = (
    payload: Record<string, unknown>,
    fallbackRefreshToken?: string,
  ): {
    readonly accessToken: string;
    readonly refreshToken: string;
    readonly expiresIn: number;
  } => {
    const accessToken = readNonEmptyString(payload.access_token);
    const refreshToken = readNonEmptyString(payload.refresh_token) ?? fallbackRefreshToken;
    const expiresIn = readPositiveNumber(payload.expires_in) ?? 3600;
    if (!accessToken || !refreshToken) {
      throw new AnthropicAccountError(
        "credential-failed",
        "Anthropic sign-in returned invalid credentials. Sign in again.",
      );
    }
    return { accessToken, refreshToken, expiresIn };
  };

  const refreshCredential = async (
    credential: AnthropicCredential,
  ): Promise<AnthropicCredential> => {
    const result = await postToken({
      grant_type: "refresh_token",
      refresh_token: credential.refreshToken,
      client_id: CLIENT_ID,
    });
    if (!result.ok) {
      if (result.status === 400 || result.status === 401 || result.status === 403) {
        await options.credentialService.delete(OAUTH_CREDENTIAL_KEY);
        emitChange();
        throw new AnthropicAccountError(
          "not-authenticated",
          "Anthropic sign-in expired. Sign in again in Model Settings.",
        );
      }
      throw new AnthropicAccountError(
        "credential-failed",
        `Anthropic token refresh failed (HTTP ${result.status}).`,
      );
    }
    const tokens = parseTokens(result.payload, credential.refreshToken);
    const next: AnthropicCredential = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: now() + tokens.expiresIn * 1000,
      updatedAt: now(),
    };
    await saveCredential(next);
    return next;
  };

  const ensureCredential = async (): Promise<AnthropicCredential> => {
    const current = await loadCredential();
    if (!current) {
      throw new AnthropicAccountError(
        "not-authenticated",
        "Anthropic account is not signed in. Sign in in Model Settings.",
      );
    }
    if (current.expiresAt > now() + REFRESH_MARGIN_MS) return current;
    return withFileLock(`${getCredentialsFilePath()}.anthropic-account-refresh`, async () => {
      const latest = await loadCredential();
      if (!latest) {
        throw new AnthropicAccountError(
          "not-authenticated",
          "Anthropic account is not signed in. Sign in in Model Settings.",
        );
      }
      if (latest.expiresAt > now() + REFRESH_MARGIN_MS) return latest;
      return refreshCredential(latest);
    });
  };

  const beginLogin = async (
    beginOptions: { readonly force?: boolean } = {},
  ): Promise<AnthropicLoginBeginResult> => {
    assertNotDisposed();
    if (!beginOptions.force) {
      const status = await getStatus();
      if (status.connected) return { status: "already-connected" };
    }
    pending = null;
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = verifier;
    const authorizeUrl = `${AUTHORIZE_URL}?${new URLSearchParams({
      code: "true",
      client_id: CLIENT_ID,
      response_type: "code",
      redirect_uri: REDIRECT_URI,
      scope: SCOPES,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    }).toString()}`;
    const expiresAt = now() + LOGIN_EXPIRES_MS;
    pending = { verifier, state, authorizeUrl, expiresAt };
    log.info(undefined, "Anthropic sign-in started", { expiresAt });
    return { status: "pending", authorizeUrl, expiresAt };
  };

  const submitLoginCode = async (input: string): Promise<AnthropicLoginSubmitResult> => {
    assertNotDisposed();
    const current = pending;
    if (!current) {
      return { status: "error", message: "Anthropic sign-in is not in progress." };
    }
    if (now() >= current.expiresAt) {
      pending = null;
      return { status: "error", message: "Anthropic sign-in expired. Start sign-in again." };
    }
    const raw = input.trim();
    if (!raw) {
      return { status: "error", message: "Paste the authorization code shown in your browser." };
    }
    const separator = raw.indexOf("#");
    const code = (separator >= 0 ? raw.slice(0, separator) : raw).trim();
    const statePart = separator >= 0 ? raw.slice(separator + 1).trim() : "";
    if (!code) {
      return { status: "error", message: "Paste the authorization code shown in your browser." };
    }
    if (statePart && !timingSafeEqualString(statePart, current.state)) {
      return {
        status: "error",
        message: "The authorization code does not belong to this sign-in. Copy it again.",
      };
    }
    try {
      const result = await postToken({
        code,
        state: statePart || current.state,
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        code_verifier: current.verifier,
      });
      if (pending !== current) {
        return { status: "error", message: "Anthropic sign-in was cancelled." };
      }
      if (!result.ok) {
        const message =
          readNonEmptyString(result.payload.error_description) ??
          readNonEmptyString(result.payload.error) ??
          `Anthropic sign-in exchange failed (HTTP ${result.status}).`;
        log.warn(undefined, "Anthropic sign-in exchange failed", {
          status: result.status,
          error: readNonEmptyString(result.payload.error) ?? null,
        });
        return { status: "error", message };
      }
      const tokens = parseTokens(result.payload);
      await saveCredential({
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: now() + tokens.expiresIn * 1000,
        updatedAt: now(),
      });
      pending = null;
      emitChange();
      log.info(undefined, "Anthropic sign-in completed");
      return { status: "success" };
    } catch (error) {
      if (error instanceof AnthropicAccountError) {
        return { status: "error", message: error.message };
      }
      log.warn(undefined, "Anthropic sign-in exchange failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        status: "error",
        message: "Anthropic sign-in failed. Check your network and try again.",
      };
    }
  };

  const cancelLogin = async (): Promise<void> => {
    pending = null;
  };

  const getStatus = async (): Promise<AnthropicAccountStatus> => {
    assertNotDisposed();
    const credential = await loadCredential();
    if (!credential) {
      return {
        connected: false,
        availability: "unavailable",
        unavailableReason: "not-authenticated",
      };
    }
    try {
      await ensureCredential();
      return { connected: true, availability: "available" };
    } catch (error) {
      return {
        connected: false,
        availability: "unavailable",
        unavailableReason:
          error instanceof AnthropicAccountError ? error.reason : "credential-failed",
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
      apiKey: "anthropic-account",
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        "anthropic-beta": OAUTH_BETA,
      },
    };
  };

  const logout = async (): Promise<void> => {
    assertNotDisposed();
    pending = null;
    await options.credentialService.delete(OAUTH_CREDENTIAL_KEY);
    emitChange();
  };

  return {
    onDidChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    beginLogin,
    submitLoginCode,
    cancelLogin,
    getStatus,
    resolveRequestAuth,
    logout,
    dispose() {
      disposed = true;
      pending = null;
      listeners.clear();
    },
  };
}

function timingSafeEqualString(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  const number =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json();
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
