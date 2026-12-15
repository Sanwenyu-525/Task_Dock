//! Tooltip 双气泡静态守卫。
//!
//! 背景：控件提示统一走全局 `TooltipLayer`（事件委托 + `data-tip`）；原生 `title`
//! 会让浏览器再画一条系统气泡，两者同挂在一个元素上就是「双气泡」。本守卫用
//! TypeScript compiler API 遍历 `src/` 下全部 `.tsx`，断言不存在任何 JSX 开标签
//! 同时出现 `data-tip` 与 `title`（静态字符串与表达式取值都算）。
//!
//! 注：`<abbr>`、`<svg><title>`、`img alt` 等可访问性用途不在此列；守卫只盯
//! 「同一开标签同时挂 data-tip 和 title」这一条互斥规则。

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

interface TipViolation {
  /** 相对 src/ 的 POSIX 路径。 */
  file: string;
  /** 开标签所在行（1-based）。 */
  line: number;
  /** JSX 标签名（原生标签或组件名）。 */
  tag: string;
}

/** 从一段 TSX 源码里找出同时挂 `data-tip` 与 `title` 的 JSX 开标签。 */
function findDualTipViolations(fileName: string, sourceText: string): TipViolation[] {
  const source = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const violations: TipViolation[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement = ts.isJsxElement(node)
        ? node.openingElement
        : node;
      const attrs = opening.attributes.properties;
      const hasAttr = (name: string) =>
        attrs.some(
          (attr): attr is ts.JsxAttribute =>
            ts.isJsxAttribute(attr) && attr.name.getText(source) === name,
        );

      if (hasAttr("data-tip") && hasAttr("title")) {
        const tagNode = opening.tagName;
        const tag = ts.isIdentifier(tagNode)
          ? tagNode.text
          : opening.tagName.getText(source);
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        violations.push({ file: fileName, line, tag });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return violations;
}

/** 递归收集 src/ 下全部 `.tsx` 文件（相对进程根目录的 POSIX 路径）。 */
function collectTsx(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectTsx(full, acc);
    } else if (entry.endsWith(".tsx")) {
      acc.push(path.relative(process.cwd(), full).split(path.sep).join("/"));
    }
  }
  return acc;
}

describe("tooltip 双气泡守卫", () => {
  it("反例（静态字符串）：同一标签同时写 data-tip 与 title 必须被命中", () => {
    const snippet = '<button type="button" data-tip="最小化" title="最小化" />';
    const hits = findDualTipViolations("counterexample.tsx", snippet);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ tag: "button", line: 1 });
  });

  it("反例（表达式取值）：data-tip={x} 与 title={x} 同样必须被命中", () => {
    const snippet = [
      "function CloseButton({ tip }: { tip: string }) {",
      "  return <button data-tip={tip} title={tip} onClick={() => {}} />;",
      "}",
    ].join("\n");
    const hits = findDualTipViolations("counterexample-expr.tsx", snippet);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ tag: "button", line: 2 });
  });

  it("单挂 data-tip、单挂 title、组件 title 属性都不算违规", () => {
    const snippet = [
      '<button data-tip="保存" onClick={() => {}} />',
      '<span title="被截断的完整路径" />',
      '<Dialog title="对话框标题" open />',
    ].join("\n");
    expect(findDualTipViolations("ok.tsx", snippet)).toHaveLength(0);
  });

  it(
    "全仓扫描：src/ 下不存在 data-tip 与原生 title 同挂的 JSX 元素",
    () => {
      const srcDir = path.join(process.cwd(), "src");
      const violations = collectTsx(srcDir).flatMap((rel) =>
        findDualTipViolations(rel, readFileSync(path.join(process.cwd(), rel), "utf8")),
      );
      expect(violations).toEqual([]);
    },
    30000,
  );
});
