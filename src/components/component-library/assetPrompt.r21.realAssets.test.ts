// @vitest-environment node
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";

import { assetPrompt, type AssetPromptQuality } from "./assetPrompt";
import { builtinCatalogAssets, loadCatalogDetail } from "./builtinCatalog";
import type { CatalogAsset } from "./catalogModel";

type Case = {
  file: string;
  id: string;
  mode: "portable" | "reuse";
  quality: AssetPromptQuality;
  type: CatalogAsset["assetType"];
  inspect: (text: string, asset: CatalogAsset) => void;
};

function blocks(text: string, mode: Case["mode"]) {
  // Portable paragraphs keep embedded code lines intact. Reuse renders a compact
  // line-oriented outline, including single newlines around standalone headings.
  return text.split(mode === "portable" ? /\r?\n(?:\r?\n)+/ : /\r?\n/);
}

function ordered(parts: readonly string[], markers: readonly string[]) {
  let previous = -1;
  for (const marker of markers) {
    const next = parts.findIndex((block) => block.startsWith(marker));
    expect(next, "expected ordered block: " + marker).toBeGreaterThan(previous);
    previous = next;
  }
}

function blockAfter(parts: readonly string[], label: string) {
  const index = parts.indexOf(label);
  expect(index, "expected standalone section: " + label).toBeGreaterThanOrEqual(0);
  return parts[index + 1] ?? "";
}

function hasComponentContract(text: string, asset: CatalogAsset) {
  const contract = asset.builtin?.dataContract?.declaration;
  expect(contract, "expected the manifest's real typed contract").toBeTruthy();
  expect(text).toContain("数据与回调约定（TypeScript 记法，可按目标语言转换）\n" + contract);
}

const cases: readonly Case[] = [
  {
    file: "01-select-portable-l2.md", id: "taskdock:src/components/ui/Select.tsx#Select",
    mode: "portable", quality: 2, type: "react-component",
    inspect(text, asset) {
      hasComponentContract(text, asset);
      ordered(blocks(text, "portable"), ["行为规则 R2.1", "未验证与未知：", "目标适配（", "独立默认视觉契约", "实现与测试要求（"]);
      const acceptance = text.slice(text.indexOf("实现与测试要求（"));
      expect(acceptance).toMatch(/Escape、Enter\/Space、↑\/↓、Home\/End、Tab/);
      expect(acceptance).toMatch(/全部禁用；取消或无选项时不能触发提交/);
      expect(text).toContain("不代表已核实工作区最新文件或其运行行为");
    },
  },
  {
    file: "02-dialog-portable-l2.md", id: "taskdock:src/components/ui/Dialog.tsx#Dialog",
    mode: "portable", quality: 2, type: "react-component",
    inspect(text, asset) {
      hasComponentContract(text, asset);
      const acceptance = text.slice(text.indexOf("实现与测试要求（"));
      expect(acceptance).toMatch(/分别验证 Escape、遮罩可关或禁关以及嵌套弹层顺序/);
      expect(acceptance).toMatch(/初始焦点和关闭后恢复焦点/);
      expect(text).toMatch(/行为规则 R2\.1 · (待核验|已审核基线)/);
    },
  },
  {
    file: "03-confirm-dialog-reuse-l2.md", id: "taskdock:src/components/ui/Dialog.tsx#ConfirmDialog",
    mode: "reuse", quality: 2, type: "react-component",
    inspect(text, asset) {
      expect(text).toContain('import { ConfirmDialog } from "./' + asset.modulePath.replace(/\.tsx$/, "") + '";');
      expect(asset.props.length).toBeGreaterThan(0);
      for (const prop of asset.props.filter((row) => row.required)) {
        expect(text).toContain(prop.name + " (" + prop.type + "，必填");
      }
      const acceptance = text.slice(text.indexOf("实现与测试要求（"));
      expect(acceptance).toMatch(/遮罩不会关闭.{0,90}不能误触发确认/);
      expect(acceptance).toMatch(/危险操作默认焦点和关闭后恢复焦点.{0,55}busy 下禁用/);
    },
  },
  {
    file: "04-button-css-reuse-l2.md", id: "taskdock:style:button",
    mode: "reuse", quality: 2, type: "style",
    inspect(text, asset) {
      const style = asset.style;
      if (!style) throw new Error("Expected a real style from the built-in catalog");
      expect(style.selector).toBe(".btn");
      expect(style.declarations).toBeTruthy();
      expect(style.states.length).toBeGreaterThan(0);
      expect(style.variants.length).toBeGreaterThan(0);
      expect(text).toContain("选择器 " + style.selector);
      expect(text).toContain(style.declarations);
      expect(text).toContain("状态 " + style.states.join("、"));
      expect(text).toContain("变体 " + style.variants.map(x => x.label + (x.className ? " ." + x.className : "")).join("、"));
      expect(text).not.toMatch(/import\s.*\bButton\b|独立默认视觉契约/);
      expect(text).toContain("这些不是 .btn CSS 自带业务能力");
    },
  },
  {
    file: "05-ime-hook-portable-l3.md", id: "taskdock:src/hooks/useImeComposition.ts#useImeComposition",
    mode: "portable", quality: 3, type: "hook",
    inspect(text, asset) {
      expect(asset.signature).toBe("(): ImeCompositionGuard");
      hasComponentContract(text, asset);
      expect(text).toMatch(/onCompositionStart:.*onCompositionEnd:.*isComposing:.*isComposingNow:/);
      ordered(blocks(text, "portable"), ["实现与测试要求（", "工程约束：", "交付关键权衡"]);
      expect(text).toContain("纯逻辑不要求视觉示例");
      expect(text).not.toMatch(/独立默认视觉契约|正文 14px|已审核基线|焦点陷阱/);
    },
  },
  {
    file: "06-accent-token-portable-l2.md", id: "taskdock:token:global:--accent",
    mode: "portable", quality: 2, type: "design-token",
    inspect(text, asset) {
      const token = asset.token;
      if (!token?.themeValues?.length) throw new Error("Expected real registered theme overrides");
      expect(token.name).toBe("--accent");
      expect(text).toContain("已登记定义：\n```css\n");
      expect(text).toContain(token.name + ": " + token.value + ";");
      expect(text).toContain("var(" + token.name + ")");
      // Prove distinct registered selector/value mappings show up in CSS definition blocks.
      const overrides = text.split("已登记主题覆盖：\n```css\n").slice(1);
      expect(overrides).toHaveLength(token.themeValues.length);
      for (const [index, item] of token.themeValues.entries()) {
        const css = overrides[index].split("\n```")[0];
        expect(css).toContain(token.name + ": " + item.value + ";");
        for (const condition of item.selector.split(/\s+→\s+/)) {
          expect(css.replace(/\s+/g, " ")).toContain(condition.replace(/\s+/g, " "));
        }
      }
      expect(text).toContain("不能推断与基础值相同");
      expect(text).not.toMatch(/独立默认视觉契约|焦点陷阱|默认假设 React/);
    },
  },
];

it("exports six real built-in assets with ordered, mode-specific prompt contracts", async () => {
  const evidence: Array<{ file: string; text: string }> = [];
  for (const subject of cases) {
    const indexed = builtinCatalogAssets.find(asset => asset.id === subject.id);
    if (!indexed) throw new Error("Missing real built-in index entry: " + subject.id);
    const asset = await loadCatalogDetail(indexed);
    expect(asset.id).toBe(subject.id);
    expect(asset.sourceId).toBe("builtin");
    expect(asset.assetType).toBe(subject.type);
    const text = assetPrompt(asset, subject.mode, undefined, undefined, { quality: subject.quality });
    const parts = blocks(text, subject.mode);
    expect(parts[0]).toBe("资产提示词 R2.1 · Level " + subject.quality);
    const targetHeading = "目标适配（实现要求，不是原资产事实）";
    const testHeading = "实现与测试要求（目标验收；未执行，不是观测结果）";
    ordered(parts, ["来源与登记事实", "未验证与未知：", targetHeading, testHeading, "工程约束："]);
    expect(parts).toContain("来源与登记事实");
    expect(parts).toContain(targetHeading);
    const targetStart = text.indexOf(targetHeading);
    const source = text.slice(0, targetStart);
    const target = text.slice(targetStart);
    expect(source).not.toMatch(/目标适配：|工程约束：/);
    const core = blockAfter(parts, testHeading);
    expect(core).toMatch(/验收|测试/);
    // Reuse needs the selected public repository-relative declaration, never user/system paths.
    expect(text).not.toMatch(/(?:[a-z]:[\\/]|(?:file:\/*|\/)(?:Users|home|private\/var)\/|\\\\[^\\\s]+\\[^\\\s]+)/i);
    expect(text).not.toMatch(/当前场景实测的外观|当前预览样本的外观（实测/);
    if (subject.mode === "portable") {
      expect(text).not.toContain(asset.id);
      expect(text).not.toContain(asset.modulePath);
      expect(target).toContain("不得要求取得原仓库、私有导出或私有 Token");
    } else {
      expect(source).toContain("资产 ID " + asset.id);
      expect(source).toContain("声明 " + asset.modulePath);
      expect(target).toContain("保持现有 API 与调用方兼容");
    }
    subject.inspect(text, asset);
    evidence.push({ file: subject.file, text });
  }

  expect(new Set(evidence.map(item => item.text)).size).toBe(cases.length);
  // Opt-in only; verification must finish before writing any export. The fixed
  // destination is ignored and contains no absolute paths in delivered Markdown.
  if (process.env.TASKDOCK_EXPORT_R21_REAL === "1") {
    const output = join("tmp", "acceptance", "asset-prompt-r21-real");
    await mkdir(output, { recursive: true });
    for (const item of evidence) await writeFile(join(output, item.file), item.text + "\n", "utf8");
  }
});
