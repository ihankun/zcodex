# 本地定制变更记录（合并上游参考）

> 本文件记录本 fork（**ZCodex**）相对上游 ZCode 的**全部**本地定制，处理合并冲突时先读它。
> 上游基线：**ZCode v4.2.0 = `82a618d4`**（`chore: sync ZCode source v4.2.0`；上一基线 v4.0.0 = `a4b44451`，已并入 dev）。
> fork 版本号独立演进，当前 `1.7.2`（上游 v4.2.0 合并这一轮未随合并升版本）。
> **判定某处是不是本地定制，不要凭记忆**：上游提交就在本地对象库里，直接
> `git diff c5904686 dev -- .` 即全部本地改动；
> 只看「是否涉及 `.zcode` 字样」就能把约 2/3 的改动（数据目录改名）与真正的行为改动分开
> （2026-09-30 实测：144 个修改文件中 99 个只改了字样）。
> 最近复核：2026-12-08（v4.2.0 合并，见第七节）。

## 一、概览

| 定制                                                        | 影响面                                      | 详见 |
| ----------------------------------------------------------- | ------------------------------------------- | ---- |
| 打包应用名 `ZCode` → `ZCodex`，主窗口标题与快捷方式描述同步 | 10 个文件                                   | 2.1  |
| 数据目录统一改名 `.zcode` → `.zcodex`（home 级 + 项目级）   | 99 个文件（home 字样）+ 约 40 处（项目级）  | 2.2  |
| UI 定制：Logo / 布局 / 模型设置 / 供应商入口                | `packages/ui`                               | 2.3  |
| 启动与桌面行为：force-gate、Dock 图标、DMG 底图             | `packages/desktop/src/main`、`build/`       | 2.4  |
| 桌面自动更新改走 GitHub Release，未签名构建回退手动安装     | desktop + shared + client + ui + web + 构建 | 2.5  |
| 内置插件：纯源码 seed（载荷机制已删除）                     | 构建流程与产物                              | 2.6  |
| 预装文档工具：完全跟随上游，依赖上游 CDN                    | desktop / shared / 资源                     | 2.13 |
| Windows 打包 CMake 生成器兼容 VS 2026（18.x）               | `scripts/`、`packages/desktop/scripts`      | 2.14 |
| 用户可见产品名与文案统一为 `ZCodex`                         | ui i18n / web / CLI / 托盘 / 安装器文案     | 2.7  |
| Finder 右键「在ZCodex中打开」的 Services 注册               | desktop main（上游代码，仅改文案）          | 2.8  |
| 自有 App 单测随上游退役，pre-push 回归上游完整门禁          | `package.json` / `vitest.config.ts`         | 2.11 |

**改动性质**：多数是用户可见层（应用名、界面、更新流程），但下面六处**改了内部行为**，合并时最容易出事：

- 启动强制升级 gate 已禁用（2.4.1）
- 桌面自动更新不再读服务端 manifest，改读 GitHub Release（2.5）
- 桌面自动更新**不启用**上游新增的 Windows Authenticode 强制校验，避免未签名安装包无法自动安装（2.5）
- 数据目录改名：**home 级与项目级现已统一为 `.zcodex`**，不再区分 user/项目作用域（2.2）
- 内置插件的 seed 结果随定义表变化：`official-plugin-definitions.ts` 与插件源码必须对齐（2.6）
- 手机远控链路改用上游兼容版本 `3.16.2`，不再透传 fork 的 `1.x` 版本号（2.12）

**明确未改的内部标识符**：npm 包名、`ZCODE_*` 环境变量名、CLI 命令名、IPC 通道名、协议常量、深链 scheme、
以及 `.zcodeignore`、`.zcode-plugin/`、`.zcode-beta`、`.zcode-install-manifest` 这类隐藏文件名。清单见第四节。

**数据迁移不做**：改名不回读旧目录。已有的 home 数据与项目目录需要用户自行把 `.zcode/` 改名成 `.zcodex/`，
否则不会被读取（2026-10-08 起项目级与 home 级同此口径）。

## 二、本地定制清单（合并冲突时保护本地版本）

### 2.1 应用名与窗口标题（10 个文件）

| 变更       | 原值                                    | 现值                                       |
| ---------- | --------------------------------------- | ------------------------------------------ |
| 打包应用名 | `ZCode` / `ZCode Dev` / `ZCode Preview` | `ZCodex` / `ZCodex Dev` / `ZCodex Preview` |
| 主窗口标题 | `ZCode`                                 | `ZCodex`                                   |

- `packages/desktop/package.json` — `productName: "ZCodex"`；`description: "ZCodex Desktop App"`（2026-10-19 新增，见下条）
- `packages/desktop/scripts/desktop-product-identity.mjs` — 正式版 `ZCodex`、Preview 版 `ZCodex Preview`
- `packages/desktop/scripts/devElectronAppBundle.mjs` — `DEV_ELECTRON_APP_NAME = "ZCodex Dev"`
- `packages/desktop/src/main/desktopRuntimeEnv.ts` — 运行时应用名三态（Dev/Preview/正式）
- `packages/desktop/src/main/desktopLinuxDeepLinkRegistration.ts` — Linux `.desktop` 注册名回退值 `"ZCodex"`
- `packages/desktop/electron-builder.config.js` — `.app` 路径回退名 `?? "ZCodex"`
- `packages/services/src/paths.ts` — Windows 禁止目录守卫（`Program Files\ZCodex`、`...\Programs\ZCodex`）
- `packages/desktop/src/renderer/index.html` — `<title>ZCodex</title>`（2026-10-08 新增）
- `packages/shared/src/process-names.ts` — `formatZCodeRendererProcessName` 里的默认标题特例（2026-10-08 新增）
- `packages/desktop/build/installer.nsh` — 快捷方式描述原位刷新（2026-10-19 新增，见下条）

**Windows 快捷方式悬浮提示显示旧名（2026-10-19）**：悬浮提示读的是 `.lnk` 的 `Description`（资源管理器
“备注”），不是 exe 的 `FileDescription`。它由 electron-builder 的 NSIS `APP_DESCRIPTION` 写入，来源是
`packages/desktop/package.json` 的 `description`，原先还是 `ZCode Desktop App`；且更新安装走
`KeepShortcuts` 时只校验目标路径、不刷新描述，所以升级用户会一直看到旧名。修复分两处：
`description` 改成 `ZCodex Desktop App`；`installer.nsh` 在目标正确时再读一次 `Description`，
只对空值或已知历史值（`ZCode Desktop App` / `ZCode`）用 WScript.Shell 原位刷新并重写 AUMID，
保留参数、图标和用户自定义描述。改产品名时**必须同步这个 `description`**——它同时写进新建快捷方式、
卸载项 `Comments`，并作为 Linux 打包产物 `.desktop` 的 `Comment`（AppImage 运行期写入的用户级
`zcode.desktop` 用的是固定归属标记行，不受该字段影响）。

同一轮还收口了安装器产品元数据（`packages/desktop/electron-builder.config.js` 的 `extraMetadata`）：
`author.name` 改为 `ZCodex`（决定卸载项 Publisher、exe 的 CompanyName 和默认版权行），
`homepage` 改为本 fork 的 GitHub 仓库（决定卸载项 HelpLink / URLInfoAbout / URLUpdateInfo / Readme）。
`packages/desktop/package.json` 的 `"author": "HanKun"` 仍是个人作者字段，打包时会被 `extraMetadata`
覆盖，不要把它当成 Publisher 的来源。

**窗口标题这条容易被忽略，但它是最外显的应用名之一**：macOS Dock 图标右键菜单里带勾的第一行
不是应用名，而是「当前窗口」项显示的**窗口标题**，即 `index.html` 的 `<title>`。改名前 `lsappinfo`
/ `Info.plist` / Spotlight 全都已经是 `ZCodex`，只有那一行还是 `ZCode`——排查时别只看 bundle 身份。

两处必须一起改：`<title>` 改了而 `process-names.ts` 的特例没改，
`document.title` 不再命中默认值分支，渲染进程名会从 `zcode-renderer-main` 退化成
`zcode-renderer-zcodex`，在**资源管理器**的进程列表里直接可见
（`resourceManagerProcessNames.ts` / `resourceManagerWindow.ts` 都用它给渲染进程命名）。

注意 `packages/desktop/package.json` 的 `"author": "HanKun"`（打包时被 `extraMetadata.author`
覆盖，不是遗漏）与 `packages/desktop/src/main/mcpUserDirectory/legacy.ts` 里的
`join(appData, "ZCode", …)` 是**有意保留**的（作者字段、旧版 appData 迁移路径），别当成漏改。

尚未改动的同类品牌字样（要改就得成组决定，见第四节）：`packages/web/index.html` 的
`<title>ZCode</title>`（网页标签标题）、`packages/desktop/src/renderer/cua-permission-panel.html`
的 `ZCode Computer Use`、`apps/zcode-cli/packages/debug/index.html` 的 `ZCode 调试台`，
以及 `process-names.ts` 里 `"ZCode - "` 远程窗口前缀（当前 desktop 没有任何代码设置这种标题，
分支是否可达未证实，故未动）。

### 2.2 数据目录：`.zcode` → `.zcodex`（home 级与项目级统一，2026-10-08 起）

本 fork 把**所有**数据/配置目录统一为 `.zcodex`，**不再区分 user 级与项目级作用域**：

- **home 级**：`{dataBaseDir}/.zcodex`（`getZCodeDataRootDir()`）、CLI 的 `~/.zcodex/cli/...`。99 个文件，纯字样改动。
- **项目级**：`<项目>/.zcodex/`。2026-10-08 之前曾是 `.zcode`（与上游 CLI 互认），现已统一；
  改动点见本节末尾「项目级（2026-10-08 新增）」。

只涉及该字样、没有其他改动的文件实测 100 个；下面按模块列出，但**列表不追求穷尽**，
新增路径拼接时按同样规则处理即可。

**中心枢纽（改动会被大面积继承，优先看）：**

- `packages/services/src/paths.ts` — `getZCodeDataRootDir()` 返回 `{dataBaseDir}/.zcodex`
- `packages/services/src/storage/adapters/rootsResolver.ts` — `ZCODE_DATA_DIR_NAME = ".zcodex"`（常量名保留）

**desktop**：`desktopDataBaseDirBootstrap.ts`、`desktopChromiumHardwareAccelerationBootstrap.ts`、`main/index.ts`（setting.json 引导读取）、`desktopRuntimeEnv.ts`（`ZCODE_HOME` fallback）、`exportLogs.ts`（归档前缀 `.zcodex/cli/...`）、`mcpUserDirectory/`（user 级 segments）、`host/remotePromptAttachments.ts`、`desktopCommandHandlers.ts`（清除数据确认文案）、`desktopApplicationLocaleBootstrap.ts`（v3.18.0 新增：`~/.zcodex/v2/setting.json`）

**v3.18.0 新增的上游数据路径（已按本规则改名，后续上游再动这些地方同样处理）**：

- `packages/shared/src/managed-worktree/layout.ts` — `MANAGED_WORKTREE_HOME_SEGMENTS = [".zcodex", "worktrees"]`
- `packages/services/src/extensions/**`、`packages/shared/src/extension-host/grants.ts` — 扩展授权/审计 `~/.zcodex/v2/extensions`
- `packages/zcode-server-cli/src/cli.ts`、`runtime/releaseManager.ts` — `~/.zcodex/v2/credentials.json`
- `packages/desktop/scripts/auto-update-ca-constraints-smoke.mjs`、`scripts/mcp-apps-host-fixture/session-ready-main.ts` — 脚本里的临时 home / agent-data 路径

**v3.18.1 新增的上游数据路径（已按本规则改名）**：memory diagnostics 的写入端
`apps/zcode-cli/packages/adapters/src/memory-diagnostics/index.ts`（`~/.zcodex/cli/memory-diagnostics`）、
读取端 `packages/services/src/feedback/compactLogArchive.ts` 与 `packages/desktop/src/main/exportLogs.ts`
（同一目录 + 归档前缀）共 5 处 `.zcode` → `.zcodex`。上游后续再动 memory diagnostics 时同样处理。

**v3.18.2 新增的上游数据路径（已按本规则改名）**：凭据系统密钥登记
`packages/desktop/src/main/desktopHostProcess.ts`（按 `copyDataDirectory` 的目标布局推导
`{目标根}/.zcodex/v2/credentials.json`）与 E2E 用例
`test/e2e/auth-config/credentials/manual-review/pending/system-credential-data-root.test.ts`
（自定义数据根下的凭据文件断言）各 1 处 `.zcode` → `.zcodex`。上游后续再动这段密钥登记时同样处理。

**v4.0.0 新增的上游数据路径（已按本规则改名）**：

- `apps/zcode-cli/packages/adapters/src/browser/storage-state.ts` — 浏览器登录态默认路径
  `[".zcodex", "cli", "browser-state.json"]`（上游新增；CLI i18n 的 `--no-browser-state`
  帮助文案同步改为 `~/.zcodex/cli/browser-state.json`）。
- `apps/zcode-cli/packages/adapters/src/skills/catalog.ts` — 新增的 `ZCODE_DIR = ".zcodex"`
  （项目级技能发现根；与 `skills/roots.ts` 同口径）。
- `apps/zcode-cli/packages/bootstrap/src/app/dynamic-mcp-config.ts` — 项目
  `.zcodex/config.json` 的 MCP fallback 键。
- `packages/zcode-server-cli/src/runtime/paths.ts` — 上游新增
  `sharedCredentialsFile = <dataBaseDir>/.zcodex/v2/credentials.json`（`layout` 字段，
  Desktop 共享凭据库）；`apps/zcode-cli` 与 `packages/shared/src/credential-security/credentialFile.ts`
  的注释同步改写。
- `packages/desktop/scripts/cli-diagnostic-evidence-smoke.mjs` — memory diagnostics 归档前缀
  `.zcodex/cli/memory-diagnostics`。
- 仅注释里的路径也同步：`apps/zcode-cli/packages/bootstrap/src/workspace-plugin-trust/index.ts`、
  `packages/contracts/src/interfaces/file-system.port.ts`、`core/src/tool/handlers/write.ts`。

**远端部署**：`packages/server/src/remote/deployShared.ts`（`REMOTE_BASE = "~/.zcodex/server"`）、`connect.ts`、`zcodeAgentBundleWrapper.ts`、`packages/zcode-server-cli/src/runtime/paths.ts`

**services**：`settingService`、`deviceMid`、`telemetryCore`、`subagentsService`、`subagentStorage`、`pluginSyncService`、`node.ts`、`settingsSyncService`、`skillSyncService`、`skillsService`、`commandsService`、`mcpSyncService`、`providerRuntimeResolver`、`modelTrajectoryFileTail`、`zcodeAgentService`、`zcodeTaskServiceAdapter`、`hooksService`（仅 user 级分支）

**CLI（apps/zcode-cli）**：`contracts/src/config/index.ts`（`DefaultRuntimeConfig.storage`）、`cli/clipboard-image.ts`、`sea-runtime-tools.ts`、`provider-runtime-env.ts`、`adapters/` 下 context/config/auth/trust-store/session-store/workflow/runner-debug/execution-utils/device-mid/logging、`telemetry/bootstrap.ts`、`debug/server/sources.ts`、`bootstrap/` 下 script-workflow-tool-port、script-workflow-utils、create-app（mailbox）、`contracts/src/tools/saved-workflow.ts` 的 `SAVED_WORKFLOW_GLOBAL_DIR`

**项目级（2026-10-08 新增，`<项目>/.zcodex/`）：**

作用是让全仓只剩一个目录名，合并上游时冲突退化成纯字面量替换。改动点：

| 文件                                                                                                                                                                                                                                                                                                                            | 项目级用途                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/zcode-cli/packages/adapters/src/skills/roots.ts`、`commands/roots.ts`                                                                                                                                                                                                                                                     | 原 `ZCODE_DIR = ".zcode"` 与 `USER_ZCODE_DIR = ".zcodex"` **合并为一个** `".zcodex"`；`scope === "user" ? … : …` 三元分支删除                               |
| `apps/zcode-cli/packages/adapters/src/config/project-config.adapter.ts`                                                                                                                                                                                                                                                         | `basename(configDirectory) === ".zcode"` 判定                                                                                                               |
| `packages/services/src/skills/skillsService.ts`                                                                                                                                                                                                                                                                                 | workspace skills 根                                                                                                                                         |
| `packages/services/src/commands/commandsService.ts`                                                                                                                                                                                                                                                                             | `workspaceDirectorySegments`                                                                                                                                |
| `packages/services/src/subagents/subagentStorage.ts`                                                                                                                                                                                                                                                                            | workspace agents 根                                                                                                                                         |
| `packages/services/src/mcp-sync/mcpSyncService.ts`                                                                                                                                                                                                                                                                              | `workspaceConfigDirSegments`                                                                                                                                |
| `packages/services/src/settings-sync/settingsSyncService.ts`                                                                                                                                                                                                                                                                    | `workspace*Segments`（skills / commands / plugins / config.json）                                                                                           |
| `packages/services/src/hooks/hooksService.ts`                                                                                                                                                                                                                                                                                   | workspace 分支与 `editable` 判定（home 分支仍是 `.zcodex/cli`，现在两分支同字面量）                                                                         |
| `packages/desktop/src/main/mcpUserDirectory/index.ts`                                                                                                                                                                                                                                                                           | `workspaceConfigDirSegments`                                                                                                                                |
| `packages/shared/src/workspace-hook-config.ts`、`workspace-hook-mutation.ts`                                                                                                                                                                                                                                                    | 候选路径、`baseDir` 推断、`WorkspaceHookConfigFileKind` 的 `".zcode/config.json"` 字面量                                                                    |
| `apps/zcode-cli/packages/contracts/src/hooks/workspace-hook-trust.ts`                                                                                                                                                                                                                                                           | 上述 kind 的 zod 枚举（信任记录持久化该值）                                                                                                                 |
| `apps/zcode-cli/packages/contracts/src/tools/saved-workflow.ts`                                                                                                                                                                                                                                                                 | `SAVED_WORKFLOW_PROJECT_DIR`、`WORKFLOW_DRAFTS_DIR`                                                                                                         |
| `apps/zcode-cli/packages/bootstrap/src/subagents.ts`、`plugins.ts`、`app/script-workflow-*.ts`、`app/workspace-hook-review-mutation.ts`、`builtin-prompt-command.ts`                                                                                                                                                            | 项目 agents 目录、workspace plugin 配置、workflow 读写与 scope 判定、hook 评审写入路径、`/init` 提示词里的隐藏指令候选路径                                  |
| `apps/zcode-cli/packages/core/src/subagent/persistent-memory.ts`、`memory/memory-file-path.ts`、`runtime/helpers/plan-file-continuity.ts`、`tool/handlers/workflow-drafts.ts`、`tool/handlers/saved-workflows/store.ts`、`permission/workflow-draft-path.ts`                                                                    | agent-memory、memory 文件、plan 文件、workflow-drafts / workflows 落点                                                                                      |
| `apps/zcode-cli/packages/dynamic-workflow-runtime/src/child-entry-file.ts`、`harness.ts`、`child-source.ts`                                                                                                                                                                                                                     | `workflow-runs` 入口文件落点                                                                                                                                |
| `packages/ui/src/lib/skillSourceFilter.ts`                                                                                                                                                                                                                                                                                      | 路径来源检测只需匹配 `/.zcodex/`（原 `.zcode` 分支删除，**注意同名的 `.agents` 分支保留**）                                                                 |
| `packages/ui/src/settings/saved-workflows/useSavedWorkflowsDirectoryWatch.ts`                                                                                                                                                                                                                                                   | `<ws>/.zcodex/workflows` 监听                                                                                                                               |
| `apps/zcode-cli/packages/bundled-skills/skills/dynamic-workflows/SKILL.md`                                                                                                                                                                                                                                                      | 技能正文里的路径说明（`.zcodex/workflow-drafts/`、`.zcodex/workflows/`）                                                                                    |
| `apps/zcode-cli/packages/zcode-guide-plugin/skills/**/SKILL.md`（6 篇，2026-10-12 新增）                                                                                                                                                                                                                                        | 用户可见的配置路径全部改为 `.zcodex`（`~/.zcodex/cli/config.json`、`<repo>/.zcodex/...`、技能/命令发现根）；`.zcode-plugin/`、`.agents/`、`zcode.json` 不动 |
| `apps/zcode-cli/packages/skill-creator-plugin/skills/skill-creator/SKILL.md`、`zcode-cua-plugin/scripts/sync-cache.mjs`、`{ios-simulator,android-emulator}-plugin/README.md`、`bundled-skills/README.md`、`bundled-skills/skills/dynamic-workflows/examples.md`、`dynamic-workflow/docs/execution-engine.md`（2026-10-12 新增） | 同类用户可见路径（技能创建位置、插件缓存目录、模拟器插件文档、`workflow-runs` 落点、示例文案）                                                              |
| `apps/zcode-cli/packages/restore-legacy-sessions-plugin/**`（2026-10-12 新增）                                                                                                                                                                                                                                                  | **只改目的地**：`--task-index` / `--cli-db` 默认值与 SKILL/README 里的「新存储」路径 → `.zcodex`；来源 `~/.zcode/v2/sessions` 保持 `.zcode`（历史遗留数据） |
| `packages/desktop/build/installer.nsh`                                                                                                                                                                                                                                                                                          | Windows 安装器「安装目录内含数据目录」阻断扫描                                                                                                              |
| `apps/zcode-cli/packages/core/src/memory/memory-file-path.ts`                                                                                                                                                                                                                                                                   | 记忆文件的敏感路径拒绝段 `.zcode` → `.zcodex`（配置目录不该被当作记忆落点）                                                                                 |
| `apps/zcode-cli/packages/contracts/src/tools/workflow.ts`                                                                                                                                                                                                                                                                       | `Workflow` 工具 `name` 描述里的 `.zcodex/workflows/`                                                                                                        |
| `apps/zcode-cli/packages/cli/src/dwf-child-command.ts`、`bootstrap/src/zcode-protocol/mcp.ts`、`packages/ui/src/lib/windowsFileLinkEscapeRemarkPlugin.ts` 等                                                                                                                                                                    | 仅注释/示例里的路径说明                                                                                                                                     |
| `README.md`、`README.en.md`、`NOTICE.md`、`apps/zcode-cli/README.md`、`apps/zcode-cli/packages/debug/README.md`、`apps/zcode-cli/tools/prompt-trajectory/README.md`                                                                                                                                                             | 文档路径：含顺带修正的旧残留（见 2.2.1）                                                                                                                    |

**不再有作用域拆分**：原先「user 级 `.zcodex` / 项目级 `.zcode`」的两套字面量与三元分支已全部消除。
上游若重新引入 user/workspace 两条路径分支，两边都取 `.zcodex`，不要恢复 `.zcode`。

#### 2.2.1 顺带修正的既有残留（2026-10-08 复核）

改名时发现这些地方**本应在上一次 home 目录改名时就改掉**，属于漏改，一并修正：

| 位置                                                                                                     | 原值               | 现值                | 影响                                                               |
| -------------------------------------------------------------------------------------------------------- | ------------------ | ------------------- | ------------------------------------------------------------------ |
| `packages/desktop/build/installer.nsh`                                                                   | 扫描 `.zcode`      | 扫描 `.zcodex`      | Windows 安装器的数据目录阻断实际扫的是旧名                         |
| `packages/ui/src/i18n/locales/zh-CN.ts`、`en-US.ts`                                                      | 「`.zcode/v2`」    | 「`.zcodex/v2`」    | 设置页数据目录说明文案                                             |
| `apps/zcode-cli/README.md`、`packages/debug/README.md`、`tools/prompt-trajectory/README.md`、`NOTICE.md` | `~/.zcode/cli/...` | `~/.zcodex/cli/...` | CLI 文档里的用户配置/数据库路径                                    |
| `README.md`、`README.en.md`                                                                              | `~/.zcode/runtime` | `~/.zcodex/runtime` | 命令行版安装目录说明（`installer.mjs` 实际已是 `.zcodex/runtime`） |

#### 2.2.2 刻意不改的 `.zcode` 字样

- **`restore-legacy-sessions` 插件的「来源」路径**：`~/.zcode/v2/sessions`、`~/.zcode/v2/tasks-index.sqlite`
  等只作为**历史遗留数据的来源**出现，保持 `.zcode` 才正确（官方 ZCode 与改名前的老 fork 都写在那里）。
  但同一插件里指向**新存储**的路径（`--task-index` / `--cli-db` 的默认值、"New ZCode session DB"）
  在 2026-10-12 已改为 `.zcodex`——它们是当前 fork 的真实写入目标，不改就等于把会话恢复到不存在的目录。
- **`window.zcode.*` / `globalThis.zcode` / `com.zcode/` 等 JS 与协议命名空间**：见第四节，一律不动。
- `SENSITIVE_MEMORY_PATH_SEGMENTS` 之外的其他 `.zcode` 命中均为内部标识符，见第四节。

### 2.3 UI 定制

均未改内部标识符、包名或协议常量。合并时若这些文件冲突，按下面的本地意图处理。

#### 2.3.1 设置页移除 Windows 左上角 logo

- `packages/ui/src/WindowsTopLeftLogo.tsx`（删除）—— Windows 设置页左上角的品牌 logo 组件，已无引用。
- `packages/ui/src/SettingsPage.tsx` — 移除 `{isWindowsDesktop ? <WindowsTopLeftLogo /> : null}` 渲染与对应 import。

#### 2.3.2 设置页左侧菜单上移（仅 Windows，不影响 macOS/Linux）

`packages/ui/src/SettingsPage.tsx`（左栏 `aside` 顶部 spacer）：

- 原无条件 `h-12 [app-region:drag]` 占位（48px，用于标题栏拖拽区与 Windows logo 占位对齐）。
- 现改为 `cn("[app-region:drag]", isWindowsDesktop ? "h-0" : "h-12")`：Windows 去掉该占位、菜单顶到最上；macOS/Linux 保持 `h-12` 不变。窗口拖拽仍由右侧 `h-12` 标题区（`[app-region:drag]`）承担。
- 合并冲突时注意：只改 Windows 分支，别动 mac 分支。

#### 2.3.3 主页左上角：恒显折叠侧栏图标，去掉 logo

- `packages/ui/src/DesktopTopOverlay.tsx` — Windows/Linux（`usesCustomCaptionArea`）下第一个工具按钮原为「默认 logo、hover 切换到折叠侧栏图标」，现改为**恒显折叠侧栏图标**（`SidebarToggleIcon`），不再显示 `logo-zai.svg`。
- 清理了不再使用的 `appLogoUrl` 传递链：`DesktopTopOverlay.tsx`（prop 与解构）、`app-shell/WorkspaceShellLayout.tsx`（解构与传参）、`app-shell/types.ts`（`WorkspaceShell` 类型定义）、`App.tsx`（import 与传参）。
- **注意**：`WorkspaceSidebar/WorkspaceSidebarCollapsedRail.tsx` 曾在收起态显示 logo；上游 v3.16.1
  的 `project-sidebar` 重构已把该文件连同旧侧栏一起删除，本 fork 只改过它的 `alt` 文案，接受删除即可。

#### 2.3.4 模型设置：无配置时右侧显示空状态引导（去掉永久「加载中」）

- `packages/ui/src/settings/model-provider-section/Detail.tsx` — `if (!selectedNavItem)` 分支改为：`presetLoading` 为 true（仍在加载）时显示加载卡片，否则显示空状态引导（不再一直停留在「加载中」）。
- `packages/ui/src/settings/model-provider-section/StatusCards.tsx` — 新增 `ModelProviderEmptyGuideCard`。
- `packages/ui/src/i18n/locales/zh-CN.ts`、`en-US.ts` — 新增 `settings.modelProvider.emptyGuide` 文案
  （fork 独有，合并后按第六节 ⑦ 确认还在）。

#### 2.3.5 隐藏未登录的智谱品牌入口（2026-09-29）

品牌入口只在对应族已连接账号时默认展示；未连接时不占侧栏，用户可在「添加供应商」里主动展开，
连接后由 family domain 接管常驻。

- `packages/ui/src/settings/ModelProviderSection.tsx` — `shouldShowPresetProviderForActiveOAuth(presetId, familyDomain)` 改为 `isPresetProviderConnected(presetId, provider)`（判 `provider?.accountState?.availability === "available"`）；新增 `revealedPresetIds` 状态记录用户主动展开过的入口；`presetProviders` 由 `filter().map()` 改为 `flatMap()`，并新增 `presetPickerEntries` 传给选择器。
  **不要改用上游的 `providerFamilyDomain` / `availableFamilies` 判定（2026-11-12 回归）**：上游这个函数只回答「当前账号区域是否属于该 family」，未连接账号时也会命中；v3.18.0 合并时曾按上游签名合并，结果 BigModel / Start Plan 在未登录时重新常驻侧栏（账号区域为 bigmodel 时必现）。`accountState.availability === "available"` 才是账号实时连接事实，保持这一判定；`availableFamilies` 只用于 coding plan 项，不用于品牌入口。
- `packages/ui/src/settings/model-provider-section/ProviderTemplatePicker.tsx` — 新增可选 props `presets` / `onSelectPreset`；在 `group.id === "zhipu"` 分组下渲染品牌入口卡片（testId `TID_MODEL_PROVIDER_TEMPLATE_ITEM` + `preset-<id>`）。
- `packages/ui/src/settings/model-provider-section/Navigation.tsx` — 分组过滤由 `group.id !== "custom" || group.items.length > 0` 改为 `group.items.length > 0 || (group.id === "preset" && presetLoading)`：空分组不显示，但预设分组在加载中保持可见，避免侧栏跳动。
- `packages/ui/src/settings/model-provider-section/useModelProviderNavigation.ts` — Start Plan 条目只在对应预设可见时才注入，避免品牌入口隐藏后智谱登录项被塞回侧栏。

#### 2.3.6 触发器不显示厂商前缀，tooltip 仍显示完整来源（2026-10-08）

`packages/ui/src/v4/composer/modelTriggerDisplay.ts` + `V4ComposerToolbar.tsx` —— composer 的
模型触发器只显示模型名；**鼠标悬停的 tooltip 与 aria-label 仍显示 `厂商/模型`**。

两处配合，缺一不可：

- `resolveV4ModelTriggerDisplay` 不再产出 `providerPrefix`（删掉「非 family 且非单供应商」那段），
  返回 `{ fullLabel, modelLabel }`：`fullLabel` 仍是完整标签（非 family 供应商会带
  `${providerName}/`），`modelLabel` 是裸模型名。
- `V4ComposerToolbar.tsx` 把 `triggerLabel` 从 `fullLabel` 改成 `modelLabel`。**必须改**：
  `RollingToolbarLabel` 的规则是「`prefix` 与 `value` 同时存在才渲染 `prefix+value`，否则渲染
  `label`」——`providerPrefix` 不再产出后，trigger 的可见文字完全由 `label` 决定，而
  `tooltipTitle` / aria-label 仍走 `fullLabel`。只改其中一处会得到「前缀回到触发器上」（改反）
  或「tooltip 也丢了来源」（改少了）。

- 效果：宽窄容器下 trigger 都只有模型名（等价于上游的 compact 态）。
- 2026-10-27 增补：模型名前改为显示当前 Provider 的 logo（`ModelConfigSelect.tsx` 按
  `composerOptions` + 选中值所在分组的 `config.logo` 派生，pending 期间沿用冻结投影），
  继续不显示 `厂商/` 文字前缀；tooltip / aria-label 语义不变。压缩末档原本的 `Package`
  图标在有 logo 时换成该 logo。合并上游这两段时不要只剩文字、也不要恢复前缀。
  回归防线：`packages/ui/test/modelConfigSelect.test.ts` 的 trigger provider logo 用例。
- 2026-10-28 增补：logo 跟随解析后的主题。`ProviderLogo` 改用 `useResolvedTheme`
  （`packages/ui/src/store/StoreProvider.tsx`），`system` 模式下订阅
  `prefers-color-scheme`，修复系统主题变化时 logo 不重渲染；DeepSeek / OpenAI /
  Anthropic 增加深色变体素材（来源与派生方式记录在
  `assets/provider-icons/model-provider-logo-sources.json`）。上游若替换 logo 素材，
  保留 `dark` 槽位与 `useResolvedTheme` 订阅。
- 历史：2026-09-29 起是「非空供应商数 ≤ 1 时不显示」，2026-10-08 改为一律不显示。
- 内置 family 供应商（`account:zai-*` / `account:bigmodel-*`）的 tooltip 也**不带**厂商名，
  这是 `formatProviderModelLabel` 的上游规则（连接名拼进模型文案会重复展示套餐信息），本地未改。
- `providerPrefix` 字段与 `V4ComposerToolbar.tsx` 的 `triggerLabelPrefix` 透传**保留**
  （现在恒为 `undefined`），以维持与上游最小差异。上游若改这段，不要恢复拼前缀。
- 模型不在当前菜单里时走另一条分支（`!selectedGroup || !selectedItem`），仍用
  `resolveV4ModelTriggerLabel` 的结果，语义未变。
- 2026-10-30 起 App 业务单测已随上游退役（2.11），这条定制改由 E2E / 手动场景验证，不再有单测钉住。

#### 2.3.7 帮助菜单隐藏上游产品入口（2026-10-09）

两处菜单都要改，它们是**不同的东西**，别只改一处：

**① app 内的帮助下拉**（`packages/ui/src/WorkspaceHelpMenuButton.tsx`）——移除指向上游产品服务的
五项：**产品文档 / 用户社群 / 问题上报 / 给产品提需求**（本地定制），以及上游 v3.15.1 新增的
**报告安全问题**（`vulnerabilityReport*`，同样是上游产品服务入口，一并不显示）。
保留「导出日志 / 复制设备 ID / 资源管理器 / 检查更新 / 关于 ZCodex」；导出日志是上游 v3.15.1 新增项、
复制设备 ID 是上游 v3.17.1 新增项，二者都是本机诊断能力（不访问上游产品服务），本地采纳。
顺带删掉了现在会打头的分隔线，并加了「非桌面端不渲染该按钮」的门（剩下几项全是桌面专属，
Web 上否则会剩一个点开是空的菜单）。

**v4.0.0 新增「预装工具」入口（已采纳，2026-11-24）**：上游在资源管理器之后加了
`preinstalledTools.title` 菜单项（testId `workspace-help-menu-preinstalled-tools`），打开
`PreinstalledToolsDialog`。它展示本机预装文档工具（LibreOffice / Python / qpdf / pandoc / poppler）
的安装状态与下载入口，属本机能力、不访问上游产品服务，按上述口径保留；其余五项上游产品服务入口
（含「报告安全问题」）继续不显示。

**② macOS 原生菜单栏的「帮助」菜单**（`packages/desktop/src/main/desktopApplicationMenu.ts`）——
移除 **更新日志**（`helpWhatsNew` → `OpenChangelog`）与 **问题上报**（`helpFeedback` → `OpenFeedback`）。
更新日志那项连同它后面的分隔线一起删（在 macOS 上它原本是菜单第一项，留着会让菜单以分隔线开头）；
非 macOS 分支（关于 / 检查更新）自带的分隔线保留。菜单剩下：切换开发者工具 / 资源管理器 /
导出日志 / 清除所有数据（后两者之间、以及资源管理器之前的分隔线仍在）。

- `packages/ui/src/lib/helpMenuActions.ts` **不是死代码，别删**（2026-10-12 更正）：
  上游 v3.15.1 起「导出日志」走 `helpMenuActions.exportLogs`（①里保留的那项），
  Windows 自绘标题栏菜单 `WindowsCaptionMenuButton.tsx` 还用它做 `openIssueReport` /
  `openProductDocs` / `exportLogs`（上游文件，本地未动）。该文件与上游逐字节一致。
- `DesktopCommandIds.OpenChangelog` 的 handler（`desktopCommandHandlers.ts`）与
  `desktopMenu.ts` 的 `helpWhatsNew` / `helpFeedback` 文案**保留**：前者与上游逐字节一致、
  后者仍是命令面板等处的文案来源（同下条）。
- **仍未动**：命令面板（`quickpick/quickPickCommands.ts`）里仍有这四个命令；
  i18n 的 `workspaceHeader.help.{docs,community,issueReport,productRequest,reportVulnerability}` 与
  `desktopMenu.ts` 的 `titleBar.menu.help.{whatsNew,feedback}` 文案都保留（它们仍是别处的文案来源）。

#### 2.3.8 左下角账号菜单移除「升级」入口（2026-10-09）

`packages/ui/src/WorkspaceSidebarFooterUsageSummary.tsx` 的菜单内容里，GLM 套餐的
**「升级 / 续费」项**（`TID_SIDEBAR_CODING_PLAN_UPGRADE_BUTTON`）已移除；同一组的
「使用统计」保留。它原本「始终显示」，并带 Coding Plan entry gate 与 funnel 埋点。

**连带清理**（做法同 2.3.3「删 UI 元素 + 清理传递链」）：

- `WorkspaceSidebarFooterUsageSummary.tsx`：删掉该菜单项，以及只为它服务的导入
  （`useCodingPlanEntryGate`、`isMaxCodingPlanSnapshot`、`createCodingPlanFunnelContext`、
  `resolveCodingPlanEntryPlanState`）与局部量（`upgradeActionLabelId`、`upgradeProviderSnapshot`）。
- `WorkspaceSidebarFooter.tsx`、`WorkspaceSidebar.tsx`、`SettingsPage.tsx`：`onUpgradeClick`
  这条 prop 链、两侧的 `handleOpenCodingPlanUpgrade*` 与 `useCodingPlanUpgradeDialog()` 解构都已删除。
  **v3.16.1 起侧栏换成 `packages/ui/src/project-sidebar/index.tsx`**：上游在那里重新接回了
  `useCodingPlanUpgradeDialog` 与 `onUpgradeClick={upgrade}`，合并时已再次删除（这是该定制的现行落点）。
- **`upgradeTargetProviderId` / `selectedUpgradeProviderId` 必须保留**（2026-10-12 更正）：
  上游 v3.15.1 新增的营销触达 `components/marketing-touch/MarketingTouchProvider.tsx` 会调用
  `useWorkspaceSidebarFooterUsageSummaryState()` 并消费 `upgradeTargetProviderId`（用于定位升级目标
  弹窗）。连带 `resolveSidebarCodingPlanUpgradeFallbackProviderId` 的导入与
  `SidebarUsageCodingPlanProviderId` 类型导入也要留着。合并时若按旧笔记把这两个量删掉，
  上游新代码会因取不到字段而报类型错误——这是本次合并踩到的坑之一（第三节）。
- **刻意保留**：`WorkspaceSidebarFooterUsageSummaryContent` 的 `state` prop 现在不再被读取，
  但**保留声明**——清掉它会牵动调用方（footer，以及同文件里那个全仓已无人引用的包装组件
  `WorkspaceSidebarFooterUsageSummary`）与 footer 的 state 计算，收益不抵改动面。
  另外 `CodingPlanUpgradeDialogProvider` 与套餐卡上的升级入口**没动**：设置页等处仍有其他升级入口。
- i18n 的 `sidebar.usage.plan.upgrade` / `.renew` 文案保留（仍是套餐卡的文案来源）。

#### 2.3.9 左下角账号菜单移除「邀请好友」入口（2026-10-30）

`packages/ui/src/WorkspaceSidebarFooter.tsx` 的账号菜单里，rewards 的「邀请好友 / 奖励」项
（`data-testid="rewards-menu-item"`，含 `rewards-reward-badge`）已移除。连带删掉该文件里只为它
服务的 `useOpenRewards`、`Gift`、`Badge` 导入与 `openRewards` 局部量。

**奖励中心本身保留**：`rewards/RewardsProvider.tsx`、`RewardsWebview` 与 `rewards.title` 等文案不动；
营销 Banner / 独立弹窗的 `navigate: rewards`（`MarketingTouchProvider`）仍会调用 `useOpenRewards`
打开同一网页。i18n 的 `rewards.menuTitle` / `rewards.menuBadge` 保留（与 2.3.8 的
`sidebar.usage.plan.upgrade` 同口径：删入口不删文案，避免合并冲突）。

**上游 E2E 偏差**：`packages/desktop/test/e2e/ui-shell/marketing-touch-rewards.test.ts` 的
REF-02/03/04 仍按 `rewards-menu-item` 断言（且还断言 2.3.8 已删除的升级按钮）。这是上游 E2E
与本地 UI 的既有偏差，与 2.3.8 同类；不要为了它恢复菜单入口。

#### 2.3.10 标题展开菜单移除「反馈问题」入口（2026-10-30）

`packages/ui/src/WorkspaceHeaderSections.tsx` 不再向 `TaskActionMenuContent` 传
`onOpenTaskFeedback`，并删除只服务该入口的 `handleOpenTaskFeedback`、`openFeedbackSubmit` 与
`useFeedbackStore` / `buildTaskFeedbackDescription` 导入。

`TaskActionMenuContent` 的 `onOpenTaskFeedback` 可选 prop 保留：任务列表右键菜单
（`TaskListItem*`、`project-sidebar/grouped/task-context-menu-content.tsx`）仍保留各自的反馈入口，
不在本次改动范围。`taskList.feedback` / `taskList.feedbackOpened` 文案保留（后者可能被其他路径引用）。

### 2.4 启动与桌面行为

#### 2.4.1 启动强制升级 gate 已禁用

- `packages/desktop/src/main/index.ts` — 删除了 `maybeBlockStartupForForceUpdate` 的启动调用。原因：fork 版本号独立演进（1.x），必然低于上游线上 release 下发的 `minimalVersion`，gate 会永久拦截启动。上游更新此段启动逻辑时，**不要恢复该调用**。
- `packages/desktop/src/main/forceUpdateGuard.ts`（254 行）、`forceUpdatePrompt.ts`（641 行）—— **刻意保留为不可达代码**，不要因为「全仓没有调用点」就删（2026-09-30 复核过，结论与直觉相反）：
  - 保留 = 与上游逐字节一致，上游改这两个文件时零冲突；删除 = 上游每次碰它们都产生 delete/modify 冲突。
  - 守卫并未损坏：它读的是 `/api/v1/client/configs`（`DEFAULT_ZCODE_ENDPOINT_ORIGIN`），**不依赖**已删除的 `manifestUpdateProvider`；弹窗文案内联在 `forceUpdatePrompt.ts` 自己的 `messages` 里，也没占用 i18n locales。
  - 删除会级联：`autoUpdater.ts` 的 `requestForceAutoUpdate` 唯一消费者就是这个守卫，删后它立刻变死代码 —— 而 `autoUpdater.ts` 是本地改动最重的文件（见 2.5），不该再动它；`@zcode/shared` 的 `getForceUpdateMinimalVersionFromConfig` / `resolveForceUpdateRequirement` / `ForceUpdateRequirement` 也要跟着清理。
  - 已知代价：`pnpm knip` 会一直把这两个文件列进 unused files（基线噪音），这是接受它的理由。

#### 2.4.2 Dock 图标只在未打包态覆盖

`packages/desktop/src/main/index.ts` — `applyAppIcon(iconPath)` 改为只在 `!app.isPackaged` 时调用
（上游是无条件调用）。`packages/desktop/src/main/desktopWindowChrome.ts` 已恢复为与上游逐字节一致，
不必再裁决；完整原因见第三节「Dock 图标」条。

#### 2.4.3 DMG 安装界面底图重绘

`packages/desktop/build/dmg_background.png` 与 `dmg_background@2x.png` — 文字由 ZCODE 重绘为 ZCODEX
（PIL 生成，保留箭头与装饰图标）。上游更新此图后需重新处理文字。

#### 2.4.4 主窗口位置记忆（2026-10-30）

上游 `desktopWindowSize` 只保存 `width` / `height` / `maximized`；本 fork 增加可选 `x` / `y`：

- `packages/shared/src/protocol.ts` 的 `AppSettings.desktopWindowSize` 增加可选 `x` / `y`；
- `packages/shared/src/validationAppSettings.ts` 的 schema 同步增加可选整数（旧设置没有这两个字段仍合法）；
- `packages/desktop/src/main/desktopWindowSize.ts` 的 `resolveDesktopWindowSize` 改为接收主屏与全部显示器
  工作区：有历史位置时先按窗口左上角落点选显示器、再按重叠区域兜底，并把位置收敛到工作区；保存位置
  不在任何当前显示器上（外接屏被拔掉）时回主屏居中；没有位置字段时不传 `x` / `y`，保持系统默认放置；
- `attachDesktopWindowSizePersistence` 同时监听 `move`，与 resize 共用 250ms 防抖，保存 normal bounds
  的 `x` / `y`；
- `packages/desktop/src/main/desktopWindowChrome.ts` 仅在 `x` / `y` 都存在时传给 `BrowserWindow`。

合并上游时保留这些；上游若重写 `desktopWindowSize.ts` 或 schema，不要把位置逻辑整段丢掉。

### 2.5 桌面自动更新源：GitHub Release

#### 为什么改

上游桌面自动更新依赖 `https://zcode.z.ai/api/v1/releases/electron/manifest`，只有上游发布通道才有对应
清单与安装包，fork 自己打的包永远检查不到更新。改成读自己仓库的 GitHub Release 后，fork 可以独立发版。

**不采纳上游 v3.17.1 的 Windows Authenticode 强制校验**：上游在 `quitAndInstall` 前对已下载安装包调用
`verifyWindowsAuthenticodeSignature`，并给 NSIS updater 挂自定义 `verifyUpdateCodeSignature`。fork 的
Windows 包默认不启用签名（`ZCODE_ENABLE_WINDOWS_SIGN` 未设置，见 `electron-builder.config.js`），
照搬会让未签名安装包无法自动安装。合并时保留本地 `applyGitHubReleaseUpdateFeed` 与 `installCapability`
分支，不要恢复 `verifyWindowsAuthenticodeSignature` 调用或 `manifestUpdateProvider`。

**v4.0.0 新增的 Linux 包更新授权提示（已采纳，2026-11-24）**：`quitAndInstallUpdate` 新增
`showLinuxAuthorization` 参数与 `shouldWarnAboutLinuxSudoAuthorization` /
`confirmLinuxPackageAuthorization`；系统包更新（deb/rpm）前提示可能需要管理员授权，用户选择稍后时
保留 ready 包。该分支与本地 GitHub Release/手动安装链路不冲突，已整体保留；Windows 签名校验块仍按上一段
替换为本地说明注释，不引入 `verifyWindowsAuthenticodeSignature`。

**v4.2.0 的验签重构（仍未采纳，2026-12-08）**：上游 v4.2.0 把 Windows 验签扩展为
`installVerification` 状态机（`verifying` / `invalid` / `unavailable`）、随包原生 helper
`windows-update-signature/zcode-update-signature.exe` 和 PowerShell 兜底，并在
`quitAndInstallUpdate` 里强制拦截。fork 的未签名安装包会因此无法自动安装，所以 `autoUpdater.ts`
继续保留本地 GitHub Release/手动安装分支，**不引入**验签拦截。相应地：

- `/packages/shared/src/update.ts` 与 UI（`updateStatusModel`、`UpdateStatusDialog*`）保留上游的
  `installVerification` 字段与展示分支，但 main 进程从不赋值，属**休眠能力**；将来若启用签名发布，
  只需在 `autoUpdater.ts` 恢复验签关口，不要重写 UI。
- `onBeforeQuitAndInstall` 采纳上游的 `boolean` 返回约定：数据目录迁移或退出确认占用时返回 `false`，
  安装流程回退到 idle 并保留已下载包；手动安装脚本同样在落 `pendingPostUpdateReleaseNotes` 之前检查该返回值。
- 采纳上游 v4.2.0 的待安装回滚修复（ZCT-2124196508458708992）：伪 ready 不再直接 `downloadUpdate`，
  改为一次清单确认；远端已撤下该版本时清除 pending；真实下载的 ready 包不受影响。

#### 改动清单（合并冲突时保护本地版本）

**新增：**

| 文件                                                    | 说明                                                                                                                                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/desktop/scripts/github-release-channel.mjs`   | 仓库 owner/repo、feed 基址、tag 规则、清单命名规则；main 进程与发布脚本共用                                                                                                            |
| `packages/desktop/scripts/github-release-channel.d.mts` | 上述模块的声明文件，供 main 进程 TS 导入                                                                                                                                               |
| `packages/desktop/src/main/githubReleaseUpdateFeed.ts`  | `GitHubReleaseUpdateProvider`：按 `<通道>-<平台>-<架构>.yml` 取清单、解析安装包地址、把旧 blockmap 指向历史 Release                                                                    |
| `packages/desktop/scripts/publish-github-release.mjs`   | 发布脚本：读取标准名清单（兼容 electron-builder 旧名）、注入 release notes、校验 sha512、按通道输出清单并执行 `gh release` 命令                                                        |
| `packages/desktop/src/main/updateInstallCapability.ts`  | 读运行中 bundle 的 designated requirement；未签名或含 `cdhash` → 手动安装，否则自动安装；并判定手动安装能否升级为「脚本自动替换」                                                      |
| `packages/desktop/src/main/manualUpdateInstaller.ts`    | 下载本平台安装包到「下载」目录、按清单 sha512/size 校验；`shell.openPath` 打开；派生分离的安装脚本                                                                                     |
| `packages/desktop/resources/macos-update-installer.sh`  | 等应用退出 → 挂载 DMG → `ditto` 到同卷暂存 → 原子替换 bundle（失败回滚）→ `xattr` 去隔离 → `open` 新版本；失败则打开 DMG 并拉回旧版本，日志在 `~/.zcodex/v2/logs/update-install-*.log` |
| `packages/desktop/scripts/update-manifest-names.mjs`    | 打包收尾把 electron-builder 的 `latest*.yml` 改名为客户端检索的 `<通道>-<平台>-<架构>.yml`；改名前后校验清单引用的安装包与当前目标架构一致                                             |

**删除：** `packages/desktop/src/main/manifestUpdateProvider.ts`（服务端 manifest provider，已无引用）。

**修改（这些文件往往不是只改更新逻辑，合并时逐个看）：**

| 文件                                                                                                                           | 说明                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/desktop/src/main/autoUpdater.ts`                                                                                     | `applyManifestUpdateProvider` → `applyGitHubReleaseUpdateFeed`；`InitAutoUpdaterOptions` 删除 `deviceMid` / `resolveEndpointOrigin`；`pendingManifestReleaseChannelRefresh` → `pendingReleaseChannelRefresh`；**新增两个 IPC handler**（`PlatformChannels.OpenDownloadedUpdateInstaller` / `InstallDownloadedUpdateInstaller`，见文件末尾） |
| `packages/desktop/src/main/index.ts`                                                                                           | `initAutoUpdater` 调用去掉 `deviceMid` / `resolveEndpointOrigin`；新增更新窗口高度常量与 `resolveUpdateStatusWindowHeight` 的三个分支（见第三节「类型收窄守卫」条）                                                                                                                                                                         |
| `packages/desktop/src/preload/index.ts`                                                                                        | 上述两个通道的 bridge                                                                                                                                                                                                                                                                                                                       |
| `packages/desktop/src/renderer/src/desktopPlatform.ts`                                                                         | `IPlatformService` 的两个新方法接到 `window.zcode`                                                                                                                                                                                                                                                                                          |
| `packages/desktop/electron-builder.config.js`                                                                                  | darwin `extraResources` 带上 `macos-update-installer.sh`；publish 段注释说明清单由 main 进程指定                                                                                                                                                                                                                                            |
| `packages/desktop/scripts/bundle.mjs`                                                                                          | electron-builder 结束后调用 `normalizeUpdateManifestName`，把 `latest*.yml` 改成标准名，再执行 macOS 清单打标                                                                                                                                                                                                                               |
| `packages/desktop/dev-app-update.yml`                                                                                          | 注释更新：清单与安装包地址由 `GitHubReleaseUpdateProvider` 提供，这里的 generic url 只作本地配置占位                                                                                                                                                                                                                                        |
| `packages/shared/src/update.ts`                                                                                                | 新增 `ManualUpdateInstallerPayload` 与 `{ kind: "manual-ready" }` 更新状态                                                                                                                                                                                                                                                                  |
| `packages/shared/src/platform.ts`                                                                                              | `IPlatformService` 新增 `openDownloadedUpdateInstaller()` / `installDownloadedUpdateInstaller()`                                                                                                                                                                                                                                            |
| `packages/shared/src/channels.ts`                                                                                              | `PlatformChannels` 新增上述两个通道                                                                                                                                                                                                                                                                                                         |
| `packages/shared/src/index.ts`                                                                                                 | 导出 `ManualUpdateInstallerPayload`                                                                                                                                                                                                                                                                                                         |
| `packages/shared/src/desktopMenu.ts`                                                                                           | 新增 `desktopMenu.help.downloadUpdateManually` / `openDownloadedInstaller` / `installAndRestart` 文案 key                                                                                                                                                                                                                                   |
| `packages/client/src/globals.d.ts`                                                                                             | `window.zcode` 上补两个新方法声明                                                                                                                                                                                                                                                                                                           |
| `packages/ui/src/UpdateStatusDialog.tsx`、`UpdateStatusDialogController.tsx`、`UpdateStatusButton.tsx`、`updateStatusModel.ts` | 更新窗口按 `manualInstaller` 显示「安装并重启 / 打开安装包 / 显示安装包」，并渲染更新说明                                                                                                                                                                                                                                                   |
| `packages/ui/src/lib/desktopUpdateMenu.ts`                                                                                     | 桌面菜单里的手动更新入口                                                                                                                                                                                                                                                                                                                    |
| `packages/ui/src/root/useRootPlatformEffects.ts`                                                                               | 新增 `manual-ready` 的 toast 分支                                                                                                                                                                                                                                                                                                           |
| `packages/ui/src/i18n/locales/zh-CN.ts`、`en-US.ts`                                                                            | 新增 `updateDialog.*` / `updateReady.*` / `update.toast.manualReady` 文案（fork 独有，合并后按第六节 ⑦ 确认还在）                                                                                                                                                                                                                           |
| `packages/web/src/main.tsx`                                                                                                    | Web 平台实现把这两个方法 stub 成 resolved（Web 没有桌面更新）                                                                                                                                                                                                                                                                               |
| `README.md`、`NOTICE.md`、根 `package.json`                                                                                    | 发布流程说明、网络行为描述、`publish:github` 脚本入口                                                                                                                                                                                                                                                                                       |

#### 约定（改动前先确认这三条）

- 客户端请求 `https://github.com/ihankun/zcodex/releases/latest/download/<通道>-<平台>-<架构>.yml`；清单名必须带架构，否则同一 Release 里第二个架构的清单会覆盖第一个。
- Release tag 必须是 `v<版本>`，且 Release 不能是 pre-release（`releases/latest` 会跳过 pre-release）；差分更新按这个约定到 `releases/download/v<旧版本>/` 取旧 `.blockmap`，取不到时退回全量下载。
- 通道来自设置里的「接收 preview 版本」：stable → `latest-*.yml`，preview → `preview-*.yml`；两个通道的清单与安装包必须都在**同一个最新 Release** 里，否则另一个通道的用户取不到文件。

#### 注意事项

- `ZCODE_UPDATE_FEED_URL` / `--zcode-update-feed-url` 的语义随之变成「清单与安装包的静态目录基址」（仍只在开发构建生效），不再指向服务端 manifest 接口；用本地目录联调时请把清单按命名规则放好。
- GitHub Release 资源只保证单 Range 请求，`GitHubReleaseUpdateProvider.isUseMultipleRangeRequest` 必须保持 `false`。
- 上游若重新引入「按平台/架构向服务端要清单」的逻辑，不要直接采用：本地只有一个 GitHub 发布源。

#### 手动安装回退（未签名 macOS 构建）

Squirrel 比对的是运行中应用与下载包的**签名标识要求（designated requirement）**。`identity: null`
打包时 electron-builder 直接跳过签名，运行中的包保留 Electron 自带的 ad-hoc 签名，标识是
`cdhash H"..."`（每个构建都不同），自动安装在 staging 阶段必然失败（本仓 dev 记录里的
`SQRLUpdaterErrorDomain code=2` 就是这一类）。

- 脚本随包发布：`electron-builder.config.js` 的 darwin `extraResources` 把它放到 `Contents/Resources/macos-update-installer.sh`；`updateInstallCapability` 在启动时判定 `manualInstallSupported`（非 AppTranslocation、bundle 目录可写、脚本存在），结果通过 `ManualUpdateInstallerPayload.canInstallAutomatically` 传给界面，决定按钮是「安装并重启」还是「打开安装包」。上游若改动 `extraResources` 或更新窗口高度常量（`resolveUpdateStatusWindowHeight`），注意保留这一项。
- 判定在每次启动时重新执行（`autoUpdater.ts` 的 `initAutoUpdater`），签名后无需改代码即可恢复自动更新。
- 手动流程：`update-available` 带 `manualInstaller` → 用户点「下载安装包」→ 复用 `download-progress` 上报进度 → 完成后 `update-downloaded` + `manualInstaller`，按钮是「安装并重启」（能自动替换时）或「打开安装包」（换不了 bundle 时），旁边另给「显示安装包」兜底入口。
- 安装命令：IPC `zcode:install-downloaded-update-installer` → `installDownloadedUpdate()`：落 `pendingPostUpdateReleaseNotes`（这次真的换版本了）→ 复用 `onBeforeQuitAndInstall` 停 host/agent → 派生分离脚本 → `app.quit()`。**不要**把它改回 `quitAndInstallUpdate`：那条链路依赖 Squirrel 接管，在未签名构建上会把用户丢在一次没有任何后续动作的退出里。
- 只有「打开安装包手动拖」这条路不写 `pendingPostUpdateReleaseNotes`（那份记录会被启动流程当成「已有暂存更新」而显示「重启以更新」，与需要用户自己拖的事实不符）。
- 菜单文案同时出现在 `packages/shared/src/desktopMenu.ts` 与 `packages/ui/src/i18n/locales/`，两处都要改。

### 2.6 内置插件：纯源码 seed（2026-10-12 删除载荷机制）

**当前状态：本 fork 不再携带任何预编译插件载荷，内置插件一律从仓库源码 seed。**
2026-10-12 之前这里记的是「12 个官方预编译载荷入库 + `stageVendoredOfficialPlugins` 暂存」，
上游 v3.15.1 把全部插件源码开源后那套机制整体失效（详见第七节本次合并记录），已按用户决定删除。
**这是本 fork 少有的「净减少」定制：相关文件现在与上游逐字节一致，不必再保护。**

#### 删除清单（再看到这些字样即为残留）

| 已删除 / 已还原                                                            | 说明                                                                          |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `packages/desktop/vendor/**`（61MB、240 个文件）                           | 12 个官方预编译载荷，整目录 `git rm`                                          |
| `packages/desktop/scripts/stage-agent-bundle.mjs`                          | 还原为上游版本（删掉 `stageVendoredOfficialPlugins`、两个导出常量与过滤函数） |
| `.gitignore`                                                               | 删掉四条载荷排除与两条 `dist/` re-include（那段注释也一并删）                 |
| `.oxlintrc.json`、`.prettierignore`、`knip.json`                           | 删掉 `packages/desktop/vendor/official-plugins` 的排除项                      |
| `README.md` 打包章节「内置插件载荷」                                       | 改写为「源码随仓库发布、由 `prepare-agent-node-bundle.mjs` 按源码 stage」     |
| `apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts` | **保留**本地版本（见下条），它不属于载荷机制                                  |

#### 现在插件从哪来（改 seed/插件问题时先看这条）

两条链各自解析，互不依赖 vendor：

- **dev（monorepo）**：agent 入口是 `apps/zcode-cli/packages/cli/dist/zcode.cjs`
  （`packages/services/src/zcode-agent/zcodeAgentProcessManager.ts` 的
  `resolveBundledWorkspaceZCodeAgentCommand`，优先于打包态 Electron Node 分支）。
  `bundled-plugins.ts` 的 `candidateBaseDirs()` 取 `entrypointDir()` = `apps/zcode-cli/packages/cli/dist`，
  命中定义表的 `../../<name>-plugin` 候选 → 直接从 `apps/zcode-cli/packages/<name>-plugin` seed。
  **注意 dev 不看 `bundled-agents/<平台>/glm/packages/`**（那里只有 `zcode.cjs`）。
- **打包**：`prepare-agent-node-bundle.mjs` 的 `stageOfficialPlugins()` 按源码 stage 到
  `bundled-agents/<平台>/glm/packages/*-plugin`（另有 `bundled-skills`、sharp/koffi 闭包），
  打包后 seed 走 `entrypointDir()` = `resources/glm` 的 `packages/<name>-plugin` 候选。
  `officialPluginPackages`（15 条）与定义表 15 条一一对应，含 `visualize`。

#### 仍然必须遵守的约束

- **定义表与插件源码必须对齐**，两个独立的门都在
  `apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts`：
  - `requiredSeedPaths`：seed 前逐项检查（`findMissingOfficialPluginSeedPaths`），缺任一项就以
    `ZCODE_PLUGIN_SEED_INCOMPLETE` **跳过整个插件**并回退旧缓存——最容易踩，写错路径插件就静默装不上。
  - `version`：决定缓存目录名 `cache/<marketplace>/<name>/<version>`，也被 SEA 清单按名精确匹配
    （`item.version === definition.version`）。改了插件内容要同步 manifest / 定义表的 version 语义。
  - **本地定制**：zcode-guide 的 `requiredSeedPaths` 是本 fork 的加固版（6 篇技能正文都钉住，
    上游只钉 1 篇），`version` 与上游一致为 `0.3.0`。合并时保住这 6 条，别退回上游的单条。
- **只认带 `.zcode-plugin/plugin.json` 的目录**，与 `resolveFilesystemPluginRoot` 的候选根判定一致；
  `bundled-skills` 因此不参与插件 seed（由 `prepare-agent-node-bundle.mjs` 的 `bundledSkillPack` 单独 stage）。
- **`node_modules` 不进 bundle**：打包 stage 的顶层白名单（`includedOfficialPluginTopLevelPaths`）
  与 `excludedOfficialPluginAssetNames` 已排除它；平台专有原生二进制（sharp/koffi）由
  `stageSharpForNodeReplPlugin` / `stageKoffiForCuaPlugin` 单独补。
- **插件自带的 `dist/` 必须被 stage**：android-emulator / ios-simulator 的 MCP 服务就是
  `dist/mcp/server.js`（`.mcp.json` 与 `plugin.json` 都指向它）。白名单里有 `dist`，别删。
- **`restore-legacy-sessions` 的路径要区分来源与目的地**：来源 `~/.zcode/v2/sessions` 保持 `.zcode`
  （历史遗留数据），目的地（`--task-index` / `--cli-db` 默认值）必须是 `.zcodex`，见 2.2.2。

> 历史（2026-09-28 ~ 2026-10-12）：官方安装包的 `Contents/Resources/glm/packages/` 里有 12 个
> 开源仓库没有源码的插件，缺了它们源码构建的产物既不会 seed、内置市场分片也是空的
> （合并目录 40 → 28 条）。当时的做法是把载荷入库并写一套 vendor 暂存逻辑，细节与两次实测
> 记录见第七节对应条目与 git 历史。

### 2.7 用户可见产品名与文案统一为 `ZCodex`（2026-10-08）

把用户会看到的产品名从 `ZCode` 改成 `ZCodex`。**内部标识符一律不动**（见第四节），改的只是
「用户看到的名字与句子」。合并上游时这些文件按本节的意图保留本地版本。

| 位置                                                                                                                                                            | 说明                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `packages/ui/src/i18n/locales/en-US.ts`、`zh-CN.ts`                                                                                                             | 全部用户可见文案里的产品名（约 100 处/文件）——启动屏、引导、Bot、分享导入、设置页等，是最大的一块 |
| `apps/zcode-cli/packages/i18n/src/locales/en-US.ts`、`zh-CN.ts`                                                                                                 | 仅 TUI 的 `starting`（`ZCode Protocol` 是协议名，保留）                                           |
| `apps/zcode-cli/packages/tui/src/app-sidebar.tsx`                                                                                                               | `PRODUCT_NAME`（宽度由 `displayWidth` 推导，改长自动适配）                                        |
| `apps/zcode-cli/packages/debug/index.html`                                                                                                                      | 调试台页面标题                                                                                    |
| `packages/web/index.html`、`packages/web/src/main.tsx`                                                                                                          | 网页标签标题与各路由的 `document.title`                                                           |
| `packages/web/src/auth/webAuthLocale.ts`                                                                                                                        | 登录页品牌名                                                                                      |
| `packages/web/src/share/ConversationShareLandingPage.tsx`、`share/conversationSharePreviewClient.ts`、`share/mockConversationSharePreviewClient.ts`             | 公开分享页的品牌与文案（含非 mock 客户端的校验提示）                                              |
| `packages/ui/src/lib/builtinSkillI18n.ts`                                                                                                                       | 内置技能描述文案（Browser Use / 插件创建等）                                                      |
| `packages/ui/src/v4/ConversationShareReadonlyTimeline.tsx`                                                                                                      | 只读分享页的「需要更新版本」提示                                                                  |
| `packages/ui/src/app-shell/WorkspaceShellLayout.tsx`                                                                                                            | 工作区标题属性 `ZCode / <目录名>`                                                                 |
| `packages/ui/src/v4/conversationProjectionStore.ts`                                                                                                             | 运行时回收后展示的错误文案（**只改展示串，`includes(...)` 匹配串不动**）                          |
| `apps/zcode-cli/packages/debug/src/App.tsx`                                                                                                                     | 调试台页面可见标题（`index.html` 的 `<title>` 另算一处）                                          |
| `packages/ui/src/WorkspaceSidebarFooter.tsx`、`WorkspaceSidebar/WorkspaceSidebarCollapsedRail.tsx`、`WelcomeScreen.tsx`、`onboarding/OnboardingWelcomeView.tsx` | 侧栏账号兜底名、logo 的 `alt` 与 `aria-label`                                                     |
| `packages/shared/src/desktopMenu.ts`                                                                                                                            | Windows/Linux 托盘 tooltip 与菜单项文案                                                           |
| `packages/desktop/src/renderer/cua-permission-panel.html`、`renderer/cuaPermissionPanelMessages.ts`                                                             | CUA 权限面板的窗口标题、可见名称与文案                                                            |
| `packages/desktop/src/main/about.ts`                                                                                                                            | About 面板：`ABOUT_APPLICATION_NAME`、标题与版权行                                                |
| `packages/desktop/src/main/desktopWindowsOpenFolderContextMenu.ts`                                                                                              | Windows 资源管理器右键菜单文案（**注册表键名 `ZCode.OpenInZCode` 不动**，同 Finder 那条的理由）   |
| `packages/shared/src/zcode-slash-command-help.ts`                                                                                                               | 斜杠命令帮助文本里的「credential store」                                                          |
| `packages/zcode-server-cli/src/cli.ts`                                                                                                                          | `ZCodex Server ...` / `ZCodex TUI` 等 stdout 文案                                                 |
| `packages/services/src/bots/messages.ts`、`bots/{feishu,telegram,weixin}ChannelRuntime.ts`、`bots/providers/weixinProvider.ts`                                  | Bot 在聊天里发出的文案（helpTitle、远端未连接提示、窗口占用提示）                                 |
| `packages/desktop/build/installer.nsh`                                                                                                                          | 仅「安装目录含数据目录」弹窗文案（NSIS 函数名与 `ZCode-*.log` 日志文件名不动）                    |

**v3.18.0 新增 ja-JP / ko-KR / ru-RU 三套语言包（2026-11-11）**：上游把界面语言扩到 5 种
（`packages/ui/src/i18n/localeMessages.ts` + `shared/src/locale.ts` + `LocaleSwitcher.tsx`）。
三份新 locale 各约 140 处 `ZCode`，合并时按本节的替换口径统一改为 `ZCodex`（`ZCode Agent` 也统一为
`ZCodex Agent`，与 zh/en 已有的 `settings.commands.source.zcodeAgent` 一致），并把其中的
`~/.zcode/server`、`.zcode/v2`、`~/.zcode/plugins` 等用户可见路径改为 `.zcodex`。**`.zcodeignore`
保持原样**。上游以后再扩语言时同样处理：先做品牌/路径替换，再跑 `pnpm i18n:check`。
注意 locale 的 **key** 里含 `ZCode` / `zcode`（`openInZCode`、`toggleZCodeStdioTap`、
`settingsSync.agent.zcode`、`settings.zcodeInteractionBehavior` 等），**替换只能动值、不能动 key**
（2026-11-11 踩坑，见第三节）。

**v3.18.1 新增文案（2026-11-13）**：语音输入麦克风权限引导 `voiceInput.permission.*`（zh/en 各 8 条）
与安装器「请关闭 ZCodex 后重试」提示已按本节统一为 `ZCodex`；上游删除了
`voiceInput.error.permissionDenied.mac` / `.windows`（只保留 `.linux`），代码中已无引用，不补回。
ja-JP / ko-KR / ru-RU 本轮只新增字体平滑文案，无品牌字样。

**v4.0.0 新增文案（2026-11-24）**：以下用户可见串已按本节统一为 `ZCodex`：

- `packages/desktop/src/main/autoUpdater.ts` — Linux 包更新授权弹窗正文（zh/en，各 3 处）。
- `packages/desktop/src/main/desktopCommandHandlers.ts` — 崩溃恢复对话框 `CRASH_RECOVERY_MESSAGES`
  的 5 种语言 detail。
- `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts` — 预装工具（`preinstalledTools.*` 3 条多行值）
  与分享服务版本提示（`conversationShare.*` 1 条）里的产品名；ja/ko/ru 覆盖层对应值也已替换。
- `packages/desktop/src/main/file-open-apps/executableOpenGuard.ts` — 可执行文件打开确认的原生
  对话框标题。

`apps/zcode-cli/packages/bootstrap/src/auth-login.ts` 的
`"Login succeeded but updating ZCode config failed."` 属带错误码的 CLI 诊断文本，按 2.7「内部诊断文本」
口径保持上游原样；`official-plugin-definitions.ts` 的插件商店描述与 zcode-guide 的 listing 文案仍按
2.7.1 末尾的既有决定留待单独处理。

**刻意不改（要改先想清楚）：**

- `ZCode Protocol`：协议名，属内部标识符。
- **Agent 系统提示词**（`core/src/context/sections/cli-prefix.ts` 的 "You are ZCode, an interactive
  coding agent"、`subagent/explore.ts`、`runtime/methods/workspace-generate-text.ts` 的连通性探针）：
  改它会改变模型的自我认知，并动到 **prompt 缓存前缀**，属行为改动，需单独决策。
- `packages/shared/src/openrouter-attribution.ts` 的 `X-OpenRouter-Title: "ZCode"`：发给第三方服务的
  归属标识。
- `packages/services/src/runtime-tools/appCaCert.ts` 的 CA `organizationName: "ZCode"`：改了会让用户
  已信任的本地 CA 与实际签发的证书主体不一致，必须和迁移一起考虑。
- `packages/shared/src/plugin-display-name.ts` 的 `zcode: "ZCode"`：插件 slug → 显示名的映射，与插件 id 绑定。
- `packages/web/src/share/ConversationShareLandingPage.tsx` 的 `ZCODE_DOWNLOAD_URL`：仍指
  `https://zcode.z.ai`（上游站点）。改名后它与「下载 ZCodex」的文案不再对应，改指 fork 的 Release 页
  属产品决策，未擅自改。
- 代码注释里提到 `ZCode` 的地方（不影响用户）。
- **匹配 agent/runtime 输出的字符串**（改了会让识别失效，因为产出方仍是 `ZCode` 前缀的文本）：
  `packages/ui/src/v4/conversationProjectionStore.ts` 的 `message.includes("ZCode agent transport
closed" / "ZCode Protocol client disposed" / "ZCode Protocol client is disposed" / "ZCode Agent
runtime is not running")`、`packages/ui/src/lib/zcodeUiError.ts` 的
  `GENERIC_ZCODE_UI_ERROR_MESSAGES`（含 `"ZCode session failed"`）。
- `packages/ui/src/hooks/workspacePrepareRpc.ts` 的 `version: "ZCode Protocol/1"`：协议版本串。
- `packages/ui/src/feedback/feedbackSubmit{Submission,Description}.ts` 的
  `FEEDBACK_ZCODE_AGENT_LABEL = "ZCode Agent"`：一个值同时进反馈**载荷**与描述文案，改它会改变上报数据。
- desktop / services 的内部错误与日志文本（如 `"ZCode task service is not initialized."`、
  `"ZCode credentials are corrupt"`、`"ZCode agent warmup ..."`）：面向排查，不是产品名展示。
- `packages/desktop/src/host/browserControlMainBridge.ts` 的 `"ZCode In-app Browser"`：
  内嵌浏览器（CDP/Playwright）看到的浏览器名。
- `apps/zcode-cli/packages/browser-use-plugin/**` 的 `SKILL.md` 与 `docs/*.md`：面向 Agent 的
  技能文档，随插件分发（改动等同于改 prompt 文本，且与 `.agents/skills` 镜像副本相关）。

#### 2.7.1 补漏：夹在句子里的产品名（2026-10-09）

上一轮漏了一类：**产品名夹在句子中间**的文案（`"关于 ZCode"`、`"无法解压 ZCode 远程资源"`），
因为当时用的是「裸 `"ZCode"` 精确匹配」。这次补上，扫描模式改为
**「引号内出现『空格 + ZCode』」**（`rg -nP '"[^"]*[ ]ZCode(?!x)'`）——这个模式专抓夹在句子里的产品名，
比裸引号匹配可靠。补改的文件：

- `packages/shared/src/desktopMenu.ts` — `titleBar.menu.help.about`：`关于 ZCode` → `关于 ZCodex`（en 同理）。
  这是 macOS **原生菜单栏**「关于」项的文案来源；UI i18n 里同名 key 上一轮已改，所以当时表现为
  「app 内菜单已对、原生菜单还是旧名」。
- `packages/desktop/src/main/desktopOAuthDeepLink.ts` — 深链确认弹窗的标题与正文（4 条）。
- `packages/server/src/remote/remoteAssetPreflight.ts` — 远端缺少 curl/wget/tar/sha256sum 时的
  用户可见错误（3 条）。
- `packages/shared/src/plugin-marketplaces.ts` — 官方市场的描述文案。

**这次扫描同时确认了几处「不能改」，别当成漏改：**

- `packages/services/src/file/workspaceFileIgnore.ts` — 生成的 `.zcodeignore` 模板里仍写 ZCode。
  其中**两行 marker 是被逐行比较的**（`line.trim() === WORKSPACE_FILE_SEARCH_IGNORE_*_MARKER`，
  用于「从 .gitignore 同步 / 恢复默认规则」的分区识别）；只改 header 不改 marker 会让生成的
  文件里两个名字混用，所以整份保持原样。
- `packages/desktop/src/main/forceUpdateGuard.ts`、`forceUpdatePrompt.ts` — 文案随「保留为不可达代码」
  一并保留（§2.4.1）。
- CLI/Agent 提示词与工具描述（`core/src/context/sections/{cli-prefix,identity}.ts`、
  `bootstrap/src/builtin-prompt-command.ts`、`core/src/system-reminder/incoming-message.ts`、
  `core/src/tool/handlers/{agent,read}.ts`、`core/src/runtime/helpers/attachment-path-reference.ts` 等）：
  属 prompt 类，改它会动 prompt 缓存前缀（见本节开头）。
- 内部诊断文本（`zcode-server-cli` 的 stderr、credential 读取错误、telemetry 状态校验、
  `logger.*` 文案）：面向排查，不是产品名展示。
- **尚未处理（用户可见，但要单独确认）**：`apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts`
  里内置插件的商店描述与 `zcode-guide` 的 `displayName`（约 10 处）。该文件是合并最敏感的一处
  （必须保住 zcode-guide 的 `version: "0.3.0"` 与那 6 条 `requiredSeedPaths`，见 2.6），
  改这批 listing 文案不影响 seed，但要和上游改动一起看，故留待单独处理。

### 2.8 Finder 右键「在ZCode中打开」是谁注册的（2026-10-08）

这条右键菜单**不是安装包注册的，而是应用每次启动时写的** macOS Services
（Automator workflow + `NSServices`），实现在 `packages/desktop/src/main/desktopFinderOpenFolderWorkflow.ts`
（上游代码，本轮只改文字）：

- 落点 `~/Library/Services/Open in ZCode.workflow/`；菜单里显示的文字来自 `Contents/Info.plist` 的
  `CFBundleName` 与 `NSServices[0].NSMenuItem.default`（两者都取 `SERVICES_MENU_LABELS[locale]`）。
- 写完调 `/System/Library/CoreServices/pbs -update` 刷新 Services 索引；仅内容变化时重写，
  所以改文案后**只要重启应用**菜单项就会就地更新，不会留下旧副本。
- 作用域：`NSRequiredContext.NSApplicationIdentifier = com.apple.finder`，且 `NSSendFileTypes`
  只收 `public.folder` / `public.directory`——只有右键**文件夹**时才有这一项。
- 本地定制只改 `SERVICES_MENU_LABELS`（`在ZCode中打开` → `在ZCodex中打开`、`Open in ZCode` →
  `Open in ZCodex`）。目录名 `Open in ZCode.workflow`、`CFBundleIdentifier`
  (`dev.zcode.app.finder-open-workflow`)、`WORKFLOW_VERSION` 都保持原样：改目录名会在
  `~/Library/Services` 留下旧副本，Finder 里就出现两个同名项，得再写清理逻辑。
- **目前没有开关可以关掉它**：`installFinderOpenFolderWorkflow` 每次启动都执行，删掉目录会被重建。
  要能关就得加设置项（未实现）。

### 2.9 供应商余量查询（DeepSeek / OpenCode Go，2026-10-09）

fork 新增的功能，上游没有：在【模型设置 → 供应商卡片】与【输入框上下文用量面板】两处显示
DeepSeek 金额余额（含赠金/充值分项）与 OpenCode Go 的 5h / 1w / 1m 用量。
完整方案与验收场景见 `docs/specs/provider-balance-query.md`。

**新增文件**（上游不会有；冲突时保留本地）：
`packages/shared/src/provider-balance.ts`（支持余量的 provider 名单，services 与 UI 共读这一份）、
`packages/services/src/usage-stats/providers/{providerBalanceSupport,deepseekBalanceProvider,openCodeGoUsageProvider,providerBalanceRegistry}.ts`、
`packages/ui/src/hooks/useProviderBalance.ts`、`packages/ui/src/lib/providerBalancePresentation.ts`、
`packages/ui/src/provider-balance/ProviderBalanceRows.tsx`、
`packages/ui/src/settings/model-provider-section/ProviderBalanceSection.tsx`、
`packages/ui/src/chat-input-toolbar/ProviderBalancePanel.tsx`。

**改到的上游文件**（合并时要保住这些挂钩，别整段采用上游版本）：

- `packages/shared/src/usage-quota.ts`、`usage-stats.ts`：新增 `PROVIDER_USAGE_WINDOW_LIMIT_TYPE`、
  `ProviderUsageWindowPeriod`、`UsageProviderMoneyBalance`，以及 `UsageEntitlementSnapshot.balance`。
- `packages/services/src/usage-stats/usageStatsService.ts`：`getEntitlementSnapshot` 前置一条
  「名单内 provider → 第三方派发表」的分支；新增可选依赖 `providerSettingsService`（读该 provider
  配置里的 `access.apiKey`，且只认 `access.type === "api-key"`）。
- `packages/services/src/node.ts`、`packages/desktop/src/host/remoteWorkspaceServiceCollection.ts`：
  装配处多传 `providerSettingsService`（缺省时行为与上游一致）。
- `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`、`chat-input-toolbar/contextUsage.tsx`：
  新增 `providerBalance` 段，与 GLM 的 Start Plan / Coding Plan 段并列且互斥；
  hover 刷新复用既有 `onAccess` 链路（60s access 窗口 + in-flight 合并）。
- `packages/ui/src/hooks/useUsageEntitlement.ts`：**上游 v3.16.1 新增「未登录不请求」门禁**
  （`authScope === "signed-out"` 时 `enabled=false`）。第三方余量用 provider 自己的 API Key，
  不依赖 ZCode 账号，因此该 hook 新增 `requiresAccountSession`（默认 `true`），
  `useProviderBalance` 显式传 `false`。**合并上游后若余量区块一直停在 idle，先查这里**。
- `packages/ui/src/settings/model-provider-section/Detail.tsx`：通用 provider 分支多渲染一个余量区块。
- `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`：`settings.modelProvider.providerBalance.*` **11 条**
  与 `planCard.usage.month`（2026-10-14 更正：此前记的「13 条」有误）。这些是 **fork 独有的 key**，
  合并上游时**不能整取上游 locale 文件**——v3.15.1 合并整取上游时把这一组删了，界面直接显示
  `settings.modelProvider.providerBalance.title` 这类 raw id；排查与自查见第三节、第六节 ⑦，
  丢失与恢复记录见第七节 2026-10-14 补记。
- 单测：`packages/services/test/providerBalanceNormalize.test.ts`、
  `packages/ui/test/providerBalancePresentation.test.ts`（合并上游后要一起跑）。

**刻意不动**：`BigModelUsageQuotaProvider` 与 GLM 的 coding-plan / start-plan 链路一行未改；
OpenCode Zen（`opencode-zen-*`）不在名单内——其用量端点未经验证，宁可不显示余量段。

### 2.10 模型显示名（对照名字 + 手动覆盖，2026-10-15）

fork 新增：模型列表与模型选择器显示厂商风格名字（`deepseek-v4-pro` → `DeepSeek V4 Pro`），
并可在模型编辑弹窗手动覆盖、持久化。上游没有模型级显示名（`settings.modelProvider.modelDisplayName`
是上游遗留的死 i18n 键，本 fork 启用它）。完整规则见 `docs/specs/model-display-name.md`。

**新增文件**（上游不会有；冲突时保留本地）：
`packages/ui/src/lib/modelDisplayName.ts`（解析链 + 品牌表 + fork 对照表）、
`packages/ui/test/modelDisplayName.test.ts`、`packages/ui/test/modelDisplayNameDraftSave.test.ts`、
`packages/provider/test/modelDisplayNameConfig.test.ts`、`docs/specs/model-display-name.md`。

**改到的上游文件**（合并时要保住这些挂钩）：

- `packages/shared/src/model-config.ts`：`completeModelConfigDataSchema` 增加可选叶子
  `displayName: z.string().min(1).optional()`（稀疏 schema 由 `sparseShape` 自动派生，**无需迁移**）。
- `packages/provider/src/config/model-config.ts`：`ModelConfig` 增加 `displayName`
  （构造 / `fromData` / `overlay` / `toJSON`）。
- `packages/provider/src/config/manual-model-config.ts`：手动可编辑白名单加入 `displayName`，
  否则手动模式物化会被 strict 校验剔掉。
- `packages/provider/src/resolver.ts`：`serializeRegistryModelConfig` 仅在**有值时**输出
  `displayName`（避免 `undefined` 键污染下游断言）。
- `packages/ui/src/settings/model-provider-section/ProviderModelMetadata.ts`：草稿字段
  `displayNameValue`；提交时写/删个人配置的 `displayName`，并让生效配置立即可见。
- `ProviderModelMetadataDialog.tsx`：模型 ID 下方新增「显示名称」输入（placeholder = 自动解析结果）。
- `packages/ui/src/settings/model-provider-section/ProviderFormControls.tsx`：列表行在
  「解析结果 ≠ id」时改为双行（名字主 + id 副、等宽次要色）。
- `packages/ui/src/lib/modelSelectionGroups.ts`：选择器 `name` 改为解析结果。**注意该文件里原有一个
  2 参数的 `resolveModelDisplayName(modelGroups, value)`（上游的「按值反查菜单项名字」），
  与本 fork 的 `resolveModelDisplayNameForModelId` 是两件事，不要合并或改名。**
- `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`：新增 `settings.modelProvider.modelDisplayNameHint`。

**上游测试按本 fork 的显示名语义更新了 4 个文件**（它们断言的是**展示名**，不是 id；
若上游后续重写这些断言，按同样的显示名语义处理）：
`ui/test/modelSelectionGroups`、`ui/test/automationAgentConfigOptions`、
`ui/test/subagentsSection`、`ui/test/automationEditSessionCreatedDirtyState`。

**刻意不动**：CLI 与 Agent 侧的模型名（`Model.displayName` 字段保持休眠，协议 label 语义不变）；
运行时拉取供应商模型名 / 自动发现新模型（评估结论与后续阶段划分见
`docs/specs/model-display-name.md` 的非目标一节）。

### 2.11 App 单测退役与 pre-push 回归上游（2026-10-30）

**2026-10-26 上游退役 App 业务单测**（`docs/testing/unit-test-quality.md`）：删除桌面、UI、services、
共享协议、Web、Provider、RPC、Client、Server 的业务 test/spec 与模块 `contract.test.ts`，移除根
`test` / `test:unit` / `test:unit:affected` / `test:coverage` 命令与 coverage 配置，改为显式清单的工程
Vitest（`scripts/engineering-test-files.json`，入口 `pnpm test:engineering` /
`pnpm test:engineering:affected`）。`vitest.config.ts` 只注册 `engineering` 与 `zcode-cua` 两个项目。

**fork 的跟进**（2026-10-30 v3.17.1 合并）：此前保留的 4 个自有单测（余量归一化、模型触发器显示、
模型显示名等）与其余 App 业务测试一并删除，不再往工程清单里添加 App 业务测试；`package.json` 的
`verify:pre-push` 恢复上游完整门禁（工作区、E2E 远端目标清单、lint、过时文档措辞、SQLite schema、
架构工具测试、`architecture:check --changed`、`test:engineering:affected --scope push`）。
旧 2.11「只保留 lint + 架构检查」的理由（上游 89 个文件 / 454 用例的既有红）随业务单测退役消失，
所以不再需要 fork 例外。

**现状与口径**：

- App 业务行为改动用既有 E2E、浏览器验收或可重复运行时场景验证（见
  `docs/testing/unit-test-quality.md`）；不要在 `packages/*/test` 下新增业务 test/spec 或
  `contract.test.ts`，也不要恢复 `packages/*/test/**` 通配符；
- 工程测试改动：`pnpm test:engineering <文件>` 聚焦执行，全量 `pnpm test:engineering`；
- 若只想验证本地定制，优先跑对应 E2E / 手动场景，不要再找旧 `pnpm test:unit`。

### 2.12 手机远控使用上游兼容版本（2026-10-25）

**现象**：桌面打开「移动端远程控制」，手机扫码后页面显示 `404 This page could not be found.`

**根因**：上游 `buildZCodeEndpointUrls` 用 `appVersion >= 3.4.0` 选择 `/remote/v4`，上游网关再按
`app_version` 选择 OSS 上已部署的前端版本目录。fork 版本号从 `1.0.0` 起独立演进，`1.4.0`
既低于 v4 门槛、也不在网关的版本目录中，于是二维码指向已下线的 `/remote/v3`
（`307 → /cn/remote/v3 → 404`）。与账号套餐无关：页面在登录前就能取到，404 发生在网关路由层。

**修复**：

- `packages/shared/src/zcodeEndpoint.ts` 新增 `WEB_REMOTE_CONTROL_UPSTREAM_APP_VERSION = "3.16.2"`；
- `packages/desktop/src/main/index.ts` 的 `webRemoteControlAppVersion` 改用它（不再用 `ZCODE_VERSION`）。

该值会同时进入二维码 `app_version`、bootstrap `desktopAppVersion` 和 relay `meta.version`，三处必须
一致：手机页面的版本守卫会用 bootstrap 返回的 `desktopAppVersion` 回写 URL 并重新加载，只改路径或
只改二维码参数都会再次 404。

**维护口径**：

- 该常量必须是网关上实际部署过的上游版本。合并上游或网关清理旧版本后，用
  `curl -o /dev/null -w '%{http_code}' 'https://zcode.z.ai/remote/v4?app_version=<ver>'`
  确认返回 200 再更新；当前 `3.16.2` / `3.16.1` / `3.15.2` / `3.15.1` / `3.14.0` 可用，`3.16.0`、`3.4.0`、
  `1.4.0`、`9.9.9` 均返回 404；
- `ZCODE_WEB_REMOTE_CONTROL_URL` 只能改 base URL，改不了 `app_version`，不能作为替代方案；
- fork 的 `1.x` 版本号仍用于桌面更新、遥测等自有链路，不要把它传回远控链路。

### 2.13 预装工具跟随上游、依赖上游 CDN（2026-11-24 决定）

v4.0.0 的预装文档工具（LibreOffice / Python / qpdf / pandoc / poppler）在 fork 中**保持上游原样**，
不自建资源镜像、不关闭该能力：

- 资源基址仍为 `packages/desktop/src/preinstalled-tools/catalog.ts` 的
  `https://cdn-zcode.z.ai/zcode/preinstalled-tools`；`ZCODE_PREINSTALLED_TOOLS_CDN_BASE_URL` 只用于
  开发联调 / E2E 覆盖，**不要**在打包配置或默认 env 里写死自建地址。
- 打包、catalog 校验、安装/删除/升级流程都随上游；合并上游时不要为了“离线可用”改成本地资源，
  也不要按 fork 版本号生成独立资源目录。
- 资源的分发合规（Poppler/Pandoc 的 GPL 义务等）由上游 CDN 侧承担：
  `docs/issues/preinstalled-tools/01-license-review.md` 是上游票，fork 不复制其 host 义务；
  `THIRD-PARTY-NOTICES.md` 随上游同步即可。
- 若上游更换 CDN 基址或资源命名，按上游改动直接采纳；fork 侧只保留 `.zcodex` 数据落点规则
  （2.2），不改下载源。

### 2.14 Windows 打包 CMake 生成器兼容 VS 2026（2026-11-24）

上游 3 处 Windows 原生构建脚本都硬编码 `-G "Visual Studio 17 2022"`，且 runtime-host 直接
`spawn(process.env.CMAKE || "cmake")`。本机把 VS 2022 升级为 **VS 2026（18.x）** 后：

- `CMAKE` 仍指向已卸载 VS 2022 的 cmake，spawn 直接 `ENOENT`；
- 即使路径改对，VS 17 生成器也找不到 VS 2022 实例。

本地修复（新增共享模块，合并上游时保留）：

- `scripts/windows-cmake-toolchain.mjs`
  - `resolveWindowsCmakeExecutable()`：`CMAKE` 为相对命令名时原样使用；绝对路径失效时回退
    PATH 的 `cmake`，再回退 vswhere 找到的 VS 自带 cmake。
  - `resolveWindowsCmakeGenerator()`：优先 `ZCODE_WINDOWS_CMAKE_GENERATOR`，否则按 vswhere
    报告的 VS 大版本映射 `18 → Visual Studio 18 2026`、`17 → Visual Studio 17 2022`、
    `16 → Visual Studio 16 2019`，检测不到时回退上游默认的 VS 17 2022。
- 接入 `scripts/build-windows-runtime-host.mjs`、`scripts/native-search-tools-windows.mjs`、
  `packages/desktop/scripts/build-windows-preinstalled-entry-shim.mjs`（后者删除了自带的
  vswhere 解析，避免两套逻辑）。
- 回归测试：`scripts/test/windows-cmake-toolchain.test.mjs`（生成器映射 / env 覆盖）、
  `scripts/test/windows-runtime-host-build.test.mjs`（VS 18 覆盖）、
  `packages/desktop/test/build-native-search-tools.test.ts`（VS 18 override）。
  运行：`node --test scripts/test/windows-runtime-host-build.test.mjs scripts/test/windows-cmake-toolchain.test.mjs`
  与 `pnpm test:engineering packages/desktop/test/build-native-search-tools.test.ts`。

上游以后若自己支持 VS 2026，优先采纳上游实现，但要保留 `ZCODE_WINDOWS_CMAKE_GENERATOR` 覆盖；
不要退回单点硬编码。

## 三、踩坑记录（不要再重复）

- **`packages/desktop/src/main/index.ts` 的 `@zcode/shared` 导入列表必须保留 `ZCODE_PRODUCT_FLAVOR`。**
  它在本文件内被 `app.whenReady()` 回调用到（Windows AUMID、`initAutoUpdater({ enabled: ... })`）。
  删掉导入后 tsup/esbuild 不做类型检查，构建照常成功，但运行时在此处抛
  `ReferenceError: ZCODE_PRODUCT_FLAVOR is not defined`，使整个 `app.whenReady()`
  的 async 链路中断：`registerPlatformIpcHandlers()`（同一个回调内、更早的位置）
  之后的启动步骤全部不执行。外部表现是：
  ① 窗口只能由 `activate`（点 Dock）兜底创建，看起来"应用在后台、点 Dock 才显示"；
  ② renderer 侧所有 `ipcRenderer.invoke` 通道都报 `No handler registered`，
  其中 `PlatformCmd.SetTitleBarTheme` 失效 ⇒ `nativeTheme.themeSource` 不再随
  应用主题同步 ⇒ 浅色主题下侧边栏毛玻璃仍是深色。注意主进程**没有**任何写死的
  主题兜底值：`themeSource` 全仓只有 `desktopMainIpcPlatform.ts` 里这一个写入点，
  handler 失效时它停留在 Electron 默认的 `"system"`，于是窗口 vibrancy 与
  Windows 标题栏跟随系统外观、而内容仍按应用主题渲染，两者不一致。
  验证方法：启动日志出现 `[error] [main] unhandledRejection` 且
  `[primary-window] creating main window (app-activate)`（正常应为 `app-ready`）。
  注意根 `pnpm typecheck` 只构建 `packages/desktop/tsconfig.host.json`，不覆盖
  `tsconfig.main.json`（Electron main/preload/renderer），所以这个错误不会被现有
  检查拦住；改动 main 进程后建议单独跑
  `pnpm exec tsc -p packages/desktop/tsconfig.main.json --noEmit`（2026-10-30 起既有缺口基线 **0** 个错误）。
- **不要再给 `Root.tsx` 的 `canEnterNativeThemeSyncSurface` 加特例（2026-09-30 已回退为上游条件）。**
  该条件曾经被本地简化为 `!isStartupRenderBlocked`，理由写作「无 workspace 的空态不同步
  `nativeTheme.themeSource`，侧边栏毛玻璃发黑」。这个理由是误诊，且现象在该状态下**不可达**：
  - `nativeTheme.themeSource` 全仓只有一个写入点，即渲染进程的 `SetTitleBarTheme`
    handler（`desktopMainIpcPlatform.ts`），主进程没有任何初始值或兜底；它唯一的驱动者是
    `useDesktopNativeThemeSync`，而后者由 `Root.tsx` 的 `hasEnteredNativeThemeSyncSurface`
    单向 latch 控制 —— 所以上面第 1 条那个导入缺失 bug 会让它在**所有**界面状态失效，
    不只是空态，那才是当时看到「毛玻璃发黑」的真因。
  - 侧边栏只挂在 `WorkspaceShellLayout.tsx` 里，而 `WorkspaceShellLayout` ← `App` ←
    `RootWorkspaceContent`，后者只在 `workspaceShellPath` 有值时渲染
    （`Root.tsx` 的 `!workspaceShellPath ? (isSettingsTabActive ? <SettingsPage/> : null) : …`）。
    也就是说：**侧边栏只可能出现在上游条件已经放行的状态里**，被多放行出来的
    「无 workspace + 非设置页 + 非欢迎页」状态下主内容区渲染 `null`，没有侧边栏可供发黑。
    回退后该文件与上游逐字节一致，合并时不必再裁决。毛玻璃效果本身是有意保留的，
    不要给侧边栏容器加不透明背景。
- **macOS 的 Dock 图标：`applyAppIcon` 只能用于未打包态（2026-09-30 定案）。**
  这里曾经整体删掉 `applyAppIcon()` 的调用，理由写作「`app.dock.setIcon` 覆盖 Dock 图标导致
  丢失 macOS 系统渲染的光泽」。这个理由与实际资源不符：`build/icon.icns` 里的 1024px 表示与
  `build/icon.png` **逐像素完全相同**（electron-builder 直接拿这张 PNG 生成 icns），而这张 PNG
  本来就已经带圆角方块＋投影、alpha 干净。两条路径喂给系统的 artwork 是同一份，不存在
  「换图丢失光泽」的机制。
  但**整体删除**有确定的副作用：开发态 app bundle 是
  `node_modules/electron/dist/Electron.app` 的原样拷贝（`devElectronAppBundle.mjs` 只 patch
  Info.plist 的显示名/包名/URL scheme，不写图标），`CFBundleIconFile` 仍是 `electron.icns`，
  删掉调用后 `pnpm dev:desktop` 的 Dock 显示 Electron 默认图标（全仓 `app.dock.setIcon`
  再无其他调用点）。
  所以正确形态是 `if (!app.isPackaged) applyAppIcon(iconPath);`：打包态走 bundle 的 `.icns`，
  开发态保留产品 logo。上游若改动这段启动逻辑，保留这个条件判断即可。
- **`resolveUpdateStatusWindowHeight` 里 `idle || checking` 那个早返回不能删（看着冗余，实为类型收窄守卫）。**
  它返回的值与函数末尾的 fallthrough 完全相同，很容易被当成「等价的多余分支」清掉。
  但它真正的作用是把 `idle` / `checking` 提前从 `UpdateStatePayload` 联合类型里剔出去：
  `releaseNotes` 只声明在 `update-available`（`manualInstaller` 只在 `update-downloaded`）上，
  少了这一步收窄，下面的 `state.releaseNotes` 会报
  `TS2339: Property 'releaseNotes' does not exist on type '{ kind: "idle"; … }'`，
  主进程类型检查会从 0 变 1。删除时**必须**跑
  `pnpm exec tsc -p packages/desktop/tsconfig.main.json --noEmit` 确认仍为 0，
  根 `pnpm typecheck` 覆盖不到 main 进程，看不出这个回归。
  注意这个函数整体是本地改过的（上游只有 download-progress / update-downloaded 两个分支），
  三个新增分支（idle-or-checking 收窄、releaseNotes 加高、manualInstaller 加高）都是 2.5
  「更新窗口高度」的一部分，合并时需要整体保留。
- **不要为了让毛玻璃跟随主题去手写 `nativeTheme.themeSource` 兜底或重建 vibrancy。**
  Electron 的 `nativeTheme.themeSource` 在 macOS 上会直接设置 `NSApp.appearance`
  （`UpdateMacOSAppearanceForOverrideValue`），窗口与 `NSVisualEffectView` 立即跟随，
  不需要 `setVibrancy(null)/setVibrancy(v)` 重建；把 `"system"` 解析成具体
  `dark/light` 反而会让渲染进程的 `prefers-color-scheme` 被永久钉死、`change`
  事件不再派发。renderer 的 `useDesktopNativeThemeSync` → `SetTitleBarTheme` 是
  唯一的主题同步路径，链路正常时无需任何兜底。
- **改了 `apps/zcode-cli/packages/contracts` 源码后要重建它的 `dist`，否则 `bootstrap` 的类型检查会报假错。**
  `bootstrap`（以及 `server`/`zcode-server-cli` 的产物）解析 `@zcode/contracts` 走的是 `dist/*.d.ts`，
  不是源码。2026-10-08 实测：改掉 `workspace-hook-trust.ts` 里的 `configFileKind` 字面量后，
  `cd apps/zcode-cli/packages/bootstrap && ../../node_modules/.bin/tsc --noEmit` 报
  `Type '".zcode/config.json"' is not assignable to type 'WorkspaceHookConfigFileKind'. Did you mean
'".zcodex/config.json"'?` —— 源码里已经没有这个字面量，报的是 `contracts/dist` 里的旧声明。
  先 `cd apps/zcode-cli/packages/contracts && ../../node_modules/.bin/tsc` 重建即可。
  同理，`packages/*/dist`、`packages/desktop/bundled-agents/`、`apps/zcode-cli/packages/cli/dist/zcode.cjs`
  都是产物：**改了路径字面量后必须重新构建，运行时才生效**（正在运行的 app 不会自动跟上）。
- **`pnpm fmt:check` 是 `oxfmt --check`，它只检查、不写文件**（2026-10-12 复核确认：脚本内容与
  上游一致，跑完 `package.json` 的 md5 不变）。**它从来不是门禁**：`verify:pre-push` 里没有它，
  而全仓有大量文件判「不干净」（含上游文件、`docs/**`、`.agents/**`；2026-10-30 退役业务单测后数量
  会变化，不必追具体数字）——这个仓库（上游自己的状态也一样）根本没过 oxfmt 的默认口径。
  ⚠️ 真正危险的是**写模式**：`pnpm fmt` / `oxfmt`（不带 `--check`）会把这些文件全部重排，
  在合并期间等于毁掉工作区。**要判断格式只能对「自己改过的文件」跑 `oxfmt --check <file>`。**
  （本节此前记的「fmt:check 会格式化全仓并返回成功」是错的，2026-10-12 已更正。）
- **`oxfmt` 的「复制到 /tmp 再检查」是无效测法。** oxfmt 按**文件路径**解析配置与 ignorePatterns，
  项目外的副本会被跳过（既可能报通过、也可能什么都不做）。要对比「上游版本是否也不干净」，
  用 `git show <ref>:<path> > <项目内临时路径>`（同扩展名、在仓库内）再 `oxfmt --check`。
- **App 业务单测已退役（2026-10-26 上游，v3.17.1 合并落地），不要再按旧的 `pnpm test:unit` 口径操作。**
  - 根命令现在是 `pnpm test:engineering`（工程 Vitest，精确清单
    `scripts/engineering-test-files.json`）与 `pnpm test:engineering:affected`；`vitest.config.ts`
    只注册 `engineering` + `zcode-cua` 两个项目。`test` / `test:unit` / `test:unit:affected` /
    `test:coverage` 与 App 业务 test/spec、模块 `contract.test.ts` 都已删除，
    **不要在 `packages/*/test` 下恢复或新增业务单测**（见 2.11）。
  - 上游 v3.15.1 时代「本 fork 必然有一批红」的结论已随业务单测退役失效；旧记录只作为历史，
    不要再为它加已知失败清单或放宽 pre-push。
  - 工程测试改动后跑 `pnpm test:engineering <文件>`；只改本地定制时优先用 E2E / 手动场景验证。
  - `scripts/engineering-test-files.json` 是上游维护的清单；fork 不往里追加 App 业务测试（2.11）。
- **`pnpm typecheck` 的项目清单变长了**：现在含 `apps/dev-docs`、`packages/e2e-report`、
  `packages/desktop/tsconfig.e2e.json`，需要新依赖（`vitest`、`@modelcontextprotocol/ext-apps`、
  `lottie-web`、`elkjs`、`@wdio/electron-types`、`@wdio/globals/types`、`mocha`）。
  **没装依赖时**它报的是 39 处 `TS2307` + 级联的隐式 any，全是环境噪音——别当成代码问题去改。
  装好依赖后全量 `pnpm typecheck` **exit 0**（2026-10-12 实测），可以直接当门禁。
- **解冲突时最容易犯的三种错（2026-10-12 实测踩全了，务必用 typecheck + lint 兜住）：**
  1. **hunk 拼接出重复声明**：把「我们的一整段」和「上游的一整段」直接相加，而两段都含同一行
     （`function downloadAvailableUpdate(...)`、`const pendingChannel = ...`、整块 import）。
     合并后 `oxlint` 会报 `Identifier 'x' has already been declared`，主进程 tsc 更会因语法错误**提前中止**
     （错误数从 92 掉到 1，看着像变好了，其实根本没检查完）。
  2. **上游新增代码消费了我们删掉的东西**：本轮 `MarketingTouchProvider` 用了
     `upgradeTargetProviderId`（我们在 2.3.8 删了），`helpMenuActions`（我们标记为不可达）
     又被上游新增的「导出日志」项用上。**结论：删 UI 元素时只删「渲染 + 该元素独有的数据流」，
     共享的 state 字段/工具函数要先确认上游有没有新消费者**；解完冲突立刻跑范围化 typecheck。
  3. **「取上游 + 重新施加改名」时忘了上游也改了导入/导出**：本轮上游把 `downloadAvailableUpdate`
     导出（供其单测）、把 `createWindowsDesktopTray` 改名 `createDesktopTray`、
     给 `OFFICIAL_ZCODE_GUIDE_REQUIRED_SEED_PATHS` 加 `export` —— 重新施加本地改名时要把这些一起带上。
  4. **看到上游改了同名函数就顺手采用上游语义，把本地定制一起改掉**（2026-11-12 踩到）：
     上游把 `shouldShowPresetProviderForActiveOAuth` 扩成 `(presetId, familyDomain, availableFamilies)`，
     看似「更精确」，但 family domain 只表示账号**区域**，不表示已连接，于是 2.3.5 的
     「未连接隐藏智谱入口」被静默回退。**裁决标准是本地定制要回答的问题**（这里是「是否已连接账号」），
     不是签名是否兼容；必须保留原判据 `accountState.availability`，并核对 UI 实际结果。
- **判断「插件少没少」要看 seed 的两条链，别只看 `glm/packages`。** dev 的 agent 入口是
  `apps/zcode-cli/packages/cli/dist/zcode.cjs`（`zcodeAgentProcessManager.ts` 的
  `resolveBundledWorkspaceZCodeAgentCommand`，优先于打包态分支），插件由定义表的
  `../../<name>-plugin` 候选从**源码树**解析，**dev 根本不看 `bundled-agents/<平台>/glm/packages/`**；
  打包链才由 `prepare-agent-node-bundle.mjs` 的 `stageOfficialPlugins()` 按源码 stage 到 `glm/packages`。
  2026-10-12 曾因「vendor 载荷全被跳过」误判成 dev 要丢插件，白查一轮——详见 2.6。
- **Gen UI 运行时资源在 Windows 上必须是 LF，`.gitattributes` 里那两条规则不能删（2026-10-13 实测）。**
  `apps/zcode-cli/packages/visualize-plugin/skills/visualize/assets/**` 与
  `packages/desktop/src/renderer/src/plugin-sandbox/genUiTweakRuntime.js` 按**原始字节** sha256 校验：
  前者由 `packages/desktop/scripts/gen-ui-runtime-assets.mjs` 比对 `vendor/manifest.json`、
  `gen-ui-runtime-assets.test.ts` 比对 `runtime-manifest.json`（它的 `tweak.js` 一项指向上面的
  `genUiTweakRuntime.js`）。本机 `core.autocrlf=true` 时检出会写成 CRLF，12 个哈希全部失配，表现是
  **打包在 tsup 阶段中断**：`Error: Gen UI vendor hash mismatch: floating-ui-core-1.7.3.min.js`
  → `pnpm exec tsup failed with code 1` → `[bundle] pnpm build failed with code 1`，
  electron-builder 根本不启动（`dist/` 里仍是上一版产物，容易误判成「打包成功但没出 exe」）。
  这批快照与校验随上游 v3.15.1 进来，所以 v3.15.1 之后第一次在 Windows 打包才暴露；mac/Linux
  （autocrlf=false）从未受影响。
  **处理方式是恢复 LF 字节，不要改校验、也不要给这些文件跑格式化**：`rm -rf <路径>` 后
  `git -c core.autocrlf=false checkout -- <路径>`（`.oxfmtrc.json` 的 ignorePatterns 已覆盖该目录）。
  自查：`pnpm test:engineering packages/desktop/scripts/gen-ui-runtime-assets.test.ts` 会跑资源哈希用例，失配会在测试阶段而非打包阶段报出来。
- **`scripts/check-i18n-locale-keys.mjs` 的路径排除必须按正斜杠归一化（2026-10-30 修复）。**
  Node 的 `path.relative` 在 Windows 上返回反斜杠，旧代码直接用 `includes("/i18n/locales/")` 之类的
  判断会静默失效：locale 自身、`request-security-edition` 与 `mcp-apps-host-fixture` 都不会被排除，
  Gen UI 协议 id 会被当成缺失文案误报。现在先把 `relativePath` 的 `\` 换成 `/` 再匹配。
- **`packages/ui/src/i18n/locales/{zh-CN,en-US}.ts` 不能「取上游版本 + 重施改名」——fork 独有的 key 会静默消失（2026-10-13 发现，2026-10-14 修复）。**
  这两张表是平铺的 `Record<string, string>`：编译器不做 key 校验，`intl.formatMessage` 找不到 key 时
  **把 id 原样渲染**，`lint` / `architecture:check` / 单测都不覆盖，所以合并自查能全绿而界面一片 raw id
  ——v3.15.1 合并后的模型设置余量面板（显示成 `settings.modelProvider.providerBalance.title` 等）就是
  这么被发现的。整取上游一共丢了 **31 条**：25 条 fork 新增（余量面板 12 + 手动更新链路 9 +
  `desktopMenu.help.*` 3 + `emptyGuide`）**已全部按原样恢复**；6 条是上游 v3.15.1 自己删的
  （5 条 `chat.*` 上限文案 + `providerBusiness.3007`），**不要恢复**，见第七节 2026-10-14 补记。
  三个必须知道的细节：
  - `zcode.error.providerBusiness.3007` **不是丢的**：上游把它搬进了
    `packages/ui/src/request-security-edition/messages.ts`（locale 末尾 `...requestSecurityMessages*`
    spread 进来）。盲目补回会撞 `TS2783`（重复 key）——「搬家」这类变更反而 typecheck 能抓住。
    该兜底表**按语言分块且两块不对称**（zh 只有 3007，en 还多一条 `modelSuspiciousEmpty`），
    做 key 覆盖检查必须按语言分别并入有效 key 空间，否则会误报。
  - 多行文案（键与值分行的写法，en-US 里很多）删/补都要**整块**处理：本次先删了键行、留下孤儿值行，
    靠 `pnpm typecheck` 的 `TS1005` 才暴露。
  - **不要用 `grep -oE '^\s*"[^"]+":'` 之类的正则提 key**（BSD grep 的 `-o` 在该模式上会漏匹配，
    本次两次得出错误结论）；同理 `comm` 必须 `LC_ALL=C sort` 且两侧一致，否则大量假阳性。
    用第六节 ⑦ 的 `pnpm i18n:check`。
- **整取上游 locale 不只丢 key，还会覆盖 fork 改过的 value（2026-10-30 实测）。**
  `pnpm i18n:check` ①/② 只校验 key 是否存在；v3.17.1 合并按「取上游 + 补回缺失 key」处理后，
  fork 之前改过的 **120 条中文 / 117 条英文**品牌文案（`ZCode`→`ZCodex`、`~/.zcode`→`~/.zcodex`）
  被上游原文覆盖，界面回到「关于 ZCode」。修复方式：以合并前 dev tip 为基线，对基线里含
  `ZCodex`/`.zcodex` 的 key，把当前上游 value 重新做同样的品牌替换（保留上游新措辞），
  而不是整条取回旧 value。检查脚本已加 ②b：基线品牌值被覆盖会逐条列出（`--fail-on-lost` 可转失败）。
  注意 `readFlatEntries` 同时支持单引号值（英文 MCP 额度提示就是单引号，旧解析会漏）。
- **批量替换品牌/路径只能动 value，不能动 key（2026-11-11 实测）。** 对 locale 文件跑
  `s/ZCode/ZCodex/` 或 `s/\.zcode/\.zcodex/` 会把 key 也改掉：
  `chat.message.link.openInZCode` → `openInZCodex`、`titleBar.menu.help.toggleZCodeStdioTap`、
  `settingsSync.agent.zcode` → `agent.zcodex`。`pnpm i18n:check` ①会报「代码引用的 id 缺失」，
  但只有逐条核对 key 集合才能发现「新增了一个 x 结尾的 key」。正确做法：只处理引号后的值
  （或按行区分 `"key": "value"` 的两段），改完用下面命令对比 key 集合：
  `git show <基线>:<file> | grep -oE '^  "[^"]+":' | sort` 与当前文件 `comm`。
- **上游新增 locale 时必须同步做品牌/路径替换（2026-11-11）。** v3.18.0 新增
  ja-JP / ko-KR / ru-RU，默认不替换会在这三种语言下显示 `ZCode` 与 `~/.zcode/server`。
  三份文件都是 `{...enUS, ...<locale>}` 的覆盖层，`pnpm i18n:check` 不覆盖它们的值。

## 四、明确未改动（合并冲突时可直接采用上游）

| 类别                  | 说明                                                                                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm 包名 `@zcode/*`   | 全部 29 个包的 name、dependencies、import 均未动                                                                                                    |
| 环境变量 `ZCODE_*`    | 约 300 个 env 名未动（含 `ZCODE_DATA_BASE_DIR`、`ZCODE_HOME`）                                                                                      |
| CLI 命令名            | `bin: { zcode }`、`zcode.cjs`、`bin/zcode.mjs` 未动                                                                                                 |
| IPC 通道名            | `zcode-task`、`zcode:select-file` 等 channels.ts 通道字符串未动（2.5 新增的两个通道除外）                                                           |
| 协议常量              | `ZCODE_PROTOCOL_NAME = "ZCode Protocol"`、`com.zcode/` MCP 命名空间、`Symbol.for("zcode.*")` 未动                                                   |
| 深链 scheme           | `zcode://`（OAuth 回调、share/import、workspace/open）未动                                                                                          |
| 品牌文案              | 用户可见文案**已**统一为 `ZCodex`（见 2.7）；仍未动的只有 Agent 系统提示词（"You are ZCode, ..."）、协议名 `ZCode Protocol` 与第三方归属标识        |
| 隐藏文件              | `.zcodeignore`、`.zcode-plugin/`、`.zcode-beta`、`.zcode-install-manifest` 等未动                                                                   |
| 其他非目录标识符      | `window.zcode`、`meta.zcode` / `provider.zcode` / `model.zcode` 数据字段、`dev.zcode.*` bundle id、`com.zhipu.zcode.server`、`zcode/` MCP meta 前缀 |
| `window.zcode` 等 API | 插件源码里的 `window.zcode.*` / `globalThis.zcode` / `com.zcode/` 命名空间未动（visualize 的 Gen UI 契约、MCP meta 前缀）；理由见 2.2.2             |

> `README.md`、`NOTICE.md` **已**被本地改写（打包流程、内置插件载荷、自动更新源三节），
> 不再属于「未改动」，冲突时按本文件对应小节处理。

## 五、合并冲突决策表

| 冲突场景                                                                                                            | 处理方式                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 上游改动第二节所列文件的**非路径行**                                                                                | 手工合并，保留本地 `.zcodex` / `ZCodex` 字面量                                                                                                                                                |
| 上游**新增**数据目录路径拼接（home 级或项目级：`homedir(), ".zcode"`、`~/.zcode`、`.zcode/xxx`）                    | 采用上游后手动改为 `.zcodex`                                                                                                                                                                  |
| 上游新增/修改 **user vs workspace** 目录 segments                                                                   | 两级都取 `.zcodex`；作用域已统一（2.2），不要恢复 `.zcode`                                                                                                                                    |
| 上游改 productName / 应用名相关                                                                                     | 保留本地 `ZCodex` 命名                                                                                                                                                                        |
| 上游改 `.zcode-plugin/`、`.zcodeignore` 逻辑                                                                        | 直接采用上游（这两类是未改动的标识符）；项目内 `.zcodex/` 目录逻辑按 2.2 处理                                                                                                                 |
| 上游改品牌文案（提示词、原生菜单）                                                                                  | 直接采用上游                                                                                                                                                                                  |
| 上游改 `packages/ui/src/i18n/locales/*.ts`                                                                          | **先取上游再把 fork 独有 key 补回**（`pnpm i18n:check -- --baseline <合并前的 dev tip>`，见第六节 ⑦）；**不要整取上游**——会静默删掉 fork 新增的 key（2026-10-13 踩坑，见第三节）              |
| 上游改 `ZCODE_*` env、包名、IPC 通道、协议常量                                                                      | 直接采用上游（本地未定制，无冲突基础）                                                                                                                                                        |
| 上游改桌面自动更新（`autoUpdater.ts`、服务端 manifest provider、`initAutoUpdater` 传入项）                          | 保留本地 GitHub Release 方案（2.5），不要恢复服务端清单、`manifestUpdateProvider`、`deviceMid` / `resolveEndpointOrigin` 传入项                                                               |
| 上游改 UI 的 Logo / 侧栏布局 / 模型设置导航                                                                         | 对照 2.3，按本地意图保留（只动 Windows 分支，别动 mac 分支）                                                                                                                                  |
| 上游改内置插件相关（`glm/packages`、seed、`official-plugin-definitions.ts`）                                        | 对照 2.6。**保住 zcode-guide 的 `version: "0.3.0"` 与那 6 条 `requiredSeedPaths`**（本 fork 加固版），其余条目可直接采用上游；`stage-agent-bundle.mjs` 现已与上游逐字节一致                   |
| 上游改模型配置 schema / 模型列表渲染 / 模型选择器（`model-config`、`ProviderFormControls`、`modelSelectionGroups`） | 对照 2.10：保住 `displayName` 叶子、手动白名单项、列表行双行渲染与选择器 `name` 接线；该文件原有 2 参数的 `resolveModelDisplayName` 与本 fork 的 `resolveModelDisplayNameForModelId` 是两件事 |
| 上游改 pre-push 链路（`.husky/pre-push`、`package.json` 的 `verify:pre-push`、`scripts/run-*-engineering*.mjs`）    | 对照 2.11：**直接采用上游完整门禁**（工作区、E2E 目标、lint、过时文档、schema、架构、受影响工程测试）；不要再恢复已退役的 App 单测或 `test:unit:affected`                                     |
| 上游删除 App 业务单测 / 讨论 `packages/*/test/**` 或 `contract.test.ts`                                             | 接受上游删除，不恢复、不新增 App 业务单测；回归改用 E2E / 浏览器验收 / 手动场景（2.11）                                                                                                       |
| 上游改桌面自动更新的签名校验（`verifyWindowsAuthenticodeSignature`、NSIS `verifyUpdateCodeSignature`）              | 对照 2.5：fork Windows 包默认未签名，**不要采纳强制 Authenticode 校验**；保留 GitHub Release + 手动安装回退                                                                                   |
| 上游新增数据目录子目录（v2 下新文件等）                                                                             | 路径经由枢纽函数（`getZCodeDataRootDir`/`getAppConfigDir`）时自动跟随，无需改；硬编码 `.zcode` 的才需要手动改                                                                                 |

## 六、合并后自查命令

```bash
# ① 数据目录名一律应是 `.zcodex`：home 级拼接与项目级目录名都不应再出现 `.zcode`。
#    刻意保留、命中属正常的：`.zcodeignore` / `.zcode-plugin/` / `.zcode-beta` /
#    `.zcode-install-manifest`（隐藏文件名），以及 `window.zcode`、`meta.zcode`、`dev.zcode.*`、
#    `com.zhipu.zcode.server`、`zcode/` 等非目录标识符（本命令已排除 `com.zcode/` 一类）。
#    mock-cdn 与 bundled-agents 里的 `.zcode` 是产物，故一并排除。
#    还要排除上游测试/夹具、`apps/zcode-cli/docs/**`、官方插件源码与随源码发布的官方内容。
#    Windows 下 grep 输出是反斜杠路径；先用 sed 统一成正斜杠再过滤，三平台共用一套规则。
#    注意：本机 shell 可能把 grep 包装成 ugrep，-v 的排除行为与 GNU grep 不一致；
#    这条自查用 `command grep` 走系统 GNU grep（Windows Git Bash 下也可用）。
command grep -rnE '"\.zcode"|\.zcode[\\/]|~/\.zcode([^a-zA-Z0-9_-]|$)|homedir\(\), "\.zcode"' \
  packages apps scripts config --include='*.ts' --include='*.tsx' --include='*.mjs' --include='*.md' \
  | sed 's#[\\]#/#g' \
  | command grep -v node_modules | command grep -vE '/(dist|out)/' \
  | command grep -v bundled-agents | command grep -v mock-cdn | command grep -v bundled-skills \
  | command grep -v 'com\.zcode/' \
  | command grep -vE '/(test|tests|e2e|__tests__|docs)/|\.test\.ts' \
  | command grep -vE '^apps/zcode-cli/packages/[^/]*-plugin/'
# 期望：无输出；若有命中，逐条确认是新增数据路径（必须改成 .zcodex）还是刻意保留项（见第三节、2.2.2）。

# ② 应用名应保持 ZCodex。下面两处命中是**有意保留**的旧标识，不要改：
#    - packages/desktop/src/main/mcpUserDirectory/legacy.ts 的 join(appData, "ZCode", …)
#      （从旧版 ZCode 的 appData 目录迁移数据的历史路径）
#    packages/desktop/test/**（含 E2E）里的 `"ZCode"` 是上游测试的期望字面量，**不是本地回归**。
grep -rn '"ZCode"\|productName.*ZCode[^ ]' packages/desktop --include='*.json' --include='*.ts' --include='*.mjs' \
  | grep -v node_modules | grep -v '/test/'
# 期望：只剩上面有意保留的命中 + productName/identity 脚本里的 ZCodex

# ③ fmt 失败清单 ∩ 本地改过/新增的文件，应为空。
#    `pnpm fmt:check` = `oxfmt --check`（只检查、不写文件），全仓有大量文件不干净，
#    它**不是**门禁（`verify:pre-push` 里没有它）。所以只看「交集」：有没有**自己改过的文件**上榜。
#    **判定方法必须同名比对**：把上游版本 `git show <上游基线>:<path> > .fmtcheck/<case>/<basename>`，
#    用原文件名（`package.json` 这类有专门规则的尤其要）再 `oxfmt --check`；上游版本同样不干净
#    就说明是继承来的，不是自己引入的。不要为了它们跑格式化（会在上游文件上产生几十到几百行 diff）。
comm -12 \
  <(node_modules/.bin/oxfmt --check 2>&1 | grep -E '\([0-9]+m?s\)$' | sed -E 's/ \([0-9]+m?s\)$//' | sed 's/^[^ ]* //' | sort -u) \
  <(git diff --name-only <上游基线> -- . | sort)
# 期望：交集里的每个文件，上游版本同样不干净

# ④ 必跑验证（与上游 pre-push 口径一致，2026-10-30）
pnpm typecheck && pnpm lint && pnpm db:schema:check && pnpm test:architecture && pnpm architecture:check --changed
# 基线（2026-11-11，v3.18.0 合并后，依赖已装）：typecheck exit 0；lint 540 warnings / 0 errors
#   （上游 v3.18 大幅新增代码后 warning 数上升，0 error 才是门禁）；schema 8 passed；
#   test:architecture 60 passed / 1 skipped；architecture 0 违规。
#   没装依赖时 typecheck 报的 TS2307 是环境噪音，先 pnpm install。
# 改动过 main / preload / renderer 时额外跑（既有缺口基线：main 0、renderer 169，别让它变多）
pnpm exec tsc -p packages/desktop/tsconfig.main.json --noEmit
pnpm exec tsc -p packages/desktop/tsconfig.renderer.json --noEmit
# renderer 的 169 个错误全是既有类别（window.zcode 全局声明缺失、@zcode/ui/styles.css 副作用导入、
# rootDir 配置），v3.17.1 时是 154，增量来自上游新增的 window.zcode 调用点；不是解冲突引入。

# ⑤ App 业务单测已退役（2.11）：不要在 packages/*/test 下新增或恢复业务 test/spec 或 contract.test.ts。
#    工程测试按需跑 pnpm test:engineering <文件>（精确清单 scripts/engineering-test-files.json）；
#    本地定制的回归改用对应 E2E / 浏览器验收 / 可重复手动场景验证。

# ⑥ Gen UI 运行时资源必须保持 LF（它是字节级 sha256 校验的输入，见第三节）。
#    gen-ui-runtime-assets.test.ts 在工程测试清单里，失配会在测试阶段而非打包阶段报出来。
pnpm test:engineering packages/desktop/scripts/gen-ui-runtime-assets.test.ts
# 期望：全部通过。命中 CRLF 时的现场是打包在 tsup 阶段报 Gen UI vendor hash mismatch。

# ⑦ i18n key 覆盖（合并整取上游 locale 时的静默丢失口，见第三节）
#    ① 代码里 `id: "xxx.yyy"` 的引用必须在两个 locale（含 request-security-edition 兜底表）里
#      存在；② 传 --baseline 时列出「基线有、现在没有」的 key，逐条判断 fork 新增（必须补回）
#      还是上游删除（忽略）；②b 列出「基线值含 ZCodex/.zcodex、当前值又回到 ZCode/.zcode」的
#      key——整取上游会覆盖 fork 改过的 value，必须逐条恢复品牌替换（见第三节）。
pnpm i18n:check
pnpm i18n:check -- --baseline <合并前的 dev tip>
# 基线（2026-11-11 实测）：① 3201 个 id 全部可解析；② 相对合并前 bf72f49e，
#   zh/en 各剩 41 条且全部是上游 v3.18.0 删除的旧 key（toolCall 分组/executeGroup、imageEditor.eraser、
#   conversationShare.readonly.marker*、confirmDialog.taskArchive*、settings.toolGrouping* 等），
#   代码中已无引用，不恢复；②b 无品牌值被覆盖。新增任何一条都要能解释来源，别默默接受。
#   ja-JP / ko-KR / ru-RU 是 v3.18.0 新增覆盖层，不在 ①/② 的 zh/en key 空间内，需按 2.7 手工替换品牌。
```

**CLI（`apps/zcode-cli`）侧的验证口径**：`pnpm --dir apps/zcode-cli typecheck` 走的是 turbo，
但本机 `apps/zcode-cli/node_modules` 只装了 tsc/oxlint/oxfmt、没有 turbo，这条命令会以
`sh: turbo: command not found` 失败（环境问题，不是代码问题）。改到 CLI 代码时直接跑包内脚本：

```bash
# 以改动所在的包为例（bootstrap）
cd apps/zcode-cli/packages/bootstrap
../../node_modules/.bin/tsc --noEmit      # 应通过
../../node_modules/.bin/oxlint src        # 既有基线：20 errors / 22 warnings
#   20 个 error 全是上游文件的 eslint(max-lines)，见 v4-gateway / bundled-plugins 等；
#   判定标准同 ③：只要报错文件不是自己改的就没引入回归。
```

## 七、历史合并记录（追加式）

> 每合并一次上游，在下面追加一条：上游提交号与版本、冲突清单及处理方式、上游带来的新依赖
> （需 `pnpm install`）、以及本次复核出的异常。**不要**把当下的定制状态写在这里 —— 那属于第二节。

### 2026-09-25 上游 v3.14.0 → v3.14.3

上游提交：`29628c9 feat: update v3.14.3`（283 文件，+30342/−1768）。

**冲突 2 处，处理方式：**

| 文件                                                           | 冲突内容                                                                                                   | 处理                                                                                                                                       |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `package.json`                                                 | 上游把根版本改成 `3.14.3`                                                                                  | 保留本地版本号（合并时 `1.0.0`，合并后按 semver 升为 `1.1.0`）：fork 版本独立演进，`publish-github-release.mjs` 按根版本号校验 Release tag |
| `apps/zcode-cli/packages/contracts/src/tools/save-workflow.ts` | 上游精简了 `scope` 字段的 `.describe()` 文案，本地那行带 `~/.zcodex/workflows`（2.2 规则要求的路径字面量） | 取上游的简写，把 `~/.zcodex/workflows` 写回该行                                                                                            |

**上游新增内容（直接采用，无本地定制）：**

- Bot 接入：`packages/services/src/bots/**`（Feishu / Telegram / 微信 / Webhook）、
  `packages/ui/src/BotsDialog/**`、`packages/ui/src/botsUi.ts`、`packages/desktop/src/host/cronBotDelivery.ts`，
  以及 desktop / services 对 `@larksuiteoapi/node-sdk` 的依赖 → **合并后必须 `pnpm install`**。
- Bot 的存储走 `getAppConfigDir()`（`packages/services/src/bots/repo.ts` 等），因此自动落在
  `~/.zcodex/v2` 下，无需再改路径字面量。
- 桌面 main 的 Bot 远端 workspace 重连/状态 IPC handler（`packages/desktop/src/main/index.ts`）。

**注意点：**

1. 上游新文件**不跑 oxfmt**，合并后 `pnpm fmt:check` 的失败数会变多（本次 1 → 33，其中 31 个是
   上游新文件原样带入的 `bots/**`、`BotsDialog/**` 等）。**不要**为了 `fmt:check` 去格式化这些
   上游文件，否则每次合并都会在这些文件上产生冲突；只格式化本地改动的文件。判定方法见第六节 ③。
2. 上游改写 `packages/desktop/src/main/index.ts` 时，本地三项定制都保留：`ZCODE_PRODUCT_FLAVOR` 导入
   （第三节踩坑）、force-gate 启动调用保持删除、`initAutoUpdater({ ..., updateFeedSource })` 参数
   保持本地版本（不再有 `deviceMid` / `resolveEndpointOrigin`）。

**合并后自查结果：** 第六节两条 grep 干净（home 级拼接无残留 `.zcode`、应用名仍为 `ZCodex`）；
`pnpm typecheck` / `pnpm lint`（70 警告 0 错误）/ `pnpm architecture:check --changed` 通过。
`tsconfig.main.json` 类型错误 82 → 86、`tsconfig.renderer.json` 125 → 126，新增部分全部落在与上游
逐字节一致的文件里（上游自身的既有类型缺口），本地定制文件没有新增错误。

### 2026-10-12 上游 v3.14.3 → v3.15.1

上游提交：`aac4755 feat: update to v3.15.1`（11736 文件，+1942918/−25090；含上游首次开放的
内置插件源码、vitest 测试套件与 dev-docs / e2e-report 等新工作区）。

**冲突 36 处，全部落在本文档预测范围内**（这是对文档健壮性的一次实测：没有一处是文档没提到的）。
处理方式与逐条裁决见合并提交 `147ce14b` 的说明；要点：

| 类别                 | 文件                                                                                                                                                     | 处理                                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 纯字面量改名         | 17 个（`paths.ts`、`rootsResolver.ts`、`mcpUserDirectory`、`zcodeAgent`、`subagents`、`installer.nsh`、i18n locales、`builtinSkillI18n`、`SKILL.md` 等） | 取上游版本后重新施加 `.zcode`→`.zcodex` / `ZCode`→`ZCodex`                                                                        |
| 结构性               | `autoUpdater.ts`                                                                                                                                         | 保留 GitHub Release 与手动安装；采纳上游 stale-ready 守卫、下载失败复查、`downloadAvailableUpdate` 导出                           |
| 结构性               | `main/index.ts`                                                                                                                                          | 保留 `applyAppIcon` 条件与 force-gate 移除；采纳上游 tray 改名与能力探测                                                          |
| 结构性               | `manifestUpdateProvider.ts`（上游改 / 本地删）、`services/device/deviceMid.ts`（上游删 / 本地改）                                                        | 前者保留删除，后者接受删除（逻辑重构进 CLI adapters）                                                                             |
| 结构性               | `services/node.ts`                                                                                                                                       | CUA helper 候选路径改由上游 `resolveStandaloneStatusLaunchCandidates` 提供（开源构建占位返回空），本地在该处的 `.zcodex` 随之消失 |
| 结构性               | `official-plugin-definitions.ts`                                                                                                                         | 保住 zcode-guide 的 `version: 0.3.0` 与 6 条 `requiredSeedPaths`，采纳上游 `export`                                               |
| 结构性               | `WorkspaceHelpMenuButton.tsx`                                                                                                                            | 保留本地精简；采纳上游新增的「导出日志」，不显示上游新增的「报告安全问题」                                                        |
| 结构性               | `WorkspaceShellLayout` / `App.tsx` / `ModelProviderSection` / `WorkspaceSidebar*`                                                                        | 保留本地改动，采纳上游新增（手机远控壳、营销导航、`webRemoteControlFeatureEnabled` 等）                                           |
| 结构性               | `package.json` / `knip.json` / `.gitignore` / `NOTICE.md`                                                                                                | 保留本地（fork 版本号、机器产物忽略、更新流程描述），采纳上游新增条目（vendor 排除项已于 2026-10-12 随载荷机制删除）              |
| 上游新增源码里的路径 | 22 个文件、205 处 `.zcode`                                                                                                                               | 按 2.2 规则改名（含上游新增的 `wdio.conf.ts` E2E 配置）；`*-plugin/` 官方载荷文档与 `docs/` 设计文档按 2.2.2 保持原样             |

**上游带来的新依赖（`pnpm install` 已在 2026-10-12 完成）**：`vitest`（4.1.4）、
`@modelcontextprotocol/ext-apps`、`lottie-web`、`elkjs`、`@wdio/electron-types`、`@wdio/globals`、
`mocha`、`oxfmt` 0.41.0。装好后的实测基线：`pnpm typecheck` **exit 0**（装之前是 39 处 TS2307 噪音）、
fmt 全仓 **2486 个文件**「不干净」（与本地改动集交集 27 个，同名比对后**本地引入 0 个**）、
`pnpm test:unit` **89 个文件失败 / 1841 通过 / 454 个失败用例**（归因见第三节）。

**本次复核出的异常（已写入第三节）**：全仓 2486 个文件不符合 oxfmt 口径（`fmt:check` 不是门禁，
且**不能**用写模式跑）；上游 vitest 会收集我们的 `node:test` 文件（**已转 vitest**）；
上游测试大量断言上游字面量，在本 fork 必然有一批红（89 个文件，归因见第三节）；
`pnpm typecheck` 清单变长需要新依赖；解冲突时踩到「hunk 拼接出重复声明」「上游新代码消费了我们
删掉的 state 字段」「忘了带上游新增的 export / 改名」三类错。
（**更正**：本次记录初稿曾写「`pnpm fmt:check` 是 `oxfmt --check || oxfmt`、会格式化全仓并返回成功」，
2026-10-12 复核确认脚本一直是 `oxfmt --check`、只读不写——那条结论是错的，已从第三节删掉。）

**上游开源内置插件源码，2.6 的入库载荷整体失效（当天已按用户决定删除）**：v3.15.1 把 12 个插件的
源码全部随仓库发布，`stageVendoredOfficialPlugins` 对每个 vendor 目录都走「源码优先」分支，
实测 `staged: []` / `skipped: 14`。dev 与打包链各自都不依赖它（dev 走
`apps/zcode-cli/packages/cli/dist/zcode.cjs` 入口 + 定义表 `../../<name>-plugin` 候选从源码 seed；
打包链由 `prepare-agent-node-bundle.mjs` 的 `stageOfficialPlugins()` 按源码 stage）。
即：**本地定制没有丢功能，但 61MB 载荷与相关排除配置已成为死重量**，按 2.6 的删除清单
已整体删除（2026-10-12，用户决定；连带消除官方预编译资产的对外分发许可风险）。

**同批的用户可见路径修正**：插件源码开源后顺手把**用户可见的配置路径**改成本 fork 的 `.zcodex`
（zcode-guide 6 篇技能共 70 处、skill-creator、`zcode-cua-plugin/scripts/sync-cache.mjs`、
ios/android 模拟器 README、`bundled-skills` README 与 dynamic-workflows 示例、
`dynamic-workflow/docs/execution-engine.md`），并把 `restore-legacy-sessions` 的**目的地**默认值
（`--task-index` / `--cli-db`）改为 `.zcodex`（来源仍保持 `~/.zcode`，那是历史遗留数据）。
上游测试与 `apps/zcode-cli/docs/**` 一律不动——它们断言/描述的是上游行为。

**合并后自查结果（依赖装齐后的最终口径，2026-10-12）**：第六节两条 grep 干净；
`pnpm typecheck` exit 0；`pnpm lint` 62 警告 0 错误；`pnpm architecture:check --changed` 0 违规；
主进程 `tsconfig.main.json` 86 → **84**、渲染进程 125/126 → **154**（装依赖后比合并当天的 92/161 又降了
8/7 个，新增部分逐行比对确认全部落在**上游逐字代码**里）；自有单测 21 个在 vitest 下全过；
`pnpm test:unit` 89 个文件失败，全部可归因到上游字面量或我们有意删改的功能。

### 2026-10-14 v3.15.1 合并补记：i18n key 静默丢失的定位与恢复

**现象**：模型设置 → DeepSeek 供应商的余量区块直接显示
`settings.modelProvider.providerBalance.title` / `.query` / `.idle` 三个 raw id（功能正常，文案缺失）。

**根因**：合并提交 `147ce14b` 按「纯字面量改名 → 取上游版本 + 重施改名」处理
`packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`，整取上游即删掉 fork 独有的 key；两张表是
`Record<string, string>`，`typecheck` / `lint` / 架构检查 / 单测都查不出，只在界面上可见（详见第三节）。

**范围与处理**：丢失 31 条 = **25 条 fork 新增**（余量面板 12 + 手动更新链路 9 + `desktopMenu.help.*` 3 +
`emptyGuide`）**已按合并前原文整块恢复**（含多行值，插入位置沿用合并前的分组位置）+ **6 条上游
v3.15.1 自己删除的**（5 条 `chat.*` 上限文案 + `providerBusiness.3007`，后者被上游搬进
`request-security-edition/messages.ts`；一律不恢复）。同时更正 2.9 的「13 条」为 11 条。

**新增工具**：`scripts/check-i18n-locale-keys.mjs`（`pnpm i18n:check`）——① 代码引用 id 覆盖检查、
② `--baseline <rev>` 的 key 集合比对；已挂进第六节 ⑦，并在第五节决策表加了一行。

**验证（2026-10-14 实测）**：`pnpm typecheck` exit 0（期间靠它抓出恢复时留下的 `TS2783` 重复 key 与
`TS1005` 孤儿值行各一次）；`pnpm lint` 62 警告 / 0 错误；`pnpm architecture:check --changed` 0 违规；
4 个自有测试文件 21 用例全过；`pnpm i18n:check` ① 2786 个 id 全部可解析、② 只剩上述已知项；
两个 locale 文件与 HEAD 版本的 `oxfmt --check` 结论逐行一致（en-US 的 6 处格式差异是上游继承，
不是本次引入——判定用**仓库内同目录副本**，别用 /tmp，见第三节）。

### 2026-10-20 上游 v3.15.1 → v3.16.1

上游提交：`0a1fc56 chore: sync ZCode source`（4502 文件，+356395/−121976；`package.json` 3.16.1）。

**冲突 26 处，处理方式：**

| 类别      | 文件                                                                                                                                  | 处理                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 删除/修改 | `manifestUpdateProvider.ts`（本地删 / 上游改）、`WindowsTopLeftLogo.tsx`（本地删 / 上游改）                                           | 均保留删除（2.3.1、2.5）                                                                                                       |
| 删除/修改 | `WorkspaceSidebar/WorkspaceSidebarCollapsedRail.tsx`（上游删 / 本地改）                                                               | 接受上游删除（旧侧栏被 `project-sidebar` 取代）                                                                                |
| 结构性    | `WorkspaceSidebar.tsx`                                                                                                                | 采用上游 re-export；本地「移除升级入口」迁移到 `project-sidebar/index.tsx`（2.3.8）                                            |
| 结构性    | `autoUpdater.ts`                                                                                                                      | 保留 GitHub Release feed 与手动安装；采纳上游 `quitAndInstall` 并发守卫、`publishDownloadedUpdate`、通道锁                     |
| 结构性    | `WorkspaceShellLayout.tsx` / `DesktopTopOverlay.tsx`                                                                                  | 采用上游新结构；去掉 `appLogoUrl` 传递链、Windows 恒显折叠图标、窗口标题 `ZCodex /`（2.3.2、2.3.3）                            |
| 结构性    | `SettingsPage.tsx`                                                                                                                    | 采纳上游非桌面端 `remoteDevices` 重定向；继续移除升级入口与 Windows logo（2.3.1、2.3.8）                                       |
| 结构性    | `WorkspaceHelpMenuButton.tsx`                                                                                                         | 保留本地精简菜单；采纳上游 `@zcode/shared/test-ids` 新路径                                                                     |
| 结构性    | `WorkspaceSidebarFooterUsageSummary.tsx`                                                                                              | 保留本地无升级入口版本；采纳上游 `SidebarNativeTooltip` 与 test-ids 导入                                                       |
| 结构性    | `V4ComposerToolbar.tsx`                                                                                                               | 保留余量查询段与「触发器只显示模型名」；采纳上游 team products / `composerOptions`                                             |
| 结构性    | `web/src/main.tsx`                                                                                                                    | 采用上游 `WebRemoteControlEntry` 重构；重新施加品牌文案；保留两个手动更新 stub                                                 |
| 结构性    | `shared/platform.ts`                                                                                                                  | 合并双方：保留两个手动安装方法，采纳 `getInstalledEditors(filePath?)`                                                          |
| 字面量    | `settingService`、`wdio.conf`、`remoteAssetPreflight`、`zcodeTaskServiceAdapter`、`remoteWorkspaceServiceCollection`、分享页、i18n 等 | 取上游后重新施加 `.zcodex` / `ZCodex`；`remoteWorkspaceServiceCollection` 接受上游 R3 重构（`usageStatsService` 由连接侧透传） |
| 文档/配置 | `package.json`、两个 README                                                                                                           | 保留 fork 版本号与 `verify:pre-push` 口径（2.11）；采纳上游新增脚本与 README 简化                                              |
| 测试      | `subagentsSection.test.ts`                                                                                                            | 采纳上游简化断言，期望值改回显示名 `GPT 5.4`（2.10）                                                                           |

**上游新增源码里的路径**：Source Server / 项目存储迁移 / office-runtime 等新文件的 `.zcode`
字面量（32 处、15 个文件）按 2.2 统一改为 `.zcodex`，包括 `~/.zcodex/server`、
`~/.zcodex/cli/...`、`<项目>/.zcodex/document-imports` 与迁移 SQL 的 GLOB。

**i18n**：按 hunk 取上游措辞后统一重施品牌；从基线恢复被上游删掉但代码仍在引用的
`taskList.noArchivedTasks`、`workspaceSidebar.addProject`。基线比对丢的 105 条全部是上游
`project-sidebar` 重构删除的旧 key（`workspaceSidebar.*` / `taskList.*` / `remote.*` wizard /
`webRemoteControl.mobileHome.*`），代码中已无引用，不恢复。`scripts/check-i18n-locale-keys.mjs`
新增排除 `packages/desktop/scripts/mcp-apps-host-fixture/**`：那里的 `id: "layer.new.layer"`
是 Gen UI 的 `command_run` 协议 id，不是 UI 文案。

**上游带来的新依赖**：`pnpm install` 已执行（新增 169 个包，含 workspace 依赖 `@zcode/zcode-cua`）。

**合并后自查**：`pnpm typecheck` exit 0；`pnpm lint` 96 warnings / 0 errors；`pnpm architecture:check --changed`
0 违规；`pnpm i18n:check` 2966 个 id 全部可解析；自有/受影响 11 个测试文件 116 用例全过；
`tsconfig.renderer.json` 既有缺口 154 → 155（新增 1 个落在上游新代码）。

### 2026-10-20 上游 v3.16.1 → v3.16.2

上游提交：`3c5b2276 chore: sync ZCode source`（263 文件，+10549/−4087；`package.json` 3.16.2）。

**冲突 2 处，均为追加型，直接取并集：**

| 文件                       | 冲突                                                      | 处理                                                        |
| -------------------------- | --------------------------------------------------------- | ----------------------------------------------------------- |
| `package.json`             | 上游 `name: zcode` / `version: 3.16.2`                    | 保留 fork `name: zcodex` / `version: 1.4.0`                 |
| `architecture-policy.yaml` | 本 fork 的 Source Server 例外与上游新增例外在同一位置追加 | 两条例外都保留；上游新增 `side-pane-full-view` managed 模块 |

**上游主要内容：**

- **Side Pane 完整视图**：新 managed 模块 `packages/ui/src/side-pane-full-view/`，新增
  `toggleSidePaneFullView` 快捷键（`CmdOrCtrl+Shift+f`）与桌面对话面板全宽布局；替换了
  `taskList.openInSplitPane`、`v4Pane.split*` 5 个旧 i18n key（旧 key 代码中已无引用）。
- **Bash 执行链路**：直连执行、Bash 临时输出目录、后台任务关闭/生命周期接管
  （`execution-adapter-types.ts`、`node-execution-adapter-{run,lifecycle}.ts` 与 shutdown 测试）。
- **Workflow 并发治理**：不可重试的 Stop 集（配额、认证等）只终结尝试、不再进入冷却，
  避免额度重置后子代理全部卡在闸门。
- **插件市场**：可恢复条目保留 `componentTypes`，卸载后仍归入「UI 插件」；默认市场登记改到写锁内。
- **项目存储**：新增 `0007_initial_workspace_order` 迁移；本机桌面与 Source Server 共用
  `tasks-index` 时每次启动幂等补齐当前 owner 的 host 行。
- **Task facts**：冷恢复只清理被标记为 subagent/workflow/selection-side-chat 的隐藏索引。
- **桌面**：Windows 托盘与任务栏未读红点改为 1x(16px)/2x(32px) 原生合成，避免 Shell 缩放发糊。
- 文档（README 版本行、DESIGN.md 完整视图例外）与第三方清单同步。

**合并后自查：** `pnpm typecheck` exit 0；`pnpm lint` 96 warnings / 0 errors；
`pnpm architecture:check --changed` 0 违规；`pnpm test:architecture` 36 passed；
`pnpm i18n:check -- --baseline afb5ad55` ① 全部可解析，② 仅上述 5 条上游删除 key；
自有/受影响 8 个测试文件 54 用例全过。zcode-guide 的 6 条 `requiredSeedPaths` 与 `0.3.0`
版本经自动合并后保持完整。

### 2026-10-30 上游 v3.16.2 → v3.17.1

上游提交：`a60ba6a7 chore: sync ZCode source`（5231 文件，+216552/−611504；根 `package.json` 3.17.1；
Electron 44.7.0 / electron-builder 26.17.0 / electron-updater 6.8.10；新增 `docs/remote/data-sync.md`
等一批设计文档）。

**冲突 29 处，处理方式：**

| 类别       | 文件                                                                                                                                                                                                           | 处理                                                                                                                                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 版本/脚本  | `package.json`                                                                                                                                                                                                 | 保留 fork `zcodex` 名称与版本号（本轮升 1.5.0）；上下游删除 `test`/`test:unit`/`test:coverage` 等 App 单测入口，删除 coverage 依赖；`verify:pre-push` 先保留 fork 精简版，后按 2.11 改回上游完整门禁 |
| 测试配置   | `vitest.config.ts`                                                                                                                                                                                             | 采用上游 `engineering` + `zcode-cua` 两个项目；删除 fork 的 `unit` / `fork-isolated` 项目与 TODO 通配符                                                                                              |
| i18n       | `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`                                                                                                                                                                | 取上游后按 `--baseline ab519c43` 补回 28 条 fork 独有 key；上游删除的 86 条旧 key 不恢复                                                                                                             |
| 自动更新   | `packages/desktop/src/main/autoUpdater.ts`                                                                                                                                                                     | 保留 GitHub Release feed、手动安装与 `installCapability`；**不采用**上游 Windows Authenticode 强制校验（2.5）；其余上游并发/锁改动照常采纳                                                           |
| 菜单       | `packages/ui/src/WorkspaceHelpMenuButton.tsx`                                                                                                                                                                  | 保留本地精简菜单；采纳上游新增「复制设备 ID」；继续隐藏产品文档/社群/问题上报/提需求/报告安全问题                                                                                                    |
| 模型触发器 | `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`                                                                                                                                                            | 合并上游 `sessionConfigPending` 空标签与 fork 的 `triggerLabelPrefix`/`triggerLabelValue`（2.3.6）                                                                                                   |
| Web 平台   | `packages/web/src/main.tsx`、`packages/web/src/platform/index.ts`                                                                                                                                              | 采用上游把 `createWebPlatform` 移到 `platform/index.ts` 的结构；在 new stub 补回 `openDownloadedUpdateInstaller` / `installDownloadedUpdateInstaller`；品牌文案保留                                  |
| 设置       | `packages/ui/src/settings/HooksSection.tsx`                                                                                                                                                                    | 采用上游移除 `settingsSourceServerId` 条件的版本（fork 此前只改过注释里的 `.zcodex`）                                                                                                                |
| 字面量     | `pluginSyncService`、`settingService`、`skillSyncService`、`zcodeAgent`、`mcpUserDirectory`、`wdio.conf`、`cli.ts`、`agent.ts`、`NOTICE.md`、`test-installer-nsh-smoke.mjs`、`windowsInstallerCompile.test.ts` | 取上游后重施 `.zcodex` / `ZCodex`；NSIS 保留 fork 的 `-INPUTCHARSET UTF8` 与中文注释（上游为 `/INPUTCHARSET`）；NOTICE 保留 fork 的 GitHub Release 更新描述                                          |
| 新增文件   | `packages/ui/src/onboarding/OnboardingWelcomeView.tsx`                                                                                                                                                         | 上游删除，接受删除；欢迎页品牌由 `WelcomeScreen.tsx` 的 `aria-label="ZCodex"` 承担                                                                                                                   |
| 退役单测   | 15 个 modify/delete 业务测试与 3 个 `contract.test.ts`                                                                                                                                                         | 按上游 App 单测退役策略删除，不注册进工程清单（2.11）                                                                                                                                                |

**上游新增源码里的路径**：data-sync、file-open-apps、`paths.ts`、`setting.ts`、prompt-trajectory 等
36 处用户级 `.zcode` 路径/文案统一改成 `.zcodex`（含 en-US/zh-CN locale 里的 `~/.zcodex/server`、
`~/.zcodex/plugins`、`~/.zcodex/AGENTS.md` 等用户可见路径）；`HighspeedShareNoticeCard` 的
`aria-label="ZCode"` 一并改为 `ZCodex`。第六节自查命令复跑为 0 行。

**上游主要新功能：**

- **跨设备数据同步**：新增 `packages/{services,ui}/src/data-sync`，同步技能、MCP、inline 插件、
  市场插件、子智能体、命令与钩子；设置页 Scope 按设备分组（`settings-scope`），新增
  `provider-provisioning-status`（只读状态 + 重试）；删除旧的
  `RemotePluginSyncDialog` / `RemoteMcpSyncDialog` / `RemoteSkillSyncDialog` 与 `SettingsMachine`。
- **文件菜单**：`packages/desktop/src/main/file-open-apps` + `packages/ui/src/file-menu`，
  按平台枚举系统关联应用、打开方式子菜单、另存为/复制原始副本。
- **图片预览编辑器**：`packages/ui/src/image-preview-editor`，缩放/标注/擦除，导出自然尺寸 PNG
  并交回 Composer。
- **MCP Node fallback**：机器没有 Node 时，stdio MCP 的 `node`/`npm`/`npx` 回退到 Electron 内置
  Node 与随包 npm（用户自己的 Node 优先）。
- **官方命令端点**：官方插件里的 `zcode-site` 通过 session 级本地端点调用 ZCode API，
  JWT 不进入命令环境变量。
- **会话能力 Header**：所有模型请求发送 `x-zcode-session-features`，按会话累积
  compact/rewind/browser_use 等标签。
- **本地 TTFT 遥测**与 conversation telemetry 重构（共享 engine、消息遥测）。
- **项目存储**：`project-storage`（项目仓库、默认 workspace、legacy tasks 迁移、purge）与
  `window-project-directory`。
- **CLI/Agent**：session runtime lifecycle（unloaded/starting/ready/stopping/faulted）、
  node_repl 调用账本、rewind/compact 与 turn steering 更新、dynamic workflow 配额恢复。
- **桌面/构建**：Electron 44.7.0、electron-builder 26.17.0、electron-updater 6.8.10；
  Windows 托盘/任务栏未读红点原生合成（3.16.2 已带，本轮延续）。
- **测试体系**：App 业务单测整体退役，改为显式清单工程测试（2.11）。

**上游带来的新依赖**：`pnpm install` 已执行（lockfile +2977/−632）；上游删除了 App 单测专用的
`@vitest/coverage-v8`、`@testing-library/*`、`jsdom` 等依赖，fork 不再补回。

**合并后自查**：`pnpm typecheck` exit 0；`pnpm lint` 83 warnings / 0 errors；
`pnpm db:schema:check` 8 passed；`pnpm test:architecture` 50 passed / 1 skipped；
`pnpm architecture:check --changed` 0 违规；`pnpm i18n:check` ① 3054 个 id 全部可解析、
② 相对 ab519c43 只剩 86 条上游删除 key；`tsconfig.main.json` **0 errors**、
`tsconfig.renderer.json` 154（与上轮一致）；第六节 ① grep 0 行。
未执行桌面 E2E（本机无 Chromium，环境受限）；工程测试未跑全量，按 `test:engineering` 入口随时可补。

### 2026-11-11 上游 v3.17.1 → v3.17.2（补记）

上游提交：`a9fe401e chore: sync ZCode source v3.17.2`（202 文件，+9634/−1471）。

**冲突 1 处**：`package.json` — 保留 fork `zcodex` / `1.5.1`，采纳上游代码与文档。
合并提交 `d413b31b`；当时验证：`pnpm typecheck` 通过、`pnpm lint` 0 error（84 warnings）、
`architecture:check` 0 违规。**本次补记，因为当时漏写第七节。**

### 2026-11-11 上游 v3.17.2 → v3.18.0

上游提交：`b95ebaff chore: sync ZCode source v3.18.0`（5099 文件，+429348/−44745；根 `package.json` 3.18.0）。
这是功能大版本：插件扩展宿主（extension host，§17 授权/审计/视图）、design 内置插件与
`packages/design-runtime`、`packages/session-control`、`packages/plugin-api`、系统凭据加密
（`credential-security`）、受管 worktree、界面语言扩到 5 种（新增 ja-JP / ko-KR / ru-RU）、
语音输入、分享管理页、浏览器设备预设等。

**冲突 32 处（31 content + 1 modify/delete），处理方式：**

| 类别          | 文件                                                                                                                                                                                                                                                                                  | 处理                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 版本/配置     | `package.json`、`.gitattributes`                                                                                                                                                                                                                                                      | 保留 fork `zcodex` / 1.5.3；`.gitattributes` 取并集（fork 的 `dist-types` LF + 上游 design-plugin 的 LF/vendored 规则）                                                                            |
| modify/delete | `packages/desktop/src/main/manifestUpdateProvider.ts`（本地删 / 上游改）                                                                                                                                                                                                              | 继续删除（2.5）                                                                                                                                                                                    |
| 自动更新      | `packages/desktop/src/main/autoUpdater.ts`、`main/index.ts`                                                                                                                                                                                                                           | 保留 `applyGitHubReleaseUpdateFeed` 与手动安装 IPC；**不接受**上游 manifest provider 与 `deviceMid` / `resolveEndpointOrigin` / `resolveZcodeJwtToken` 注入；启动 force-gate 调用保持删除（2.4.1） |
| 更新窗口      | `packages/ui/src/UpdateStatusDialog.tsx`                                                                                                                                                                                                                                              | 保留手动安装/更新说明分支；采纳上游「下载中也可后台下载」按钮（`updateDialog.backgroundDownload`）                                                                                                 |
| 模型设置      | `packages/ui/src/settings/ModelProviderSection.tsx`                                                                                                                                                                                                                                   | 保留 fork 的「未连接隐藏 + 主动展开」（2.3.5）；**连接判定继续用 `accountState.availability`，不要用上游 family/availableFamilies**（2026-11-12 回归：会重新常驻 BigModel / Start Plan）           |
| 设置页        | `packages/ui/src/SettingsPage.tsx`                                                                                                                                                                                                                                                    | 合并：采纳上游 compact-web 布局，保留 Windows 顶部占位 `h-0`（2.3.2）                                                                                                                              |
| 欢迎/侧栏     | `packages/ui/src/WelcomeScreen.tsx`、`WorkspaceSidebarFooter.tsx`、`WorkspaceHeaderSections.tsx`                                                                                                                                                                                      | 保留 `ZCodex` aria-label、无邀请/升级入口（2.3.8、2.3.9）、任务菜单无反馈入口（2.3.10）；采纳上游图标改名与移除 confirmDialog 的归档确认                                                           |
| 应用外壳      | `packages/ui/src/App.tsx`                                                                                                                                                                                                                                                             | 采纳上游 `ExtensionViewsProvider` 包装与新 props；继续不传 `appLogoUrl`（2.3.3）                                                                                                                   |
| 字面量        | `adapters/context`、android-emulator README、`desktopFinder/WindowsOpenFolder`、`desktopHostProcess`、`preload`、`renderer/main`、`wdio.conf`、`remote/connect`、`usageStatsService`、`zcodeTaskServiceAdapter`、`shared/channels`、`shared/platform`、web `main`/`authLocale`/分享页 | 取上游后重新施加 `.zcodex` / `ZCodex`；Finder/右键菜单采纳上游类型收窄，只保留中文「在ZCodex中打开」                                                                                               |
| 分享页        | `packages/web/src/share/ConversationShareLandingPage.tsx`                                                                                                                                                                                                                             | 上游改成 `ShareBrandMark`（ZCODE 字标 SVG），fork 继续用 `ZCodex` 文本，不引入 upstream wordmark                                                                                                   |
| i18n          | `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`                                                                                                                                                                                                                                       | 按 hunk 取上游新措辞后重施品牌；删除上游已删除或搬家的旧 key（41 条），移除 fork 在 v3.17.1 补回、上游 v3.18 重新提供的 `taskList.noArchivedTasks` / `workspaceSidebar.addProject` 重复项          |
| 文档/测试     | `docs/desktop/windows-installer-overhaul-spec.md`、`help-menu-about.test.ts`                                                                                                                                                                                                          | 文档取并集（保留 SHORTCUT-002 / DISPLAY-001 + 上游 RECOVERY-\*）；E2E 采纳上游 `pinE2ELocale` 并保留 fork 辅助窗口居中用例                                                                         |

**上游新增语言包（ja-JP / ko-KR / ru-RU）**：各约 140 处 `ZCode` 与 6 处 `.zcode` 用户路径，
已按 2.7 统一改为 `ZCodex` / `.zcodex`；替换**只动值不动 key**（本次误伤 3 个 key，已还原，见第三节）。
zh-CN / en-US 中上游新增的 15 处 `ZCode` 文案同样已改。

**上游新增源码里的数据路径**：`desktopApplicationLocaleBootstrap`、managed-worktree、extension-host
授权/审计、server-cli credentials、自动更新 smoke 与 MCP fixture 共 6 类路径按 2.2 改为 `.zcodex`；
第六节 ① grep 复查只剩上游测试夹具（已一并修改）。`apps/zcode-cli/docs/**` 与官方插件源码保持上游原样。

**上游带来的新依赖**：`pnpm install` 已执行（新增 workspace 包 `@zcode/session-control`、
`@zcode/plugin-api`、`@zcode/design-runtime`，以及 `@radix-ui/react-menu@2.1.16` patch）。
`typecheck` 清单新增 `packages/design-runtime`、`packages/desktop/tsconfig.renderer-services.json`、
`packages/plugin-api`；`lint` 追加 `session-control-boundary.mjs`，`test:architecture` 追加
`react-hooks-lint` 与 `session-control-boundary` 用例。

**合并后自查（2026-11-11 实测）**：`pnpm typecheck` exit 0；`pnpm lint` 540 warnings / 0 errors；
`pnpm db:schema:check` 8 passed；`pnpm test:architecture` 60 passed / 1 skipped；
`pnpm architecture:check --changed` 0 违规；`pnpm i18n:check` ① 3201 个 id 全部可解析、
② 相对 bf72f49e 仅 41 条上游删除 key、②b 无品牌值被覆盖；`tsconfig.renderer.json` 169（上游新增
`window.zcode` 调用点，全部为既有缺口类别）；Gen UI 资源哈希用例通过；第六节 ①/② grep 干净。
未执行桌面 E2E（本机无 Chromium，环境受限）；未跑全量工程测试。

**基线注意**：v3.18.0 后 `packages/ui/src/i18n/locales` 有 5 个文件，任何「全仓 ZCode 替换」都要
先排除注释与 key；`packages/desktop/scripts/mcp-apps-host-fixture` 等上游脚本里的路径已随本次改名，
上游下次更新同文件时优先取上游再重施 `.zcodex`。

### 2026-11-13 上游 v3.18.0 → v3.18.1

上游提交：`c5904686 chore: sync ZCode source v3.18.1`（111 文件，+3906/−528；根 `package.json` 3.18.1）。
补丁版同步：Windows 安装器旧进程清理、macOS 字体平滑开关、语音输入麦克风权限引导、
CLI memory diagnostics、更新窗口与安装器若干修复。

**冲突 6 处，处理方式：**

| 类别     | 文件                                                                                                                                    | 处理                                                                                                                                               |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 配置     | `.gitignore`                                                                                                                            | 取并集（fork 的项目级机器产物 + 上游 `packages/desktop/build/generated/`）                                                                         |
| 版本     | `package.json`                                                                                                                          | 保留 fork `zcodex` / `1.6.0`（本轮未随合并升版本；发版时按 patch 升 1.6.1）                                                                        |
| 打包     | `packages/desktop/electron-builder.config.js`                                                                                           | 两个函数都保留：fork 的 DMG 隐藏文件钉位（`pinDmgHiddenFilePositions`）与上游的 installer process helper define；各自在 beforePack/afterPack 调用  |
| 设置页   | `packages/ui/src/settingsCodePreview.tsx`                                                                                               | 两行设置项并列：fork 的 Windows 窗口效果 + 上游 macOS 字体平滑；props 解构取并集                                                                   |
| i18n     | `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`                                                                                         | 接受上游删除 `voiceInput.error.permissionDenied.mac/windows`（代码已无引用），新增 `voiceInput.permission.*` 按 2.7 重施 `ZCodex`                  |
| 自动合并 | 其余 26 个双方都改过的文件（`App.tsx`、`SettingsPage.tsx`、`installer.nsh`、`exportLogs.ts`、`channels.ts`、`platform.ts`、preload 等） | 逐项复核本地定制：`appLogoUrl` 传递链、Windows `h-0`、升级入口移除、手动更新 IPC、`ZCODE_PRODUCT_FLAVOR`、applyAppIcon 条件、force-gate 删除均保持 |

**上游新增数据路径（按 2.2 改名）**：memory diagnostics 的写入端
`apps/zcode-cli/packages/adapters/src/memory-diagnostics/index.ts`、读取端
`packages/services/src/feedback/compactLogArchive.ts` 与 `packages/desktop/src/main/exportLogs.ts`
（同一目录 + 归档前缀）共 5 处 `.zcode` → `.zcodex`；第六节 ① grep 复查 0 行。

**上游新增用户可见文案**：`voiceInput.permission.*`（zh/en 各 8 条）与安装器
「请关闭 ZCodex 后重试」提示统一为 `ZCodex`；ja/ko/ru 仅新增字体平滑文案，无品牌字样。

**上游带来的新依赖**：无（`pnpm-lock.yaml` 未变，无需 `pnpm install`；上游只动了 npm 的
`package-lock.json` 与 CLI adapters 的 `./memory-diagnostics` 子路径导出）。

**合并后自查（2026-11-13 实测）**：`pnpm typecheck` exit 0；`pnpm lint` 539 warnings / 0 errors；
`pnpm db:schema:check` 8 passed；`pnpm test:architecture` 61 passed；`pnpm architecture:check --changed`
0 违规；`pnpm i18n:check -- --baseline f792f962` ① 3207 个 id 全部可解析、② 仅 2 条上游删除 key、
②b 无品牌值被覆盖；`tsconfig.main.json` 0 errors；`tsconfig.renderer.json` 169 → 171（新增 2 处均为
上游 `window.zcode.resetMicrophoneAccess` 调用点，属既有缺口类别）；`apps/zcode-cli/packages/adapters`
单独 `tsc --noEmit` 通过；工程测试 `nsis-install-section-patch`、`gen-ui-runtime-assets`、
`windowsInstallerCompile`（1 skipped）与新增 `node --test scripts/test/installer-process-helper.test.mjs`
（Windows 用例 skip）通过。未执行桌面 E2E（本机无 Chromium，环境受限）。

### 2026-11-14 上游 v3.18.1 → v3.18.2

上游提交：`fec97590 chore: sync ZCode source v3.18.2`（46 文件，+1971/−171；根 `package.json` 3.18.2）。
补丁版同步：国内未关联 BigModel 账号的 Start Plan 登录修复（共享登录渠道→Start 家族映射）、
切换数据存储路径时由 Main 登记凭据系统密钥（Linux 无 keyring 时启用私有文件密钥回退）、
PowerShell 命令与 E2E 环境调整。

**冲突 1 处**：`package.json` 版本字段。保留 fork `zcodex` / `1.6.1`（本轮不随合并升版本）。
其余 45 个双方都动过的文件自动合并；重点复核 `ModelProviderSection.tsx` /
`useModelProviderNavigation.ts`：上游新增的 `startPlanFamilyDomain` 只影响 coding plan 项判定，
本地「未连接隐藏智谱品牌入口」（2.3.5，`accountState.availability` 判据）与「Start 跟随品牌入口
可见性注入」均保持，未被上游语义覆盖。

**本地适配**：`packages/desktop/src/main/desktopHostProcess.ts` 新代码按上游布局推导
`{目标根}/.zcode/v2/credentials.json`，本 fork 数据根是 `.zcodex`（2.2），已改为 `.zcodex`；
对应 E2E `system-credential-data-root.test.ts` 的自定义根断言同步改名。若沿用 `.zcode`，
切换数据根后系统密钥会登记到不存在的目标路径，上游修复在本 fork 失效。

**上游新增数据路径**：见 2.2「v3.18.2 新增的上游数据路径」。

**上游新增用户可见文案**：无（本轮 locale 文件未变、无新增 i18n id）。

**上游带来的新依赖**：无（`pnpm-lock.yaml` 未变，无需 `pnpm install`；上游只动了 npm 的
`package-lock.json` 版本字段）。

**合并后自查（2026-11-14 实测）**：`pnpm typecheck` exit 0；`pnpm lint` 540 warnings / 0 errors
（与合并前基线同量级）；本轮未执行桌面 E2E（新增两个用例在 `manual-review/pending`，需要真实
系统钥匙串，本机无 Chromium 且非 macOS 原生环境）。

### 2026-11-24 上游 v3.18.2 → v4.0.0

上游提交：`a4b44451 chore: sync ZCode source v4.0.0`（2209 文件，+149753/−24801；根 `package.json` 4.0.0；
CLI adapters 的 zod 3 → zod 4.6.5）。

**冲突 12 处（全部 content），处理方式：**

| 类别      | 文件                                                                                                     | 处理                                                                                                                                                                                      |
| --------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 版本/配置 | `package.json`                                                                                           | 保留 fork `zcodex` / `1.6.2`；采纳上游 `imports` 预装工具子路径、`lint` 文档检查、`test:git-invocation` 与新依赖（`@zcode/shared`、`tar-stream`、`unbzip2-stream`、`yauzl`、`zod@4.6.5`） |
| 自动更新  | `packages/desktop/src/main/autoUpdater.ts`                                                               | 保留 GitHub Release feed、手动安装与菜单 `installDownloadedUpdate()`；**采纳**上游 Linux 包授权提示；Windows Authenticode 强制校验继续替换为本地说明注释（2.5）                           |
| 桌面启动  | `packages/desktop/src/main/index.ts`                                                                     | 保留 `if (!app.isPackaged) applyAppIcon(...)`；上游已把语言回退块前移，冲突处只留本地 Dock 图标判断；import 取并集补 `guardWindowNavigation`                                              |
| 帮助菜单  | `packages/ui/src/WorkspaceHelpMenuButton.tsx`                                                            | 保留本地精简菜单与 Web 不渲染门；采纳上游新增「预装工具」入口与 `PreinstalledToolsDialog`（2.3.7）                                                                                        |
| Web       | `packages/web/src/main.tsx`                                                                              | 采纳上游 `webAuthService.resolveCallbackReturnTo`，保留 `ZCodex` 页面标题                                                                                                                 |
| CLI 凭据  | `packages/zcode-server-cli/src/cli.ts`、`runtime/releaseManager.ts`                                      | 采纳上游共享库/自有库拆分（`prepareServerCredentialFile`、`layout.sharedCredentialsFile`）；`runtime/paths.ts` 的共享库路径按 2.2 改 `.zcodex`                                            |
| 字面量    | `wdio.conf.ts`、`android-emulator/README.md`、`shared/managed-worktree/CONTRACT.md`、`core/.../agent.ts` | 取上游内容后重施 `.zcodex`（E2E HOME 注释、插件缓存版本 0.1.3、受管 worktree 根、子代理定义路径）                                                                                         |
| 文档      | `docs/composer-model-thinking.md`                                                                        | 采纳上游 Popover 合并面板重写与验收记录，保留「模型名前显示 Provider logo」的本地描述                                                                                                     |

**上游主要内容：**

- **预装文档工具**：新增 `scripts/preinstalled-tools/**`（LibreOffice / Python / qpdf / pandoc / poppler
  的下载、校验、安装与调用脚本）、`packages/ui/src/preinstalled-tools/**` 与帮助菜单入口、
  Main 进程的预装工具进程管理（`preinstalledToolsProcess`、Windows entry shim）；文档类插件
  （documents / pdf / presentations / spreadsheets）改为使用预装工具，`docs/preinstalled-tools/**`
  与 `docs/issues/document-tool-preinstall/**` 记录完整方案。
- **CLI 浏览器持久登录态**：`adapters/src/browser/storage-state.ts` 读写
  `~/.zcodex/cli/browser-state.json`（Cookie/Origin 校验、BOM、权限位），`--no-browser-state` 可跳过。
- **Agent/CLI**：子代理 `alwaysBackground` 模式（工具描述随开关切换）、turn steering、
  Bash 工具 AST 权限语义、CUA 独立进程内 broker、MCP node fallback、draft 模型迁移、会话活动关闭确认。
- **桌面**：崩溃恢复对话框（5 语言）、Linux 包更新 sudo 授权提示、可执行文件打开确认、文件打开方式子菜单修复。
- **MCP/插件**：设置作用域重置、同名服务器优先级、开关持久化、热重载与 OAuth 隔离修复；
  workspace plugin dir trust；插件 UI 初始主题。
- **数据/工程**：config merge legacy 嵌套字段修复；Host 文件监听不再阻塞 RPC；E2E 隔离
  （仓库内 HOME、URL Source Server）；`pnpm lint` 增加文档工具检查脚本。
- **依赖**：zod 3 → 4.6.5（CLI adapters）、`tar-stream` / `unbzip2-stream` / `yauzl`（预装工具解包）、
  根 `@zcode/shared` devDependency、desktop `tar@7.5.13`；`pnpm install` 已执行。

**新增数据路径**见 2.2「v4.0.0 新增的上游数据路径」；**新增用户可见文案**见 2.7「v4.0.0 新增文案」。
**决策**：预装工具保持上游原样、依赖上游 CDN（见 2.13），本轮未做任何 fork 侧资源镜像或关闭开关。

**合并后自查（2026-11-24 实测）**：`pnpm typecheck` exit 0（`tsc -b` 链、`remote-main`、`zcode-cua`
三阶段均 0）；`pnpm lint` **539 warnings / 0 errors**；`pnpm db:schema:check` 通过；
`pnpm test:architecture` 61 个用例（60 pass / 1 skipped）；`pnpm architecture:check --changed` 0 违规；
`pnpm i18n:check -- --baseline a446c658` ① 3220 个 id 全部可解析，② zh/en 各 44 条均为上游 v4.0.0
删除的旧 key（`chat.statusPanel.*`、`chat.summaryPanel.*`、`chat.composer.backgroundWorks.tooltip*`，
代码中已无引用，不恢复），②b 无品牌值被覆盖；Gen UI 资源哈希用例通过；
`tsconfig.renderer.json` 171 → 175（新增 4 处均为上游新文件 `desktopBrowserPlatformBridge.ts` 的
`window.zcode` 调用，属既有缺口类别）；第六节 ①/② grep 干净。

**本轮额外修复**：合并把上游 E2E `settings-ui-polish.test.ts` 的 import 列表整体更新后，本地 UP-03
用例仍引用 `TID_SETTINGS_SECTION_NAV`，已补回该 import（由 `pnpm typecheck` 抓出）。属
「上游重写 import、本地新增用例仍在用」的一类冲突，后续合并上游 E2E 文件时注意同类残留。

**未执行**：桌面 E2E（本机无 Chromium，环境受限）；全量工程测试。环境噪音：本机 Node 24.18.0 与
`mise.toml` 固定的 24.14.0 不一致，pnpm 报 `Unsupported engine` 警告，非代码问题。

**版本**：上游为功能大版本，按第八节第 4 条发版时应升 minor（`1.6.x` → `1.7.0`）；本轮只合并不升版本。

### 2026-12-08 上游 v4.0.0 → v4.2.0

上游提交：`82a618d4 chore: sync ZCode source v4.2.0`（1315 文件，+137589/−14688）。

**冲突 26 处（全部 content），处理方式：**

| 文件/组                                                                                                                  | 冲突内容                                                                                               | 处理                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`                                                                                                           | 上游改回 `zcode` / `4.2.0`                                                                             | 保留 `zcodex` / `1.7.2`；合并后依赖有更新，已执行 `pnpm install --frozen-lockfile`                                                                                    |
| `ui/src/i18n/locales/*`（5 个既有语言包）                                                                                | 上游删除旧 worktree 弹窗文案、新增 `manage.*` 与验签文案、改写通知文案                                 | 冲突区取上游（旧弹窗已随上游删除），再按 2.7 重施品牌值；`git.managedWorktree.error.local-only` 等旧 key 随旧弹窗一并移除                                             |
| `shared/src/update.ts`、`ui/src/updateStatusModel.ts`                                                                    | 本地 `manualInstaller` vs 上游 `installVerification`                                                   | 两边字段并存；main 不产生 `installVerification`（见 2.5）                                                                                                             |
| `ui/src/UpdateStatusDialog.tsx`、`UpdateStatusDialogController.tsx`                                                      | 本地手动安装按钮/提示 vs 上游验签状态与按钮禁用                                                        | 合并：手动安装分支优先，其余走上游验签守卫与 `isActionDisabled`；「显示安装包」兜底入口保留                                                                           |
| `desktop/src/main/autoUpdater.ts`                                                                                        | 上游验签/state rename/manifest provider vs 本地 GitHub feed/手动安装                                   | 以本地版本为准（2.5），只挑上游 ZCT-2124196508458708992 回滚修复与 `onBeforeQuitAndInstall` 的 `boolean` 延迟安装约定                                                 |
| `desktop/src/main/desktopWindowChrome*.ts`、`desktopMainIpcPlatform.ts`                                                  | 本地窗口特效（acrylic/mica）与 sender 感知对话框 vs 上游 Linux 拖拽 clip-path、`UpdateDataBaseDir` IPC | 取并集：chrome state 增加 `isTransforming` 参数并保留 `windowEffect`；保留 `showOpenDialogForSender`，同时接入上游 `UpdateDataBaseDir` handler                        |
| `desktop/src/main/index.ts`                                                                                              | 上游新增 `getWindowOverlayTheme` / `buildWindowsTitleBarOverlayColors` import                          | import 取并集（`applyAppIcon`/`guardWindowNavigation` 仍走本地注释块）；去掉 main 不支持的 `onInstallVerificationFailed` 参数                                         |
| `desktop/src/main/exportLogs.ts`                                                                                         | 目录前缀 `.zcode` / `.zcodex` 与上游 `contentPolicy: "model-io"`                                       | 保留 `.zcodex/cli/rollout`，采纳 `contentPolicy`                                                                                                                      |
| `services/src/paths.ts`、`setting/src/settingService.ts`                                                                 | 本地简化版 `copyDataDirectory` vs 上游带凭据/快照核验的数据目录迁移 v2                                 | 采纳上游完整迁移实现（含 `verifyDataDirectoryMigrationOnStartup`、recovery receipt），把 `appConfigPath` / `bootstrapSettingsFile` 改回 `.zcodex`，并保留桌面代管入口 |
| `services/src/git/managed-worktree/CONTRACT.md`                                                                          | `list` vs 上游 `scan`                                                                                  | 取上游 `scan`（`ManagedWorktreesDialog` 已随上游删除）                                                                                                                |
| `ui/src/WorkspaceHeaderSections.tsx`                                                                                     | HEAD 为空 vs 上游新增任务反馈入口                                                                      | 采纳上游 `handleOpenTaskFeedback`，并补回合并时漏掉的 `useFeedbackStore` / `buildTaskFeedbackDescription` import（typecheck 抓出）                                    |
| `ui/src/v4/conversationProjectionStore.ts`                                                                               | 本地 `RUNTIME_RECYCLED_ERROR` 常量                                                                     | 保留本地常量                                                                                                                                                          |
| `web/src/share-manage/ConversationShareManagePage.tsx`                                                                   | 本地内联 `ManageCopy` vs 上游抽到 `manageCopy.ts`                                                      | 采纳上游拆分，`manageCopy.ts` 内文案按 2.7 重施品牌值                                                                                                                 |
| `ui/src/useTheme.ts`、`ui/src/i18n/.../SKILL.md`、`desktop/src/main/desktopHostProcess.ts`、`electron-builder.config.js` | import / 描述 / 遥测常量                                                                               | 取并集；`useTheme` 采纳上游 `useResolvedTheme`（system 跟随系统重渲染）与本地 `DesktopWindowEffect` 并存                                                              |

**上游主要内容：**

- **浏览器扩展 backend**：`packages/desktop/resources/chrome-extension`（MV3 扩展本体）、Main 的
  `browserView/chromeExtension/**` bridge、设置页扩展安装/目录入口；扩展名仍是上游的
  「ZCode Browser Bridge」，文案里保持这个正式名称。
- **数据目录迁移 v2**：`services/src/paths.ts` 新增带 receipt/快照/恢复组的迁移核验，
  `verifyDataDirectoryMigrationOnStartup` 在启动时校验；桌面新增 `PlatformChannels.UpdateDataBaseDir`
  IPC（Main 直连 Host），Host 侧 `desktopDataDirectoryManaged` 时拒绝旧 RPC 迁移入口。
- **CLI/Agent**：Google Gemini 协议与 `@ai-sdk/google`、skills 诊断与截断策略、子代理 runtime
  重构、消息附件、reasoning 历史归一化、异常模型回退。
- **UI**：5 个新 locale（es-ES / hi-IN / id-ID / pt-BR / tr-TR）、记忆管理、worktree 管理页重做、
  更新验签状态展示、任务反馈入口。
- **原生**：`scripts/windows-runtime-host/update-signature.cpp` 与
  `prepare:windows-runtime-host --with-update-signature --ensure`。fork 按上游构建 helper，
  但 `autoUpdater` 不启用验签拦截（2.5）。

**本地适配（上游 v4.2.0 新增代码）：**

- 新增 locale 按 2.7 重施品牌：`ZCode` → `ZCodex`（只改值）；并把 `~/.zcode/server`、
  `.zcode/v2`、`~/.zcode/plugins`、设置同步目标目录改为 `.zcodex`；`.zcodeignore` 与扩展名保持原样。
- `services/src/memory/memoryService.ts`：CLI 记忆根目录改为 `~/.zcodex/cli/memories/projects`
  （fork CLI 原生配置目录为 `.zcodex/cli`）。
- `scripts/cli-diagnostic-evidence-smoke.mjs`：归档前缀改为 `.zcodex/cli/*`，与 `exportLogs` 一致。
- worktree 旧弹窗（`ManagedWorktreesDialog.tsx`、`useManagedWorktrees.ts`）随上游删除，对应语言包 key
  一并清理；不是本地回归。

**合并后自查（2026-12-08 实测）**：`pnpm install --frozen-lockfile` 通过；`pnpm typecheck` exit 0；
`pnpm lint` **529 warnings / 0 errors**；`pnpm architecture:check --changed` 0 违规；
`node scripts/check-i18n-locale-keys.mjs` 3265 个 id 全部可解析；第六节 ①/② grep 干净。

**未执行**：桌面 E2E（本机无 Chromium，环境受限）；全量工程测试。环境噪音：本机 Node 24.18.0 与
`mise.toml` 固定的 24.14.0 不一致，pnpm 报 `Unsupported engine` 警告，非代码问题。

**版本**：上游为功能大版本，按第八节第 4 条发版时应升 minor（`1.7.x` → `1.8.0`）；本轮只合并不升版本。

## 八、注意事项

1. 本文档放在 `docs/`。2026-10-08 之前它在 `.zcodex/`，而项目级配置目录改名后也叫 `.zcodex/`，
   两者同名会造成语义混淆（那个目录现在就是产品的项目配置位置），因此移出——`docs/` 不被任何
   产品机制扫描，也不在第六节自查命令的扫描范围内，本文里的 `.zcode` 字面量不会干扰自查。
   反过来说，**不要把文档放进项目的 `.zcodex/`**：那里是产品配置目录，
   `<项目>/.zcodex/AGENTS.md` 还会被当成工作区的隐藏指令候选文件读取。
2. 打包产物（`.zcode-runtime/`、`dist/`、`packages/desktop/bundled-agents/`）为构建生成物，改名后重新构建即可，无需手改。
3. `third-party/inventory.json` 记录了文件内容 sha256，涉及第三方声明文件的合并后需重新生成声明材料（见 `third-party/README.md`）。
4. **fork 版本号与上游解耦**：根 `package.json` 的 `version` 就是应用版本（`build-metadata.mjs` 的 `appVersion` → electron-builder `extraMetadata.version`），所以每次合并上游后要按 semver 决定 fork 版本：合入上游**功能版**升 minor（如 1.0.0 → 1.1.0），只合修复升 patch，**不要**跟随上游的 `3.14.x` 数字。`publish-github-release.mjs` 按根版本号校验 Release tag。
5. 若未来要改品牌文案或内部标识符（包名、env、协议），应先更新本文档再动手。
6. 本文档自身也是本仓文件，改完要跑 `npx oxfmt docs/upstream-merge-notes.md`，否则会进 `fmt:check` 失败清单。
