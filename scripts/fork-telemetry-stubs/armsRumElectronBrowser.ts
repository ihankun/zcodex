/** ZCodex fork 构建替身：硬关闭遥测时替换 `@arms/rum-electron/browser`。 */
const armsRumBrowserStub = {
  init(_options: unknown): void {},
};

export default armsRumBrowserStub;
