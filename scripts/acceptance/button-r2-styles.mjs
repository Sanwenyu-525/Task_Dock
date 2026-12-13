import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

// Isolated computed-style / input fixture. This does not capture a product window.
const source = (name) => readFile(new URL(`../../src/${name}`, import.meta.url), "utf8");
const uiImportSection = await source("styles-ui.css");
const uiParts = [...uiImportSection.matchAll(/@import "\.\/([^"]+)";/g)].map((match) => match[1]);
assert.ok(uiParts.length, "Shared UI style imports must resolve");
const styles = await Promise.all([
  "styles.css", "styles-themes.css", "styles-flat.css", "styles-tokens.css",
  ...uiParts, "workspace/workspace.css", "styles-components.css",
].map(source));

const stateAttrs = [
  ["pressed", 'aria-pressed="true"'],
  ["expanded", 'aria-expanded="true"'],
  ["selected", 'role="tab" aria-selected="true"'],
  ["checked", 'role="checkbox" aria-checked="true"'],
];
const variants = [
  { variant: "ghost", base: "btn", quiet: "ghost", primary: "primary", danger: "danger" },
  { variant: "quiet", base: "ws-btn", quiet: "ws-btn-quiet", primary: "ws-btn-primary", danger: "ws-btn-danger" },
];
function markup({ variant, base, quiet, primary, danger }) {
  const button = (name, className, attrs = "") =>
    `<button id="${variant}-${name}" type="button" class="${base} ${className}" ${attrs}>${name}</button>`;
  return `<section aria-label="${variant}">
    ${button("default", quiet)} ${button("disabled", quiet, "disabled")}
    ${button("aria-disabled", quiet, 'aria-disabled="true"')}
    ${button("secondary", "")}
    ${button("primary", primary)} ${button("primary-quiet", `${primary} ${quiet}`)}
    ${button("danger", danger)} ${button("danger-quiet", `${danger} ${quiet}`)}
    ${stateAttrs.map(([name, attrs]) => button(name, quiet, attrs) + button(`${name}-expected`, "", attrs)).join("")}
  </section>`;
}

const browser = await chromium.launch({
  ...(process.env.TASKDOCK_STYLE_TEST_CHANNEL ? { channel: process.env.TASKDOCK_STYLE_TEST_CHANNEL } : {}),
});
try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 680 }, colorScheme: theme });
    await page.setContent(`<!doctype html><html lang="zh-CN" data-theme="${theme}"><body>
      ${variants.map(markup).join("")}
    </body></html>`);
    for (const content of styles) await page.addStyleTag({ content });
    // Only suppress transition interpolation for stable computed-style samples.
    await page.addStyleTag({ content: "button { transition: none !important; }" });

    const tokenColor = (token) => page.evaluate((name) => {
      assertToken(name);
      const element = document.createElement("span");
      element.style.backgroundColor = `var(${name})`;
      document.body.append(element);
      const color = getComputedStyle(element).backgroundColor;
      element.remove();
      return color;
      function assertToken(tokenName) {
        if (!getComputedStyle(document.body).getPropertyValue(tokenName).trim()) {
          throw new Error(`Missing CSS token ${tokenName}`);
        }
      }
    }, token);
    const expected = {
      hover: await tokenColor("--btn-ghost-face-hover"),
      active: await tokenColor("--color-bg-active"),
      disabled: await tokenColor("--btn-disabled-face"),
      disabledText: await tokenColor("--btn-disabled-text"),
      defaultText: await tokenColor("--btn-ghost-text"),
      primary: await tokenColor("--btn-primary-face"),
      secondary: await tokenColor("--btn-secondary-face"),
      secondaryBorder: await tokenColor("--btn-secondary-border"),
    };
    for (const { variant } of variants) {
      const context = `${theme}/${variant}`;
      const selector = (name) => page.locator(`#${variant}-${name}`);
      const paint = (name) => selector(name).evaluate((el) => {
        const style = getComputedStyle(el);
        return { bg: style.backgroundColor, border: style.borderTopColor, fg: style.color };
      });
      const transparent = "rgba(0, 0, 0, 0)";
      const basePaint = await paint("default");
      assert.deepEqual(basePaint, { bg: transparent, border: transparent, fg: expected.defaultText }, context);
      const secondary = await paint("secondary");
      assert.equal(secondary.bg, expected.secondary, context);
      assert.equal(secondary.border, expected.secondaryBorder, context);
      assert.notEqual(secondary.border, transparent, context);
      const primary = await paint("primary");
      assert.equal(primary.bg, expected.primary, context);
      assert.notEqual(primary.bg, secondary.bg, context);
      const danger = await paint("danger");
      assert.notEqual(danger.fg, secondary.fg, context);
      for (const name of ["primary", "danger"]) {
        assert.deepEqual(await paint(`${name}-quiet`), await paint(name), `${context} ${name} precedence`);
      }
      for (const [state] of stateAttrs) {
        const normalState = await paint(`${state}-expected`);
        assert.notEqual(normalState.border, transparent, `${context} ${state} original border`);
        assert.deepEqual(await paint(state), normalState, `${context} ${state} must not degrade into Ghost`);
      }

      await selector("default").hover();
      const hovered = await paint("default");
      assert.notEqual(hovered.bg, basePaint.bg, `${context} hover is visible`);
      assert.equal(hovered.bg, expected.hover, `${context} hover`);
      assert.equal(hovered.border, transparent, `${context} hover border`);
      await page.mouse.down();
      try {
        const active = await paint("default");
        assert.notEqual(active.bg, hovered.bg, `${context} pointer down is distinct from hover`);
        assert.equal(active.bg, expected.active, `${context} pointer down`);
        assert.equal(active.border, transparent, `${context} active border`);
      } finally {
        await page.mouse.up();
      }

      for (const name of ["disabled", "aria-disabled"]) {
        const disabledPaint = { bg: expected.disabled, border: transparent, fg: expected.disabledText };
        assert.deepEqual(await paint(name), disabledPaint, `${context} ${name}`);
        await selector(name).hover();
        await page.mouse.down();
        try {
          assert.deepEqual(await paint(name), disabledPaint, `${context} ${name} with pointer down`);
        } finally {
          await page.mouse.up();
        }
        assert.equal(await selector(name).evaluate((element) => getComputedStyle(element).opacity), "1",
          `${context} ${name} cannot use whole-control opacity`);
      }

      await page.mouse.move(0, 0);
      // Use actual Tab navigation, not scripted .focus() as the keyboard evidence.
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press("Control+Home");
      for (let step = 0; step < 50; step++) {
        await page.keyboard.press("Tab");
        if (await selector("default").evaluate((element) => element === document.activeElement)) break;
      }
      const focus = await selector("default").evaluate((element) => {
        const s = getComputedStyle(element);
        return { visible: element.matches(":focus-visible"), width: parseFloat(s.outlineWidth),
          style: s.outlineStyle, color: s.outlineColor };
      });
      assert.ok(focus.visible && focus.width > 0 && focus.style !== "none" && focus.color !== transparent,
        `${context} keyboard focus ring: ${JSON.stringify(focus)}`);
      console.log(`PASS ${context}: computed pointer, keyboard, disabled, semantic and variant states`);
    }
    await page.close();
  }
  console.log("PASS: isolated Chromium CSS fixture; not native Task Dock or a product screenshot.");
} finally {
  await browser.close();
}
