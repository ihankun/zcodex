import type { ExternalAccountFieldValues, ExternalAccountProviderKey } from "@zcode/services";

export interface ExternalAccountFieldSpec {
  readonly key: string;
  readonly labelId: string;
  readonly placeholder?: string;
  readonly defaultValue?: string;
  readonly required?: boolean;
}

export const EXTERNAL_ACCOUNT_PROVIDER_NAMES: Readonly<Record<ExternalAccountProviderKey, string>> =
  {
    "xai-supergrok": "xAI SuperGrok",
    poe: "Poe",
    digitalocean: "DigitalOcean",
    "gitlab-duo": "GitLab Duo",
    "snowflake-cortex": "Snowflake Cortex",
    azure: "Azure",
    "google-vertex": "Google Vertex AI",
    "amazon-bedrock": "Amazon Bedrock",
    litellm: "LiteLLM",
    "claude-agent": "Claude Agent",
  };


export const EXTERNAL_ACCOUNT_SUPPORTS_KEY: Readonly<Record<ExternalAccountProviderKey, boolean>> = {
  "xai-supergrok": false,
  poe: true,
  digitalocean: true,
  "gitlab-duo": true,
  "snowflake-cortex": true,
  azure: true,
  "google-vertex": true,
  "amazon-bedrock": true,
  litellm: true,
  "claude-agent": false,
};

export const EXTERNAL_ACCOUNT_FIELDS: Readonly<
  Record<ExternalAccountProviderKey, readonly ExternalAccountFieldSpec[]>
> = {
  "xai-supergrok": [],
  poe: [],
  digitalocean: [],
  "gitlab-duo": [
    {
      key: "instanceUrl",
      labelId: "settings.modelProvider.externalAccount.field.instanceUrl",
      placeholder: "https://gitlab.com",
      defaultValue: "https://gitlab.com",
    },
  ],
  "snowflake-cortex": [
    {
      key: "account",
      labelId: "settings.modelProvider.externalAccount.field.account",
      placeholder: "myorg-myaccount",
      required: true,
    },
    {
      key: "role",
      labelId: "settings.modelProvider.externalAccount.field.role",
      placeholder: "PUBLIC",
    },
  ],
  azure: [
    {
      key: "resourceName",
      labelId: "settings.modelProvider.externalAccount.field.resourceName",
      placeholder: "my-azure-resource",
      required: true,
    },
  ],
  "google-vertex": [
    {
      key: "project",
      labelId: "settings.modelProvider.externalAccount.field.project",
      placeholder: "my-gcp-project",
      required: true,
    },
    {
      key: "location",
      labelId: "settings.modelProvider.externalAccount.field.location",
      placeholder: "global",
      defaultValue: "global",
      required: true,
    },
  ],
  "amazon-bedrock": [
    {
      key: "profile",
      labelId: "settings.modelProvider.externalAccount.field.profile",
      placeholder: "default",
    },
    {
      key: "region",
      labelId: "settings.modelProvider.externalAccount.field.region",
      placeholder: "us-east-1",
      defaultValue: "us-east-1",
      required: true,
    },
  ],
  litellm: [
    {
      key: "baseURL",
      labelId: "settings.modelProvider.externalAccount.field.proxyUrl",
      placeholder: "http://localhost:4000",
      defaultValue: "http://localhost:4000",
      required: true,
    },
  ],
  "claude-agent": [],
};

export function initialExternalAccountFields(
  provider: ExternalAccountProviderKey,
): Record<string, string> {
  return Object.fromEntries(
    EXTERNAL_ACCOUNT_FIELDS[provider].map((field) => [field.key, field.defaultValue ?? ""]),
  );
}

export function normalizeExternalAccountFields(
  provider: ExternalAccountProviderKey,
  values: Readonly<Record<string, string>>,
): ExternalAccountFieldValues {
  const result: Record<string, string> = {};
  for (const field of EXTERNAL_ACCOUNT_FIELDS[provider]) {
    const value = values[field.key]?.trim();
    if (value) result[field.key] = value;
  }
  return result;
}
