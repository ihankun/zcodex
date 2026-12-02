/**
 * ZCodex fork 构建替身：硬关闭遥测时替换 `@arms/rum-electron`。
 *
 * 不是运行时开关，而是 tsup alias 的落点：真实 SDK 不进入 main/host 产物。
 * 这里只保留调用方会用到的 no-op 表面，任何上报入口都不会发网络请求。
 */

interface ArmsClientStub {
  useReporter(reporter: unknown): void;
}

const client: ArmsClientStub = {
  useReporter() {},
};

const armsRumStub = {
  client,
  init(_options: unknown): Promise<void> {
    return Promise.resolve();
  },
  sendCustom(_payload: unknown): void {},
  sendEvent(_payload: unknown): void {},
  setConfig(_key: string, _value: unknown): void {},
  getConfig(): { env: string } {
    return { env: "local" };
  },
};

export default armsRumStub;
