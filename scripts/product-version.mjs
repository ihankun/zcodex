import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PRODUCT_VERSION_RULE = "YY.MDD.HHMM";
export const PRODUCT_VERSION_MIN_YEAR = 2027;
export const PRODUCT_VERSION_MAX_YEAR = 2099;

const REPO_ROOT = resolve(import.meta.dirname, "..");
const VERSION_PATTERN = /^(\d{2})\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// Windows 版本资源 VS_FIXEDFILEINFO / NSIS VIProductVersion 的每段只有 16 位。
const MAX_WINDOWS_VERSION_FIELD = 65535;

const USAGE = `用法: pnpm version:stamp [--dry-run]

按 UTC 当前时间生成 ${PRODUCT_VERSION_RULE} 版本并写入根 package.json。
  --dry-run  只打印生成结果，不写文件
  --help     显示帮助
`;

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * 生成产品版本号：YY.MDD.HHMM（UTC，数字段不带前导零）。
 * 例：2027-01-01 00:05 UTC -> 27.101.5
 */
export function formatProductVersion(now = new Date()) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError("formatProductVersion 需要有效的 Date");
  }
  const year = now.getUTCFullYear();
  if (year < PRODUCT_VERSION_MIN_YEAR || year > PRODUCT_VERSION_MAX_YEAR) {
    throw new RangeError(
      `产品版本年份必须在 ${PRODUCT_VERSION_MIN_YEAR}-${PRODUCT_VERSION_MAX_YEAR}，收到 ${year}`,
    );
  }
  const yy = year - 2000;
  const mdd = (now.getUTCMonth() + 1) * 100 + now.getUTCDate();
  const hhmm = now.getUTCHours() * 100 + now.getUTCMinutes();
  return `${String(yy).padStart(2, "0")}.${mdd}.${hhmm}`;
}

export function parseProductVersion(value) {
  if (typeof value !== "string") return null;
  const match = VERSION_PATTERN.exec(value);
  if (!match) return null;

  const yy = Number(match[1]);
  if (yy < PRODUCT_VERSION_MIN_YEAR - 2000) return null;
  const year = 2000 + yy;
  const mdd = Number(match[2]);
  const hhmm = Number(match[3]);
  if (mdd > MAX_WINDOWS_VERSION_FIELD || hhmm > MAX_WINDOWS_VERSION_FIELD) return null;

  const month = Math.floor(mdd / 100);
  const day = mdd % 100;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;

  const hour = Math.floor(hhmm / 100);
  const minute = hhmm % 100;
  if (hour > 23 || minute > 59) return null;

  return { raw: value, yy, year, mdd, month, day, hhmm, hour, minute };
}

export function isProductVersion(value) {
  return parseProductVersion(value) !== null;
}

export function compareProductVersions(left, right) {
  const leftParsed = parseProductVersion(left);
  const rightParsed = parseProductVersion(right);
  if (!leftParsed || !rightParsed) {
    throw new Error(`无法比较无效产品版本号: ${left} / ${right}`);
  }
  for (const key of ["yy", "mdd", "hhmm"]) {
    if (leftParsed[key] !== rightParsed[key]) {
      return leftParsed[key] < rightParsed[key] ? -1 : 1;
    }
  }
  return 0;
}

function readJsonString(source, start) {
  let index = start + 1;
  let escaped = false;
  while (index < source.length) {
    const char = source[index];
    if (escaped) {
      escaped = false;
      index += 1;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      index += 1;
      continue;
    }
    if (char === '"') {
      const end = index + 1;
      return [JSON.parse(source.slice(start, end)), end];
    }
    index += 1;
  }
  throw new Error("JSON 字符串未闭合");
}

/**
 * 只替换根 JSON 对象顶层的 version 字符串值，保留其余字节与排版。
 */
export function replaceRootVersionInJsonSource(source, nextVersion) {
  if (typeof source !== "string") {
    throw new TypeError("replaceRootVersionInJsonSource 需要字符串源文本");
  }
  if (!isProductVersion(nextVersion)) {
    throw new Error(`拒绝写入无效产品版本号: ${nextVersion}`);
  }

  let index = 0;
  let depth = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '"') {
      const [value, end] = readJsonString(source, index);
      index = end;
      if (depth !== 1 || value !== "version") continue;

      let cursor = index;
      while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
      if (source[cursor] !== ":") throw new Error("version 字段后缺少冒号");
      cursor += 1;
      while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
      if (source[cursor] !== '"') throw new Error("version 字段必须是字符串");
      const [, valueEnd] = readJsonString(source, cursor);

      const updated = `${source.slice(0, cursor)}${JSON.stringify(nextVersion)}${source.slice(
        valueEnd,
      )}`;
      if (JSON.parse(updated)?.version !== nextVersion) {
        throw new Error("替换 version 字段后校验失败");
      }
      return updated;
    }
    if (char === "{" || char === "[") {
      depth += 1;
      index += 1;
      continue;
    }
    if (char === "}" || char === "]") {
      depth -= 1;
      index += 1;
      continue;
    }
    index += 1;
  }
  throw new Error("找不到根 version 字段");
}

async function writeFileAtomic(filePath, content) {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tempPath, content, "utf8");
  try {
    await rename(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

async function readRootPackage(rootDir = REPO_ROOT) {
  const packagePath = resolve(rootDir, "package.json");
  const source = await readFile(packagePath, "utf8");
  let packageJson;
  try {
    packageJson = JSON.parse(source);
  } catch (error) {
    throw new Error(`无法解析 ${packagePath}: ${error instanceof Error ? error.message : error}`, {
      cause: error,
    });
  }
  const version = typeof packageJson?.version === "string" ? packageJson.version : null;
  return { packagePath, source, version };
}

/**
 * 显式盖章：始终按 now 生成新版本并写入根 package.json。
 * 已是新规则时拒绝回退，同一分钟重复执行保持版本不变。
 */
export async function stampProductVersion({
  rootDir = REPO_ROOT,
  now = new Date(),
  dryRun = false,
} = {}) {
  const { packagePath, source, version: previousVersion } = await readRootPackage(rootDir);
  const nextVersion = formatProductVersion(now);

  if (previousVersion && parseProductVersion(previousVersion)) {
    const comparison = compareProductVersions(nextVersion, previousVersion);
    if (comparison === 0) {
      return {
        status: "unchanged",
        previousVersion,
        version: previousVersion,
        changed: false,
        dryRun,
        packagePath,
      };
    }
    if (comparison < 0) {
      throw new Error(
        `生成的产品版本 ${nextVersion} 低于当前版本 ${previousVersion}，拒绝回退；请检查系统时间`,
      );
    }
  }

  if (dryRun) {
    return {
      status: "would-stamp",
      previousVersion,
      version: nextVersion,
      changed: false,
      dryRun: true,
      packagePath,
    };
  }

  const updatedSource = replaceRootVersionInJsonSource(source, nextVersion);
  await writeFileAtomic(packagePath, updatedSource);
  return {
    status: "stamped",
    previousVersion,
    version: nextVersion,
    changed: true,
    dryRun: false,
    packagePath,
  };
}

/**
 * 打包前校验：合规版本原样保留；缺失/不合规时用 now 生成并写入。
 */
export async function ensureProductVersion({
  rootDir = REPO_ROOT,
  now = new Date(),
  dryRun = false,
} = {}) {
  const { packagePath, source, version: previousVersion } = await readRootPackage(rootDir);

  if (previousVersion && isProductVersion(previousVersion)) {
    return {
      status: "valid",
      previousVersion,
      version: previousVersion,
      changed: false,
      dryRun,
      packagePath,
    };
  }

  const nextVersion = formatProductVersion(now);
  if (dryRun) {
    return {
      status: "would-stamp",
      previousVersion,
      version: nextVersion,
      changed: false,
      dryRun: true,
      packagePath,
    };
  }

  const updatedSource = replaceRootVersionInJsonSource(source, nextVersion);
  await writeFileAtomic(packagePath, updatedSource);
  return {
    status: "stamped",
    previousVersion,
    version: nextVersion,
    changed: true,
    dryRun: false,
    packagePath,
  };
}

function parseCliArgs(argv) {
  const options = { dryRun: false, help: false };
  for (const arg of argv) {
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

async function runCli() {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(USAGE);
    return;
  }

  const result = await stampProductVersion({ dryRun: options.dryRun });
  if (result.status === "unchanged") {
    process.stdout.write(`[product-version] 版本保持 ${result.version}\n`);
    return;
  }
  if (result.status === "would-stamp") {
    process.stdout.write(
      `[product-version] dry-run: ${result.previousVersion ?? "(无)"} -> ${result.version}（未写入）\n`,
    );
    return;
  }
  process.stdout.write(
    `[product-version] 根 package.json 版本已更新: ${result.previousVersion ?? "(无)"} -> ${result.version}\n`,
  );
  process.stdout.write(
    `[product-version] 下一步：提交 package.json 并打 tag v${result.version}，再执行打包/发布。\n`,
  );
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : null;
if (entryPath === fileURLToPath(import.meta.url)) {
  try {
    await runCli();
  } catch (error) {
    process.stderr.write(
      `[product-version] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
