export type ExternalAccountProviderKey =
  | "xai-supergrok"
  | "poe"
  | "digitalocean"
  | "gitlab-duo"
  | "snowflake-cortex"
  | "azure"
  | "google-vertex"
  | "amazon-bedrock"
  | "litellm"
  | "claude-agent";

export type ExternalAccountFieldValues = Readonly<Record<string, string>>;
