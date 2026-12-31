import type { ModelBadgeData } from "@zcode/shared/model-config";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export const MODEL_INPUT_CAPABILITY_BADGE_CLASS_NAME =
  "pointer-events-none inline-flex shrink-0 items-center rounded-full border border-border bg-surface px-1 py-px text-ui-xs font-medium leading-normal text-foreground-subtle";

export function ModelInputCapabilityBadge({ className }: { className?: string }) {
  const { intl } = useZCodeIntl();
  const label = intl.formatMessage({ id: "model.capability.vision" });

  return (
    <span
      className={cn(MODEL_INPUT_CAPABILITY_BADGE_CLASS_NAME, className)}
      data-model-input-capability="vision"
      aria-label={label}
      title={label}
    >
      {label}
    </span>
  );
}

const MODEL_VERSION_BADGE_CLASS_NAME =
  "pointer-events-none inline-flex max-w-24 shrink-0 items-center truncate rounded-full px-1 py-px text-ui-xs font-medium leading-normal";

const MODEL_VERSION_BADGE_TONE_CLASS_NAMES: Readonly<Record<ModelBadgeData["tone"], string>> = {
  neutral: "bg-surface text-foreground-subtle",
  info: "bg-info-surface text-info-surface-foreground",
  success: "bg-success-surface text-success-surface-foreground",
  warning: "bg-warning-surface text-warning-surface-foreground",
};

/** 解析供应商目录 badge 文案：精确 locale → 主语言 → en → 首个非空项。 */
export function resolveModelBadgeText(text: ModelBadgeData["text"], locale: string): string | null {
  if (typeof text === "string") {
    const trimmed = text.trim();
    return trimmed || null;
  }
  const normalized = locale.trim().toLowerCase();
  const exact =
    text[locale] ?? Object.entries(text).find(([key]) => key.toLowerCase() === normalized)?.[1];
  if (exact?.trim()) return exact.trim();
  const language = normalized.split("-")[0];
  if (language) {
    const localized = Object.entries(text).find(([key]) => key.toLowerCase() === language)?.[1];
    if (localized?.trim()) return localized.trim();
  }
  const english = Object.entries(text).find(([key]) => key.toLowerCase() === "en")?.[1];
  if (english?.trim()) return english.trim();
  for (const value of Object.values(text)) {
    if (value.trim()) return value.trim();
  }
  return null;
}

export function ModelVersionBadge({
  badge,
  className,
}: {
  badge?: ModelBadgeData | null;
  className?: string;
}) {
  const { locale } = useZCodeIntl();
  if (!badge) return null;
  const label = resolveModelBadgeText(badge.text, locale);
  if (!label) return null;
  return (
    <span
      className={cn(
        MODEL_VERSION_BADGE_CLASS_NAME,
        MODEL_VERSION_BADGE_TONE_CLASS_NAMES[badge.tone],
        className,
      )}
      data-model-version-badge="true"
      data-tone={badge.tone}
      title={label}
    >
      {label}
    </span>
  );
}
