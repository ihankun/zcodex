/* eslint-disable max-lines -- GitHub Copilot 设备码登录、权益检查、模型发现与请求鉴权共享同一凭据边界，拆开会让轮询与 token 生命周期更难追踪。 */
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type { ICredentialService } from "../credential/credential.js";

const GITHUB_ORIGIN = "https://github.com";
const GITHUB_API_ORIGIN = "https://api.github.com";
const DEVICE_CODE_URL = `${GITHUB_ORIGIN}/login/device/code`;
const ACCESS_TOKEN_URL = `${GITHUB_ORIGIN}/login/oauth/access_token`;
const COPILOT_USER_URL = `${GITHUB_API_ORIGIN}/copilot_internal/user`;
const DEFAULT_COPILOT_API_ENDPOINT = "https://api.githubcopilot.com";
/**
 * opencodex GitHub Copilot 登录使用的公开 OAuth App client_id。
 * 设备码与 access token 只留在 Host；Renderer 只看到 user_code 与 verification_uri。
 */
const GITHUB_CLIENT_ID = "Ov23li8tweQw6odWQebz";
const GITHUB_SCOPE = "read:user";
const OAUTH_CREDENTIAL_KEY = "github-copilot-account:oauth";
const REQUEST_TIMEOUT_MS = 30_000;
const POLLING_SAFETY_MARGIN_MS = 3_000;
const USER_API_VERSION = "2025-04-01";
const COPILOT_API_VERSION = "2026-08-01";
const log = createServiceLogger("githubCopilotAccount");

export type GithubCopilotUnavailableReason =
  | "not-authenticated"
  | "credential-failed"
  | "not-entitled";

export class GithubCopilotAccountError extends Error {
  readonly reason: GithubCopilotUnavailableReason;

  constructor(
    reason: GithubCopilotUnavailableReason,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "GithubCopilotAccountError";
    this.reason = reason;
  }
}

export interface GithubCopilotCredential {
  readonly accessToken: string;
  readonly apiEndpoint?: string;
  readonly login?: string;
  readonly updatedAt: number;
}

export interface GithubCopilotAccountStatus {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: GithubCopilotUnavailableReason;
  readonly login?: string;
  readonly apiEndpoint?: string;
}

export interface GithubCopilotLoginBegin {
  readonly status: "pending";
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresAt: number;
  readonly intervalMs: number;
}

export type GithubCopilotLoginBeginResult =
  | GithubCopilotLoginBegin
  | { readonly status: "already-connected" };

export type GithubCopilotLoginPollResult =
  | { readonly status: "pending"; readonly intervalMs: number }
  | {
      readonly status: "success";
      readonly login?: string;
      readonly apiEndpoint?: string;
    }
  | {
      readonly status: "access_denied" | "expired" | "cancelled" | "not-entitled" | "error";
      readonly message?: string;
    };

export type GithubCopilotModelApiType =
  | "anthropic-messages"
  | "openai-chat-completions"
  | "openai-responses";

export interface GithubCopilotModel {
  readonly id: string;
  readonly name?: string;
  readonly api: {
    readonly type: GithubCopilotModelApiType;
    readonly baseUrl: string;
  };
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly supportsImage: boolean;
  readonly supportsPdf: boolean;
  readonly supportsToolCall: boolean;
  readonly supportsJsonSchemaOutput: boolean;
  readonly reasoningEfforts: readonly string[];
  readonly adaptiveThinking: boolean;
  readonly maxThinkingBudget?: number;
}

export interface GithubCopilotAccountService {
  readonly onDidChange: (listener: () => void) => () => void;
  beginLogin(options?: { readonly force?: boolean }): Promise<GithubCopilotLoginBeginResult>;
  pollLogin(): Promise<GithubCopilotLoginPollResult>;
  cancelLogin(): Promise<void>;
  getStatus(): Promise<GithubCopilotAccountStatus>;
  getModels(): Promise<readonly GithubCopilotModel[]>;
  resolveRequestAuth(): Promise<{
    readonly apiKey: string;
    readonly headers: Record<string, string>;
  }>;
  logout(): Promise<void>;
  dispose(): void;
}

export interface GithubCopilotAccountServiceOptions {
  readonly credentialService: Pick<ICredentialService, "load" | "save" | "delete">;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly appVersion?: string;
}

interface PendingLogin {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresAt: number;
  intervalMs: number;
  pollInFlight: Promise<GithubCopilotLoginPollResult> | null;
}

interface CopilotUser {
  readonly chatEnabled?: boolean;
  readonly canSignupForLimited?: boolean;
  readonly apiEndpoint?: string;
  readonly login?: string;
}

interface CopilotRoute {
  readonly type: GithubCopilotModelApiType;
  readonly baseUrl: string;
}

export function createGithubCopilotAccountService(
  options: GithubCopilotAccountServiceOptions,
): GithubCopilotAccountService {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  const appVersion = options.appVersion?.trim() || "unknown";
  const userAgent = `zcodex/${appVersion}`;
  const listeners = new Set<() => void>();
  let pending: PendingLogin | null = null;
  let disposed = false;

  const emitChange = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        log.warn(undefined, "GitHub Copilot account change listener failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const assertNotDisposed = () => {
    if (disposed) throw new Error("GitHub Copilot account service is disposed");
  };

  const loadCredential = async (): Promise<GithubCopilotCredential | null> => {
    const raw = await options.credentialService.load(OAUTH_CREDENTIAL_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const accessToken = readNonEmptyString(parsed.accessToken);
      const updatedAt = readPositiveNumber(parsed.updatedAt);
      if (!accessToken || updatedAt === undefined) {
        log.warn(undefined, "GitHub Copilot credential is incomplete; treating as signed out");
        return null;
      }
      const apiEndpoint = normalizeCopilotApiEndpoint(parsed.apiEndpoint);
      const login = readNonEmptyString(parsed.login);
      return {
        accessToken,
        ...(apiEndpoint ? { apiEndpoint } : {}),
        ...(login ? { login } : {}),
        updatedAt,
      };
    } catch (error) {
      // 不记录凭据内容；解析失败按未登录处理，下一次登录会覆盖该键。
      log.warn(undefined, "GitHub Copilot credential JSON is invalid; treating as signed out", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const saveCredential = async (credential: GithubCopilotCredential): Promise<void> => {
    await options.credentialService.save(OAUTH_CREDENTIAL_KEY, JSON.stringify(credential));
  };

  const ensureCredential = async (): Promise<GithubCopilotCredential> => {
    const credential = await loadCredential();
    if (!credential) {
      throw new GithubCopilotAccountError(
        "not-authenticated",
        "GitHub Copilot is not signed in. Sign in in Model Settings.",
      );
    }
    return credential;
  };

  const postGithubJson = async (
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
        "User-Agent": userAgent,
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { ok: response.ok, status: response.status, payload: await readJsonObject(response) };
  };

  const fetchCopilotUser = async (
    accessToken: string,
  ): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly user?: CopilotUser;
  }> => {
    const response = await fetchImpl(COPILOT_USER_URL, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        "User-Agent": userAgent,
        "X-GitHub-Api-Version": USER_API_VERSION,
      },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const payload = await readJsonObject(response);
    return {
      ok: response.ok,
      status: response.status,
      ...(response.ok ? { user: parseCopilotUser(payload) } : {}),
    };
  };

  const fetchCopilotUserBestEffort = async (
    accessToken: string,
  ): Promise<CopilotUser | undefined> => {
    try {
      const result = await fetchCopilotUser(accessToken);
      return result.ok ? result.user : undefined;
    } catch (error) {
      // 权益查询失败不能把已批准的 GitHub OAuth 登录误判为无权限；
      // 只有显式 chat_enabled=false 才拒绝。
      log.warn(undefined, "GitHub Copilot user lookup failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  };

  const beginLogin = async (
    beginOptions: { readonly force?: boolean } = {},
  ): Promise<GithubCopilotLoginBeginResult> => {
    assertNotDisposed();
    if (!beginOptions.force) {
      const status = await getStatus();
      if (status.connected) return { status: "already-connected" };
    }
    pending = null;
    const { ok, status, payload } = await postGithubJson(DEVICE_CODE_URL, {
      client_id: GITHUB_CLIENT_ID,
      scope: GITHUB_SCOPE,
    });
    if (!ok) {
      throw new GithubCopilotAccountError(
        "credential-failed",
        `GitHub sign-in request failed (HTTP ${status}). Retry sign-in.`,
      );
    }
    const deviceCode = readNonEmptyString(payload.device_code);
    const userCode = readNonEmptyString(payload.user_code);
    const verificationUri = parseGithubVerificationUri(payload.verification_uri);
    const lifetimeSeconds = readPositiveNumber(payload.expires_in);
    const intervalSeconds = readPositiveNumber(payload.interval) ?? 5;
    if (!deviceCode || !userCode || !verificationUri || lifetimeSeconds === undefined) {
      throw new GithubCopilotAccountError(
        "credential-failed",
        "GitHub returned an invalid device authorization response.",
      );
    }
    const intervalMs =
      Math.max(1_000, Math.floor(intervalSeconds * 1000)) + POLLING_SAFETY_MARGIN_MS;
    const expiresAt = now() + Math.max(1, Math.floor(lifetimeSeconds * 1000));
    pending = {
      deviceCode,
      userCode,
      verificationUri,
      expiresAt,
      intervalMs,
      pollInFlight: null,
    };
    log.info(undefined, "GitHub Copilot sign-in started", { expiresAt, intervalMs });
    return { status: "pending", userCode, verificationUri, expiresAt, intervalMs };
  };

  const pollOnce = async (): Promise<GithubCopilotLoginPollResult> => {
    const current = pending;
    if (!current) {
      return { status: "error", message: "GitHub sign-in is not in progress." };
    }
    if (now() >= current.expiresAt) {
      pending = null;
      return { status: "expired", message: "GitHub sign-in code expired. Start sign-in again." };
    }
    const { ok, status, payload } = await postGithubJson(ACCESS_TOKEN_URL, {
      client_id: GITHUB_CLIENT_ID,
      device_code: current.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (pending !== current) {
      return { status: "cancelled", message: "GitHub sign-in was cancelled." };
    }
    const accessToken = ok ? readNonEmptyString(payload.access_token) : undefined;
    if (accessToken) {
      const user = await fetchCopilotUserBestEffort(accessToken);
      if (pending !== current) {
        return { status: "cancelled", message: "GitHub sign-in was cancelled." };
      }
      if (user?.chatEnabled === false) {
        pending = null;
        const message = copilotEntitlementError(user);
        log.warn(undefined, "GitHub Copilot sign-in denied by entitlement", {
          canSignupForLimited: user.canSignupForLimited === true,
        });
        return { status: "not-entitled", message };
      }
      const credential: GithubCopilotCredential = {
        accessToken,
        ...(user?.apiEndpoint ? { apiEndpoint: user.apiEndpoint } : {}),
        ...(user?.login ? { login: user.login } : {}),
        updatedAt: now(),
      };
      await saveCredential(credential);
      pending = null;
      emitChange();
      log.info(undefined, "GitHub Copilot sign-in completed", {
        login: credential.login ?? null,
        hasEndpoint: Boolean(credential.apiEndpoint),
      });
      return {
        status: "success",
        ...(credential.login ? { login: credential.login } : {}),
        ...(credential.apiEndpoint ? { apiEndpoint: credential.apiEndpoint } : {}),
      };
    }
    const errorCode = readNonEmptyString(payload.error);
    switch (errorCode) {
      case "authorization_pending":
        return { status: "pending", intervalMs: current.intervalMs };
      case "slow_down": {
        const requestedInterval = readPositiveNumber(payload.interval);
        current.intervalMs =
          requestedInterval !== undefined && requestedInterval > 0
            ? Math.max(1_000, Math.floor(requestedInterval * 1000)) + POLLING_SAFETY_MARGIN_MS
            : current.intervalMs + 5_000;
        return { status: "pending", intervalMs: current.intervalMs };
      }
      case "access_denied":
        pending = null;
        return { status: "access_denied", message: "GitHub sign-in was denied in the browser." };
      case "expired_token":
        pending = null;
        return { status: "expired", message: "GitHub sign-in code expired. Start sign-in again." };
      default:
        pending = null;
        return {
          status: "error",
          message:
            readNonEmptyString(payload.error_description) ??
            `GitHub refused the sign-in (HTTP ${status}).`,
        };
    }
  };

  const pollLogin = async (): Promise<GithubCopilotLoginPollResult> => {
    assertNotDisposed();
    const current = pending;
    if (!current) {
      return { status: "error", message: "GitHub sign-in is not in progress." };
    }
    if (current.pollInFlight) return current.pollInFlight;
    const inFlight = pollOnce();
    current.pollInFlight = inFlight;
    try {
      return await inFlight;
    } finally {
      if (pending === current) current.pollInFlight = null;
    }
  };

  const getStatus = async (): Promise<GithubCopilotAccountStatus> => {
    assertNotDisposed();
    const credential = await loadCredential();
    if (!credential) {
      return {
        connected: false,
        availability: "unavailable",
        unavailableReason: "not-authenticated",
      };
    }
    return {
      connected: true,
      availability: "available",
      ...(credential.login ? { login: credential.login } : {}),
      ...(credential.apiEndpoint ? { apiEndpoint: credential.apiEndpoint } : {}),
    };
  };

  const getModels = async (): Promise<readonly GithubCopilotModel[]> => {
    assertNotDisposed();
    const credential = await ensureCredential();
    let user: CopilotUser | undefined;
    try {
      const userResult = await fetchCopilotUser(credential.accessToken);
      if (userResult.ok) {
        user = userResult.user;
      } else if (userResult.status === 401) {
        await options.credentialService.delete(OAUTH_CREDENTIAL_KEY);
        emitChange();
        throw new GithubCopilotAccountError(
          "not-authenticated",
          "GitHub Copilot sign-in expired. Sign in again in Model Settings.",
        );
      }
    } catch (error) {
      if (error instanceof GithubCopilotAccountError) throw error;
      log.warn(undefined, "GitHub Copilot user lookup failed during model refresh", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (user?.chatEnabled === false) {
      throw new GithubCopilotAccountError("not-entitled", copilotEntitlementError(user));
    }
    const endpoint = user?.apiEndpoint ?? credential.apiEndpoint ?? DEFAULT_COPILOT_API_ENDPOINT;
    const nextApiEndpoint = endpoint === DEFAULT_COPILOT_API_ENDPOINT ? undefined : endpoint;
    const nextLogin = user?.login ?? credential.login;
    if (nextApiEndpoint !== credential.apiEndpoint || nextLogin !== credential.login) {
      await saveCredential({
        accessToken: credential.accessToken,
        ...(nextApiEndpoint ? { apiEndpoint: nextApiEndpoint } : {}),
        ...(nextLogin ? { login: nextLogin } : {}),
        updatedAt: now(),
      });
    }
    let response: Response;
    try {
      response = await fetchImpl(`${endpoint}/models`, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${credential.accessToken}`,
          "User-Agent": userAgent,
          "X-GitHub-Api-Version": COPILOT_API_VERSION,
        },
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new GithubCopilotAccountError(
        "credential-failed",
        "GitHub Copilot model list request failed. Check your network and try again.",
        { cause: error },
      );
    }
    if (response.status === 401) {
      await options.credentialService.delete(OAUTH_CREDENTIAL_KEY);
      emitChange();
      throw new GithubCopilotAccountError(
        "not-authenticated",
        "GitHub Copilot sign-in expired. Sign in again in Model Settings.",
      );
    }
    if (!response.ok) {
      throw new GithubCopilotAccountError(
        "credential-failed",
        `GitHub Copilot model list failed (HTTP ${response.status}).`,
      );
    }
    const payload = await readJsonObject(response);
    const data = Array.isArray(payload.data) ? payload.data : [];
    const models: GithubCopilotModel[] = [];
    const seen = new Set<string>();
    for (const entry of data) {
      const model = mapCopilotModel(entry, endpoint);
      if (!model || seen.has(model.id)) continue;
      seen.add(model.id);
      models.push(model);
    }
    if (models.length === 0) {
      throw new GithubCopilotAccountError(
        "not-entitled",
        "GitHub Copilot returned no chat models for this account.",
      );
    }
    return models;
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
        Authorization: `Bearer ${credential.accessToken}`,
        "X-GitHub-Api-Version": COPILOT_API_VERSION,
        "Openai-Intent": "conversation-edits",
        "User-Agent": userAgent,
      },
    };
  };

  const cancelLogin = async (): Promise<void> => {
    pending = null;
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
    pollLogin,
    cancelLogin,
    getStatus,
    getModels,
    resolveRequestAuth,
    logout,
    dispose() {
      disposed = true;
      pending = null;
      listeners.clear();
    },
  };
}

function copilotEntitlementError(user: CopilotUser): string {
  if (user.canSignupForLimited === true) {
    return "This GitHub account is not signed up for GitHub Copilot. Sign up for Copilot Free at https://github.com/features/copilot/plans and connect again.";
  }
  return "This GitHub account does not have GitHub Copilot access. It needs an active Copilot subscription or a seat assigned by an organization.";
}

function parseCopilotUser(payload: Record<string, unknown>): CopilotUser {
  const capabilities = isRecord(payload.capabilities) ? payload.capabilities : undefined;
  const chatEnabled =
    typeof payload.chat_enabled === "boolean"
      ? payload.chat_enabled
      : typeof capabilities?.chat_enabled === "boolean"
        ? capabilities.chat_enabled
        : undefined;
  const canSignupForLimited =
    typeof payload.can_signup_for_limited === "boolean"
      ? payload.can_signup_for_limited
      : typeof capabilities?.can_signup_for_limited === "boolean"
        ? capabilities.can_signup_for_limited
        : undefined;
  const endpoints = isRecord(payload.endpoints) ? payload.endpoints : undefined;
  const apiEndpoint = normalizeCopilotApiEndpoint(endpoints?.api);
  const login = readNonEmptyString(payload.login);
  return {
    ...(chatEnabled !== undefined ? { chatEnabled } : {}),
    ...(canSignupForLimited !== undefined ? { canSignupForLimited } : {}),
    ...(apiEndpoint ? { apiEndpoint } : {}),
    ...(login ? { login } : {}),
  };
}

function normalizeCopilotApiEndpoint(value: unknown): string | undefined {
  const raw = readNonEmptyString(value);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== "/" && url.pathname !== "")
    ) {
      return undefined;
    }
    if (url.hostname !== "githubcopilot.com" && !url.hostname.endsWith(".githubcopilot.com")) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

function parseGithubVerificationUri(value: unknown): string | undefined {
  const raw = readNonEmptyString(value);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "github.com" ||
      url.username ||
      url.password
    ) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

function mapCopilotModel(raw: unknown, endpoint: string): GithubCopilotModel | null {
  if (!isRecord(raw)) return null;
  const id = readNonEmptyString(raw.id);
  if (!id) return null;
  if (raw.model_picker_enabled === false) return null;
  const policy = isRecord(raw.policy) ? raw.policy : undefined;
  if (readNonEmptyString(policy?.state) === "disabled") return null;
  const capabilities = isRecord(raw.capabilities) ? raw.capabilities : undefined;
  if (!capabilities) return null;
  const modelType = readNonEmptyString(capabilities.type);
  if (modelType === "image" || modelType === "embedding") return null;
  const limits = isRecord(capabilities.limits) ? capabilities.limits : undefined;
  if (!limits) return null;
  const maxPromptTokens = readPositiveNumber(limits.max_prompt_tokens);
  const maxOutputTokens = readPositiveNumber(limits.max_output_tokens);
  if (maxPromptTokens === undefined || maxOutputTokens === undefined) return null;
  const contextWindow = readPositiveNumber(limits.max_context_window_tokens) ?? maxPromptTokens;
  const supports = isRecord(capabilities.supports) ? capabilities.supports : undefined;
  if (!supports || typeof supports.tool_calls !== "boolean") return null;
  const supportedEndpoints = Array.isArray(raw.supported_endpoints)
    ? raw.supported_endpoints.filter(
        (value): value is string => typeof value === "string" && value.length > 0,
      )
    : undefined;
  const route = selectCopilotRoute(id, supportedEndpoints, endpoint);
  const vision = isRecord(limits.vision) ? limits.vision : undefined;
  const mediaTypes = Array.isArray(vision?.supported_media_types)
    ? vision.supported_media_types.filter((value): value is string => typeof value === "string")
    : [];
  const supportsImage =
    supports.vision === true ||
    mediaTypes.some((mediaType) => mediaType.toLowerCase().startsWith("image/"));
  const supportsPdf =
    route.type !== "openai-chat-completions" &&
    supports.vision === true &&
    mediaTypes.some((mediaType) => mediaType.toLowerCase() === "application/pdf");
  const reasoningEfforts = Array.isArray(supports.reasoning_effort)
    ? uniqueNonEmptyStrings(supports.reasoning_effort)
    : [];
  const maxThinkingBudget = readPositiveNumber(supports.max_thinking_budget);
  const name = readNonEmptyString(raw.name);
  return {
    id,
    ...(name ? { name } : {}),
    api: route,
    contextWindow,
    maxOutputTokens,
    supportsImage,
    supportsPdf,
    supportsToolCall: supports.tool_calls,
    supportsJsonSchemaOutput: supports.structured_outputs === true,
    reasoningEfforts,
    adaptiveThinking: supports.adaptive_thinking === true,
    ...(maxThinkingBudget !== undefined ? { maxThinkingBudget } : {}),
  };
}

function selectCopilotRoute(
  modelId: string,
  advertisedEndpoints: readonly string[] | undefined,
  endpoint: string,
): CopilotRoute {
  if (advertisedEndpoints?.includes("/v1/messages")) {
    return { type: "anthropic-messages", baseUrl: `${endpoint}/v1` };
  }
  if (advertisedEndpoints?.includes("/responses")) {
    return { type: "openai-responses", baseUrl: endpoint };
  }
  if (advertisedEndpoints?.includes("/chat/completions")) {
    return { type: "openai-chat-completions", baseUrl: endpoint };
  }
  const gpt = /^gpt-(\d+)/.exec(modelId);
  if (
    (gpt !== null && Number(gpt[1]) >= 5 && !modelId.startsWith("gpt-5-mini")) ||
    modelId.startsWith("grok-") ||
    modelId.startsWith("mai-code-")
  ) {
    return { type: "openai-responses", baseUrl: endpoint };
  }
  return { type: "openai-chat-completions", baseUrl: endpoint };
}

function uniqueNonEmptyStrings(values: readonly unknown[]): readonly string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = readNonEmptyString(value);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  return response.json().then(
    (value: unknown) => (isRecord(value) ? value : {}),
    () => ({}),
  );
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
