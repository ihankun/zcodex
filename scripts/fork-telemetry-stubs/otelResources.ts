/** ZCodex fork 构建替身：硬关闭遥测时替换 `@opentelemetry/resources`。 */
export function resourceFromAttributes(
  _attributes: Record<string, unknown>,
): Record<string, unknown> {
  return {};
}
