//! styles-guard 分类器单测：Token 值不算字面值，自定义属性与全局 .btn 不计覆写，
//! 棘轮比较只拦「变多」。

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeCss, analyzeTsxInline, diffCounts } from "./styles-guard.mjs";

test("全树审计继续检查已删除路径之后的新文件，显式错误路径仍报错", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "td-style-guard-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const guard = fileURLToPath(new URL("./styles-guard.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [guard, ...args], { cwd, encoding: "utf8" });
  execFileSync("git", ["init", "--quiet"], { cwd });
  mkdirSync(join(cwd, "src"));
  const oldFile = join(cwd, "src", "old.css");
  writeFileSync(oldFile, ".old {}");
  execFileSync("git", ["add", "--", "src/old.css"], { cwd });
  unlinkSync(oldFile);
  assert.equal(run("--all").status, 0);
  writeFileSync(join(cwd, "src", "new.css"), ".new { padding: 7px; }");
  const result = run("--all");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /src\/new\.css/);
  assert.equal(run("--files", "src/old.css").status, 2);
});

test("Token、0px、1px 边框都不计字面值", () => {
  const result = analyzeCss(`
    .a {
      padding: var(--space-2);
      margin: 0;
      border: 1px solid var(--border-subtle);
      gap: calc(var(--space-1) + 0px);
      font-size: var(--font-size-13);
      border-radius: var(--radius-sm);
      z-index: var(--z-modal);
    }
  `);
  assert.equal(result.spacing, 0);
  assert.equal(result.fontSize, 0);
  assert.equal(result.radius, 0);
  assert.equal(result.zIndex, 0);
});

test("布局字面值按声明逐条计数，含小数与 calc 内的 px", () => {
  const result = analyzeCss(`
    @media (min-width: 960px) {
      .a {
        padding: 10px 6px;
        margin-top: 2px;
        gap: calc(var(--space-1) + 4px);
        font-size: 11.5px;
        border-radius: 999px;
        border-top-left-radius: 3px;
        z-index: 30;
      }
    }
  `);
  assert.equal(result.spacing, 3);
  assert.equal(result.fontSize, 1);
  assert.equal(result.radius, 2);
  assert.equal(result.zIndex, 1);
});

test("z-index 0 与非数字值不计；自定义属性完全不计", () => {
  const result = analyzeCss(`
    .a {
      z-index: 0;
      z-index: auto;
      --wb-gap: 10px;
      --wb-radius: 3px;
      --wb-z: 30;
    }
  `);
  assert.equal(result.zIndex, 0);
  assert.equal(result.spacing, 0);
  assert.equal(result.radius, 0);
});

test("页面 .btn 覆写计入，.btn-primary 与全局组件文件不计", () => {
  const page = analyzeCss(`.page .btn { height: 26px; padding: 2px 6px; } .btn-primary { height: 30px; }`);
  assert.equal(page.btnOverride, 2);

  const globalFile = analyzeCss(`.btn { padding: 4px 10px; }`, { file: "src/styles-components.css" });
  assert.equal(globalFile.btnOverride, 0);
});

test("页面 .btn 的排版/定位属性不算外观覆写", () => {
  const layout = analyzeCss(`
    .toolbar .btn { flex: 0 0 auto; order: 3; margin-left: 8px; width: auto; max-width: 100%;
      white-space: nowrap; align-self: flex-start; grid-column: 2; position: relative; }
  `);
  assert.equal(layout.btnOverride, 0);

  const mixed = analyzeCss(`.toolbar .btn { flex: 0 0 auto; height: 24px; font-size: 11px; }`);
  assert.equal(mixed.btnOverride, 2);
});

test("棘轮比较只拦增加，允许减少", () => {
  const before = analyzeCss(`.a { padding: 10px; font-size: 12px; z-index: 5; }`);
  const same = analyzeCss(`.a { padding: var(--space-2-5); font-size: var(--font-size-12); z-index: var(--z-sticky); }`);
  assert.deepEqual(diffCounts(before, same), []);

  const worse = analyzeCss(`.a { padding: 10px; font-size: 12px; z-index: 5; margin: 14px; }`);
  const violations = diffCounts(before, worse);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].metric, "spacing");
  assert.equal(violations[0].delta, 1);
});

test("TSX 内联 hex：只计 style 对象字面量里写死的颜色", () => {
  const source = `
    const a = <div style={{ color: "#ff0000", background: "var(--surface, #fff)" }} />;
    const b = <div style={{ color: \`hsl(\${hue} 58% 45%)\`, borderColor: node.color }} />;
    const c = <div style={{ boxShadow: "0 0 0 1px #ABC" }} />;
    const d = <div style={baseStyle} />;
    const e = <meta themeColor="#00ff00" />;
  `;
  const result = analyzeTsxInline(source);
  assert.equal(result.inlineHex, 2);
});

test("TSX 棘轮只拦新增，动态值减少也算通过", () => {
  const before = analyzeTsxInline(`<div style={{ color: "#123456", background: "var(--bg)" }} />`);
  const same = analyzeTsxInline(`<div style={{ color: "var(--text-primary)", background: "var(--bg)" }} />`);
  assert.deepEqual(diffCounts(before, same, ["inlineHex"]), []);

  const worse = analyzeTsxInline(`<div style={{ color: "#123456", borderColor: "#abcdef" }} />`);
  const violations = diffCounts(before, worse, ["inlineHex"]);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].metric, "inlineHex");
});
