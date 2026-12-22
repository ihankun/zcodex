import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { ModelConfigObject } from "@zcode/provider";
import type { ICredentialService } from "../credential/credential.js";

import type {
  ExternalAccountFieldValues,
  ExternalAccountProviderKey,
} from "./externalAccountTypes.js";
export type {
  ExternalAccountFieldValues,
  ExternalAccountProviderKey,
} from "./externalAccountTypes.js";

export const EXTERNAL_ACCOUNT_PROVIDER_KEYS: readonly ExternalAccountProviderKey[] = [
  "xai-supergrok",
  "poe",
  "digitalocean",
  "gitlab-duo",
  "snowflake-cortex",
  "azure",
  "google-vertex",
  "amazon-bedrock",
  "litellm",
  "claude-agent",
];

export type ExternalAccountUnavailableReason =
  | "not-authenticated"
  | "credential-failed"
  | "not-entitled";

export class ExternalAccountError extends Error {
  readonly reason: ExternalAccountUnavailableReason;

  constructor(
    reason: ExternalAccountUnavailableReason,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "ExternalAccountError";
    this.reason = reason;
  }
}

export interface ExternalAccountLoginBegin {
  readonly status: "pending" | "already-connected";
  readonly authorizeUrl?: string;
  readonly userCode?: string;
  readonly verificationUri?: string;
  readonly expiresAt?: number;
  readonly intervalMs?: number;
  readonly instructions?: string;
}

export type ExternalAccountLoginPoll =
  | { readonly status: "pending"; readonly intervalMs?: number }
  | { readonly status: "success"; readonly accountLabel?: string }
  | {
      readonly status: "expired" | "denied" | "cancelled" | "error";
      readonly message?: string;
    };

export interface ExternalAccountStatus {
  readonly connected: boolean;
  readonly availability: "available" | "unavailable" | "unknown";
  readonly unavailableReason?: ExternalAccountUnavailableReason;
  readonly accountLabel?: string;
  readonly supportsKey: boolean;
  readonly hasKey: boolean;
}

export interface ExternalAccountRequestAuth {
  readonly apiKey?: string;
  readonly headers?: Record<string, string>;
  readonly baseURL?: string;
  /** 仅内部请求期临时凭据（例如 AWS SSO 临时密钥），不得写入配置或日志。 */
  readonly credentials?: Record<string, string>;
}

export interface ExternalAccountService {
  readonly onDidChange: (listener: () => void) => () => void;
  beginLogin(
    provider: ExternalAccountProviderKey,
    options?: {
      readonly force?: boolean;
      readonly fields?: ExternalAccountFieldValues;
    },
  ): Promise<ExternalAccountLoginBegin>;
  pollLogin(provider: ExternalAccountProviderKey): Promise<ExternalAccountLoginPoll>;
  cancelLogin(provider: ExternalAccountProviderKey): Promise<void>;
  getStatus(provider: ExternalAccountProviderKey): Promise<ExternalAccountStatus>;
  logout(provider: ExternalAccountProviderKey): Promise<void>;
  saveApiKey(
    provider: ExternalAccountProviderKey,
    input: { readonly apiKey: string; readonly fields?: ExternalAccountFieldValues },
  ): Promise<void>;
  resolveRequestAuth(
    provider: ExternalAccountProviderKey,
    input: { readonly providerId: string; readonly modelId?: string },
  ): Promise<ExternalAccountRequestAuth>;
  getModels(
    provider: ExternalAccountProviderKey,
  ): Promise<readonly { readonly modelId: string; readonly config: ModelConfigObject }[]>;
  dispose(): void;
}

export interface StoredExternalCredential {
  readonly mode: "oauth" | "key" | "external";
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly apiKey?: string;
  readonly expiresAt?: number;
  readonly settings?: ExternalAccountFieldValues;
  readonly accountLabel?: string;
  readonly updatedAt: number;
}

export interface ExternalAccountServiceOptions {
  readonly credentialService: Pick<ICredentialService, "load" | "save" | "delete">;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly appVersion?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface LoopbackListener {
  readonly port: number;
  readonly close: () => void;
  readonly server: Server;
}

export async function listenLoopback(input: {
  readonly port: number;
  readonly host?: string;
  readonly handler: (request: IncomingMessage, response: ServerResponse) => void;
}): Promise<LoopbackListener> {
  const server = createServer((request, response) => {
    try {
      input.handler(request, response);
    } catch {
      response.writeHead(500).end("Internal error");
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.port, input.host ?? "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Loopback server did not expose a port");
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    server.close();
  };
  return { port: address.port, close, server };
}

export function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function parseCredential(raw: string | null): StoredExternalCredential | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const mode = parsed.mode;
    if (mode !== "oauth" && mode !== "key" && mode !== "external") return null;
    const updatedAt = readPositiveNumber(parsed.updatedAt);
    if (updatedAt === undefined) return null;
    const settings = parseSettings(parsed.settings);
    const accessToken = readNonEmptyString(parsed.accessToken);
    const refreshToken = readNonEmptyString(parsed.refreshToken);
    const apiKey = readNonEmptyString(parsed.apiKey);
    const expiresAt = readPositiveNumber(parsed.expiresAt);
    const accountLabel = readNonEmptyString(parsed.accountLabel);
    if (mode === "oauth" && !accessToken && !refreshToken) return null;
    if (mode === "key" && !apiKey) return null;
    return {
      mode,
      ...(accessToken ? { accessToken } : {}),
      ...(refreshToken ? { refreshToken } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(settings ? { settings } : {}),
      ...(accountLabel ? { accountLabel } : {}),
      updatedAt,
    };
  } catch {
    return null;
  }
}

function parseSettings(value: unknown): ExternalAccountFieldValues | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string" && entry.trim()) result[key] = entry.trim();
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function credentialStoreKey(provider: ExternalAccountProviderKey): string {
  return `external-account:${provider}:credential`;
}

export function normalizeBaseURL(value: string | undefined, fallback: string): string {
  const raw = value?.trim() || fallback;
  return raw.replace(/\/+$/, "");
}

export function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export async function pkcePair(): Promise<{
  readonly verifier: string;
  readonly challenge: string;
}> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

export function oauthState(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function parseCallbackError(params: URLSearchParams, state: string): string | undefined {
  if (params.get("state") && params.get("state") !== state) return "Invalid OAuth state";
  return (
    params.get("error_description") ??
    params.get("error") ??
    (!params.get("code") ? "Missing authorization code" : undefined)
  );
}

export async function readJson(
  response: Response,
  timeoutMs = 30_000,
): Promise<Record<string, unknown> | null> {
  void timeoutMs;
  try {
    const value: unknown = await response.json();
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export type ExternalAccountLoginResult =
  | { readonly kind: "success"; readonly credential: StoredExternalCredential }
  | {
      readonly kind: "failure";
      readonly status: "expired" | "denied" | "cancelled" | "error";
      readonly message?: string;
    };

export interface PendingExternalLogin {
  readonly expiresAt: number;
  readonly intervalMs?: number;
  cleanup: () => void;
  outcome?: ExternalAccountLoginResult;
  poll?: () => Promise<ExternalAccountLoginResult | null>;
}

export interface ExternalAccountAdapterContext {
  readonly fetch: typeof globalThis.fetch;
  readonly now: () => number;
  readonly userAgent: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface ExternalAccountAdapter {
  readonly supportsKey: boolean;
  beginLogin?(
    ctx: ExternalAccountAdapterContext,
    credential: StoredExternalCredential | null,
    fields: ExternalAccountFieldValues,
  ): Promise<{
    readonly begin: ExternalAccountLoginBegin;
    readonly pending?: PendingExternalLogin;
  }>;
  refresh?(
    ctx: ExternalAccountAdapterContext,
    credential: StoredExternalCredential,
  ): Promise<StoredExternalCredential>;
  resolveAuth?(
    ctx: ExternalAccountAdapterContext,
    credential: StoredExternalCredential,
    input: { readonly providerId: string; readonly modelId?: string },
  ): Promise<ExternalAccountRequestAuth>;
  saveKey?(
    ctx: ExternalAccountAdapterContext,
    apiKey: string,
    fields: ExternalAccountFieldValues,
  ): Promise<StoredExternalCredential>;
  /** 外部 CLI / 本机凭证连接：成功时直接保存为 external 凭据，无需浏览器。 */
  externalConnect?(
    ctx: ExternalAccountAdapterContext,
    fields: ExternalAccountFieldValues,
  ): Promise<StoredExternalCredential>;
  /** 校验 external 凭据是否仍可用（例如 Azure CLI / gcloud / AWS / Claude Code）。 */
  checkExternal?(
    ctx: ExternalAccountAdapterContext,
    credential: StoredExternalCredential,
  ): Promise<{ readonly ok: boolean; readonly message?: string }>;
}

export type { Server };

export async function readTimeoutFetch(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetchImpl(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(30_000),
  });
}

export function formBody(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, value);
  }
  return params.toString();
}

export function readErrorText(payload: Record<string, unknown> | null): string | undefined {
  if (!payload) return undefined;
  return (
    readNonEmptyString(payload.error_description) ??
    readNonEmptyString(payload.message) ??
    readNonEmptyString(payload.detail) ??
    readNonEmptyString(payload.error)
  );
}
