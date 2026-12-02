/** ZCodex fork 构建替身：硬关闭遥测时替换 `@opentelemetry/exporter-trace-otlp-proto`。 */
export class OTLPTraceExporter {
  constructor(_options?: unknown) {}

  export(_spans: readonly unknown[], onResult?: (result: { code: number }) => void): void {
    onResult?.({ code: 0 });
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
