/**
 * ZCodex fork 构建替身：硬关闭遥测时替换 `@zcode/telemetry`。
 *
 * 只在 fork 的 CLI/Agent bundle 中通过 esbuild alias 使用；真实 OTLP SDK 不进入产物。
 * noop writer 与真实实现保持同名方法，宿主在遥测禁用时仍可无条件调用。
 */

const noopScope = {
  captureCausation: () => undefined,
  run: <T>(execute: () => T): T => execute(),
};

const noopCommandWriter = {
  ...noopScope,
  finishBackgrounded() {},
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
  markFirstOutput() {},
  markTerminationRequested() {},
  setExitCode() {},
  setOutputBytes() {},
  setSignal() {},
  setTimedOut() {},
};

const noopToolWriter = {
  ...noopScope,
  finishCancelled() {},
  finishCompleted() {},
  finishDenied() {},
  finishFailed() {},
  markPermissionRequested() {},
  setOutputBytes() {},
  setOutputTruncated() {},
  setPermissionDecision() {},
  startCommand: () => noopCommandWriter,
};

const noopStepWriter = {
  ...noopScope,
  finishCancelled() {},
  finishCompleted() {},
  finishDiscarded() {},
  finishFailed() {},
};

const noopTurnWriter = {
  ...noopScope,
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
};

const noopCompactionWriter = {
  ...noopScope,
  finishCancelled() {},
  finishCompleted() {},
  finishDiscarded() {},
  finishFailed() {},
  markFallbackSelected() {},
  setInputTokens() {},
  setOutputTokens() {},
};

const noopDetachedWriter = {
  ...noopScope,
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
  setResultType() {},
};

const noopModelAttemptWriter = {
  ...noopScope,
  finishAbandoned() {},
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
  markFirstContent() {},
  markFirstProviderEvent() {},
  markFirstText() {},
  markStreamStalled() {},
  recordRequestObservation() {},
  setCacheReadTokens() {},
  setCacheWriteTokens() {},
  setEffectiveReasoningBudgetTokens() {},
  setEffectiveReasoningControl() {},
  setEffectiveReasoningLevel() {},
  setEffectiveReasoningState() {},
  setFinishReason() {},
  setHttpStatusCode() {},
  setInputTokens() {},
  setOutputTokens() {},
  setProviderErrorCode() {},
  setProviderErrorMessage() {},
  setProviderRequestId() {},
  setReasoningTokens() {},
  setResponseModel() {},
  setRetryAfterMs() {},
  setStreamOutputCommitted() {},
};

const noopModelCallWriter = {
  ...noopScope,
  finishAbandoned() {},
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
  markFallbackSelected() {},
  startAttempt: () => noopModelAttemptWriter,
};

export class NoopAgentExecutionTelemetry {
  abandonSession(): void {}

  captureCausation() {
    return undefined;
  }

  startCall() {
    return noopModelCallWriter;
  }

  startCompaction() {
    return noopCompactionWriter;
  }

  startDetachedOperation() {
    return noopDetachedWriter;
  }

  startStep() {
    return noopStepWriter;
  }

  startTool() {
    return noopToolWriter;
  }

  startTurn() {
    return noopTurnWriter;
  }
}

const noopExecution = new NoopAgentExecutionTelemetry();

export async function prepareModelTelemetryEnv(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  return env;
}

export async function shutdownPreparedModelTelemetry(): Promise<void> {}

export function createModelTelemetry(_options?: unknown) {
  return {
    agentExecution: noopExecution,
    enabled: false,
    modelExecution: noopExecution,
    statusSink: undefined,
    async shutdown(): Promise<void> {},
  };
}
