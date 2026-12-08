# ZCode

<div align="center">
  <img src="public/logo/icons/1024x1024.png" alt="ZCode" width="128" height="128" />
</div>
<p align="center">
  <a href="https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=47ag983c-8fcb-4d6d-814b-5395193a712c&amp;qr_code=true">飞书社群</a> ·
  <a href="https://discord.gg/z9aBcQXZQ3">Discord</a>
</p>
<p align="center">
  简体中文 | <a href="README.en.md">English</a>
</p>

ZCode 是 AI 编程工作台，提供桌面应用、浏览器界面和终端 Agent。本仓库包含客户端、后端服务、共享 UI，以及 Agent CLI 与运行时源码。

## 更新

- **2026-12-07**：更新至 ZCode v4.2.0 版本。
- 2026-12-07：更新至 ZCode v4.1.2 版本。
- 2026-11-23：更新至 ZCode v4.0.0 版本。
- 2026-11-12：更新至 ZCode v3.18.2 版本。
- 2026-11-12：更新至 ZCode v3.18.1 版本。
- 2026-11-11：更新至 ZCode v3.18.0 版本。
- 2026-11-03：更新至 ZCode v3.17.2 版本。
- 2026-10-30：更新至 ZCode v3.17.1 版本。
- 2026-10-29：更新至 ZCode v3.17.0 版本。
- 2026-10-19：更新至 ZCode v3.16.2 版本。
- 2026-10-16：更新至 ZCode v3.16.1 版本。
- 2026-10-16：更新至 ZCode v3.15.4 版本。
- 2026-10-10：更新至 ZCode v3.15.1 版本。
- 2026-9-23：更新至 ZCode v3.14.3 版本。

## 初始化

准备 Git、Node.js **24.14.0** 和 pnpm **10.33.2**，版本以 [mise.toml](mise.toml) 为准。以下开发和打包命令均在仓库根目录执行。

```bash
pnpm bootstrap
```

`pnpm bootstrap` 安装 workspace 依赖、准备桌面本地运行资源，再执行 `build:bootstrap`。

Agent CLI 与运行时源码位于 [apps/zcode-cli/](apps/zcode-cli/)，作为普通目录随本仓库一起克隆，无需单独拉取或初始化 Git submodule。

根据需要选择其他初始化或构建入口：

| 命令                           | 用途                                                              |
| ------------------------------ | ----------------------------------------------------------------- |
| `pnpm install`                 | 安装依赖                                                          |
| `pnpm prepare:desktop-runtime` | 准备桌面运行资源，默认包含远程资源准备                            |
| `pnpm prepare:remote-assets`   | 单独准备远程运行资源                                              |
| `pnpm bootstrap:with-remote`   | 初始化依赖、本地与远程资源，并串行构建相关包；跳过桌面应用 bundle |
| `pnpm build`                   | 递归执行各 workspace 包的构建脚本，包括包内的资源准备步骤         |

默认 `bootstrap` 跳过远程资源准备，适合本地桌面开发。使用远程工作区或验证远程发行资源时，再运行对应准备命令。

## 开发与运行

### 桌面版

```bash
pnpm dev:desktop

# 使用测试环境
pnpm dev:desktop:test
```

`pnpm dev:desktop` 默认等同于 `pnpm dev:desktop:prod`，使用生产服务配置。启动脚本会准备本地运行资源、构建桌面 Agent，再启动 Electron 和源码监听。

需要独立开发数据目录时，可设置 `ZCODE_DATA_BASE_DIR`。例如在 macOS / Linux 中：

```bash
ZCODE_DATA_BASE_DIR="$HOME/.zcode-dev-home" pnpm dev:desktop:test
```

### 远程功能（SSH/WSL）

先执行 `pnpm bootstrap:with-remote` 准备远程资源（mock-cdn），再 `pnpm dev:desktop`；连接远程项目时资源选择「本地下载后上传」。开发态资源取自本地 `packages/desktop/mock-cdn` 和本地构建产物，经 SFTP 上传到远程，不访问 CDN。

### Web 开发

修改 Web 或后端源码时，使用开发模式：

```bash
pnpm dev:web

# 指定后端工作区（macOS / Linux）
ZCODE_SERVER_WORKSPACE=/path/to/project pnpm dev:web
```

该命令同时启动 Web 开发服务器（默认 `http://localhost:5173`）和后端（默认 `http://localhost:3030`）；浏览器访问前者。`/ws` 和一般 `/api` 请求代理到本地后端，`/api/v1/oauth/token` 单独代理到当前配置的产品服务。

Agent 源码修改后，执行 `pnpm --filter @zcode/cli... build` 并重启服务。需要验证完整发行包时，按下方“ZCode 命令行版”打包章节解压运行。

### ZCode 命令行版

命令行发行包包含 TUI、Web 和 Agent，统一使用 `zcode` 启动：无参数进入 TUI；第一个参数为 `--web` 时启动 Web；其他参数交给现有 Agent CLI 处理。两种模式都在本机运行，无需 Electron。

```bash
# 默认进入终端交互界面
zcode

# 启动 Web 界面
zcode --web

# 指定项目和端口，不自动打开浏览器
zcode --web --workspace /path/to/project --port 3030 --no-open

# 查看 CLI 或 Web 参数
zcode --help
zcode --web --help
```

Web 模式默认工作目录为当前目录，监听 `127.0.0.1`，默认不启用访问令牌，自动选择空闲端口并打开浏览器。访问终端输出的地址，按 `Ctrl+C` 停止服务。局域网访问可使用 `--host 0.0.0.0`；监听非本机地址时默认生成访问令牌，使用终端输出的带令牌链接。可通过 `--token` 指定令牌或 `--no-token` 关闭令牌认证。

直接启动通用 Web 服务的 HTTP 入口时，通过 `ZCODE_SERVER_AUTH_TOKEN` 配置 API／WebSocket 认证；通过程序接口创建服务时，使用 `authToken` 选项。

构建方式见下方打包章节。`pnpm build:zcode` 只生成发行包，不会替换 `PATH` 中已有的 `zcode`。如果命令仍指向旧安装或其他源码目录，macOS / Linux 可用 `command -v zcode` 检查，Windows 可用 `where.exe zcode` 检查。

### CLI 源码开发

CLI 的模型配置、非交互调用、工具与扩展、批量评测和轨迹记录见 [CLI 使用指南](apps/zcode-cli/docs/usage/README.md)。

直接开发 TUI 或 Agent 时，运行源码入口：

```bash
pnpm --filter @zcode/cli dev --help
pnpm --filter @zcode/cli dev

# 构建 CLI 及其 workspace 依赖
pnpm --filter @zcode/cli... build
node apps/zcode-cli/packages/cli/dist/zcode.cjs --help
```

这个入口直接运行 Agent CLI，不经过发行包的 `--web` 分流。开发 Web 用 `pnpm dev:web`；验证统一的 `zcode` 命令，用下方解压后的 `bin/zcode.mjs`。

### UI Plugin 开发

参见 [UI Plugin：能力、API 与调试](UI_PLUGIN.md)，从 Excalidraw 的画布协作示例开始，了解插件安装更新、页面 API 和宿主联调入口。

**向 `zcode-plugins` 提交插件 PR 时，必须在 PR 模板中声明是否为 UI Plugin，并填写插件名称。** 判断标准见[提交 PR 时声明插件类型](UI_PLUGIN.md#提交-pr-时声明插件类型)。

## 配置

根目录 [.env.example](.env.example) 提供服务地址与构建配置示例，可按需复制到 `.env`，本地覆盖放入 `.env.local`。Desktop 的开发环境通过 `dev:desktop:test` / `dev:desktop:prod` 选择。

| 配置                                 | 用途                                             |
| ------------------------------------ | ------------------------------------------------ |
| `ZCODE_DATA_BASE_DIR`                | 应用数据基目录，数据写入其下的 `.zcodex/`        |
| `ZCODE_SERVER_WORKSPACE`             | Web 后端的工作区路径                             |
| `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` | 本地 Provider 配置文件路径；未设置时使用内置配置 |
| `ZCODE_DIST_BASE_URL`                | 命令行安装脚本使用的下载根地址                   |

运行时变量可在启动命令的环境中显式设置。随客户端发布的默认配置见 [config/README.md](config/README.md)。

## 打包

第三方声明生成、发行校验流程及声明在发行物中的位置见 [third-party/README.md](third-party/README.md)。

### 桌面版

```bash
pnpm bundle:desktop

# 指定目标平台与 CPU 架构
pnpm bundle:desktop -- --os win --arch x64

pnpm bundle:desktop -- --help
```

默认目标为 macOS arm64，默认输出目录为 `packages/desktop/dist/`。`--os` 支持 `mac`、`win`、`linux`，`--arch` 支持 `x64`、`arm64`；实际打包与签名需要目标平台对应的工具和配置。

安装：双击打开产物 DMG，将 ZCodex 拖入"应用程序"。本地构建未签名，首次打开若被 macOS 拦截，执行：

```bash
sudo xattr -rd com.apple.quarantine /Applications/ZCodex.app
```

#### 内置插件载荷

官方安装包的 `Contents/Resources/glm/packages/` 里有十几个内置插件包，**现在它们的源码都随本仓库
发布**（`apps/zcode-cli/packages/*-plugin/`，含 pdf、documents、spreadsheets、presentations、
image-search、android-emulator、ios-simulator、plugin-creator、skill-creator、
restore-legacy-sessions、zcode-guide、zcode-cua、visualize、superpowers 等）。打包时由
`packages/desktop/scripts/prepare-agent-node-bundle.mjs` 按源码 stage 到
`bundled-agents/<平台>/glm/packages/`，启动 seed 也从源码树读取，因此在任意平台（含 Windows）
干净检出后打包都会包含这批插件。

历史上这些插件只有官方预编译资产，本仓库曾把 12 个载荷入库到
`packages/desktop/vendor/official-plugins/` 并配一套暂存逻辑；上游 v3.15.1 开源全部插件源码后，
那套机制已整体删除，仓库不再携带预编译载荷（连带也不再涉及第三方二进制资产的许可问题）。

内置插件的 `version` 与 `requiredSeedPaths` 由
`apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts` 定义，必须与插件源码一致；
不一致的插件会被跳过（日志里带缺失文件清单），其余插件不受影响。

### 桌面版自动更新发布

桌面自动更新从 GitHub Release 读取清单（`https://github.com/ihankun/zcodex/releases/latest/download`），
不再访问 ZCode 服务端。清单名与产物同时按平台和架构区分，避免同一 Release 里后上传的架构覆盖先上传的：

```
latest-mac-arm64.yml   latest-mac-x64.yml   latest-win-x64.yml   latest-linux-x64.yml
latest-<平台>-<架构>.yml   对应   ZCodex-<版本>-<平台>-<架构>.zip / .exe / .AppImage
```

`pnpm package:win` / `pnpm package:mac` 等打包入口在收尾阶段就会把 electron-builder 生成的
`latest*.yml` 改名为标准格式（例如 `latest-win-x64.yml`），`packages/desktop/dist/` 里直接就是
客户端请求的文件名，不需要再手工复制。

把打包产物整理成可上传文件（会校验清单版本、文件大小与 sha512）：

```bash
pnpm publish:github --platform mac --arch arm64 \
  --notes-file release-notes.md [--notes-file-en release-notes-en.md] [--channel stable] [--upload]
```

不传 `--upload` 时只输出待上传文件与 `gh release` 命令；发布清单写在
`packages/desktop/dist/github-release/`（`--channel preview` 时是 `preview-<平台>-<架构>.yml`）。上传约定：

- Release tag 必须是 `v<版本>`，且版本号与根 `package.json` 一致；
- 该 Release **不能**是 pre-release，否则 `releases/latest` 会指向别的 Release；
- 待上传内容包括安装包、同名 `.blockmap`（差分更新用）和**标准名清单**：
  客户端只请求 `latest-<平台>-<架构>.yml`，electron-builder 的旧名 `latest-mac.yml` / `latest.yml`
  即使一起传上去也不会被读取，漏传标准名清单就是必然 404；
- `releases/latest` 按最新 tag 解析，所以「先打 tag、后传资源」的窗口期内客户端检查更新会 404；
- macOS 自动更新要求新旧包使用同一 Developer ID 签名，未签名包只会得到下载失败；
- 使用 `--channel preview` 时，该 Release 必须同时包含 stable 通道的清单与安装包，否则 stable 用户取不到文件。

### 未签名 macOS 构建的更新方式

Squirrel（macOS 自动更新）会比对运行中应用与下载到的新应用的签名标识。未签名或 ad-hoc 签名的构建，
标识是每个构建独有的 `cdhash`，安装必然失败。应用会自动识别这种情况并切换到「手动安装」：

- 不再下载 Squirrel 用的 zip，改为把本架构 DMG 下载到系统「下载」文件夹，并按清单里的 sha512/size 校验；
- 下载完成后用户可以点「**安装并重启**」完成更新：应用先停掉 host/agent 子进程并退出，由
  `resources/macos-update-installer.sh`（随包发布，`extraResources`）挂载 DMG、把新 app 复制到同卷暂存目录、
  原子替换当前 bundle（失败回滚旧版本并打开 DMG 让用户手动拖），最后自动重新打开新版本。
  脚本日志写在 `~/.zcodex/v2/logs/update-install-<时间戳>.log`；
- 同时保留「显示安装包」入口：想手动拖进「应用程序」时可以直接打开 DMG；
- 当前安装位置无法被替换时（从 DMG/下载目录直接启动触发的 App Translocation、bundle 所在目录不可写、
  非 macOS），按钮与菜单都退回「打开安装包」，不会让用户按下一个不生效的按钮。

脚本的工作前提：应用装在当前用户可写的位置（macOS 上 `/Applications` 对 `admin` 组可写、
bundle 属主是当前用户），所以替换不需要 sudo，也不需要 Apple 开发者证书；代价是绕过了
Gatekeeper/公证，完整性只依赖 HTTPS 与清单里的 sha512。

打包时启用签名（Developer ID 或自签名证书，`ZCODE_ENABLE_MAC_SIGN=1` + `CSC_NAME`）后，
行为自动切回官方 Squirrel 自动更新，上述脚本不再参与，无需改代码。

### ZCode 命令行版

构建入口为 `pnpm build:zcode`。脚本会依次构建 CLI/TUI、后端和 Web，收集 TUI 的原生库、worker 与运行时依赖，再组装发行包；运行发行包仍需要 Node.js，版本以 `mise.toml` 为准。

打包前必须设置下载根地址 `ZCODE_DIST_BASE_URL`（可放在 `.env`、`.env.local` 或环境变量中），也可以通过 `--base-url` 传入。以下地址是占位示例，发布时替换为实际托管地址：

```bash
pnpm build:zcode --base-url https://downloads.example.com/zcode/

# 已配置 ZCODE_DIST_BASE_URL 时
pnpm build:zcode

# 仅重新组包，复用已有的 Agent、后端和 Web 构建产物
pnpm build:zcode --skip-build

# 查看版本、输出目录等可选参数
pnpm build:zcode --help
```

默认版本取根目录 `package.json`，输出目录为 `dist/zcode/`：

- `releases/<version>/zcode-<version>.tar.gz`：运行包。
- `releases/<version>/sha256.txt`：校验摘要。
- `latest.json`、`install.sh`：版本索引和安装脚本。

完整目录可上传到配置的下载根地址。安装脚本从该地址下载运行包，默认安装到 `~/.zcodex/runtime`，并在 `~/.local/bin` 创建 `zcode` 命令。安装目录可通过 `ZCODE_DIST_HOME` 修改，命令目录可通过 `ZCODE_DIST_BIN_DIR` 修改。

旧 Lite 用户需要改用上述构建命令、环境变量和新的安装脚本。新安装不会删除旧 Lite 目录，也不会迁移或删除已有会话数据。

本地调试打包产物时，可直接解压运行，无需上传或安装：

```bash
zcode_version=$(node -p "require('./dist/zcode/latest.json').version")
mkdir -p dist/zcode/debug
tar -xzf "dist/zcode/releases/$zcode_version/zcode-$zcode_version.tar.gz" \
  -C dist/zcode/debug
# 默认启动 TUI
node dist/zcode/debug/zcode/bin/zcode.mjs

# 启动 Web
node dist/zcode/debug/zcode/bin/zcode.mjs --web \
  --workspace "$PWD" --port 3030 --no-open
```

浏览器打开 `http://127.0.0.1:3030`，即可验证同一后端服务托管 Web 页面和 Agent 的完整链路。该端口需要空闲；如正在运行 `pnpm dev:web`，可改用其他 `--port`。

## 仓库结构

| 目录                                                 | 职责                                       |
| ---------------------------------------------------- | ------------------------------------------ |
| `packages/desktop`                                   | Electron Main、Host、Renderer 与桌面打包   |
| `packages/web`                                       | Web 客户端                                 |
| `packages/server`                                    | HTTP / WebSocket 服务与远程连接            |
| `packages/zcode-server-cli`                          | 独立 Server 启动与进程管理                 |
| `packages/ui`                                        | 共享 React 组件、hooks 与 Zustand 状态     |
| `packages/services`                                  | 业务服务与持久化                           |
| `packages/shared`、`packages/rpc`、`packages/client` | 共享协议和类型、RPC 框架、Agent 客户端 SDK |
| `packages/provider`、`packages/provider-node`        | Provider 公共能力与 Node 实现              |
| `apps/zcode-cli`                                     | Agent CLI、TUI、运行时与工具               |
| `scripts`、`config`、`third-party`                   | 构建维护脚本、内置配置与第三方声明材料     |

## 项目声明

功能与优惠范围、维护规则、执行与数据风险，以及许可和第三方版权说明，详见 [NOTICE.md](NOTICE.md)。
