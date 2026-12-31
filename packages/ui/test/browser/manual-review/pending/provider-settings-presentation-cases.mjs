import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { registerProviderAppIconCases } from "./provider-app-icon-cases.mjs";

export function registerProviderPresentationCases(getEnvironment) {
  registerProviderAppIconCases(getEnvironment);
  for (const [width, locale, theme] of [
    [390, "zh-CN", "light"],
    [1200, "en-US", "dark"],
  ]) {
    test(`mimo templates ${width}/${locale}`, async () => {
      const { browser, origin, artifacts } = getEnvironment();
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      const mutations = [],
        errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.route("**/mutation", async (route) => {
        mutations.push(route.request().postDataJSON());
        await route.fulfill({ status: 200, body: "{}" });
      });
      try {
        for (const [id, label, url] of [
          ["xiaomi-mimo", "Xiaomi MiMo API", "https://api.xiaomimimo.com/anthropic"],
          [
            "xiaomi-mimo-token-plan",
            "Xiaomi MiMo Token Plan",
            "https://token-plan-cn.xiaomimimo.com/anthropic",
          ],
        ]) {
          await page.goto(`${origin}fixture?${new URLSearchParams({ locale, theme })}`);
          // 多模板供应商默认折叠为一张供应商卡片，进入接入方式子页后才展示具体模板。
          const vendor = page.getByTestId("model-provider-template-vendor-item-xiaomi-mimo");
          await vendor.waitFor();
          assert.equal((await vendor.innerText()).trim(), "Xiaomi MiMo");
          assert.equal(await page.getByTestId(`model-provider-template-item-${id}`).count(), 0);
          await vendor.click();
          const card = page.getByTestId(`model-provider-template-item-${id}`);
          await card.waitFor();
          assert.equal((await card.innerText()).trim(), label);
          await card.locator("img").evaluate((image) => image.decode());
          assert.match(await card.locator("img").getAttribute("src"), /mimo/i);
          await card.hover();
          await page
            .getByRole("tooltip")
            .filter({ hasText: new RegExp(`^${label}$`) })
            .waitFor();
          await page.keyboard.press("Escape");
          await mkdir(artifacts, { recursive: true });
          await page.screenshot({ path: join(artifacts, `mimo-templates-${width}.png`) });
          const count = mutations.length;
          await card.click();
          await page.locator(`input[value="${url}"]`).waitFor();
          assert.equal(mutations.length, count + 1);
          assert.deepEqual(mutations.at(-1), { action: "create", payload: id });
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
          );
          await mkdir(artifacts, { recursive: true });
          await page.screenshot({ path: join(artifacts, `mimo-${id}-${width}.png`) });
        }
        assert.deepEqual(mutations, [
          { action: "create", payload: "xiaomi-mimo" },
          { action: "create", payload: "xiaomi-mimo-token-plan" },
        ]);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
    test(`vendor grouping ${width}/${locale}`, async () => {
      const { browser, origin, artifacts } = getEnvironment();
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await page.goto(`${origin}fixture?${new URLSearchParams({ locale, theme })}`);
        const picker = page.getByTestId("model-provider-template-picker");
        await picker.waitFor();
        assert.equal(await picker.locator("[data-provider-template-group]").count(), 0);
        const vendorList = picker.locator("[data-provider-template-vendor-list]");
        await vendorList.waitFor();
        const labels = await vendorList
          .locator("button")
          .evaluateAll((nodes) =>
            nodes.slice(1).map((node) => node.innerText.trim().split("\n")[0]),
          );
        const cjkStart = /^[\u3400-\u9fff]/u;
        const firstChineseIndex = labels.findIndex((label) => cjkStart.test(label));
        if (firstChineseIndex !== -1) {
          assert.ok(firstChineseIndex > 0, "英文供应商应排在中文供应商前面");
        }
        const englishLabels =
          firstChineseIndex === -1 ? labels : labels.slice(0, firstChineseIndex);
        const chineseLabels = firstChineseIndex === -1 ? [] : labels.slice(firstChineseIndex);
        assert.equal(
          chineseLabels.every((label) => cjkStart.test(label)),
          true,
        );
        const englishCollator = new Intl.Collator("en", { sensitivity: "base" });
        const chineseCollator = new Intl.Collator("zh-CN-u-co-pinyin", { sensitivity: "base" });
        assert.deepEqual(englishLabels, [...englishLabels].sort(englishCollator.compare));
        assert.deepEqual(chineseLabels, [...chineseLabels].sort(chineseCollator.compare));

        const zhipuZai = picker.getByTestId("model-provider-template-vendor-item-zai");
        const zhipuBigmodel = picker.getByTestId("model-provider-template-vendor-item-bigmodel");
        await zhipuBigmodel.waitFor();
        await zhipuZai.waitFor();
        assert.equal((await zhipuBigmodel.innerText()).trim(), "BigModel");
        assert.equal((await zhipuZai.innerText()).trim(), "Z.ai");
        await zhipuZai.click();
        const zhipuPreset = picker.getByTestId(
          "model-provider-template-item-preset-account:zai-start-plan",
        );
        await zhipuPreset.waitFor();
        assert.equal((await zhipuPreset.innerText()).trim(), "Z.ai");
        await picker.getByTestId("model-provider-template-item-zai-api").waitFor();
        await picker.getByTestId("model-provider-template-item-zai-standard-api").waitFor();
        assert.equal(
          await picker.getByTestId("model-provider-template-item-bigmodel-api").count(),
          0,
        );
        await page.getByTestId("model-provider-template-vendor-back-button").click();
        await zhipuZai.waitFor();

        const opencode = picker.getByTestId("model-provider-template-vendor-item-opencode");
        await opencode.waitFor();
        assert.equal((await opencode.innerText()).trim(), "OpenCode");
        assert.match(
          (await opencode.getAttribute("data-provider-template-vendor-template-ids")) ?? "",
          /\bopencode-go-chat\b/,
        );
        await picker.getByTestId("model-provider-template-vendor-item-deepseek").waitFor();
        await picker.getByTestId("model-provider-template-item-openrouter").waitFor();
        assert.equal(
          await picker.locator('[data-testid^="model-provider-template-item-opencode-"]').count(),
          0,
        );
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
        );
        await mkdir(artifacts, { recursive: true });
        await page.screenshot({ path: join(artifacts, `provider-vendors-${width}.png`) });
        await opencode.click();
        for (const id of [
          "opencode-go-account",
          "opencode-go-responses",
          "opencode-go-messages",
          "opencode-go-chat",
          "opencode-go-google",
          "opencode-zen-responses",
          "opencode-zen-messages",
          "opencode-zen-chat",
          "opencode-zen-google",
        ]) {
          await picker.getByTestId(`model-provider-template-item-${id}`).waitFor();
        }
        assert.match(
          await picker.getByTestId("model-provider-template-item-opencode-go-account").innerText(),
          locale === "zh-CN" ? /浏览器登录/ : /Browser sign-in/i,
        );
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
        );
        await mkdir(artifacts, { recursive: true });
        await page.screenshot({ path: join(artifacts, `provider-vendor-methods-${width}.png`) });
        await page.getByTestId("model-provider-template-vendor-back-button").click();
        await opencode.waitFor();
        assert.equal(
          await picker.locator('[data-testid^="model-provider-template-item-opencode-"]').count(),
          0,
        );
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
    test(`openrouter template label ${width}/${locale}`, async () => {
      const { browser, origin, artifacts } = getEnvironment();
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      try {
        await page.goto(`${origin}fixture?${new URLSearchParams({ locale, theme })}`);
        const card = page.getByTestId("model-provider-template-item-openrouter");
        await card.waitFor();
        assert.equal((await card.innerText()).trim(), "OpenRouter");
        await card.hover();
        await page
          .getByRole("tooltip")
          .filter({ hasText: /^OpenRouter$/ })
          .waitFor();
        await mkdir(artifacts, { recursive: true });
        await page.screenshot({ path: join(artifacts, `openrouter-label-${width}.png`) });
      } finally {
        await page.close();
      }
    });
    test(`subagent selection error copy ${width}/${locale}`, async () => {
      const { browser, origin, artifacts } = getEnvironment();
      const context = await browser.newContext({
        viewport: { width, height: 1000 },
        permissions: ["clipboard-read", "clipboard-write"],
      });
      const page = await context.newPage();
      try {
        await page.goto(
          `${origin}fixture?${new URLSearchParams({ locale, theme, access: "account", selectionError: "1" })}`,
        );
        await page
          .getByTestId("subagent-error")
          .getByText(locale === "zh-CN" ? "执行失败" : "Failed", { exact: true })
          .hover();
        const detail = page
          .locator('[data-slot="tooltip-content"]')
          .filter({ hasText: "reasoning-level-missing" });
        await detail.waitFor();
        assert.match(await detail.innerText(), /未选择思考档位/);
        // Radix 还生成一份 aria 隐藏描述，点击实际展示的复制按钮。
        await detail.locator('button:not([role="tooltip"] button)').click();
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        assert.match(copied, /reason=reasoning-level-missing/);
        assert.match(copied, /selection=account:bigmodel-team-coding-plan\/GLM-5\.3/);
        assert.match(copied, /No reasoning level selected/);
        await mkdir(artifacts, { recursive: true });
        await page.screenshot({ path: join(artifacts, `subagent-error-${width}.png`) });
      } finally {
        await context.close();
      }
    });
  }
  for (const [width, locale, theme] of [
    [390, "zh-CN", "light"],
    [1200, "en-US", "dark"],
  ]) {
    test(`coding plan vision badge in settings and picker ${width}/${theme}`, async () => {
      const { browser, origin, artifacts } = getEnvironment();
      const page = await browser.newPage({ viewport: { width, height: 1100 } });
      try {
        for (const access of ["start-zai", "start-bigmodel", "account", "team", "manual"]) {
          await page.goto(
            `${origin}fixture?${new URLSearchParams({ locale, theme, access, vision: "1" })}`,
          );
          const label = locale === "zh-CN" ? "视觉" : "Vision";
          const detail = page.getByTestId("detail");
          await detail.getByText("GLM-5.3", { exact: true }).waitFor();
          const main = detail.getByText("GLM-5.3", { exact: true }).locator("..");
          const flash = detail.getByText("GLM-5.3-Flash", { exact: true }).locator("..");
          assert.equal(await main.getByText(label, { exact: true }).count(), 0);
          assert.equal(await flash.getByText(label, { exact: true }).count(), 1);
          await page.getByRole("button", { name: "Pick model", exact: true }).click();
          const menu = page.getByRole("menu");
          await menu.waitFor();
          const mainItem = menu.getByRole("menuitemradio").filter({ hasText: /^GLM-5\.3$/ });
          const flashItem = menu.getByRole("menuitemradio").filter({ hasText: /GLM-5\.3-Flash/ });
          assert.equal(await mainItem.count(), 1);
          assert.equal(await mainItem.getByText(label, { exact: true }).count(), 0);
          assert.equal(await flashItem.getByText(label, { exact: true }).count(), 1);
          await mkdir(artifacts, { recursive: true });
          await page.screenshot({ path: join(artifacts, `vision-${access}-${width}.png`) });
        }
      } finally {
        await page.close();
      }
    });
  }
  for (const [width, locale, theme] of [
    [390, "zh-CN", "light"],
    [1200, "en-US", "dark"],
  ]) {
    test(`model version badge in settings, picker and trigger ${width}/${theme}`, async () => {
      const { browser, origin, artifacts } = getEnvironment();
      const page = await browser.newPage({ viewport: { width, height: 1100 } });
      page.setDefaultTimeout(90_000);
      try {
        await page.goto(
          `${origin}fixture?${new URLSearchParams({
            locale,
            theme,
            access: "manual",
            vision: "1",
            badge: "1",
          })}`,
        );
        const label = locale === "zh-CN" ? "新" : "New";
        const detail = page.getByTestId("detail");
        const settingsBadge = detail.locator('[data-model-version-badge="true"]').first();
        await settingsBadge.waitFor();
        assert.equal((await settingsBadge.innerText()).trim(), label);
        assert.equal(await settingsBadge.getAttribute("data-tone"), "info");
        const trigger = page.getByRole("button", { name: "Pick model", exact: true });
        const triggerBadge = trigger.locator('[data-model-version-badge="true"]');
        await triggerBadge.waitFor();
        assert.equal((await triggerBadge.innerText()).trim(), label);
        // badge 位于模型名之后：触发器文本中模型名先于 badge 文案出现。
        const triggerText = (await trigger.innerText()).replace(/\s+/g, " ");
        assert.ok(
          triggerText.indexOf("Pick model") < triggerText.indexOf(label),
          `expected badge after model name, got: ${triggerText}`,
        );
        await trigger.click();
        const menu = page.getByRole("menu");
        await menu.waitFor();
        const firstItem = menu.getByRole("menuitemradio").first();
        const itemBadge = firstItem.locator('[data-model-version-badge="true"]');
        await itemBadge.waitFor();
        assert.equal((await itemBadge.innerText()).trim(), label);
        await mkdir(artifacts, { recursive: true });
        await page.screenshot({ path: join(artifacts, `model-badge-${width}.png`) });
      } finally {
        await page.close();
      }
    });
  }
  for (const [width, locale, theme] of [
    [390, "zh-CN", "light"],
    [1200, "en-US", "dark"],
  ]) {
    test(`deepseek account refresh models button ${width}/${theme}`, async () => {
      const { browser, origin, artifacts } = getEnvironment();
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      page.setDefaultTimeout(90_000);
      try {
        await page.goto(
          `${origin}fixture?${new URLSearchParams({ locale, theme, deepseekAccount: "1" })}`,
        );
        const section = page.getByTestId("deepseek-account");
        await section.waitFor();
        const refreshLabel = locale === "zh-CN" ? "刷新模型" : "Refresh models";
        const before = locale === "zh-CN" ? /已登录 · 2 个模型/ : /Signed in · 2 models/;
        const after = locale === "zh-CN" ? /已登录 · 3 个模型/ : /Signed in · 3 models/;
        assert.match(await section.innerText(), before);
        await section.getByRole("button", { name: refreshLabel, exact: true }).click();
        await section.getByText(after).waitFor();
        await mkdir(artifacts, { recursive: true });
        await page.screenshot({ path: join(artifacts, `deepseek-refresh-${width}.png`) });
      } finally {
        await page.close();
      }
    });
  }
}
