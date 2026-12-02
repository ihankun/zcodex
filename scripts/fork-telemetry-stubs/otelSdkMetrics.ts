/** ZCodex fork 构建替身：硬关闭遥测时替换 `@opentelemetry/sdk-metrics`。 */
export const AggregationTemporality = {
  DELTA: 1,
  CUMULATIVE: 2,
} as const;

export const AggregationType = {
  EXPLICIT_BUCKET_HISTOGRAM: 0,
  SUM: 1,
} as const;

export const InstrumentType = {
  HISTOGRAM: 0,
  COUNTER: 1,
  OBSERVABLE_COUNTER: 2,
  UP_DOWN_COUNTER: 3,
} as const;

interface StubInstrument {
  record(_value: number, _attributes?: Record<string, unknown>): void;
  add(_value: number, _attributes?: Record<string, unknown>): void;
}

function createInstrument(): StubInstrument {
  return {
    record() {},
    add() {},
  };
}

const stubMeter = {
  createHistogram(_name: string, _options?: unknown): StubInstrument {
    return createInstrument();
  },
  createCounter(_name: string, _options?: unknown): StubInstrument {
    return createInstrument();
  },
};

export class MeterProvider {
  constructor(_options?: unknown) {}

  getMeter(_name: string, _version?: string): typeof stubMeter {
    return stubMeter;
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export class PeriodicExportingMetricReader {
  constructor(_options?: unknown) {}

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
