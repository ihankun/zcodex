/* eslint-disable max-lines -- 六种外部 OAuth/设备码适配器共享 pending/refresh 边界，拆分后更难追踪回调时序。 */
import {
  ExternalAccountError,
  formBody,
  listenLoopback,
  normalizeBaseURL,
  oauthState,
  pkcePair,
  readErrorText,
  readJson,
  readNonEmptyString,
  readPositiveNumber,
  readTimeoutFetch,
  type ExternalAccountAdapter,
  type ExternalAccountAdapterContext,
  type ExternalAccountFieldValues,
  type ExternalAccountLoginBegin,
  type ExternalAccountLoginResult,
  type PendingExternalLogin,
  type StoredExternalCredential,
} from "./externalAccountShared.js";

const LOGIN_EXPIRES_MS = 10 * 60_000;
const POE_CLIENT_ID = "client_728290227fc048cc9262091a1ea197ea";
const GITLAB_CLIENT_ID = "fd180700a8f9c5d5557aca231632dd0611a1135a3bb510a741d5a988a3394fa7";
const XAI_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
const XAI_ISSUER = "https://auth.x.ai/oauth2";
const XAI_SCOPE = "openid profile email offline_access grok-cli:access api:access";
const DIGITALOCEAN_CLIENT_ID = "b1a6c5158156caac821fd1b30253ca8acb52454a48fa744420e41889cb589f82";
const SNOWFLAKE_CLIENT_ID = "LOCAL_APPLICATION";

function oauthCredential(input: {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  settings?: ExternalAccountFieldValues;
  accountLabel?: string;
  now: number;
}): StoredExternalCredential {
  return {
    mode: "oauth",
    accessToken: input.accessToken,
    ...(input.refreshToken ? { refreshToken: input.refreshToken } : {}),
    ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    ...(input.settings ? { settings: input.settings } : {}),
    ...(input.accountLabel ? { accountLabel: input.accountLabel } : {}),
    updatedAt: input.now,
  };
}

function keyCredential(
  apiKey: string,
  settings: ExternalAccountFieldValues | undefined,
  now: number,
): StoredExternalCredential {
  return {
    mode: "key",
    apiKey,
    ...(settings ? { settings } : {}),
    updatedAt: now,
  };
}

function loginFailure(
  status: "expired" | "denied" | "cancelled" | "error",
  message: string,
): ExternalAccountLoginResult {
  return { kind: "failure", status, message };
}

function htmlResponse(
  response: import("node:http").ServerResponse,
  status: number,
  message: string,
): void {
  response
    .writeHead(status, { "Content-Type": "text/html; charset=utf-8" })
    .end(
      `<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:24px">${message}</body>`,
    );
}

function callbackFailureFromSearch(
  params: URLSearchParams,
): ExternalAccountLoginResult | undefined {
  const error = params.get("error_description") ?? params.get("error");
  if (!error) return undefined;
  const status = params.get("error") === "access_denied" ? ("denied" as const) : ("error" as const);
  return loginFailure(status, error);
}

function readExpiry(payload: Record<string, unknown>, now: number, fallbackSeconds = 3600): number {
  return now + (readPositiveNumber(payload.expires_in) ?? fallbackSeconds) * 1000;
}

function tokenHeaders(ctx: ExternalAccountAdapterContext): Record<string, string> {
  return {
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded",
    "User-Agent": ctx.userAgent,
  };
}

async function postToken(
  ctx: ExternalAccountAdapterContext,
  url: string,
  body: Record<string, string | undefined>,
  extraHeaders?: Record<string, string>,
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly payload: Record<string, unknown> | null;
}> {
  const response = await readTimeoutFetch(ctx.fetch, url, {
    method: "POST",
    headers: { ...tokenHeaders(ctx), ...extraHeaders },
    body: formBody(body),
    redirect: "error",
  });
  return { ok: response.ok, status: response.status, payload: await readJson(response) };
}

function createLoopbackCallback(input: {
  readonly ctx: ExternalAccountAdapterContext;
  readonly port?: number;
  readonly path?: string;
  readonly state: string;
  readonly pending: PendingExternalLogin;
  readonly onCallback: (params: URLSearchParams) => Promise<void>;
}): Promise<{ readonly redirectUri: string; readonly close: () => void }> {
  return listenLoopback({
    port: input.port ?? 0,
    host: "127.0.0.1",
    handler: (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method !== "GET" || url.pathname !== (input.path ?? "/callback")) {
        response.writeHead(404).end();
        return;
      }
      if (url.searchParams.get("state") !== input.state) {
        htmlResponse(response, 400, "Invalid OAuth state");
        input.pending.outcome ??= loginFailure("error", "Invalid OAuth state");
        return;
      }
      const failure = callbackFailureFromSearch(url.searchParams);
      if (failure) {
        htmlResponse(
          response,
          400,
          failure.kind === "failure" ? (failure.message ?? "Login failed") : "",
        );
        input.pending.outcome ??= failure;
        return;
      }
      if (!url.searchParams.get("code") && !url.hash) {
        htmlResponse(response, 400, "Missing authorization code");
        input.pending.outcome ??= loginFailure("error", "Missing authorization code");
        return;
      }
      htmlResponse(response, 200, "Authorization received. You can close this window.");
      void input.onCallback(url.searchParams).catch((error: unknown) => {
        input.pending.outcome ??= loginFailure(
          "error",
          error instanceof Error ? error.message : String(error),
        );
      });
    },
  }).then((listener) => ({
    redirectUri: `http://127.0.0.1:${listener.port}${input.path ?? "/callback"}`,
    close: listener.close,
  }));
}

async function beginPoeLogin(
  ctx: ExternalAccountAdapterContext,
): Promise<{ readonly begin: ExternalAccountLoginBegin; readonly pending: PendingExternalLogin }> {
  const state = oauthState();
  const { verifier, challenge } = await pkcePair();
  const pending: PendingExternalLogin = {
    expiresAt: ctx.now() + LOGIN_EXPIRES_MS,
    cleanup: () => {},
  };
  let redirectUri = "";
  const listener = await createLoopbackCallback({
    ctx,
    state,
    pending,
    onCallback: async (params) => {
      const code = params.get("code") ?? "";
      const result = await postToken(ctx, "https://api.poe.com/token", {
        grant_type: "authorization_code",
        client_id: POE_CLIENT_ID,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      });
      const apiKey = readNonEmptyString(result.payload?.api_key);
      if (!result.ok || !apiKey) {
        pending.outcome = loginFailure(
          "error",
          readErrorText(result.payload) ?? `Poe token exchange failed (HTTP ${result.status})`,
        );
        return;
      }
      const expiresIn = readPositiveNumber(result.payload?.api_key_expires_in);
      pending.outcome = {
        kind: "success",
        credential: oauthCredential({
          accessToken: apiKey,
          ...(expiresIn !== undefined ? { expiresAt: ctx.now() + expiresIn * 1000 } : {}),
          accountLabel: "Poe",
          now: ctx.now(),
        }),
      };
    },
  });
  redirectUri = listener.redirectUri;
  pending.cleanup = listener.close;
  const authorizeUrl = `https://poe.com/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: POE_CLIENT_ID,
    redirect_uri: listener.redirectUri,
    scope: "apikey:create",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  }).toString()}`;
  return {
    begin: {
      status: "pending",
      authorizeUrl,
      expiresAt: pending.expiresAt,
      instructions: "Complete authorization in your browser.",
    },
    pending,
  };
}

function beginDigitalOceanLogin(
  ctx: ExternalAccountAdapterContext,
): Promise<{ readonly begin: ExternalAccountLoginBegin; readonly pending: PendingExternalLogin }> {
  return (async () => {
    const state = oauthState();
    const pending: PendingExternalLogin = {
      expiresAt: ctx.now() + LOGIN_EXPIRES_MS,
      cleanup: () => {},
    };
    const html = `<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:24px">Completing DigitalOcean sign-in...</body><script>
const params = new URLSearchParams(location.hash.slice(1));
fetch("/auth/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
  access_token: params.get("access_token"), expires_in: params.get("expires_in"), state: params.get("state"),
  error: params.get("error"), error_description: params.get("error_description")
}) }).then(() => { document.body.textContent = "Authorization received. You can close this window."; });
</script>`;
    const listener = await listenLoopback({
      port: 1456,
      host: "localhost",
      handler: (request, response) => {
        const url = new URL(request.url ?? "/", "http://localhost");
        if (request.method === "GET" && url.pathname === "/auth/callback") {
          response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
          return;
        }
        if (request.method === "POST" && url.pathname === "/auth/token") {
          const chunks: Buffer[] = [];
          request.on("data", (chunk: Buffer) => chunks.push(chunk));
          request.on("end", () => {
            let payload: Record<string, unknown> = {};
            try {
              const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              if (value && typeof value === "object" && !Array.isArray(value)) {
                payload = value as Record<string, unknown>;
              }
            } catch {
              payload = {};
            }
            const accessToken = readNonEmptyString(payload.access_token);
            const error =
              readNonEmptyString(payload.error_description) ?? readNonEmptyString(payload.error);
            if (payload.state !== state) {
              response
                .writeHead(400, { "Content-Type": "application/json" })
                .end('{"error":"invalid_state"}');
              pending.outcome ??= loginFailure("error", "Invalid OAuth state");
              return;
            }
            if (error || !accessToken) {
              response.writeHead(400).end("Login failed");
              pending.outcome ??= loginFailure(
                payload.error === "access_denied" ? "denied" : "error",
                error ?? "Missing access token",
              );
              return;
            }
            const expires = readPositiveNumber(payload.expires_in) ?? 60 * 60 * 24 * 30;
            pending.outcome = {
              kind: "success",
              credential: oauthCredential({
                accessToken,
                expiresAt: ctx.now() + expires * 1000,
                accountLabel: "DigitalOcean",
                now: ctx.now(),
              }),
            };
            response.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
            listener.close();
          });
          return;
        }
        response.writeHead(404).end("Not found");
      },
    });
    pending.cleanup = listener.close;
    const redirect = "http://localhost:1456/auth/callback";
    return {
      begin: {
        status: "pending",
        authorizeUrl: `https://cloud.digitalocean.com/v1/oauth/authorize?${new URLSearchParams({
          response_type: "token",
          client_id: DIGITALOCEAN_CLIENT_ID,
          redirect_uri: redirect,
          scope: "genai:read inference:query",
          state,
        }).toString()}`,
        expiresAt: pending.expiresAt,
        instructions: "Complete authorization in your browser.",
      },
      pending,
    };
  })();
}

async function beginGitLabLogin(
  ctx: ExternalAccountAdapterContext,
  fields: ExternalAccountFieldValues,
): Promise<{ readonly begin: ExternalAccountLoginBegin; readonly pending: PendingExternalLogin }> {
  const instanceUrl = normalizeBaseURL(fields.instanceUrl, "https://gitlab.com");
  const customClient = ctx.env.GITLAB_OAUTH_CLIENT_ID?.trim();
  if (!customClient && new URL(instanceUrl).host !== "gitlab.com") {
    throw new Error(
      "Self-managed GitLab OAuth requires GITLAB_OAUTH_CLIENT_ID; otherwise use a Personal Access Token.",
    );
  }
  const clientId = customClient || GITLAB_CLIENT_ID;
  const state = oauthState();
  const { verifier, challenge } = await pkcePair();
  const pending: PendingExternalLogin = {
    expiresAt: ctx.now() + LOGIN_EXPIRES_MS,
    cleanup: () => {},
  };
  const redirect = "http://127.0.0.1:8080/callback";
  const listener = await listenLoopback({
    port: 8080,
    host: "127.0.0.1",
    handler: (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method !== "GET" || url.pathname !== "/callback") {
        response.writeHead(404).end();
        return;
      }
      if (url.searchParams.get("state") !== state) {
        htmlResponse(response, 400, "Invalid OAuth state");
        pending.outcome ??= loginFailure("error", "Invalid OAuth state");
        return;
      }
      const failure = callbackFailureFromSearch(url.searchParams);
      if (failure || !url.searchParams.get("code")) {
        htmlResponse(response, 400, "GitLab authorization failed");
        pending.outcome ??= failure ?? loginFailure("error", "Missing authorization code");
        return;
      }
      htmlResponse(response, 200, "Authorization received. You can close this window.");
      void postToken(ctx, `${instanceUrl}/oauth/token`, {
        grant_type: "authorization_code",
        code: url.searchParams.get("code") ?? "",
        redirect_uri: redirect,
        code_verifier: verifier,
        client_id: clientId,
      }).then(
        (result) => {
          const accessToken = readNonEmptyString(result.payload?.access_token);
          if (!result.ok || !accessToken) {
            pending.outcome = loginFailure(
              "error",
              readErrorText(result.payload) ??
                `GitLab token exchange failed (HTTP ${result.status})`,
            );
            return;
          }
          pending.outcome = {
            kind: "success",
            credential: oauthCredential({
              accessToken,
              refreshToken: readNonEmptyString(result.payload?.refresh_token),
              expiresAt: readExpiry(result.payload ?? {}, ctx.now(), 7200),
              settings: { instanceUrl, clientId },
              accountLabel: new URL(instanceUrl).host,
              now: ctx.now(),
            }),
          };
        },
        (error: unknown) => {
          pending.outcome = loginFailure(
            "error",
            error instanceof Error ? error.message : String(error),
          );
        },
      );
    },
  });
  pending.cleanup = listener.close;
  return {
    begin: {
      status: "pending",
      authorizeUrl: `${instanceUrl}/oauth/authorize?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirect,
        response_type: "code",
        state,
        scope: "api",
        code_challenge: challenge,
        code_challenge_method: "S256",
      }).toString()}`,
      expiresAt: pending.expiresAt,
      instructions: "Complete authorization in your browser.",
    },
    pending,
  };
}

function normalizeSnowflakeAccount(value: string | undefined): string {
  return (value ?? "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .replace(/\.snowflakecomputing\.com$/i, "");
}

async function snowflakeToken(
  ctx: ExternalAccountAdapterContext,
  account: string,
  body: Record<string, string | undefined>,
): Promise<StoredExternalCredential> {
  const issuer = `https://${account}.snowflakecomputing.com`;
  const basic = Buffer.from(`${SNOWFLAKE_CLIENT_ID}:${SNOWFLAKE_CLIENT_ID}`).toString("base64");
  const result = await postToken(
    ctx,
    `${issuer}/oauth/token-request`,
    {
      ...body,
      client_id: SNOWFLAKE_CLIENT_ID,
    },
    { Authorization: `Basic ${basic}` },
  );
  const accessToken = readNonEmptyString(result.payload?.access_token);
  const refreshToken = readNonEmptyString(result.payload?.refresh_token);
  if (!result.ok || !accessToken) {
    throw new ExternalAccountError(
      result.status === 400 || result.status === 401 ? "not-authenticated" : "credential-failed",
      readErrorText(result.payload) ?? `Snowflake token request failed (HTTP ${result.status})`,
    );
  }
  const role = typeof body.role === "string" ? body.role.trim() : "";
  return oauthCredential({
    accessToken,
    refreshToken: refreshToken ?? readNonEmptyString(body.refresh_token),
    expiresAt: readExpiry(result.payload ?? {}, ctx.now(), 600),
    settings: { account, ...(role ? { role } : {}) },
    accountLabel: account,
    now: ctx.now(),
  });
}

async function beginSnowflakeLogin(
  ctx: ExternalAccountAdapterContext,
  fields: ExternalAccountFieldValues,
): Promise<{ readonly begin: ExternalAccountLoginBegin; readonly pending: PendingExternalLogin }> {
  const account = normalizeSnowflakeAccount(fields.account);
  if (!account) throw new Error("Snowflake account is required");
  const role = fields.role?.trim() ?? "";
  const state = oauthState();
  const { verifier, challenge } = await pkcePair();
  const pending: PendingExternalLogin = {
    expiresAt: ctx.now() + LOGIN_EXPIRES_MS,
    cleanup: () => {},
  };
  const listener = await listenLoopback({
    port: 0,
    host: "127.0.0.1",
    handler: (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method !== "GET" || url.pathname !== "/") {
        response.writeHead(404).end();
        return;
      }
      if (url.searchParams.get("state") !== state) {
        htmlResponse(response, 400, "Invalid OAuth state");
        pending.outcome ??= loginFailure("error", "Invalid OAuth state");
        return;
      }
      const failure = callbackFailureFromSearch(url.searchParams);
      if (failure || !url.searchParams.get("code")) {
        htmlResponse(response, 400, "Snowflake authorization failed");
        pending.outcome ??= failure ?? loginFailure("error", "Missing authorization code");
        return;
      }
      htmlResponse(response, 200, "Authorization received. You can close this window.");
      void snowflakeToken(ctx, account, {
        grant_type: "authorization_code",
        code: url.searchParams.get("code") ?? "",
        redirect_uri,
        code_verifier: verifier,
      }).then(
        (credential) => {
          pending.outcome = { kind: "success", credential };
        },
        (error: unknown) => {
          pending.outcome = loginFailure(
            "error",
            error instanceof Error ? error.message : String(error),
          );
        },
      );
    },
  });
  const redirect_uri = `http://127.0.0.1:${listener.port}/`;
  pending.cleanup = listener.close;
  const scope = role ? `refresh_token session:role:${encodeURIComponent(role)}` : "refresh_token";
  const authorizeUrl = `https://${account}.snowflakecomputing.com/oauth/authorize?${new URLSearchParams(
    {
      client_id: SNOWFLAKE_CLIENT_ID,
      response_type: "code",
      redirect_uri,
      state,
      scope,
      code_challenge: challenge,
      code_challenge_method: "S256",
    },
  ).toString()}`;
  return {
    begin: {
      status: "pending",
      authorizeUrl,
      expiresAt: pending.expiresAt,
      instructions: "Complete Snowflake sign-in in your browser.",
    },
    pending,
  };
}

async function beginLiteLLMLogin(
  ctx: ExternalAccountAdapterContext,
  fields: ExternalAccountFieldValues,
): Promise<{ readonly begin: ExternalAccountLoginBegin; readonly pending: PendingExternalLogin }> {
  const baseURL = normalizeBaseURL(fields.baseURL, "http://localhost:4000");
  const root = baseURL.replace(/\/v1$/, "");
  const response = await readTimeoutFetch(ctx.fetch, `${root}/.well-known/litellm-cli-auth`, {
    headers: { Accept: "application/json", "User-Agent": ctx.userAgent },
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(
      `This LiteLLM proxy does not offer browser sign-in (requires LiteLLM v1.99.0+). Use a LiteLLM API key instead.`,
    );
  }
  const contract = await readJson(response);
  const authorizationEndpoint = readNonEmptyString(contract?.authorization_endpoint);
  const tokenEndpoint = readNonEmptyString(contract?.token_endpoint);
  const registrationEndpoint = readNonEmptyString(contract?.registration_endpoint);
  const resource = readNonEmptyString(contract?.resource);
  if (!authorizationEndpoint || !tokenEndpoint || !registrationEndpoint || !resource) {
    throw new Error("LiteLLM sign-in discovery response is incomplete");
  }
  const state = oauthState();
  const { verifier, challenge } = await pkcePair();
  const pending: PendingExternalLogin = {
    expiresAt: ctx.now() + LOGIN_EXPIRES_MS,
    cleanup: () => {},
  };
  let clientId = "";
  const listener = await listenLoopback({
    port: 0,
    host: "127.0.0.1",
    handler: (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method !== "GET" || url.pathname !== "/callback") {
        response.writeHead(404).end();
        return;
      }
      if (url.searchParams.get("state") !== state) {
        htmlResponse(response, 400, "Invalid OAuth state");
        pending.outcome ??= loginFailure("error", "Invalid OAuth state");
        return;
      }
      const failure = callbackFailureFromSearch(url.searchParams);
      if (failure || !url.searchParams.get("code")) {
        htmlResponse(response, 400, "LiteLLM authorization failed");
        pending.outcome ??= failure ?? loginFailure("error", "Missing authorization code");
        return;
      }
      htmlResponse(response, 200, "Authorization received. You can close this window.");
      void (async () => {
        const redirectUri = `http://127.0.0.1:${listener.port}/callback`;
        const token = await postToken(ctx, tokenEndpoint, {
          grant_type: "authorization_code",
          code: url.searchParams.get("code") ?? "",
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
          resource,
        });
        const accessToken = readNonEmptyString(token.payload?.access_token);
        if (!token.ok || !accessToken) {
          pending.outcome = loginFailure(
            "error",
            readErrorText(token.payload) ?? `LiteLLM token exchange failed (HTTP ${token.status})`,
          );
          return;
        }
        pending.outcome = {
          kind: "success",
          credential: oauthCredential({
            accessToken,
            refreshToken: readNonEmptyString(token.payload?.refresh_token),
            expiresAt: readExpiry(token.payload ?? {}, ctx.now(), 3600),
            settings: {
              baseURL: root,
              clientId,
              tokenEndpoint,
              resource,
            },
            accountLabel: readNonEmptyString(token.payload?.user_id) ?? root,
            now: ctx.now(),
          }),
        };
      })().catch((error: unknown) => {
        pending.outcome = loginFailure(
          "error",
          error instanceof Error ? error.message : String(error),
        );
      });
    },
  });
  const redirectUri = `http://127.0.0.1:${listener.port}/callback`;
  const registered = await readTimeoutFetch(ctx.fetch, registrationEndpoint, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": ctx.userAgent,
    },
    body: JSON.stringify({
      client_name: "zcodex",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
    redirect: "error",
  });
  const registeredPayload = await readJson(registered);
  clientId = readNonEmptyString(registeredPayload?.client_id) ?? "";
  if (!registered.ok || !clientId) {
    listener.close();
    throw new Error(
      readErrorText(registeredPayload) ??
        `LiteLLM client registration failed (HTTP ${registered.status})`,
    );
  }
  pending.cleanup = listener.close;
  return {
    begin: {
      status: "pending",
      authorizeUrl: `${authorizationEndpoint}?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource,
      }).toString()}`,
      expiresAt: pending.expiresAt,
      instructions: "Sign in to LiteLLM in your browser.",
    },
    pending,
  };
}

async function beginXaiLogin(
  ctx: ExternalAccountAdapterContext,
): Promise<{ readonly begin: ExternalAccountLoginBegin; readonly pending: PendingExternalLogin }> {
  const response = await readTimeoutFetch(ctx.fetch, `${XAI_ISSUER}/device/code`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": ctx.userAgent,
    },
    body: formBody({ client_id: XAI_CLIENT_ID, scope: XAI_SCOPE }),
    redirect: "error",
  });
  const payload = await readJson(response);
  const deviceCode = readNonEmptyString(payload?.device_code);
  const userCode = readNonEmptyString(payload?.user_code);
  const verificationUri = readNonEmptyString(payload?.verification_uri);
  if (!response.ok || !deviceCode || !userCode || !verificationUri) {
    throw new ExternalAccountError(
      "credential-failed",
      readErrorText(payload) ?? `xAI device authorization failed (HTTP ${response.status})`,
    );
  }
  const intervalMs = Math.max((readPositiveNumber(payload?.interval) ?? 5) * 1000, 1000);
  const expiresAt = ctx.now() + (readPositiveNumber(payload?.expires_in) ?? 300) * 1000;
  const pending: PendingExternalLogin = {
    expiresAt,
    intervalMs,
    cleanup: () => {},
  };
  pending.poll = async () => {
    if (ctx.now() >= expiresAt) return loginFailure("expired", "xAI device authorization expired");
    const result = await postToken(ctx, `${XAI_ISSUER}/token`, {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      client_id: XAI_CLIENT_ID,
      device_code: deviceCode,
    });
    const accessToken = readNonEmptyString(result.payload?.access_token);
    if (result.ok && accessToken) {
      return {
        kind: "success",
        credential: oauthCredential({
          accessToken,
          refreshToken: readNonEmptyString(result.payload?.refresh_token),
          expiresAt: readExpiry(result.payload ?? {}, ctx.now(), 3600),
          accountLabel: "SuperGrok Subscription",
          now: ctx.now(),
        }),
      };
    }
    const error = readNonEmptyString(result.payload?.error);
    if (error === "authorization_pending") return null;
    if (error === "slow_down") return null;
    if (error === "access_denied" || error === "authorization_denied") {
      return loginFailure("denied", "xAI authorization was denied");
    }
    if (error === "expired_token") return loginFailure("expired", "xAI device code expired");
    return loginFailure(
      "error",
      readErrorText(result.payload) ?? `xAI token exchange failed (HTTP ${result.status})`,
    );
  };
  return {
    begin: {
      status: "pending",
      userCode,
      verificationUri,
      authorizeUrl: readNonEmptyString(payload?.verification_uri_complete) ?? verificationUri,
      expiresAt,
      intervalMs,
      instructions: `Open ${verificationUri} and enter code ${userCode}`,
    },
    pending,
  };
}

async function refreshOAuthAdapterCredential(
  ctx: ExternalAccountAdapterContext,
  credential: StoredExternalCredential,
  input: {
    readonly tokenURL: string;
    readonly body: (refreshToken: string) => Record<string, string | undefined>;
    readonly settings?: ExternalAccountFieldValues;
  },
): Promise<StoredExternalCredential> {
  if (!credential.refreshToken) {
    throw new ExternalAccountError("not-authenticated", "Sign-in expired. Sign in again.");
  }
  const response = await postToken(ctx, input.tokenURL, input.body(credential.refreshToken));
  const accessToken = readNonEmptyString(response.payload?.access_token);
  if (!response.ok || !accessToken) {
    const reason =
      response.status === 400 || response.status === 401 || response.status === 403
        ? "not-authenticated"
        : "credential-failed";
    throw new ExternalAccountError(
      reason,
      readErrorText(response.payload) ?? `OAuth token refresh failed (HTTP ${response.status})`,
    );
  }
  return oauthCredential({
    accessToken,
    refreshToken: readNonEmptyString(response.payload?.refresh_token) ?? credential.refreshToken,
    expiresAt: readExpiry(response.payload ?? {}, ctx.now(), 3600),
    ...((input.settings ?? credential.settings)
      ? { settings: input.settings ?? credential.settings }
      : {}),
    ...(credential.accountLabel ? { accountLabel: credential.accountLabel } : {}),
    now: ctx.now(),
  });
}

export const EXTERNAL_ACCOUNT_OAUTH_ADAPTERS: Partial<Record<string, ExternalAccountAdapter>> = {
  "xai-supergrok": {
    supportsKey: false,
    beginLogin: (ctx) => beginXaiLogin(ctx),
    refresh: (ctx, credential) =>
      refreshOAuthAdapterCredential(ctx, credential, {
        tokenURL: `${XAI_ISSUER}/token`,
        body: (refreshToken) => ({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: XAI_CLIENT_ID,
        }),
      }),
    resolveAuth: async (_ctx, credential) => {
      if (credential.expiresAt !== undefined && credential.expiresAt <= _ctx.now() + 60_000) {
        // 过期由 service 在 resolve 前刷新，此处只负责映射。
      }
      return {
        apiKey: credential.accessToken,
        headers: { Authorization: `Bearer ${credential.accessToken}` },
        baseURL: "https://api.x.ai/v1",
      };
    },
  },
  poe: {
    supportsKey: true,
    beginLogin: (ctx) => beginPoeLogin(ctx),
    saveKey: async (ctx, apiKey) => keyCredential(apiKey, undefined, ctx.now()),
    resolveAuth: async (_ctx, credential) => {
      const token = credential.mode === "key" ? credential.apiKey : credential.accessToken;
      return {
        apiKey: token,
        headers: { Authorization: `Bearer ${token}` },
        baseURL: "https://api.poe.com/v1",
      };
    },
  },
  digitalocean: {
    supportsKey: true,
    beginLogin: (ctx) => beginDigitalOceanLogin(ctx),
    saveKey: async (ctx, apiKey) => keyCredential(apiKey, undefined, ctx.now()),
    resolveAuth: async (_ctx, credential) => {
      const token = credential.mode === "key" ? credential.apiKey : credential.accessToken;
      return {
        apiKey: token,
        headers: { Authorization: `Bearer ${token}` },
        baseURL: "https://inference.do-ai.run/v1",
      };
    },
  },
  "gitlab-duo": {
    supportsKey: true,
    beginLogin: (ctx, _credential, fields) => beginGitLabLogin(ctx, fields),
    saveKey: async (ctx, apiKey, fields) =>
      keyCredential(
        apiKey,
        { instanceUrl: normalizeBaseURL(fields.instanceUrl, "https://gitlab.com") },
        ctx.now(),
      ),
    refresh: (ctx, credential) =>
      refreshOAuthAdapterCredential(ctx, credential, {
        tokenURL: `${normalizeBaseURL(credential.settings?.instanceUrl, "https://gitlab.com")}/oauth/token`,
        body: (refreshToken) => ({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          redirect_uri: "http://127.0.0.1:8080/callback",
          client_id: credential.settings?.clientId || GITLAB_CLIENT_ID,
        }),
      }),
    resolveAuth: async (_ctx, credential) => {
      const token = credential.mode === "key" ? credential.apiKey : credential.accessToken;
      return {
        apiKey: token,
        headers: {
          ...(credential.mode === "oauth" ? { Authorization: `Bearer ${token}` } : {}),
          "User-Agent": "zcodex",
        },
        baseURL: normalizeBaseURL(credential.settings?.instanceUrl, "https://gitlab.com"),
      };
    },
  },
  "snowflake-cortex": {
    supportsKey: true,
    beginLogin: (ctx, _credential, fields) => beginSnowflakeLogin(ctx, fields),
    saveKey: async (ctx, apiKey, fields) => {
      const account = normalizeSnowflakeAccount(fields.account);
      if (!account) throw new Error("Snowflake account is required");
      return keyCredential(apiKey, { account }, ctx.now());
    },
    refresh: (ctx, credential) => {
      const account = normalizeSnowflakeAccount(credential.settings?.account);
      if (!account) {
        return Promise.reject(
          new ExternalAccountError("not-authenticated", "Snowflake account is missing"),
        );
      }
      return snowflakeToken(ctx, account, {
        grant_type: "refresh_token",
        refresh_token: credential.refreshToken ?? "",
        ...(credential.settings?.role ? { role: credential.settings.role } : {}),
      });
    },
    resolveAuth: async (_ctx, credential) => {
      const account = normalizeSnowflakeAccount(credential.settings?.account);
      if (!account) {
        throw new ExternalAccountError("credential-failed", "Snowflake account is missing");
      }
      const token = credential.mode === "key" ? credential.apiKey : credential.accessToken;
      return {
        apiKey: token,
        headers: { Authorization: `Bearer ${token}` },
        baseURL: `https://${account}.snowflakecomputing.com/api/v2/cortex/v1`,
      };
    },
  },
  litellm: {
    supportsKey: true,
    beginLogin: (ctx, _credential, fields) => beginLiteLLMLogin(ctx, fields),
    saveKey: async (ctx, apiKey, fields) => {
      const baseURL = normalizeBaseURL(fields.baseURL, "http://localhost:4000").replace(
        /\/v1$/,
        "",
      );
      return keyCredential(apiKey, { baseURL }, ctx.now());
    },
    refresh: (ctx, credential) => {
      const tokenEndpoint = credential.settings?.tokenEndpoint;
      if (!tokenEndpoint) {
        return Promise.reject(
          new ExternalAccountError(
            "not-authenticated",
            "LiteLLM sign-in is missing its token endpoint",
          ),
        );
      }
      return refreshOAuthAdapterCredential(ctx, credential, {
        tokenURL: tokenEndpoint,
        body: (refreshToken) => ({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: credential.settings?.clientId ?? "",
          resource: credential.settings?.resource ?? "",
        }),
      });
    },
    resolveAuth: async (_ctx, credential) => {
      const baseURL = normalizeBaseURL(credential.settings?.baseURL, "http://localhost:4000");
      const token = credential.mode === "key" ? credential.apiKey : credential.accessToken;
      return {
        apiKey: token,
        headers: { Authorization: `Bearer ${token}` },
        baseURL: `${baseURL}/v1`,
      };
    },
  },
};
