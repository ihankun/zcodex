# 桌面端产品版本号规则（2027 起）

2027-01-01 起，ZCodex 桌面端与共享构建的根产品版本从 SemVer 递增改为日期时间版本
`YY.MDD.HHMM`，并由一个命令负责生成，不再手工改根 `package.json`。

## 规则

根 `package.json` 的 `version` 是唯一真源；桌面安装包、Web、Server、内嵌 Agent CLI 与
`zcode-server-cli` 继续从该字段读取版本，不新增第二个版本来源。

版本号为三段数字，均按 **UTC** 时间生成：

| 段     | 含义            | 取值                   |
| ------ | --------------- | ---------------------- |
| `YY`   | 公历年份后两位  | `27`–`99`（2027–2099） |
| `MDD`  | `月 * 100 + 日` | `101`–`1231`           |
| `HHMM` | `时 * 100 + 分` | `0`–`2359`             |

- 每一段按十进制整数书写，**不带前导零**。例如 2027-01-01 00:05 UTC 存储为
  `27.101.5`，而不是 `27.0101.0005`。
- 原因：严格 SemVer 数字标识禁止前导零，`electron-updater` 等会拒绝解析；同时三段都必须
  落在 Windows 版本资源的 16 位字段上限 `65535` 内。`MDD` 最大 `1231`，`HHMM` 最大
  `2359`，均满足。
- 展示层按存储值原样显示（如 `27.101.5`），不做补零，也不转换为时间格式。
- 非目标：不把 git hash（含字母且无时间顺序）放进版本号；不按每次打包时刻重新生成版本。

## 命令与所有权

`scripts/product-version.mjs` 是版本规则、校验、生成与根 `package.json` 写入的唯一实现。

### `pnpm version:stamp`

显式盖章命令：

- 使用当前 UTC 时间生成 `YY.MDD.HHMM`，只替换根 `package.json` 的顶层 `version` 字段，
  保持文件其余内容与缩进不变（临时文件 + rename 原子写）。
- 当前版本已是新规则：生成值与当前值相等时保持不动；生成值低于当前值（系统时钟回退）时
  直接失败，拒绝版本回退。
- 不自动执行 git commit / tag / push；命令只负责改文件并打印下一步提示。
- `--dry-run` 只打印将写入的版本，不改文件。

### 打包 preflight（`package:win` / `package:mac`）

`pnpm package:win` 与 `pnpm package:mac` 进入 `packages/desktop/scripts/bundle.mjs` 后，
在 `prepare:runtime-assets` / `pnpm build` 之前调用同一模块的 `ensureProductVersion`：

- 当前根版本符合 `YY.MDD.HHMM` → 保留原值。打包时刻不参与计算，因此同一 commit / tag
  重打包版本不变，多平台、多架构共享同一版本。
- 当前根版本缺失或不符合规则（如旧的 `1.8.5`）→ 用当前 UTC 时间生成新版本，写入根
  `package.json`，打印“请提交该变更”的提示后继续打包。
- 直接调用 `pnpm bundle:desktop` 走同一 preflight；`--dry-run` 只校验并提示，不改文件。
- 预检必须发生在 `pnpm build` 之前，保证 desktop 与 shared/server/web/zcode-server-cli/CLI
  的构建 define 读取到同一版本，避免组件间版本不一致触发兼容性检查失败。

## 验收场景

1. 规则校验：`27.101.5`、`27.111.1230`、`27.1031.2359` 合法；`1.8.5`、
   `26.1231.0`、`27.0101.1230`（前导零）、`27.229.0`（2027 非闰年）、
   `27.101.60`、`27.101.2360` 非法。
2. `stampProductVersion({ rootDir, now })`：在临时仓库中把 `1.8.5` 生成为注入时间对应的
   版本，只改动顶层 `version`；同一分钟再次执行保持不变；注入更早时间时拒绝回退；
   `dryRun` 不落盘。
3. `ensureProductVersion({ rootDir, now })`：合规版本原样保留；不符合规则时自动写入并返回
   已更新；`dryRun` 不落盘。
4. `bundle.mjs --dry-run` 不修改根 `package.json`；实际打包前完成版本校验/补写。
