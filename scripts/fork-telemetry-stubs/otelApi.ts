/** ZCodex fork 构建替身：硬关闭遥测时替换 `@opentelemetry/api`。 */
export const SpanKind = {
  INTERNAL: 0,
} as const;

export const SpanStatusCode = {
  UNSET: 0,
  OK: 1,
  ERROR: 2,
} as const;

export const TraceFlags = {
  NONE: 0,
  SAMPLED: 1,
} as const;
