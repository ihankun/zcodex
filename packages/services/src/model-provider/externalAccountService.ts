import { withFileLock } from "@zcode/shared/node";
import type { ModelConfigObject } from "@zcode/provider";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { getCredentialsFilePath } from "#src/paths.js";
import { resolveExternalAccountModels } from "./externalAccountCatalog.js";
import { EXTERNAL_ACCOUNT_CLOUD_ADAPTERS } from "./externalAccountCloudAdapters.js";
import { EXTERNAL_ACCOUNT_OAUTH_ADAPTERS } from "./externalAccountOAuthAdapters.js";
import {
  EXTERNAL_ACCOUNT_PROVIDER_KEYS,
  ExternalAccountError,
  credentialStoreKey,
  parseCredential,
  readTimeoutFetch,
  type ExternalAccountAdapter,
  type ExternalAccountAdapterContext,
  type ExternalAccountFieldValues,
  type ExternalAccountLoginBegin,
  type ExternalAccountLoginPoll,
  type ExternalAccountProviderKey,
  type ExternalAccountRequestAuth,
  type ExternalAccountService,
  type ExternalAccountServiceOptions,
  type ExternalAccountStatus,
  type PendingExternalLogin,
  type StoredExternalCredential,
} from "./externalAccountShared.js";

const REFRESH_MARGIN_MS = 60_000;
const log = createServiceLogger("externalAccount");

const ADAPTERS: Readonly<Record<ExternalAccountProviderKey, ExternalAccountAdapter>> = {
  "xai-supergrok": EXTERNAL_ACCOUNT_OAUTH_ADAPTERS["xai-supergrok"]!,
  poe: EXTERNAL_ACCOUNT_OAUTH_ADAPTERS.poe!,
  digitalocean: EXTERNAL_ACCOUNT_OAUTH_ADAPTERS.digitalocean!,
  "gitlab-duo": EXTERNAL_ACCOUNT_OAUTH_ADAPTERS["gitlab-duo"]!,
  "snowflake-cortex": EXTERNAL_ACCOUNT_OAUTH_ADAPTERS["snowflake-cortex"]!,
  azure: EXTERNAL_ACCOUNT_CLOUD_ADAPTERS.azure!,
  "google-vertex": EXTERNAL_ACCOUNT_CLOUD_ADAPTERS["google-vertex"]!,
  "amazon-bedrock": EXTERNAL_ACCOUNT_CLOUD_ADAPTERS["amazon-bedrock"]!,
  litellm: EXTERNAL_ACCOUNT_OAUTH_ADAPTERS.litellm!,
  "claude-agent": EXTERNAL_ACCOUNT_CLOUD_ADAPTERS["claude-agent"]!,
};

export function isExternalAccountProviderKey(value: string): value is ExternalAccountProviderKey {
  return (EXTERNAL_ACCOUNT_PROVIDER_KEYS as readonly string[]).includes(value);
}

export function createExternalAccountService(
  options: ExternalAccountServiceOptions,
): ExternalAccountService {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  const env = options.env ?? process.env;
  const userAgent = `zcodex/${options.appVersion?.trim() || "unknown"}`;
  const ctx: ExternalAccountAdapterContext = { fetch: fetchImpl, now, userAgent, env };
  const listeners = new Set<() => void>();
  const pendingByProvider = new Map<ExternalAccountProviderKey, PendingExternalLogin>();
  const pollInFlight = new Map<ExternalAccountProviderKey, Promise<ExternalAccountLoginPoll>>();
  let disposed = false;

  const adapterFor = (provider: ExternalAccountProviderKey): ExternalAccountAdapter => {
    const adapter = ADAPTERS[provider];
    if (!adapter) throw new Error(`Unknown external account provider: ${provider}`);
    return adapter;
  };

  const emitChange = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        log.warn(undefined, "External account change listener failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };
  const assertNotDisposed = () => {
    if (disposed) throw new Error("External account service is disposed");
  };
  const loadCredential = async (
    provider: ExternalAccountProviderKey,
  ): Promise<StoredExternalCredential | null> =>
    parseCredential(await options.credentialService.load(credentialStoreKey(provider)));
  const saveCredential = async (
    provider: ExternalAccountProviderKey,
    credential: StoredExternalCredential,
  ): Promise<void> => {
    await options.credentialService.save(credentialStoreKey(provider), JSON.stringify(credential));
    emitChange();
  };
  const clearPending = (provider: ExternalAccountProviderKey) => {
    const pending = pendingByProvider.get(provider);
    if (!pending) return;
    pendingByProvider.delete(provider);
    try {
      pending.cleanup();
    } catch {
      // 清理失败不再覆盖登录结果。
    }
  };
  const isExpired = (credential: StoredExternalCredential, marginMs = 0): boolean =>
    credential.mode === "oauth" &&
    credential.expiresAt !== undefined &&
    credential.expiresAt <= now() + marginMs;

  const refreshIfNeeded = async (
    provider: ExternalAccountProviderKey,
    credential: StoredExternalCredential,
  ): Promise<StoredExternalCredential> => {
    const adapter = adapterFor(provider);
    if (!adapter.refresh || !isExpired(credential, REFRESH_MARGIN_MS)) return credential;
    return withFileLock(
      `${getCredentialsFilePath()}.external-account-${provider}-refresh`,
      async () => {
        const latest = (await loadCredential(provider)) ?? credential;
        if (!adapter.refresh || !isExpired(latest, REFRESH_MARGIN_MS)) return latest;
        try {
          const refreshed = await adapter.refresh(ctx, latest);
          await saveCredential(provider, refreshed);
          return refreshed;
        } catch (error) {
          const normalized =
            error instanceof ExternalAccountError
              ? error
              : new ExternalAccountError(
                  "credential-failed",
                  error instanceof Error ? error.message : String(error),
                  { cause: error },
                );
          if (normalized.reason === "not-authenticated") {
            await options.credentialService.delete(credentialStoreKey(provider));
            emitChange();
          }
          throw normalized;
        }
      },
    );
  };

  const ensureStatus = async (
    provider: ExternalAccountProviderKey,
  ): Promise<{
    readonly credential: StoredExternalCredential | null;
    readonly failure?: ExternalAccountError;
  }> => {
    const credential = await loadCredential(provider);
    if (!credential) return { credential: null };
    const adapter = adapterFor(provider);
    try {
      if (credential.mode === "external" && adapter.checkExternal) {
        const checked = await adapter.checkExternal(ctx, credential);
        if (!checked.ok) {
          return {
            credential,
            failure: new ExternalAccountError(
              "credential-failed",
              checked.message ?? "External credentials are unavailable",
            ),
          };
        }
      } else if (credential.mode === "oauth") {
        const refreshed = await refreshIfNeeded(provider, credential);
        if (isExpired(refreshed, 0) && !adapter.refresh) {
          return {
            credential: refreshed,
            failure: new ExternalAccountError(
              "not-authenticated",
              `${provider} sign-in expired. Sign in again in Model Settings.`,
            ),
          };
        }
      }
      const current = (await loadCredential(provider)) ?? credential;
      return { credential: current };
    } catch (error) {
      const normalized =
        error instanceof ExternalAccountError
          ? error
          : new ExternalAccountError(
              "credential-failed",
              error instanceof Error ? error.message : String(error),
              { cause: error },
            );
      const latest =
        error instanceof ExternalAccountError && error.reason === "not-authenticated"
          ? null
          : ((await loadCredential(provider)) ?? credential);
      return { credential: latest, failure: normalized };
    }
  };

  const litellmModels = async (
    credential: StoredExternalCredential,
  ): Promise<readonly { readonly modelId: string; readonly config: ModelConfigObject }[]> => {
    const baseURL = (credential.settings?.baseURL ?? "http://localhost:4000").replace(/\/+$/, "");
    const token = credential.mode === "key" ? credential.apiKey : credential.accessToken;
    const response = await readTimeoutFetch(fetchImpl, `${baseURL}/v1/models`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token ?? ""}`,
        "User-Agent": userAgent,
      },
      redirect: "error",
    });
    if (!response.ok) {
      throw new ExternalAccountError(
        "credential-failed",
        `LiteLLM model list failed (HTTP ${response.status})`,
      );
    }
    const payload = (await response.json()) as { data?: unknown };
    const rows = Array.isArray(payload.data) ? payload.data : [];
    const result: { modelId: string; config: ModelConfigObject }[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const id =
        typeof (row as { id?: unknown }).id === "string" ? (row as { id: string }).id.trim() : "";
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push({
        modelId: id,
        config: {
          enabled: true,
          displayName: id,
          api: { type: "openai-chat-completions", baseUrl: `${baseURL}/v1` },
          properties: {
            requiresMfjsToolSchema: false,
            contextWindow: 128_000,
            inputFormat: {
              supportsText: true,
              supportsImage: true,
              supportsVideo: false,
              supportsAudio: false,
              supportsPdf: false,
            },
            outputFormat: { supportsText: true },
            supportsToolCall: true,
            supportsJsonSchemaOutput: false,
            supportsNativeWebSearch: false,
            supportsMidConversationSystem: false,
          },
          optionSpecs: {
            reasoningLevel: { values: ["disabled"], map: "{}" },
            maxOutputTokens: { max: 8192, map: '{"max_tokens": maxOutputTokens}' },
          },
        },
      });
    }
    if (result.length === 0) {
      throw new ExternalAccountError("not-entitled", "LiteLLM proxy returned no chat models");
    }
    return result;
  };

  return {
    onDidChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async beginLogin(provider, beginOptions = {}): Promise<ExternalAccountLoginBegin> {
      assertNotDisposed();
      if (!isExternalAccountProviderKey(provider))
        throw new Error(`Unknown external account provider: ${provider}`);
      const adapter = adapterFor(provider);
      const credential = await loadCredential(provider);
      if (credential && !beginOptions.force && !isExpired(credential, REFRESH_MARGIN_MS)) {
        return { status: "already-connected" };
      }
      clearPending(provider);
      const fields: ExternalAccountFieldValues = beginOptions.fields ?? {};
      if (adapter.externalConnect) {
        const connected = await adapter.externalConnect(ctx, fields);
        await saveCredential(provider, connected);
        return { status: "already-connected" };
      }
      if (!adapter.beginLogin) throw new Error(`Provider ${provider} does not support login`);
      const result = await adapter.beginLogin(ctx, beginOptions.force ? null : credential, fields);
      if (result.pending) pendingByProvider.set(provider, result.pending);
      return result.begin;
    },
    async pollLogin(provider): Promise<ExternalAccountLoginPoll> {
      assertNotDisposed();
      if (!isExternalAccountProviderKey(provider))
        throw new Error(`Unknown external account provider: ${provider}`);
      const existing = pollInFlight.get(provider);
      if (existing) return existing;
      const run = (async (): Promise<ExternalAccountLoginPoll> => {
        const pending = pendingByProvider.get(provider);
        if (!pending)
          return { status: "error", message: "Login is not active. Start sign-in again." };
        if (now() >= pending.expiresAt) {
          clearPending(provider);
          return { status: "expired", message: "Sign-in expired. Start sign-in again." };
        }
        if (pending.poll && !pending.outcome) {
          const outcome = await pending.poll();
          if (outcome) pending.outcome = outcome;
        }
        if (!pending.outcome)
          return {
            status: "pending",
            ...(pending.intervalMs ? { intervalMs: pending.intervalMs } : {}),
          };
        const outcome = pending.outcome;
        clearPending(provider);
        if (outcome.kind === "success") {
          await saveCredential(provider, outcome.credential);
          return {
            status: "success",
            ...(outcome.credential.accountLabel
              ? { accountLabel: outcome.credential.accountLabel }
              : {}),
          };
        }
        return {
          status: outcome.status,
          ...(outcome.message ? { message: outcome.message } : {}),
        };
      })();
      pollInFlight.set(provider, run);
      try {
        return await run;
      } finally {
        pollInFlight.delete(provider);
      }
    },
    async cancelLogin(provider): Promise<void> {
      clearPending(provider);
    },
    async getStatus(provider): Promise<ExternalAccountStatus> {
      assertNotDisposed();
      if (!isExternalAccountProviderKey(provider))
        throw new Error(`Unknown external account provider: ${provider}`);
      const adapter = adapterFor(provider);
      const { credential, failure } = await ensureStatus(provider);
      if (!credential) {
        return {
          connected: false,
          availability: "unavailable",
          unavailableReason: failure?.reason ?? "not-authenticated",
          supportsKey: adapter.supportsKey,
          hasKey: false,
        };
      }
      if (failure) {
        return {
          connected: false,
          availability: "unavailable",
          unavailableReason: failure.reason,
          ...(credential.accountLabel ? { accountLabel: credential.accountLabel } : {}),
          supportsKey: adapter.supportsKey,
          hasKey: credential.mode === "key",
        };
      }
      return {
        connected: true,
        availability: "available",
        ...(credential.accountLabel ? { accountLabel: credential.accountLabel } : {}),
        supportsKey: adapter.supportsKey,
        hasKey: credential.mode === "key",
      };
    },
    async logout(provider): Promise<void> {
      assertNotDisposed();
      clearPending(provider);
      await options.credentialService.delete(credentialStoreKey(provider));
      emitChange();
    },
    async saveApiKey(provider, input): Promise<void> {
      assertNotDisposed();
      if (!isExternalAccountProviderKey(provider))
        throw new Error(`Unknown external account provider: ${provider}`);
      const adapter = adapterFor(provider);
      if (!adapter.supportsKey)
        throw new Error(`Provider ${provider} does not support API key login`);
      const apiKey = input.apiKey.trim();
      if (!apiKey) throw new Error("API Key is required");
      clearPending(provider);
      const credential = adapter.saveKey
        ? await adapter.saveKey(ctx, apiKey, input.fields ?? {})
        : { mode: "key" as const, apiKey, settings: input.fields, updatedAt: now() };
      await saveCredential(provider, credential);
    },
    async resolveRequestAuth(provider, input): Promise<ExternalAccountRequestAuth> {
      assertNotDisposed();
      if (!isExternalAccountProviderKey(provider))
        throw new Error(`Unknown external account provider: ${provider}`);
      const adapter = adapterFor(provider);
      let credential = await loadCredential(provider);
      if (!credential) {
        throw new ExternalAccountError(
          "not-authenticated",
          `${provider} is not connected. Connect it in Model Settings.`,
        );
      }
      if (credential.mode === "oauth") {
        credential = await refreshIfNeeded(provider, credential);
        if (isExpired(credential, 0) && !adapter.refresh) {
          throw new ExternalAccountError(
            "not-authenticated",
            `${provider} sign-in expired. Sign in again in Model Settings.`,
          );
        }
      }
      if (!adapter.resolveAuth) {
        throw new ExternalAccountError(
          "credential-failed",
          `${provider} does not support model requests`,
        );
      }
      return adapter.resolveAuth(ctx, credential, input);
    },
    async getModels(
      provider,
    ): Promise<readonly { readonly modelId: string; readonly config: ModelConfigObject }[]> {
      assertNotDisposed();
      if (!isExternalAccountProviderKey(provider))
        throw new Error(`Unknown external account provider: ${provider}`);
      if (provider === "litellm") {
        const credential = await loadCredential(provider);
        if (!credential)
          throw new ExternalAccountError("not-authenticated", "LiteLLM is not connected");
        return litellmModels(credential);
      }
      return resolveExternalAccountModels(provider);
    },
    dispose() {
      disposed = true;
      for (const provider of pendingByProvider.keys()) clearPending(provider);
      listeners.clear();
    },
  };
}

export type {
  ExternalAccountProviderKey,
  ExternalAccountService,
} from "./externalAccountShared.js";
