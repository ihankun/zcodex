import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  assertForkTelemetryDisabled,
  resolvePackagingBuildEnv,
  resolvePackagingTargetArch,
} from "../packaging-build-env.mjs";

const dir = await mkdtemp(join(tmpdir(), "zcode-packaging-build-env-"));
after(() => rm(dir, { recursive: true, force: true }));

const missingDefaultsPath = join(dir, "missing.json");

test("fork 打包默认固定 production 并开启自动更新", () => {
  const env = resolvePackagingBuildEnv({}, { defaultsPath: missingDefaultsPath });
  assert.equal(env.ZCODE_ENV, "production");
  assert.equal(env.ZCODE_AUTO_UPDATE, "1");
});

test("显式 ZCODE_AUTO_UPDATE 优先于打包默认值", () => {
  const env = resolvePackagingBuildEnv(
    { ZCODE_AUTO_UPDATE: "0" },
    { defaultsPath: missingDefaultsPath },
  );
  assert.equal(env.ZCODE_AUTO_UPDATE, "0");
});

test("存在私有构建默认配置时拒绝打包", async () => {
  const defaultsPath = join(dir, "build-defaults.json");
  await writeFile(defaultsPath, "{}");
  assert.throws(() => assertForkTelemetryDisabled({}, { defaultsPath }), /私有构建默认配置/);
});

test("任何遥测端点、Agent OTLP 或 E2E 例外都拒绝打包", () => {
  for (const name of [
    "ZCODE_TELEMETRY_REPORT_ENDPOINT",
    "ZCODE_ARMS_RUM_ENDPOINT",
    "ZCODE_PACKAGED_AGENT_OTEL_ENDPOINT",
    "ZCODE_PACKAGED_AGENT_OTEL_HEADERS",
    "ZCODE_E2E_TELEMETRY",
  ]) {
    assert.throws(
      () =>
        resolvePackagingBuildEnv(
          { [name]: "https://telemetry.example.com" },
          { defaultsPath: missingDefaultsPath },
        ),
      /禁止遥测配置/,
      name,
    );
  }
});

test("显式空值表示关闭，不阻断打包", () => {
  assert.doesNotThrow(() =>
    assertForkTelemetryDisabled(
      {
        ZCODE_TELEMETRY_REPORT_ENDPOINT: "",
        ZCODE_ARMS_RUM_ENDPOINT: "  ",
        ZCODE_PACKAGED_AGENT_OTEL_ENDPOINT: "",
        ZCODE_PACKAGED_AGENT_OTEL_HEADERS: "",
        ZCODE_E2E_TELEMETRY: "",
      },
      { defaultsPath: missingDefaultsPath },
    ),
  );
});

test("Windows 打包默认按宿主架构，显式架构覆盖默认值", () => {
  assert.equal(resolvePackagingTargetArch("win", undefined, "x64"), "x64");
  assert.equal(resolvePackagingTargetArch("win", undefined, "arm64"), "arm64");
  assert.equal(resolvePackagingTargetArch("win", " ARM64 ", "x64"), "arm64");
  assert.equal(resolvePackagingTargetArch("win", "x64", "arm64"), "x64");
  assert.equal(resolvePackagingTargetArch("mac", undefined, "x64"), undefined);
});
