import { z } from "zod";
import { sparseShape } from "@zcode/shared/config-schema";
import { modelApiTypeDataSchema } from "@zcode/shared/model-config";

// Provider 与 Model 共用同一份协议枚举，避免模型级 api 与 Provider 级 api 漂移。
export const providerApiTypeDataSchema = modelApiTypeDataSchema;
export const providerGroupDataSchema = z.enum([
  "standard-personal",
  "zai-family",
  "bigmodel-family",
]);
export const zhipuAccountModeDataSchema = z.enum([
  "start-plan",
  "individual-coding-plan",
  "team-coding-plan",
  "off-peak",
  // 加速卡访问类别；与 zcodeProviderAccountAccessSchema.mode 同值，改动需同步两处。
  "highspeed",
]);
export const providerVisibilityDataSchema = z.enum(["visible", "hidden"]);
export const providerLogoDataSchema = z
  .object({ type: z.literal("builtin"), key: z.string().min(1) })
  .strict();

const nonBlankRequiredString = z.string().refine((value) => value.trim().length > 0, {
  message: "必填配置不能为空",
  params: { configIssueCode: "required-field-missing" },
});

export const apiKeyAccessDataSchema = z
  .object({
    type: z.enum(["api-key", "zhipu-coding-plan-api-key"]),
    apiKey: z.string().nullable().optional(),
    apiKeyManagementUrl: z.string().url().nullable().optional(),
  })
  .strict();
export const completeApiKeyAccessDataSchema = apiKeyAccessDataSchema.extend({
  apiKey: nonBlankRequiredString,
});

export const completeZhipuAccountAccessDataSchema = z
  .object({
    type: z.literal("zhipu-account"),
    accountType: z.enum(["zai", "bigmodel"]),
    mode: zhipuAccountModeDataSchema,
    entitled: z.boolean(),
  })
  .strict();
export const zhipuAccountAccessDataSchema = z
  .object({
    ...sparseShape(completeZhipuAccountAccessDataSchema.shape),
    type: completeZhipuAccountAccessDataSchema.shape.type,
  })
  .strict();

/**
 * OpenCode Console 设备码登录的 Provider。
 * entitled 是 Account Overlay 的运行时事实，个人配置与模板不写入。
 */
export const completeOpencodeAccountAccessDataSchema = z
  .object({
    type: z.literal("opencode-account"),
    entitled: z.boolean(),
  })
  .strict();
export const opencodeAccountAccessDataSchema = z
  .object({
    ...sparseShape(completeOpencodeAccountAccessDataSchema.shape),
    type: completeOpencodeAccountAccessDataSchema.shape.type,
  })
  .strict();

/**
 * DeepSeek Platform 浏览器登录的 Provider。
 * 与 OpenCode 一样，entitled 只由 Account Overlay 写入运行时快照。
 */
export const completeDeepseekAccountAccessDataSchema = z
  .object({
    type: z.literal("deepseek-account"),
    entitled: z.boolean(),
  })
  .strict();
export const deepseekAccountAccessDataSchema = z
  .object({
    ...sparseShape(completeDeepseekAccountAccessDataSchema.shape),
    type: completeDeepseekAccountAccessDataSchema.shape.type,
  })
  .strict();

/**
 * OpenAI 账户登录的 Provider（ChatGPT Token Sharing / Codex 浏览器 / Codex 设备码）。
 * method 由模板声明，用户配置只继承；entitled 只由 Account Overlay 写入运行时快照。
 */
export const openaiAccountMethodDataSchema = z.enum([
  "chatgpt-token-sharing",
  "chatgpt-browser",
  "chatgpt-headless",
]);
export const completeOpenaiAccountAccessDataSchema = z
  .object({
    type: z.literal("openai-account"),
    method: openaiAccountMethodDataSchema,
    entitled: z.boolean(),
  })
  .strict();
export const openaiAccountAccessDataSchema = z
  .object({
    ...sparseShape(completeOpenaiAccountAccessDataSchema.shape),
    type: completeOpenaiAccountAccessDataSchema.shape.type,
  })
  .strict();

/**
 * Anthropic Claude 账户浏览器 OAuth 登录的 Provider。
 * 与其它 Account 类型一样，entitled 只由 Account Overlay 写入运行时快照。
 */
export const completeAnthropicAccountAccessDataSchema = z
  .object({
    type: z.literal("anthropic-account"),
    entitled: z.boolean(),
  })
  .strict();
export const anthropicAccountAccessDataSchema = z
  .object({
    ...sparseShape(completeAnthropicAccountAccessDataSchema.shape),
    type: completeAnthropicAccountAccessDataSchema.shape.type,
  })
  .strict();

/**
 * GitHub Copilot 设备码登录的 Provider。
 * 与其它 Account 类型一样，entitled 只由 Account Overlay 写入运行时快照。
 */
export const completeGithubCopilotAccountAccessDataSchema = z
  .object({
    type: z.literal("github-copilot-account"),
    entitled: z.boolean(),
  })
  .strict();
export const githubCopilotAccountAccessDataSchema = z
  .object({
    ...sparseShape(completeGithubCopilotAccountAccessDataSchema.shape),
    type: completeGithubCopilotAccountAccessDataSchema.shape.type,
  })
  .strict();

/**
 * Google AI Ultra 套餐 Google OAuth 登录的 Provider。
 * 与其它 Account 类型一样，entitled 只由 Account Overlay 写入运行时快照。
 */
export const completeGoogleAiPlanAccountAccessDataSchema = z
  .object({
    type: z.literal("google-ai-plan-account"),
    entitled: z.boolean(),
  })
  .strict();
export const googleAiPlanAccountAccessDataSchema = z
  .object({
    ...sparseShape(completeGoogleAiPlanAccountAccessDataSchema.shape),
    type: completeGoogleAiPlanAccountAccessDataSchema.shape.type,
  })
  .strict();

/** 独立外部认证 Provider 的稳定标识；模板与 Account Overlay 都绑定同一标识。 */
export const externalAccountProviderDataSchema = z.enum([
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
]);
export type ExternalAccountProvider = z.infer<typeof externalAccountProviderDataSchema>;

/**
 * 独立外部账号 Provider：凭据（OAuth/设备码/外部 CLI/PAT）都留在 Host Credential Store，
 * 模板声明 provider 标识，entitled 只由 Account Overlay 写入运行时快照。
 */
export const completeExternalAccountAccessDataSchema = z
  .object({
    type: z.literal("external-account"),
    provider: externalAccountProviderDataSchema,
    entitled: z.boolean(),
  })
  .strict();
export const externalAccountAccessDataSchema = z
  .object({
    ...sparseShape(completeExternalAccountAccessDataSchema.shape),
    type: completeExternalAccountAccessDataSchema.shape.type,
  })
  .strict();

export const providerAccessDataSchema = z.discriminatedUnion("type", [
  apiKeyAccessDataSchema,
  zhipuAccountAccessDataSchema,
  opencodeAccountAccessDataSchema,
  deepseekAccountAccessDataSchema,
  openaiAccountAccessDataSchema,
  anthropicAccountAccessDataSchema,
  githubCopilotAccountAccessDataSchema,
  googleAiPlanAccountAccessDataSchema,
  externalAccountAccessDataSchema,
]);
export const completeProviderAccessDataSchema = z.discriminatedUnion("type", [
  completeApiKeyAccessDataSchema,
  completeZhipuAccountAccessDataSchema,
  completeOpencodeAccountAccessDataSchema,
  completeDeepseekAccountAccessDataSchema,
  completeOpenaiAccountAccessDataSchema,
  completeAnthropicAccountAccessDataSchema,
  completeGithubCopilotAccountAccessDataSchema,
  completeGoogleAiPlanAccountAccessDataSchema,
  completeExternalAccountAccessDataSchema,
]);

export const completeProviderApiDataSchema = z
  .object({
    type: providerApiTypeDataSchema,
    baseUrl: nonBlankRequiredString.pipe(z.string().url()),
    headers: z.record(z.string(), z.string()).readonly().nullable().optional(),
  })
  .strict();
export const providerApiDataSchema = z
  .object({
    ...sparseShape(completeProviderApiDataSchema.shape),
    baseUrl: z.string().url().nullable().optional(),
  })
  .strict();
// Personal 允许暂存编辑中的 endpoint；完整 schema 仍拒绝，且只影响该 Provider 的准入。
export const personalProviderApiDataSchema = providerApiDataSchema.extend({
  baseUrl: z.string().nullable().optional(),
});

const modelIdsDataSchema = z.array(z.string().min(1)).readonly().nullable().optional();
export const providerConfigDataSchema = z
  .object({
    group: providerGroupDataSchema.nullable().optional(),
    logo: providerLogoDataSchema.nullable().optional(),
    access: providerAccessDataSchema.nullable().optional(),
    api: providerApiDataSchema.nullable().optional(),
    builtinModelIds: modelIdsDataSchema,
    personalModelIds: modelIdsDataSchema,
    modelOrder: modelIdsDataSchema,
    visibility: providerVisibilityDataSchema.nullable().optional(),
  })
  .strict();
export const completeProviderConfigDataSchema = providerConfigDataSchema.extend({
  group: providerGroupDataSchema,
  access: completeProviderAccessDataSchema,
  api: completeProviderApiDataSchema,
});

export const providerTemplateNameMapDataSchema = z
  .object({
    "zh-CN": z.string().min(1).optional(),
    "en-US": z.string().min(1).optional(),
  })
  .strict();
export const providerTemplateDataSchema = z
  .object({
    templateId: z.string().min(1),
    templateNameMap: providerTemplateNameMapDataSchema,
    config: providerConfigDataSchema,
  })
  .strict();
