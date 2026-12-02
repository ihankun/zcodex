# 桌面构建期可选能力

## 目标

三项能力由构建期配置决定是否启用，未配置时一律关闭：

| 能力 | 配置项 | 关闭时的行为 |
| --- | --- | --- |
| ARMS RUM 上报 | `ZCODE_ARMS_RUM_ENDPOINT` | 主进程与渲染进程的 ARMS SDK 以 `enable: false` 初始化，不产生上报 |
| 事件上报（数仓） | `ZCODE_TELEMETRY_REPORT_ENDPOINT` | 遥测事件在发送前直接返回 |
| 自动更新 | `ZCODE_AUTO_UPDATE`（`1`、`true`、`yes` 为启用） | 与 Preview 形态相同，不检查、不下载更新 |

这样同一份源码可以产出“默认不上报、不自动更新”的构建，也可以产出启用这些能力的正式构建，
不需要在源码里写死上报地址。

## 配置来源与优先级

1. 构建进程的环境变量。显式设置为空字符串表示关闭。
2. `config/private/build-defaults.json`。只存在于内部仓库，开源导出不包含。
3. 以上都没有时关闭。

## ZCodex fork：打包入口默认开启自动更新

ZCodex fork 没有内部仓库的 `config/private/build-defaults.json`，更新源是本仓库的 GitHub
Release（`packages/desktop/src/main/githubReleaseUpdateFeed.ts`）。为了让
`pnpm package:win` / `pnpm package:mac` 产出的安装包能点「检查更新」，打包入口
`scripts/bundle-desktop-env.mjs` 通过 `scripts/packaging-build-env.mjs` 注入：

- `ZCODE_ENV=production`：固定正式身份，避免 fail-safe 落到 Preview；
- `ZCODE_AUTO_UPDATE=1`：默认启用自动更新。

优先级不变：显式设置的 `ZCODE_AUTO_UPDATE`（含空字符串表示关闭）优先于该默认值。不经过
打包入口的构建（直接 `pnpm bundle:desktop`、`pnpm dev:desktop`）仍按「未配置即关闭」处理。

自动更新能否真正生效还取决于 Release 资源命名：客户端按
`<latest|preview>-<平台>-<架构>.yml` 取更新清单。打包入口会在 `bundle` 收尾把
electron-builder 的 `latest*.yml` 改名为 `latest-<平台>-<架构>.yml`；发布时
`pnpm publish:github` 再按通道生成并上传 `<latest|preview>-<平台>-<架构>.yml`。
只上传 electron-builder 默认的 `latest.yml` / `latest-mac.yml` 会让客户端请求 404。

## ZCodex fork：发布构建默认硬关闭遥测

本 fork 不依赖“端点为空的默认关闭”，而是把遥测做成编译期硬关闭：

- `scripts/build-time-config.mjs` 注入 `__ZCODE_TELEMETRY_HARD_DISABLED__`，默认 `true`。
  桌面 tsup（main、host、preload、scheduler、extension-host）与 vite（renderer）以及
  Agent CLI 的 esbuild bundle 都读取同一语义。
- 为 `true` 时：
  - `createTelemetryCore` 返回 no-op：不构造事件、不写 daily-active、不发起 `/event/report`；
  - ARMS SDK 以 `enable: false` 初始化；
  - `rendererActionTrace` / local TTFT 不创建 exporter，忽略 `OTEL_*` 环境变量；
  - Desktop 不注册资源、网络、数据体积等遥测定时采集；
  - Agent 的 `prepareZCodeTelemetryEnv` 直接返回原 env，忽略 `OTEL_*`。
- 构建期同时做 SDK 剥离，而不只是运行时关闭：
  - 桌面 tsup 将 `@arms/rum-electron`、`@arms/rum-electron/browser`、`@opentelemetry/*`
    alias 到 `scripts/fork-telemetry-stubs/` 的 no-op 替身，并在 `noExternal` 中强制打包，
    真实 SDK 不进入 main/host/preload/scheduler/extension-host 产物；
  - Agent CLI 的 esbuild 将 `@zcode/telemetry` alias 到
    `scripts/fork-telemetry-stubs/agentTelemetry.ts`，OTLP exporter 与 OTel SDK 不进入
    `zcode.cjs`；
  - 安装包 `files` 排除 `node_modules/@arms/**` 与 `node_modules/@opentelemetry/**`，
    `bundle.mjs` 与 `electron-builder.config.js` 的运行时模块校验/注入清单不再要求 OTel。
- 远端 `/api/v1/client/configs` 的灰度开关仍可下发，但硬关闭时没有可用 exporter，不会出网。
- 唯一例外：E2E 构建通过 `ZCODE_E2E_TELEMETRY=1` 显式恢复上报，供已有的
  `/event/report` 抓取用例使用。该变量只由 E2E 构建脚本设置，打包入口拒绝设置；
  E2E 构建保留真实 SDK，不启用替身。
- 设备标识不在此范围：`ensureTelemetryDeviceMid` 与 `telemetry-state.json` 继续为
  `X-Device-Mid`、billing/balance 与远端 server 身份服务。

打包入口 `scripts/packaging-build-env.mjs` 在发现遥测端点、`config/private/build-defaults.json`
或 `ZCODE_E2E_TELEMETRY` 时直接失败，避免误把测试或内部构建能力带进发布包。

## 所有者与数据流

```
环境变量 / config/private/build-defaults.json
        │ scripts/build-time-config.mjs（唯一解析入口）
        ▼
desktop tsup（main、host、preload）与 desktop vite（renderer）的 define
        │ __ZCODE_ARMS_RUM_ENDPOINT__ / __ZCODE_TELEMETRY_REPORT_ENDPOINT__ /
        │ __ZCODE_AUTO_UPDATE_ENABLED__ / __ZCODE_TELEMETRY_HARD_DISABLED__
        ▼
@zcode/shared env 常量 ── 运行时代码只读这些常量
```

- 未注入 define 的源码运行时得到 `ZCODE_TELEMETRY_HARD_DISABLED=false`；桌面与 Agent 产品构建
  统一注入 `true`，vitest 与 E2E 构建显式注入 `false` 以保留上报链路测试。
- 自动更新在 Desktop Main 启动时判定：`ZCODE_PRODUCT_FLAVOR === "production" && ZCODE_AUTO_UPDATE_ENABLED`。
- Agent 的 OTLP 遥测沿用既有机制，由打包环境的 `ZCODE_PACKAGED_AGENT_OTEL_*` 注入，但 fork
  发布构建的硬关闭优先于该配置。

## 验收

1. 内部仓库存在私有默认配置时，构建结果与改造前一致：ARMS、事件上报、自动更新均启用，地址不变。
2. 没有私有默认配置、也没有环境变量时，三项均关闭。
3. 环境变量优先于私有默认配置，显式空字符串可以关闭单项能力。
4. fork 发布构建即使存在端点、OTEL 环境变量或远端灰度，也不会产生上报；E2E 构建仍可抓取
   `/event/report` 验证链路。
5. 类型检查、Lint 与相关单测通过。
