import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import {
  ensureProductVersion,
  formatProductVersion,
  isProductVersion,
  parseProductVersion,
  replaceRootVersionInJsonSource,
  stampProductVersion,
} from "./product-version.mjs";

const exec = promisify(execFile);

const tempRoots = [];

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((rootDir) => rm(rootDir, { force: true, recursive: true })),
  );
});

async function createRoot(version = "1.8.5") {
  const rootDir = await mkdtemp(join(tmpdir(), "zcode-product-version-"));
  tempRoots.push(rootDir);
  await writeFile(
    join(rootDir, "package.json"),
    `{\n  "name": "fixture",\n  "version": "${version}",\n  "scripts": {\n    "version": "9.9.9"\n  },\n  "nested": {\n    "version": "nested"\n  }\n}\n`,
    "utf8",
  );
  return { rootDir };
}

async function readVersion(rootDir) {
  return JSON.parse(await readFile(join(rootDir, "package.json"), "utf8")).version;
}

describe("product version rule", () => {
  it("按 UTC 生成不带前导零的 YY.MDD.HHMM", () => {
    expect(formatProductVersion(new Date("2027-01-01T00:05:00Z"))).toBe("27.101.5");
    expect(formatProductVersion(new Date("2027-01-11T01:01:00Z"))).toBe("27.111.101");
    expect(formatProductVersion(new Date("2027-10-31T23:59:00Z"))).toBe("27.1031.2359");
    expect(formatProductVersion(new Date("2028-02-29T12:30:00Z"))).toBe("28.229.1230");
    expect(() => formatProductVersion(new Date("2026-12-31T23:59:00Z"))).toThrow();
  });

  it("校验格式、日历与 16 位范围", () => {
    for (const version of [
      "27.101.0",
      "27.101.5",
      "27.111.1230",
      "27.1031.2359",
      "27.101.2359",
      "99.1231.2359",
    ]) {
      expect(isProductVersion(version), version).toBe(true);
      expect(parseProductVersion(version)?.raw, version).toBe(version);
    }

    for (const version of [
      "1.8.5",
      "26.1231.0",
      "27.0101.1230",
      "27.101.05",
      "27.229.0",
      "27.230.0",
      "27.101.60",
      "27.101.2360",
      "27.101.2400",
      "27.1301.0",
      "27.0.0",
      "27.101.0-rc.1",
      "27.101.0+1",
      "27.101",
      "27.101.0.0",
    ]) {
      expect(isProductVersion(version), version).toBe(false);
    }
  });

  it("只替换根 JSON 顶层 version 字符串并保留排版", async () => {
    const source = await readFile(resolve("package.json"), "utf8");
    const replaced = replaceRootVersionInJsonSource(
      '{\n  "name": "fixture",\n  "version": "1.8.5",\n  "nested": { "version": "nested" }\n}\n',
      "27.101.5",
    );
    expect(replaced).toBe(
      '{\n  "name": "fixture",\n  "version": "27.101.5",\n  "nested": { "version": "nested" }\n}\n',
    );
    expect(replaceRootVersionInJsonSource(source, "27.101.5")).toContain('"version": "27.101.5"');
  });

  it("stampProductVersion 幂等、拒绝回退并支持 dry-run", async () => {
    const { rootDir } = await createRoot();
    const now = new Date("2027-01-01T12:34:00Z");

    const dryRun = await stampProductVersion({ rootDir, now, dryRun: true });
    expect(dryRun).toMatchObject({
      status: "would-stamp",
      previousVersion: "1.8.5",
      version: "27.101.1234",
      changed: false,
    });
    expect(await readVersion(rootDir)).toBe("1.8.5");

    const stamped = await stampProductVersion({ rootDir, now });
    expect(stamped).toMatchObject({
      status: "stamped",
      previousVersion: "1.8.5",
      version: "27.101.1234",
      changed: true,
    });
    expect(await readVersion(rootDir)).toBe("27.101.1234");
    const raw = await readFile(join(rootDir, "package.json"), "utf8");
    expect(raw).toContain('"version": "9.9.9"');
    expect(raw).toContain('"version": "nested"');
    expect(raw).toContain('\n  "version": "27.101.1234",');

    const sameMinute = await stampProductVersion({
      rootDir,
      now: new Date("2027-01-01T12:34:59Z"),
    });
    expect(sameMinute).toMatchObject({ status: "unchanged", version: "27.101.1234" });

    await expect(
      stampProductVersion({ rootDir, now: new Date("2027-01-01T12:30:00Z") }),
    ).rejects.toThrow(/低于当前版本/);
    expect(await readVersion(rootDir)).toBe("27.101.1234");
  });

  it("ensureProductVersion 保留合规版本，不合规时自动补写", async () => {
    const valid = await createRoot("27.101.1234");
    const kept = await ensureProductVersion({
      rootDir: valid.rootDir,
      now: new Date("2027-06-01T08:00:00Z"),
    });
    expect(kept).toMatchObject({ status: "valid", version: "27.101.1234", changed: false });
    expect(await readVersion(valid.rootDir)).toBe("27.101.1234");

    const invalid = await createRoot("1.8.5");
    const dryRun = await ensureProductVersion({
      rootDir: invalid.rootDir,
      now: new Date("2027-01-02T03:04:00Z"),
      dryRun: true,
    });
    expect(dryRun).toMatchObject({
      status: "would-stamp",
      version: "27.102.304",
      changed: false,
    });
    expect(await readVersion(invalid.rootDir)).toBe("1.8.5");

    const stamped = await ensureProductVersion({
      rootDir: invalid.rootDir,
      now: new Date("2027-01-02T03:04:00Z"),
    });
    expect(stamped).toMatchObject({
      status: "stamped",
      previousVersion: "1.8.5",
      version: "27.102.304",
      changed: true,
    });
    expect(await readVersion(invalid.rootDir)).toBe("27.102.304");

    const invalidLeadingZero = await createRoot("27.0101.1230");
    const corrected = await ensureProductVersion({
      rootDir: invalidLeadingZero.rootDir,
      now: new Date("2027-01-02T03:04:00Z"),
    });
    expect(corrected).toMatchObject({ status: "stamped", version: "27.102.304" });
  });

  it("根脚本暴露 version:stamp，CLI 提供帮助信息", async () => {
    const rootPackage = JSON.parse(await readFile(resolve("package.json"), "utf8"));
    expect(rootPackage.scripts["version:stamp"]).toBe("node scripts/product-version.mjs");

    const { stdout } = await exec(process.execPath, [
      resolve("scripts/product-version.mjs"),
      "--help",
    ]);
    expect(stdout).toContain("pnpm version:stamp");
  });
});
