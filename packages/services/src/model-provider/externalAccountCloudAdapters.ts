import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { findExternalAccountModel } from "./externalAccountCatalog.js";
import {
  ExternalAccountError,
  normalizeBaseURL,
  readNonEmptyString,
  type ExternalAccountAdapter,
  type ExternalAccountRequestAuth,
  type ExternalAccountAdapterContext,
  type ExternalAccountFieldValues,
} from "./externalAccountShared.js";

const execFileAsync = promisify(execFile);

async function runCommand(
  command: string,
  args: readonly string[],
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly timeout?: number;
  },
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: options?.timeout ?? 15_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      ...(options?.env ? { env: { ...process.env, ...options.env } } : {}),
    });
    return stdout.trim();
  } catch (error) {
    const message =
      error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string"
        ? error.stderr.trim()
        : error instanceof Error
          ? error.message
          : String(error);
    throw new ExternalAccountError("credential-failed", message || `${command} command failed`);
  }
}

async function azureAccessToken(
  ctx: ExternalAccountAdapterContext,
  scope: string,
): Promise<string> {
  const stdout = await runCommand("az", [
    "account",
    "get-access-token",
    "--scope",
    scope,
    "--output",
    "json",
  ]);
  try {
    const payload = JSON.parse(stdout) as Record<string, unknown>;
    const token = readNonEmptyString(payload.accessToken);
    if (!token) throw new Error("accessToken missing");
    return token;
  } catch (error) {
    throw new ExternalAccountError(
      "credential-failed",
      `Azure CLI token response is invalid${error instanceof Error ? `: ${error.message}` : ""}`,
      { cause: error },
    );
  }
}

async function gcloudAccessToken(): Promise<string> {
  const envToken = process.env.GOOGLE_VERTEX_ACCESS_TOKEN?.trim();
  if (envToken) return envToken;
  try {
    return await runCommand("gcloud", ["auth", "application-default", "print-access-token"]);
  } catch (first) {
    try {
      return await runCommand("gcloud", ["auth", "print-access-token"]);
    } catch {
      throw first;
    }
  }
}

function vertexEndpoint(location: string): string {
  if (location === "global") return "aiplatform.googleapis.com";
  if (location === "eu" || location === "us") return `aiplatform.${location}.rep.googleapis.com`;
  return `${location}-aiplatform.googleapis.com`;
}

function resolveVertexBaseUrl(template: string, fields: ExternalAccountFieldValues): string {
  const project = fields.project?.trim() ?? "";
  const location = fields.location?.trim() || "global";
  return template
    .replaceAll("${GOOGLE_VERTEX_PROJECT}", project)
    .replaceAll("${GOOGLE_VERTEX_LOCATION}", location)
    .replaceAll("${GOOGLE_VERTEX_ENDPOINT}", vertexEndpoint(location));
}

async function resolveAzureToken(
  ctx: ExternalAccountAdapterContext,
  scope: string,
): Promise<string> {
  void ctx;
  return azureAccessToken(ctx, scope);
}

function azureBaseUrl(
  providerModelId: string | undefined,
  resourceName: string,
): {
  readonly baseURL: string;
  readonly scope: string;
} {
  const record = findExternalAccountModel("azure", providerModelId);
  const template =
    record?.apiBaseUrlTemplate ?? "https://${AZURE_RESOURCE_NAME}.openai.azure.com/openai/v1";
  const resolved = template.replaceAll("${AZURE_RESOURCE_NAME}", resourceName);
  const baseURL = resolved.includes("services.ai.azure.com")
    ? resolved
    : resolved.includes("/api/") || resolved.endsWith("/v1")
      ? resolved
      : "https://" + resourceName + ".openai.azure.com/openai/v1";
  return {
    baseURL: normalizeBaseURL(baseURL, `https://${resourceName}.openai.azure.com/openai/v1`),
    scope: baseURL.includes("services.ai.azure.com")
      ? "https://ai.azure.com/.default"
      : "https://cognitiveservices.azure.com/.default",
  };
}

async function resolveAwsCredentials(
  fields: ExternalAccountFieldValues,
): Promise<{
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly region: string;
}> {
  const region = fields.region?.trim() || process.env.AWS_REGION || "us-east-1";
  const profile = fields.profile?.trim() || undefined;
  const mod = (await import("@aws-sdk/credential-providers")) as unknown as {
    fromIni(options?: { profile?: string }): () => Promise<{
      accessKeyId: string;
      secretAccessKey: string;
      sessionToken?: string;
    }>;
    fromNodeProviderChain(options?: { profile?: string }): () => Promise<{
      accessKeyId: string;
      secretAccessKey: string;
      sessionToken?: string;
    }>;
  };
  const provider = profile
    ? mod.fromIni({ profile })
    : mod.fromNodeProviderChain({ profile: fields.profile?.trim() || undefined });
  const credentials = await provider();
  if (
    !readNonEmptyString(credentials.accessKeyId) ||
    !readNonEmptyString(credentials.secretAccessKey)
  ) {
    throw new ExternalAccountError("credential-failed", "AWS credentials are incomplete");
  }
  return {
    accessKeyId: credentials.accessKeyId,
    secretAccessKey: credentials.secretAccessKey,
    ...(credentials.sessionToken ? { sessionToken: credentials.sessionToken } : {}),
    region,
  };
}

async function checkClaudeAgentStatus(): Promise<{
  readonly ok: boolean;
  readonly message?: string;
}> {
  try {
    const version = await runCommand("claude", ["--version"]);
    if (!version) return { ok: false, message: "Claude Code CLI did not report a version" };
    try {
      const status = await runCommand("claude", ["auth", "status", "--json"]);
      const parsed: unknown = JSON.parse(status);
      if (parsed && typeof parsed === "object") {
        const record = parsed as Record<string, unknown>;
        const loggedIn =
          record.loggedIn === true ||
          record.authenticated === true ||
          record.tokenSource === "oauth" ||
          typeof record.apiKeySource === "string";
        if (loggedIn) return { ok: true };
        return { ok: false, message: "Claude Code is not logged in. Run `claude auth login`." };
      }
    } catch {
      // 旧版 CLI 没有 auth status；继续用版本存在作为本机可连接信号。
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof ExternalAccountError
          ? error.message
          : "Claude Code CLI is not installed. Install it and run `claude auth login`.",
    };
  }
}

export const EXTERNAL_ACCOUNT_CLOUD_ADAPTERS: Partial<Record<string, ExternalAccountAdapter>> = {
  azure: {
    supportsKey: true,
    externalConnect: async (_ctx, fields) => {
      const resourceName = fields.resourceName?.trim();
      if (!resourceName) throw new Error("Azure resource name is required");
      const token = await azureAccessToken(_ctx, "https://cognitiveservices.azure.com/.default");
      if (!token) throw new ExternalAccountError("credential-failed", "Azure CLI token is missing");
      return {
        mode: "external",
        settings: { resourceName },
        accountLabel: resourceName,
        updatedAt: _ctx.now(),
      };
    },
    checkExternal: async (_ctx, credential) => {
      const resourceName = credential.settings?.resourceName?.trim();
      if (!resourceName) return { ok: false, message: "Azure resource name is missing" };
      try {
        await azureAccessToken(_ctx, "https://cognitiveservices.azure.com/.default");
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    saveKey: async (ctx, apiKey, fields) => {
      const resourceName = fields.resourceName?.trim();
      if (!resourceName) throw new Error("Azure resource name is required");
      return { mode: "key", apiKey, settings: { resourceName }, updatedAt: ctx.now() };
    },
    resolveAuth: async (ctx, credential, input): Promise<ExternalAccountRequestAuth> => {
      const resourceName = credential.settings?.resourceName?.trim();
      if (!resourceName)
        throw new ExternalAccountError("credential-failed", "Azure resource name is missing");
      const route = azureBaseUrl(input.modelId, resourceName);
      if (credential.mode === "key") {
        return {
          headers: { "api-key": credential.apiKey ?? "" },
          baseURL: route.baseURL,
        };
      }
      const token = await resolveAzureToken(ctx, route.scope);
      return {
        apiKey: token,
        headers: { Authorization: `Bearer ${token}` },
        baseURL: route.baseURL,
      };
    },
  },
  "google-vertex": {
    supportsKey: true,
    externalConnect: async (_ctx, fields) => {
      const project = fields.project?.trim();
      if (!project) throw new Error("Google Cloud project is required");
      const location = fields.location?.trim() || "global";
      await gcloudAccessToken();
      return {
        mode: "external",
        settings: { project, location },
        accountLabel: `${project} · ${location}`,
        updatedAt: _ctx.now(),
      };
    },
    checkExternal: async (ctx, credential) => {
      if (!credential.settings?.project)
        return { ok: false, message: "Google Cloud project is missing" };
      try {
        await gcloudAccessToken();
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    saveKey: async (ctx, apiKey, fields) => {
      const project = fields.project?.trim();
      if (!project) throw new Error("Google Cloud project is required");
      const location = fields.location?.trim() || "global";
      return { mode: "key", apiKey, settings: { project, location }, updatedAt: ctx.now() };
    },
    resolveAuth: async (_ctx, credential, input): Promise<ExternalAccountRequestAuth> => {
      const fields = credential.settings ?? {};
      if (!fields.project)
        throw new ExternalAccountError("credential-failed", "Google Cloud project is missing");
      const record = findExternalAccountModel("google-vertex", input.modelId);
      const template =
        record?.apiBaseUrlTemplate ??
        "https://${GOOGLE_VERTEX_ENDPOINT}/v1beta1/projects/${GOOGLE_VERTEX_PROJECT}/locations/${GOOGLE_VERTEX_LOCATION}";
      const baseURL = resolveVertexBaseUrl(template, fields);
      if (credential.mode === "key") {
        const key = credential.apiKey ?? "";
        return {
          apiKey: key,
          headers: { "x-goog-api-key": key },
          baseURL,
        };
      }
      const token = await gcloudAccessToken();
      return {
        apiKey: token,
        headers: { Authorization: `Bearer ${token}` },
        baseURL,
      };
    },
  },
  "amazon-bedrock": {
    supportsKey: true,
    externalConnect: async (ctx, fields) => {
      const region = fields.region?.trim() || "us-east-1";
      const profile = fields.profile?.trim() || "";
      await resolveAwsCredentials({ ...fields, region, profile });
      return {
        mode: "external",
        settings: { ...(profile ? { profile } : {}), region },
        accountLabel: profile ? `${profile} · ${region}` : region,
        updatedAt: ctx.now(),
      };
    },
    checkExternal: async (_ctx, credential) => {
      try {
        await resolveAwsCredentials(credential.settings ?? {});
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    saveKey: async (ctx, apiKey, fields) => {
      const region = fields.region?.trim() || "us-east-1";
      return { mode: "key", apiKey, settings: { region }, updatedAt: ctx.now() };
    },
    resolveAuth: async (_ctx, credential) => {
      const region = credential.settings?.region?.trim() || "us-east-1";
      if (credential.mode === "key") {
        return {
          apiKey: credential.apiKey,
          headers: { Authorization: `Bearer ${credential.apiKey}` },
          baseURL: `https://bedrock-runtime.${region}.amazonaws.com`,
        };
      }
      const credentials = await resolveAwsCredentials({ ...credential.settings, region });
      return {
        credentials: {
          region: credentials.region,
          accessKeyId: credentials.accessKeyId,
          secretAccessKey: credentials.secretAccessKey,
          ...(credentials.sessionToken ? { sessionToken: credentials.sessionToken } : {}),
        },
        baseURL: `https://bedrock-runtime.${credentials.region}.amazonaws.com`,
      };
    },
  },
  "claude-agent": {
    supportsKey: false,
    externalConnect: async (ctx) => {
      const status = await checkClaudeAgentStatus();
      if (!status.ok)
        throw new ExternalAccountError(
          "not-authenticated",
          status.message ?? "Claude Code CLI is unavailable",
        );
      return { mode: "external", accountLabel: "Claude Code", updatedAt: ctx.now() };
    },
    checkExternal: async () => checkClaudeAgentStatus(),
  },
};
