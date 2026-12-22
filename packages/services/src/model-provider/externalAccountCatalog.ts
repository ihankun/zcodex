import type { ModelConfigObject } from "@zcode/provider";
import models from "./externalAccountModels.json" with { type: "json" };
import type { ExternalAccountProviderKey } from "./externalAccountShared.js";

export interface ExternalAccountCatalogModel {
  readonly id: string;
  readonly name: string;
  readonly apiType:
    | "anthropic-messages"
    | "openai-chat-completions"
    | "openai-responses"
    | "google-interactions"
    | "google-generative-ai";
  readonly route: string;
  readonly modelBaseUrl: string;
  readonly apiBaseUrlTemplate: string;
  readonly context: number;
  readonly output: number;
  readonly image: boolean;
  readonly video: boolean;
  readonly audio: boolean;
  readonly pdf: boolean;
  readonly tools: boolean;
  readonly structured: boolean;
  readonly reasoning: boolean;
  readonly efforts: readonly string[];
}

type CatalogByProvider = Partial<
  Record<ExternalAccountProviderKey, readonly ExternalAccountCatalogModel[]>
>;

const CATALOG = models as CatalogByProvider;

export function listExternalAccountModels(
  provider: ExternalAccountProviderKey,
): readonly ExternalAccountCatalogModel[] {
  return CATALOG[provider] ?? [];
}

export function findExternalAccountModel(
  provider: ExternalAccountProviderKey,
  modelId: string | undefined,
): ExternalAccountCatalogModel | undefined {
  if (!modelId) return undefined;
  return listExternalAccountModels(provider).find((model) => model.id === modelId);
}

function maxOutputMap(record: ExternalAccountCatalogModel): string {
  if (record.route === "bedrock-converse") {
    return '{"inferenceConfig": {"maxTokens": maxOutputTokens}}';
  }
  if (record.apiType === "google-interactions") {
    return '{"generation_config": {"max_output_tokens": maxOutputTokens}}';
  }
  if (record.apiType === "google-generative-ai") {
    return '{"generationConfig": {"maxOutputTokens": maxOutputTokens}}';
  }
  return record.apiType === "openai-responses"
    ? '{"max_output_tokens": maxOutputTokens}'
    : '{"max_tokens": maxOutputTokens}';
}

function reasoningMap(record: ExternalAccountCatalogModel): string {
  if (record.route === "bedrock-converse") return "{}";
  const json =
    record.apiType === "openai-responses"
      ? '{"reasoning": {"effort": reasoningLevel}}'
      : record.apiType === "openai-chat-completions"
        ? '{"reasoning_effort": reasoningLevel}'
        : record.apiType === "anthropic-messages"
          ? '{"thinking": {"type": "adaptive"}, "output_config": {"effort": reasoningLevel}}'
          : '{"generation_config": {"thinking_level": reasoningLevel, "thinking_summaries": "auto"}}';
  return `reasoningLevel == "disabled" ? {} : ${json}`;
}

function toModelConfig(record: ExternalAccountCatalogModel): ModelConfigObject {
  const hasEfforts = record.efforts.length > 0;
  const reasoningValues = hasEfforts
    ? [...record.efforts]
    : record.reasoning && record.route !== "bedrock-converse"
      ? ["disabled", "high"]
      : ["disabled"];
  const reasoningMapValue =
    hasEfforts || (record.reasoning && record.route !== "bedrock-converse")
      ? reasoningMap(record)
      : "{}";
  return {
    enabled: true,
    ...(record.name ? { displayName: record.name } : {}),
    api: { type: record.apiType, baseUrl: record.modelBaseUrl },
    properties: {
      requiresMfjsToolSchema: false,
      contextWindow: record.context,
      inputFormat: {
        supportsText: true,
        supportsImage: record.image,
        supportsVideo: record.video,
        supportsAudio: record.audio,
        supportsPdf: record.pdf,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: record.tools,
      supportsJsonSchemaOutput: record.structured,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: false,
    },
    optionSpecs: {
      reasoningLevel: {
        values: reasoningValues,
        map: reasoningMapValue,
      },
      maxOutputTokens: {
        max: record.output,
        map: maxOutputMap(record),
      },
    },
  };
}

export function resolveExternalAccountModels(
  provider: ExternalAccountProviderKey,
): readonly { readonly modelId: string; readonly config: ModelConfigObject }[] {
  return listExternalAccountModels(provider).map((record) => ({
    modelId: record.id,
    config: toModelConfig(record),
  }));
}
