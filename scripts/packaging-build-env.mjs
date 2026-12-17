/**
 * ZCodex fork 打包入口（`pnpm package:win` / `pnpm package:mac`）的构建期环境。
 *
 * - 身份固定 production：未显式设置 ZCODE_ENV 时 bundle 会 fail-safe 落到 Preview 身份，
 *   见 packages/desktop/scripts/desktop-product-identity.mjs。
 * - 自动更新默认开启：本 fork 没有内部仓库的私有默认配置，更新源是自身仓库的 GitHub
 *   Release（packages/desktop/src/main/githubReleaseUpdateFeed.ts）。不给显式默认值时
 *   `__ZCODE_AUTO_UPDATE_ENABLED__` 恒为 false，安装包点「检查更新」只会提示未启用。
 * - 遥测硬关闭：发布构建拒绝任何遥测端点、Agent OTLP 配置、私有构建默认配置和
 *   E2E 遥测例外，避免测试/内部能力被误带进安装包。
 *
 * 开关解析仍归 scripts/build-time-config.mjs（环境变量 > 私有默认配置 > 关闭）：这里只补
 * 打包入口的默认值，显式传入的环境变量（包括空字符串表示关闭）优先。
 * 规则见 docs/desktop/build-time-optional-capabilities.md。
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export const FORK_PRIVATE_BUILD_DEFAULTS_PATH = resolve(
  import.meta.dirname,
  "../config/private/build-defaults.json",
);

const FORBIDDEN_TELEMETRY_ENV_NAMES = [
  "ZCODE_TELEMETRY_REPORT_ENDPOINT",
  "ZCODE_ARMS_RUM_ENDPOINT",
  "ZCODE_PACKAGED_AGENT_OTEL_ENDPOINT",
  "ZCODE_PACKAGED_AGENT_OTEL_HEADERS",
  "ZCODE_E2E_TELEMETRY",
];

export function assertForkTelemetryDisabled(
  env = process.env,
  { defaultsPath = FORK_PRIVATE_BUILD_DEFAULTS_PATH } = {},
) {
  if (existsSync(defaultsPath)) {
    throw new Error(
      `ZCodex fork 发布构建禁止私有构建默认配置：${defaultsPath}。` +
        "请移除该文件；fork 发布包必须保持遥测硬关闭。",
    );
  }
  const configured = FORBIDDEN_TELEMETRY_ENV_NAMES.filter(
    (name) => (env[name] ?? "").trim() !== "",
  );
  if (configured.length > 0) {
    throw new Error(
      `ZCodex fork 发布构建禁止遥测配置：${configured.join(", ")}。` +
        "请清除这些变量；fork 发布包必须保持遥测硬关闭。",
    );
  }
}

export function resolvePackagingBuildEnv(env = process.env, options = {}) {
  assertForkTelemetryDisabled(env, options);
  return {
    ...env,
    ZCODE_ENV: "production",
    ZCODE_AUTO_UPDATE: env.ZCODE_AUTO_UPDATE ?? "1",
  };
}

/**
 * fork 打包入口的默认目标架构。上游 bundle.mjs 默认 arm64；Windows 上直接沿用会在只装了
 * x64 MSVC 工具链的机器上触发 ARM64 CMake 失败，因此 `package:win` 未显式传架构时使用宿主
 * 架构（x64 机器默认 x64），显式传 x64/arm64 时仍按参数覆盖。
 */
export function resolvePackagingTargetArch(targetOs, requestedArch, hostArch = process.arch) {
  const explicit = requestedArch?.trim().toLowerCase();
  if (explicit) return explicit;
  if (targetOs === "win") return hostArch === "arm64" ? "arm64" : "x64";
  return undefined;
}
