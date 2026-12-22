import type { ProviderSettingsView } from "@zcode/services";
import type { BuiltinModelProviderId } from "@zcode/shared";
import { ArrowLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { resolveProviderTemplateName } from "@zcode/provider";
import {
  OFFICIAL_PROVIDER_TEMPLATE_IDS,
  toZhOrEnLocale,
  type OpenaiAccountMethod,
} from "@zcode/shared";
import { useMemo, useState, type ReactNode } from "react";
import {
  TID_MODEL_PROVIDER_TEMPLATE_BACK_BUTTON,
  TID_MODEL_PROVIDER_TEMPLATE_ITEM,
  TID_MODEL_PROVIDER_TEMPLATE_PICKER,
  TID_MODEL_PROVIDER_TEMPLATE_VENDOR_BACK_BUTTON,
  TID_MODEL_PROVIDER_TEMPLATE_VENDOR_ITEM,
  testId,
} from "@zcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { ProviderLogo } from "./ProviderLogo.js";
import { useProviderDetailFeedback } from "./ProviderDetailFeedback.js";

type ProviderTemplateCreate = (templateId: string) => Promise<void>;
type CustomProviderCreate = (label: string) => Promise<void>;
type ProviderTemplate = ProviderSettingsView["providerTemplates"][number];
type ProviderTemplatePickerPreset = {
  id: BuiltinModelProviderId;
  label: string;
  logo: ProviderSettingsView["providerTemplates"][number]["config"]["logo"] | undefined;
};
type ProviderTemplatePickerEntry =
  | { readonly kind: "preset"; readonly preset: ProviderTemplatePickerPreset }
  | { readonly kind: "template"; readonly template: ProviderTemplate };
type ProviderTemplateVendorGroup = {
  key: string;
  label: string;
  logo: ProviderTemplate["config"]["logo"] | undefined;
  entries: readonly ProviderTemplatePickerEntry[];
  templateIds: readonly string[];
};

const EMPTY_PRESETS: readonly ProviderTemplatePickerPreset[] = [];
const VENDOR_PREFIX_SEPARATOR = /[\s\-–—_:：/|,(（【[]/u;
const VENDOR_PREFIX_TRAILING_SEPARATOR = /[\s\-–—_:：/|,(（【[]+$/u;
const CHINESE_VENDOR_START = /^[\u3400-\u9fff]/u;
const ENGLISH_VENDOR_COLLATOR = new Intl.Collator("en", { sensitivity: "base" });
const CHINESE_VENDOR_COLLATOR = new Intl.Collator("zh-CN-u-co-pinyin", { sensitivity: "base" });

function compareVendorGroups(a: ProviderTemplateVendorGroup, b: ProviderTemplateVendorGroup) {
  const aChinese = CHINESE_VENDOR_START.test(a.label.trim());
  const bChinese = CHINESE_VENDOR_START.test(b.label.trim());
  if (aChinese !== bChinese) {
    return aChinese ? 1 : -1;
  }
  const collator = aChinese ? CHINESE_VENDOR_COLLATOR : ENGLISH_VENDOR_COLLATOR;
  return (
    collator.compare(a.label, b.label) ||
    a.label.localeCompare(b.label) ||
    a.key.localeCompare(b.key)
  );
}

function resolveTemplateAccountKind(
  template: ProviderTemplate,
): "opencode" | "deepseek" | "openai" | "anthropic" | "github-copilot" | "google-ai-plan" | null {
  const accessType = template.config.access?.type;
  return accessType === "opencode-account"
    ? "opencode"
    : accessType === "deepseek-account"
      ? "deepseek"
      : accessType === "openai-account"
        ? "openai"
        : accessType === "anthropic-account"
          ? "anthropic"
          : accessType === "github-copilot-account"
            ? "github-copilot"
            : accessType === "google-ai-plan-account"
              ? "google-ai-plan"
              : null;
}

function resolveTemplateOpenaiMethod(template: ProviderTemplate): OpenaiAccountMethod | null {
  const access = template.config.access;
  return access?.type === "openai-account" && access.method ? access.method : null;
}

function resolveTemplateVendorKey(template: ProviderTemplate): string {
  // 同品牌模板共享内置 Logo key；未配置 Logo 时退化到 templateId 前缀，避免彼此误合并。
  if (template.config.logo?.type === "builtin") {
    return template.config.logo.key;
  }
  return template.templateId.split(/[-_]/)[0] || template.templateId;
}

function resolvePresetVendorKey(preset: ProviderTemplatePickerPreset): string {
  if (preset.logo?.type === "builtin") {
    return preset.logo.key;
  }
  return `preset-${preset.id}`;
}

function resolveVendorLabel(labels: readonly string[]): string {
  const [first = ""] = labels;
  if (labels.length <= 1) {
    return first;
  }
  let prefix = first;
  for (const label of labels.slice(1)) {
    let index = 0;
    const limit = Math.min(prefix.length, label.length);
    while (index < limit && prefix[index] === label[index]) {
      index += 1;
    }
    prefix = prefix.slice(0, index);
  }
  // 公共前缀可能在单词中间分叉（如 Alibaba Cloud / Alibaba Coding 得到 "Alibaba C"）；
  // 至少还有两个名称继续时回退到最后一个分隔符，避免把半个单词当作供应商名。
  const continuers = labels.filter((label) => label.length > prefix.length).length;
  if (continuers >= 2 && prefix.length > 0 && /[\p{L}\p{N}]/u.test(prefix[prefix.length - 1]!)) {
    for (let index = prefix.length - 1; index > 0; index -= 1) {
      if (VENDOR_PREFIX_SEPARATOR.test(prefix[index]!)) {
        prefix = prefix.slice(0, index);
        break;
      }
    }
  }
  const normalized = prefix.replace(VENDOR_PREFIX_TRAILING_SEPARATOR, "").trim();
  return normalized || first;
}

function buildVendorGroups(
  templates: readonly ProviderTemplate[],
  locale: "zh-CN" | "en-US",
): ProviderTemplateVendorGroup[] {
  const grouped = new Map<
    string,
    {
      entries: ProviderTemplatePickerEntry[];
      labels: string[];
      logo: ProviderTemplate["config"]["logo"] | undefined;
    }
  >();
  for (const template of templates) {
    const key = resolveTemplateVendorKey(template);
    const label = resolveProviderTemplateName(template.templateId, template, locale);
    const entry: ProviderTemplatePickerEntry = { kind: "template", template };
    const existing = grouped.get(key);
    if (existing) {
      existing.entries.push(entry);
      existing.labels.push(label);
      existing.logo ??= template.config.logo;
    } else {
      grouped.set(key, {
        entries: [entry],
        labels: [label],
        logo: template.config.logo,
      });
    }
  }
  return [...grouped.entries()].map(([key, group]) => ({
    key,
    label: resolveVendorLabel(group.labels),
    logo: group.logo,
    entries: group.entries,
    templateIds: group.entries.flatMap((entry) =>
      entry.kind === "template" ? [entry.template.templateId] : [],
    ),
  }));
}

function buildZhipuVendorGroups(
  presets: readonly ProviderTemplatePickerPreset[],
  templates: readonly ProviderTemplate[],
  locale: "zh-CN" | "en-US",
): ProviderTemplateVendorGroup[] {
  const grouped = new Map<
    string,
    {
      entries: ProviderTemplatePickerEntry[];
      labels: string[];
      logo: ProviderTemplate["config"]["logo"] | undefined;
    }
  >();
  // 智谱外层供应商顺序沿用 preset 顺序（Z.ai → BigModel），preset 置于对应品牌组内首位；
  // 没有 preset 时按模板发布顺序（BigModel → Z.ai）。
  for (const preset of presets) {
    const key = resolvePresetVendorKey(preset);
    const entry: ProviderTemplatePickerEntry = { kind: "preset", preset };
    const existing = grouped.get(key);
    if (existing) {
      existing.entries.push(entry);
      existing.labels.push(preset.label);
      existing.logo ??= preset.logo;
    } else {
      grouped.set(key, {
        entries: [entry],
        labels: [preset.label],
        logo: preset.logo,
      });
    }
  }
  for (const template of templates) {
    const key = resolveTemplateVendorKey(template);
    const label = resolveProviderTemplateName(template.templateId, template, locale);
    const entry: ProviderTemplatePickerEntry = { kind: "template", template };
    const existing = grouped.get(key);
    if (existing) {
      existing.entries.push(entry);
      existing.labels.push(label);
      existing.logo ??= template.config.logo;
    } else {
      grouped.set(key, {
        entries: [entry],
        labels: [label],
        logo: template.config.logo,
      });
    }
  }
  return [...grouped.entries()].map(([key, group]) => ({
    key,
    label: resolveVendorLabel(group.labels),
    logo: group.logo,
    entries: group.entries,
    templateIds: group.entries.flatMap((entry) =>
      entry.kind === "template" ? [entry.template.templateId] : [],
    ),
  }));
}

export function ProviderTemplatePicker({
  templates,
  presets = EMPTY_PRESETS,
  onBack,
  onCreateFromTemplate,
  onCreateCustom,
  onSelectPreset,
  onConnectOpencode,
  onConnectDeepseek,
  onConnectOpenai,
  onConnectAnthropic,
  onConnectGithubCopilot,
  onConnectGoogleAiPlan,
  onConnectExternalAccount,
  creating,
}: {
  templates: ProviderSettingsView["providerTemplates"];
  presets?: readonly ProviderTemplatePickerPreset[];
  onBack: () => void;
  onCreateFromTemplate: ProviderTemplateCreate;
  onCreateCustom: CustomProviderCreate;
  onSelectPreset?: (presetId: BuiltinModelProviderId) => void;
  /** OpenCode Go 浏览器登录模板：先授权，成功后再创建 Provider。 */
  onConnectOpencode?: (templateId: string) => void;
  /** DeepSeek 账户浏览器登录模板：先授权，成功后再创建 Provider。 */
  onConnectDeepseek?: (templateId: string) => void;
  /** OpenAI ChatGPT / Codex 登录模板：按方法打开对应授权流程。 */
  onConnectOpenai?: (method: OpenaiAccountMethod, templateId: string) => void;
  /** Anthropic Claude 浏览器 OAuth 登录模板：先授权，成功后再创建 Provider。 */
  onConnectAnthropic?: (templateId: string) => void;
  /** GitHub Copilot 设备码登录模板：先授权，成功后再创建 Provider。 */
  onConnectGithubCopilot?: (templateId: string) => void;
  /** Google AI Ultra 套餐 Google OAuth 登录模板：先授权，成功后再创建 Provider。 */
  onConnectGoogleAiPlan?: (templateId: string) => void;
  /** 独立外部账号 Provider 模板：按 access.provider 打开对应登录/连接流程。 */
  onConnectExternalAccount?: (providerKey: string) => void;
  creating: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  const { dismissFeedback, showFeedback } = useProviderDetailFeedback();
  const [activeVendorKey, setActiveVendorKey] = useState<string | null>(null);
  const templateLocale = toZhOrEnLocale(locale);
  const zhipuTemplates = useMemo(
    () =>
      OFFICIAL_PROVIDER_TEMPLATE_IDS.flatMap((id) =>
        templates.filter((template) => template.templateId === id),
      ),
    [templates],
  );
  const otherTemplates = useMemo(
    () =>
      templates.filter((template) => !OFFICIAL_PROVIDER_TEMPLATE_IDS.includes(template.templateId)),
    [templates],
  );
  const zhipuVendorGroups = useMemo(
    () => buildZhipuVendorGroups(presets, zhipuTemplates, templateLocale),
    [presets, templateLocale, zhipuTemplates],
  );
  const otherVendorGroups = useMemo(
    () => buildVendorGroups(otherTemplates, templateLocale),
    [otherTemplates, templateLocale],
  );
  const vendorGroups = useMemo(
    () => [...zhipuVendorGroups, ...otherVendorGroups].sort(compareVendorGroups),
    [otherVendorGroups, zhipuVendorGroups],
  );
  const activeVendor = activeVendorKey
    ? (vendorGroups.find((group) => group.key === activeVendorKey) ?? null)
    : null;
  const customLabel = intl.formatMessage({ id: "settings.modelProvider.newProviderName" });
  const resolveTemplateDescription = (template: ProviderTemplate) => {
    if (template.config.access?.type === "external-account") {
      return intl.formatMessage(
        { id: "settings.modelProvider.externalAccount.loginDescription" },
        {
          provider: resolveProviderTemplateName(
            template.templateId,
            template,
            toZhOrEnLocale(locale),
          ),
        },
      );
    }
    const accountKind = resolveTemplateAccountKind(template);
    if (accountKind === "opencode") {
      return intl.formatMessage({ id: "settings.modelProvider.opencodeAccount.browserLogin" });
    }
    if (accountKind === "deepseek") {
      return intl.formatMessage({ id: "settings.modelProvider.deepseekAccount.browserLogin" });
    }
    if (accountKind === "openai") {
      const method = resolveTemplateOpenaiMethod(template);
      return method === "chatgpt-token-sharing"
        ? intl.formatMessage({ id: "settings.modelProvider.openaiAccount.chatgptLogin" })
        : method === "chatgpt-browser"
          ? intl.formatMessage({ id: "settings.modelProvider.openaiAccount.codexBrowserLogin" })
          : method === "chatgpt-headless"
            ? intl.formatMessage({ id: "settings.modelProvider.openaiAccount.codexDeviceLogin" })
            : undefined;
    }
    if (accountKind === "anthropic") {
      return intl.formatMessage({ id: "settings.modelProvider.anthropicAccount.browserLogin" });
    }
    if (accountKind === "github-copilot") {
      return intl.formatMessage({
        id: "settings.modelProvider.githubCopilotAccount.browserLogin",
      });
    }
    if (accountKind === "google-ai-plan") {
      return intl.formatMessage({
        id: "settings.modelProvider.googleAiPlanAccount.loginDescription",
      });
    }
    return undefined;
  };
  const createWithFeedback = async (create: () => Promise<void>) => {
    const feedbackKey = "provider-template-create";
    dismissFeedback(feedbackKey);
    try {
      await create();
    } catch (error) {
      // Template 创建失败过去只写日志，用户留在选择页却看不到任何结果。
      // 失败继续留在当前页，并复用详情栏底部反馈横幅提供同一次创建的重试入口。
      // 完整 Schema issues 只进入统一 UI 日志；横幅保持可读摘要，避免原始数组撑满详情区。
      logger.error("[ProviderTemplatePicker] 创建供应商失败", error);
      const retry = () => void createWithFeedback(create);
      showFeedback({
        key: feedbackKey,
        state: "failure",
        message: intl.formatMessage({ id: "settings.modelProvider.templateCreateFailed" }),
        actionLabel: intl.formatMessage({ id: "settings.modelProvider.templateCreateRetry" }),
        onAction: retry,
        dismissible: true,
      });
    }
  };
  const activateTemplate = (template: ProviderTemplate) => {
    if (template.config.access?.type === "external-account" && template.config.access.provider) {
      if (onConnectExternalAccount) {
        onConnectExternalAccount(template.config.access.provider);
        return;
      }
    }
    const accountKind = resolveTemplateAccountKind(template);
    if (accountKind === "opencode" && onConnectOpencode) {
      onConnectOpencode(template.templateId);
      return;
    }
    if (accountKind === "deepseek" && onConnectDeepseek) {
      onConnectDeepseek(template.templateId);
      return;
    }
    if (accountKind === "openai" && onConnectOpenai) {
      const method = resolveTemplateOpenaiMethod(template);
      if (method) {
        onConnectOpenai(method, template.templateId);
        return;
      }
    }
    if (accountKind === "anthropic" && onConnectAnthropic) {
      onConnectAnthropic(template.templateId);
      return;
    }
    if (accountKind === "github-copilot" && onConnectGithubCopilot) {
      onConnectGithubCopilot(template.templateId);
      return;
    }
    if (accountKind === "google-ai-plan" && onConnectGoogleAiPlan) {
      onConnectGoogleAiPlan(template.templateId);
      return;
    }
    void createWithFeedback(() => onCreateFromTemplate(template.templateId));
  };
  const renderTemplateCard = (template: ProviderTemplate) => (
    <ProviderTemplateCard
      key={template.templateId}
      label={resolveProviderTemplateName(template.templateId, template, templateLocale)}
      description={resolveTemplateDescription(template)}
      disabled={creating}
      testId={testId(TID_MODEL_PROVIDER_TEMPLATE_ITEM, template.templateId)}
      icon={
        <span className="flex size-9 shrink-0 items-center justify-center">
          <ProviderLogo logo={template.config.logo} className="size-8" />
        </span>
      }
      onClick={() => activateTemplate(template)}
    />
  );
  const renderPresetCard = (preset: ProviderTemplatePickerPreset) => (
    <ProviderTemplateCard
      key={`preset-${preset.id}`}
      label={preset.label}
      disabled={creating}
      testId={testId(TID_MODEL_PROVIDER_TEMPLATE_ITEM, `preset-${preset.id}`)}
      icon={
        <span className="flex size-9 shrink-0 items-center justify-center">
          <ProviderLogo logo={preset.logo} className="size-8" />
        </span>
      }
      onClick={() => onSelectPreset?.(preset.id)}
    />
  );
  const renderVendorEntry = (entry: ProviderTemplatePickerEntry) =>
    entry.kind === "preset" ? renderPresetCard(entry.preset) : renderTemplateCard(entry.template);
  const renderVendorGroups = (groups: readonly ProviderTemplateVendorGroup[]) =>
    groups.map((group) => {
      if (group.entries.length === 1 && group.entries[0]) {
        return renderVendorEntry(group.entries[0]);
      }
      return (
        <ProviderTemplateCard
          key={`vendor-${group.key}`}
          label={group.label}
          disabled={creating}
          testId={testId(TID_MODEL_PROVIDER_TEMPLATE_VENDOR_ITEM, group.key)}
          vendorTemplateIds={group.templateIds.length > 0 ? group.templateIds : undefined}
          icon={
            <span className="flex size-9 shrink-0 items-center justify-center">
              <ProviderLogo logo={group.logo} className="size-8" />
            </span>
          }
          onClick={() => setActiveVendorKey(group.key)}
        />
      );
    });
  return (
    <section className="space-y-5" data-testid={TID_MODEL_PROVIDER_TEMPLATE_PICKER}>
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-testid={
            activeVendor
              ? TID_MODEL_PROVIDER_TEMPLATE_VENDOR_BACK_BUTTON
              : TID_MODEL_PROVIDER_TEMPLATE_BACK_BUTTON
          }
          aria-label={
            activeVendor
              ? intl.formatMessage({ id: "settings.modelProvider.templateVendorBack" })
              : intl.formatMessage({ id: "settings.modelProvider.templatePickerBack" })
          }
          onClick={() => {
            if (activeVendor) {
              setActiveVendorKey(null);
              return;
            }
            onBack();
          }}
        >
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
        </Button>
        {activeVendor ? (
          <>
            <span className="flex size-8 shrink-0 items-center justify-center">
              <ProviderLogo logo={activeVendor.logo} className="size-7" />
            </span>
            <h2 className="min-w-0 truncate text-ui-lg font-semibold text-foreground">
              {activeVendor.label}
            </h2>
          </>
        ) : (
          <h2 className="text-ui-lg font-semibold text-foreground">
            {intl.formatMessage({ id: "settings.modelProvider.templatePickerTitle" })}
          </h2>
        )}
      </div>

      <div className="space-y-6">
        {activeVendor ? (
          <section data-provider-template-vendor-methods={activeVendor.key} className="space-y-3">
            <h3 className="text-ui-base font-medium text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.connectionMode" })}
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {activeVendor.entries.map((entry) => renderVendorEntry(entry))}
            </div>
          </section>
        ) : (
          <section data-provider-template-vendor-list className="space-y-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <ProviderTemplateCard
                label={customLabel}
                disabled={creating}
                testId={testId(TID_MODEL_PROVIDER_TEMPLATE_ITEM, "custom")}
                icon={
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-hover">
                    <PlusIcon className="size-4" aria-hidden="true" />
                  </span>
                }
                onClick={() => void createWithFeedback(() => onCreateCustom(customLabel))}
              />
              {renderVendorGroups(vendorGroups)}
            </div>
          </section>
        )}
      </div>
    </section>
  );
}

function ProviderTemplateCard({
  label,
  description,
  disabled,
  testId: cardTestId,
  icon,
  vendorTemplateIds,
  onClick,
}: {
  label: string;
  description?: string;
  disabled: boolean;
  testId: string;
  icon: ReactNode;
  vendorTemplateIds?: readonly string[];
  onClick: () => void;
}) {
  return (
    <ControlHintTooltip title={label}>
      <button
        type="button"
        data-testid={cardTestId}
        data-provider-template-vendor-template-ids={vendorTemplateIds?.join(" ")}
        disabled={disabled}
        onClick={onClick}
        className="flex min-h-16 min-w-0 items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-left transition-colors outline-none hover:border-border-hover hover:bg-hover focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:opacity-60"
      >
        {icon}
        <span className="min-w-0 flex-1">
          <span className="block break-words text-ui-base font-medium">{label}</span>
          {description ? (
            <span className="mt-0.5 block break-words text-ui-sm text-foreground-subtle">
              {description}
            </span>
          ) : null}
        </span>
        <ChevronRightIcon className="size-4 shrink-0 text-foreground-subtlest" aria-hidden="true" />
      </button>
    </ControlHintTooltip>
  );
}
