/* eslint-disable max-lines -- OpenCode Console 设备码登录、token 轮换与 workspace 模型解析共享同一账号边界，拆开会让刷新链更难追踪。 */
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { getCredentialsFilePath } from "#src/paths.js";
import { withFileLock } from "@zcode/shared/node";
import type { ICredentialService } from "../credential/credential.js";

const CONSOLE_ORIGIN = "https://opencode.ai";
const CONSOLE_URL = `${CONSOLE_ORIGIN}/console`;
const CONSOLE_MODELS_URL = `${CONSOLE_URL}/api/v1/models`;
const INFERENCE_MODELS_URL = `${CONSOLE_ORIGIN}/inference/go/v1/models`;
const DEVICE_CODE_URL = `${CONSOLE_URL}/auth/device/code`;
const DEVICE_TOKEN_URL = `${CONSOLE_URL}/auth/device/token`;
const REVOKE_URL = `${CONSOLE_URL}/auth/oauth/revoke`;
/**
 * 不冒用 opencode-console-cli / openclaw。Console 的批准页会用这个 ID 展示客户端名称，
 * 刷新与撤销也只接受发起登录的 client。
 */
const CLIENT_ID = "zcodex";
const OAUTH_CREDENTIAL_KEY = "opencode-go:oauth";
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_CHAT_BASE_URL = `${CONSOLE_ORIGIN}/inference/go/openai/v1`;
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 32_768;
const REFRESH_MARGIN_MS = 5 * 60_000;
const log = createServiceLogger("opencodeAccount");

export type OpencodeUnavailableReason = "not-authenticated" | "credential-failed" | "not-entitled";

export class OpencodeAccountError extends Error {
  readonly reason: OpencodeUnavailableReason;

  constructor(reason: OpencodeUnavailableReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OpencodeAccountError";
    this.reason = reason;
  }
}

export interface OpencodeCredential {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly orgId?: string;
  readonly accountEmail?: string;
  readonly updatedAt: number;
}

export interface OpencodeAccountStatus {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable" | "unknown";
  readonly unavailableReason?: OpencodeUnavailableReason;
  readonly orgId?: string;
  readonly expiresAt?: number;
}

export interface OpencodeLoginBegin {
  readonly status: "pending";
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresAt: number;
  readonly intervalMs: number;
}

export type OpencodeLoginBeginResult =
  | OpencodeLoginBegin
  | { readonly status: "already-connected" };

export type OpencodeLoginPollResult =
  | { readonly status: "pending"; readonly intervalMs: number }
  | {
      readonly status: "success";
      readonly orgId?: string;
      readonly expiresAt: number;
    }
  | {
      readonly status: "access_denied" | "expired" | "error" | "not-entitled";
      readonly message?: string;
    };

export interface OpencodeWorkspaceModel {
  readonly id: string;
  readonly name?: string;
  readonly api: {
    readonly type:
      | "anthropic-messages"
      | "openai-chat-completions"
      | "openai-responses"
      | "google-interactions"
      | "google-generative-ai";
    readonly baseUrl: string;
  };
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly supportsImage: boolean;
  readonly supportsVideo: boolean;
  readonly supportsAudio: boolean;
  readonly supportsPdf: boolean;
  readonly supportsToolCall: boolean;
  readonly supportsJsonSchemaOutput: boolean;
  readonly reasoningEfforts: readonly string[];
}

export interface OpencodeAccountService {
  readonly onDidChange: (listener: () => void) => () => void;
  beginLogin(options?: { readonly force?: boolean }): Promise<OpencodeLoginBeginResult>;
  pollLogin(): Promise<OpencodeLoginPollResult>;
  getStatus(): Promise<OpencodeAccountStatus>;
  resolveRequestAuth(): Promise<{ readonly apiKey: string }>;
  getWorkspaceModels(): Promise<readonly OpencodeWorkspaceModel[]>;
  logout(): Promise<void>;
  dispose(): void;
}

export interface OpencodeAccountServiceOptions {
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
  pollInFlight: Promise<OpencodeLoginPollResult> | null;
}

interface DeviceCodePayload {
  readonly device_code?: unknown;
  readonly user_code?: unknown;
  readonly verification_uri?: unknown;
  readonly verification_uri_complete?: unknown;
  readonly expires_in?: unknown;
  readonly interval?: unknown;
}

export function createOpencodeAccountService(
  options: OpencodeAccountServiceOptions,
): OpencodeAccountService {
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
        log.warn(undefined, "OpenCode account change listener failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const assertNotDisposed = () => {
    if (disposed) throw new Error("OpenCode account service is disposed");
  };

  const loadCredential = async (): Promise<OpencodeCredential | null> => {
    const raw = await options.credentialService.load(OAUTH_CREDENTIAL_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const accessToken = readNonEmptyString(parsed.accessToken);
      const refreshToken = readNonEmptyString(parsed.refreshToken);
      const expiresAt = readPositiveNumber(parsed.expiresAt);
      if (!accessToken || !refreshToken || expiresAt === undefined) {
        log.warn(undefined, "OpenCode credential is incomplete; treating as signed out");
        return null;
      }
      return {
        accessToken,
        refreshToken,
        expiresAt,
        ...(readNonEmptyString(parsed.orgId) ? { orgId: readNonEmptyString(parsed.orgId)! } : {}),
        ...(readNonEmptyString(parsed.accountEmail)
          ? { accountEmail: readNonEmptyString(parsed.accountEmail)! }
          : {}),
        updatedAt: readPositiveNumber(parsed.updatedAt) ?? 0,
      };
    } catch (error) {
      // 不记录凭据内容；解析失败按未登录处理，下一次登录会覆盖该键。
      log.warn(undefined, "OpenCode credential JSON is invalid; treating as signed out", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const saveCredential = async (credential: OpencodeCredential): Promise<void> => {
    await options.credentialService.save(OAUTH_CREDENTIAL_KEY, JSON.stringify(credential));
  };

  const deleteCredential = async (): Promise<void> => {
    await options.credentialService.delete(OAUTH_CREDENTIAL_KEY);
  };

  const expiresAtFromLifetime = (lifetimeSeconds: number): number => {
    const lifetimeMs = Math.max(0, Math.floor(lifetimeSeconds * 1000));
    const bufferMs = Math.min(REFRESH_MARGIN_MS, Math.floor(lifetimeMs / 2));
    return now() + Math.max(0, lifetimeMs - bufferMs);
  };

  const postJson = async (
    url: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly payload: Record<string, unknown>;
  }> => {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const payload = await readJsonObject(response);
    return { ok: response.ok, status: response.status, payload };
  };

  const parseToken = (payload: Record<string, unknown>): OpencodeCredential | null => {
    const accessToken = readNonEmptyString(payload.access_token);
    const refreshToken = readNonEmptyString(payload.refresh_token);
    const lifetimeSeconds = readPositiveNumber(payload.expires_in);
    if (!accessToken || !refreshToken || lifetimeSeconds === undefined) return null;
    return {
      accessToken,
      refreshToken,
      expiresAt: expiresAtFromLifetime(lifetimeSeconds),
      ...(readNonEmptyString(payload.org_id) ? { orgId: readNonEmptyString(payload.org_id)! } : {}),
      updatedAt: now(),
    };
  };

  const refreshCredential = async (credential: OpencodeCredential): Promise<OpencodeCredential> => {
    const { ok, status, payload } = await postJson(DEVICE_TOKEN_URL, {
      client_id: CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: credential.refreshToken,
    });
    if (!ok) {
      const errorCode = readNonEmptyString(payload.error);
      if (status === 400 && errorCode === "invalid_grant") {
        // refresh token 单次使用且会轮换；invalid_grant 说明这条链已失效，只能重新登录。
        await deleteCredential();
        emitChange();
        throw new OpencodeAccountError(
          "credential-failed",
          "OpenCode Go sign-in expired. Sign in again in Model Settings.",
        );
      }
      throw new OpencodeAccountError(
        "credential-failed",
        `OpenCode Go token refresh failed (HTTP ${status}).`,
      );
    }
    const next = parseToken(payload);
    if (!next) {
      throw new OpencodeAccountError(
        "credential-failed",
        "OpenCode Go token refresh returned invalid credentials. Sign in again.",
      );
    }
    await saveCredential(next);
    return next;
  };

  /**
   * refresh token 会轮换，多个窗口 Host 并发刷新会让彼此的链失效。
   * 用凭据文件旁的专用锁串行化“读最新 → 判断过期 → 刷新 → 写回”。
   */
  const ensureCredential = async (): Promise<OpencodeCredential> => {
    const current = await loadCredential();
    if (!current) {
      throw new OpencodeAccountError(
        "not-authenticated",
        "OpenCode Go is not signed in. Sign in in Model Settings.",
      );
    }
    if (current.expiresAt > now() + 30_000) return current;
    return withFileLock(`${getCredentialsFilePath()}.opencode-go-refresh`, async () => {
      const latest = await loadCredential();
      if (!latest) {
        throw new OpencodeAccountError(
          "not-authenticated",
          "OpenCode Go is not signed in. Sign in in Model Settings.",
        );
      }
      if (latest.expiresAt > now() + 30_000) return latest;
      return refreshCredential(latest);
    });
  };

  const beginLogin = async (
    beginOptions: { readonly force?: boolean } = {},
  ): Promise<OpencodeLoginBeginResult> => {
    assertNotDisposed();
    if (!beginOptions.force) {
      const status = await getStatus();
      if (status.connected) return { status: "already-connected" };
    }
    pending = null;
    const { ok, status, payload } = await postJson(DEVICE_CODE_URL, {
      client_id: CLIENT_ID,
      supports_org_scope: true,
    });
    if (!ok) {
      throw new OpencodeAccountError(
        "credential-failed",
        `OpenCode Console sign-in request failed (HTTP ${status}). Retry sign-in.`,
      );
    }
    const deviceCode = readNonEmptyString((payload as DeviceCodePayload).device_code);
    const userCode = readNonEmptyString((payload as DeviceCodePayload).user_code);
    const lifetimeSeconds = readPositiveNumber((payload as DeviceCodePayload).expires_in);
    const intervalSeconds = readPositiveNumber((payload as DeviceCodePayload).interval) ?? 5;
    const link =
      readNonEmptyString((payload as DeviceCodePayload).verification_uri_complete) ??
      readNonEmptyString((payload as DeviceCodePayload).verification_uri);
    if (!deviceCode || !userCode || !link || lifetimeSeconds === undefined) {
      throw new OpencodeAccountError(
        "credential-failed",
        "OpenCode Console returned an invalid device authorization response.",
      );
    }
    // Console 返回的是自身 origin 的路径；批准别的站点不叫登录 OpenCode。
    const verificationUrl = URL.parse(link, `${CONSOLE_URL}/`);
    if (
      !verificationUrl ||
      verificationUrl.origin !== CONSOLE_ORIGIN ||
      verificationUrl.username ||
      verificationUrl.password
    ) {
      throw new OpencodeAccountError(
        "credential-failed",
        "OpenCode Console returned an invalid verification URL.",
      );
    }
    const expiresAt = now() + Math.max(1, Math.floor(lifetimeSeconds * 1000));
    pending = {
      deviceCode,
      userCode,
      verificationUri: verificationUrl.href,
      expiresAt,
      intervalMs: Math.max(1_000, Math.floor(intervalSeconds * 1000)),
      pollInFlight: null,
    };
    log.info(undefined, "OpenCode Go device sign-in started", { expiresAt });
    return {
      status: "pending",
      userCode,
      verificationUri: verificationUrl.href,
      expiresAt,
      intervalMs: pending.intervalMs,
    };
  };

  const pollOnce = async (): Promise<OpencodeLoginPollResult> => {
    const current = pending;
    if (!current) {
      return { status: "error", message: "OpenCode sign-in is not in progress." };
    }
    if (now() >= current.expiresAt) {
      pending = null;
      return { status: "expired", message: "OpenCode sign-in code expired. Start sign-in again." };
    }
    const { ok, status, payload } = await postJson(DEVICE_TOKEN_URL, {
      client_id: CLIENT_ID,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: current.deviceCode,
    });
    if (ok) {
      const credential = parseToken(payload);
      if (!credential) {
        pending = null;
        return { status: "error", message: "OpenCode Console returned invalid credentials." };
      }
      await saveCredential(credential);
      pending = null;
      emitChange();
      log.info(undefined, "OpenCode Go sign-in completed", { orgId: credential.orgId ?? null });
      return {
        status: "success",
        ...(credential.orgId ? { orgId: credential.orgId } : {}),
        expiresAt: credential.expiresAt,
      };
    }
    const errorCode = readNonEmptyString(payload.error);
    switch (errorCode) {
      case "authorization_pending":
        return { status: "pending", intervalMs: current.intervalMs };
      case "slow_down":
        current.intervalMs = Math.min(current.intervalMs + 5_000, 60_000);
        return { status: "pending", intervalMs: current.intervalMs };
      case "access_denied":
        pending = null;
        return {
          status: "access_denied",
          message: "OpenCode sign-in was denied in the browser.",
        };
      case "expired_token":
        pending = null;
        return {
          status: "expired",
          message: "OpenCode sign-in code expired. Start sign-in again.",
        };
      default:
        pending = null;
        return {
          status: "error",
          message:
            readNonEmptyString(payload.error_description) ??
            `OpenCode Console refused the sign-in (HTTP ${status}).`,
        };
    }
  };

  const pollLogin = async (): Promise<OpencodeLoginPollResult> => {
    assertNotDisposed();
    const current = pending;
    if (!current) {
      return { status: "error", message: "OpenCode sign-in is not in progress." };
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

  const getStatus = async (): Promise<OpencodeAccountStatus> => {
    const credential = await loadCredential();
    if (!credential) {
      return {
        connected: false,
        availability: "unavailable",
        unavailableReason: "not-authenticated",
      };
    }
    try {
      const current =
        credential.expiresAt > now() + 30_000
          ? credential
          : await withFileLock(`${getCredentialsFilePath()}.opencode-go-refresh`, async () => {
              const latest = await loadCredential();
              if (!latest) {
                throw new OpencodeAccountError(
                  "not-authenticated",
                  "OpenCode Go is not signed in. Sign in in Model Settings.",
                );
              }
              if (latest.expiresAt > now() + 30_000) return latest;
              return refreshCredential(latest);
            });
      return {
        connected: true,
        availability: "available",
        ...(current.orgId ? { orgId: current.orgId } : {}),
        expiresAt: current.expiresAt,
      };
    } catch (error) {
      const reason = error instanceof OpencodeAccountError ? error.reason : "credential-failed";
      return {
        connected: false,
        availability: "unavailable",
        unavailableReason: reason,
      };
    }
  };

  const resolveRequestAuth = async (): Promise<{ readonly apiKey: string }> => {
    const credential = await ensureCredential();
    return { apiKey: credential.accessToken };
  };

  const getWorkspaceModels = async (): Promise<readonly OpencodeWorkspaceModel[]> => {
    const credential = await ensureCredential();
    const workspaceIds = await fetchWorkspaceModelIds(credential);
    if (workspaceIds.size === 0) {
      throw new OpencodeAccountError(
        "not-entitled",
        "This OpenCode workspace does not offer any Go models.",
      );
    }
    const catalog = await fetchCatalog(fetchImpl, appVersion);
    const byId = new Map<string, Record<string, unknown>>();
    for (const entry of catalog) {
      const id = readNonEmptyString(entry.id);
      if (id) byId.set(id, entry);
    }
    const models: OpencodeWorkspaceModel[] = [];
    const seen = new Set<string>();
    const append = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const entry = byId.get(id);
      if (entry && readNonEmptyString(entry.type) && readNonEmptyString(entry.type) !== "chat") {
        return;
      }
      const mapped = entry ? mapCatalogModel(id, entry) : mapUnknownModel(id);
      if (mapped) models.push(mapped);
    };
    // 目录顺序稳定；workspace 中目录尚未收录的新模型放在末尾。
    for (const entry of catalog) {
      const id = readNonEmptyString(entry.id);
      if (id && workspaceIds.has(id)) append(id);
    }
    for (const id of workspaceIds) append(id);
    return models;
  };

  const fetchWorkspaceModelIds = async (credential: OpencodeCredential): Promise<Set<string>> => {
    const requestHeaders = {
      Accept: "application/json",
      Authorization: `Bearer ${credential.accessToken}`,
      ...(credential.orgId ? { "x-org-id": credential.orgId } : {}),
    };
    let response = await fetchImpl(CONSOLE_MODELS_URL, {
      headers: requestHeaders,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // 某些 workspace 不需要 org header；带错 header 时回退一次，不把 token 换到别的 Host。
    if ((response.status === 401 || response.status === 403) && credential.orgId) {
      response = await fetchImpl(CONSOLE_MODELS_URL, {
        headers: { Accept: "application/json", Authorization: `Bearer ${credential.accessToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    }
    if (!response.ok) {
      throw new OpencodeAccountError(
        "credential-failed",
        `OpenCode workspace model list failed (HTTP ${response.status}).`,
      );
    }
    const document = await readJsonObject(response);
    return readWorkspaceModelIds(document);
  };

  const logout = async (): Promise<void> => {
    assertNotDisposed();
    const credential = await loadCredential();
    pending = null;
    if (credential) {
      try {
        await postJson(REVOKE_URL, {
          client_id: CLIENT_ID,
          token: credential.refreshToken,
          token_type_hint: "refresh_token",
        });
      } catch (error) {
        // 撤销是 best-effort；本地删除才是退出登录的权威结果。
        log.warn(undefined, "OpenCode Go sign-out revoke failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await deleteCredential();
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
    resolveRequestAuth,
    getWorkspaceModels,
    logout,
    dispose() {
      disposed = true;
      pending = null;
      listeners.clear();
    },
  };
}

async function fetchCatalog(
  fetchImpl: typeof globalThis.fetch,
  appVersion: string,
): Promise<readonly Record<string, unknown>[]> {
  const response = await fetchImpl(INFERENCE_MODELS_URL, {
    headers: {
      Accept: "application/json",
      "User-Agent": `zcodex/${appVersion}`,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new OpencodeAccountError(
      "credential-failed",
      `OpenCode Go model catalog failed (HTTP ${response.status}).`,
    );
  }
  const payload = await readJsonObject(response);
  const data = payload.data;
  return Array.isArray(data)
    ? data.filter((entry): entry is Record<string, unknown> => isRecord(entry))
    : [];
}

function mapCatalogModel(
  id: string,
  entry: Record<string, unknown>,
): OpencodeWorkspaceModel | null {
  const api = pickApiRoute(entry);
  if (!api) return null;
  const capabilities = isRecord(entry.capabilities) ? entry.capabilities : {};
  const limit = isRecord(entry.limit) ? entry.limit : {};
  const modalities = isRecord(entry.modalities) ? entry.modalities : {};
  const input = Array.isArray(modalities.input)
    ? modalities.input.filter((value): value is string => typeof value === "string")
    : [];
  const reasoning = isRecord(capabilities.reasoning) ? capabilities.reasoning : {};
  const efforts = Array.isArray(reasoning.effort)
    ? reasoning.effort.filter(
        (value): value is string => typeof value === "string" && !!value.trim(),
      )
    : [];
  const tools = isRecord(capabilities.tools) ? capabilities.tools : {};
  return {
    id,
    ...(readNonEmptyString(entry.name) ? { name: readNonEmptyString(entry.name)! } : {}),
    api,
    contextWindow: readPositiveNumber(limit.context) ?? DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens: readPositiveNumber(limit.output) ?? DEFAULT_MAX_OUTPUT_TOKENS,
    supportsImage: input.some((value) => value.toLowerCase().startsWith("image/")),
    supportsVideo: input.some((value) => value.toLowerCase().startsWith("video/")),
    supportsAudio: input.some((value) => value.toLowerCase().startsWith("audio/")),
    supportsPdf: input.some((value) => value.toLowerCase().includes("pdf")),
    supportsToolCall: tools.supported !== false,
    supportsJsonSchemaOutput: capabilities.structured_output === true,
    reasoningEfforts: efforts,
  };
}

function mapUnknownModel(id: string): OpencodeWorkspaceModel {
  return {
    id,
    api: { type: "openai-chat-completions", baseUrl: DEFAULT_CHAT_BASE_URL },
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    supportsImage: false,
    supportsVideo: false,
    supportsAudio: false,
    supportsPdf: false,
    supportsToolCall: true,
    supportsJsonSchemaOutput: false,
    reasoningEfforts: [],
  };
}

type WorkspaceApiRoute = OpencodeWorkspaceModel["api"];

function pickApiRoute(entry: Record<string, unknown>): WorkspaceApiRoute | null {
  const api = isRecord(entry.api) ? entry.api : {};
  const candidates: readonly [string, WorkspaceApiRoute["type"]][] = [
    ["chat-completions", "openai-chat-completions"],
    ["responses", "openai-responses"],
    ["messages", "anthropic-messages"],
    ["generate-content", "google-generative-ai"],
    ["interactions", "google-interactions"],
  ];
  for (const [key, type] of candidates) {
    const route = api[key];
    if (!isRecord(route)) continue;
    const baseUrl = readNonEmptyString(route.base_url);
    if (baseUrl) return { type, baseUrl };
  }
  return null;
}

function readWorkspaceModelIds(document: Record<string, unknown>): Set<string> {
  const ids = new Set<string>();
  const addFromModels = (models: unknown) => {
    if (Array.isArray(models)) {
      for (const entry of models) {
        if (!isRecord(entry)) continue;
        const id = readNonEmptyString(entry.id) ?? readNonEmptyString(entry.slug);
        if (id) ids.add(id);
      }
      return;
    }
    if (!isRecord(models)) return;
    for (const id of Object.keys(models)) {
      if (id.trim()) ids.add(id);
    }
  };
  for (const [key, value] of Object.entries(document)) {
    if (!/go/i.test(key) || /zen/i.test(key) || !isRecord(value)) continue;
    addFromModels(value.models);
  }
  if (ids.size > 0) return ids;
  // 兼容 workspace 接口把模型直接放在 models/data 下的形态。
  addFromModels(document.models);
  if (ids.size === 0) addFromModels(document.data);
  if (ids.size === 0) addFromModels(document);
  return ids;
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
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
