/** @vitest-environment jsdom */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { assetPrompt } from "./assetPrompt";
import { builtinCatalogAssets, loadCatalogDetail } from "./builtinCatalog";
import type { CatalogAsset } from "./catalogModel";
import { previewEntryForAsset } from "./preview/registry";
import { usePreviewSession } from "./preview/usePreviewSession";

const ids = {
  select: "taskdock:src/components/ui/Select.tsx#Select",
  dialog: "taskdock:src/components/ui/Dialog.tsx#Dialog",
  button: "taskdock:style:button",
} as const;
type RealAsset = keyof typeof ids;
const realAssets = {} as Record<RealAsset, CatalogAsset>;

beforeAll(async () => {
  for (const key of Object.keys(ids) as RealAsset[]) {
    const item = builtinCatalogAssets.find((candidate) => candidate.id === ids[key]);
    if (!item) throw new Error(`Current built-in catalog is missing ${ids[key]}`);
    realAssets[key] = await loadCatalogDetail(item);
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function prompt(key: RealAsset, mode: "portable" | "reuse", quality: 1 | 2 | 3) {
  return assetPrompt(realAssets[key], mode, undefined, undefined, { quality });
}

describe("R2 prompt contract backed by actual built-in catalog details", () => {
  it("gives canonical Select and Dialog separate, source-independent contracts", () => {
    const select = prompt("select", "portable", 2);
    const dialog = prompt("dialog", "portable", 2);
    for (const text of [select, dialog]) {
      expect(text).toMatch(/视觉/);
      expect(text).toMatch(/交互/);
      expect(text).toMatch(/工程|可维护/);
      expect(text).toMatch(/验收/);
      expect(text).not.toMatch(/src[\\/]components[\\/]ui|taskdock:src|i18n\("select\.placeholder"\)/);
    }
    expect(select).toMatch(/onChange/);
    expect(select).toMatch(/Home/);
    expect(select).toMatch(/End/);
    expect(select).toMatch(/禁用/);
    expect(dialog).toMatch(/onClose/);
    expect(dialog).toMatch(/焦点陷阱|限制焦点|焦点限制|焦点.*弹窗/);
    expect(dialog).toMatch(/焦点恢复|恢复焦点|焦点.*返还/);
    expect(dialog).not.toMatch(/Home.*End/);
  });

  it("reuses actual .btn style without fabricating a React Button export", () => {
    const style = realAssets.button;
    expect(style.assetType).toBe("style");
    expect(style.style?.selector).toBe(".btn");
    const reuse = prompt("button", "reuse", 2);
    expect(reuse).toContain(".btn");
    expect(reuse).toContain(style.modulePath);
    expect(reuse).toMatch(/复用/);
    expect(reuse).toMatch(/disabled|禁用/);
    expect(reuse).not.toMatch(/\bimport\s+(?:\{\s*)?Button|<Button\b/);
  });

  it("defaults to L2 deterministically, and mode changes the implementation obligations", () => {
    const select = realAssets.select;
    const defaultText = assetPrompt(select, "portable");
    expect(defaultText).toBe(prompt("select", "portable", 2));
    expect(defaultText).toBe(assetPrompt(select, "portable"));
    const reuse = prompt("select", "reuse", 2);
    expect(reuse).toContain(select.modulePath);
    expect(reuse).toMatch(/兼容/);
    expect(reuse).toMatch(/调用方|调用点/);
    expect(reuse).toMatch(/设计系统|设计 Token/);
    expect(defaultText).not.toContain(select.modulePath);
    expect(defaultText).toContain("默认假设");
    expect(defaultText).toContain("独立默认视觉契约（实现起点，未实测）");
    expect(defaultText).not.toContain("使用目标项目已有的技术栈和设计系统");
    const specified = assetPrompt(select, "portable", undefined, undefined, {
      quality: 2, targetStack: "Vue 3", targetDesignSystem: "目标设计系统 A",
    });
    expect(specified).toContain("Vue 3");
    expect(specified).toContain("目标设计系统 A");
    expect(specified).not.toContain("默认假设");
    expect(specified).not.toContain("独立默认视觉契约");
  });

  it("makes level differences substantive, without assigning other components' APIs", () => {
    const basic = prompt("select", "portable", 1);
    const production = prompt("select", "portable", 2);
    const enterprise = prompt("select", "portable", 3);
    expect(new Set([basic, production, enterprise]).size).toBe(3);
    expect(production).toMatch(/边界|异常/);
    expect(production).toMatch(/无障碍|键盘/);
    const enterpriseObligation = /翻译长标签|国际化|虚拟化/;
    expect(enterprise).toMatch(enterpriseObligation);
    expect(basic).not.toMatch(enterpriseObligation);
    expect(production).not.toMatch(enterpriseObligation);
    expect(enterprise).not.toMatch(/焦点陷阱|背景滚动锁/);
  });

  it("does not infer Select behavior from an unrelated same-name external declaration", () => {
    const external: CatalogAsset = {
      ...realAssets.select,
      id: "external-acme:src/select.tsx#Select",
      key: "external-acme:src/select.tsx#Select",
      sourceId: "external-acme",
      modulePath: "src/select.tsx",
      parseStatus: "unsupported",
      description: "",
      props: [],
      builtin: null,
      usageLocations: [],
      dependencyModules: [],
    };
    const text = assetPrompt(external, "portable", undefined, undefined, { quality: 2 });
    expect(text).toMatch(/未登记|未解析|未知|待核实|需确认/);
    expect(text).not.toMatch(/aria-activedescendant|Home.*End|onChange/);
  });

  it("preserves real registered preview examples without treating them as observed layout", () => {
    const asset = realAssets.select;
    const entry = previewEntryForAsset(asset.id, asset.modulePath);
    if (!asset.builtin || !entry) throw new Error("Select must use a real registered preview");
    const component = asset.builtin;
    const { result } = renderHook(() => usePreviewSession(component, entry));
    const session = result.current;
    const unobserved = assetPrompt(asset, "portable", undefined, session, { quality: 2 });
    expect(unobserved).toContain(session.scenario.title);
    expect(unobserved).toMatch(/示例输入|场景参数/);
    expect(unobserved).not.toMatch(/实测的外观|123×45px/);

    const root = document.createElement("div");
    const stage = document.createElement("div");
    stage.className = "cl-preview-fill";
    const sample = document.createElement("div");
    stage.append(sample);
    root.append(stage);
    document.body.append(root);
    try {
      const rect = DOMRect.fromRect({ width: 123, height: 45 });
      vi.spyOn(sample, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
      vi.spyOn(sample, "getBoundingClientRect").mockReturnValue(rect);
      const observed = assetPrompt(asset, "portable", root, session, { quality: 2 });
      expect(observed).toContain("123×45px");
      expect(observed).toMatch(/当前.*(?:预览|场景)|已观测/);
      expect(observed).not.toMatch(/全部.*已验证|已通过测试/);
    } finally {
      root.remove();
    }
  });

  it("can record full examples from current real asset definitions when explicitly enabled", () => {
    const evidence = [
      { key: "select", mode: "portable", quality: 2 },
      { key: "dialog", mode: "portable", quality: 2 },
      { key: "button", mode: "reuse", quality: 2 },
      { key: "select", mode: "portable", quality: 1 },
      { key: "select", mode: "portable", quality: 3 },
    ] as const;
    const examples = evidence.map(({ key, mode, quality }) => ({
      key, mode, quality, assetId: realAssets[key].id, assetType: realAssets[key].assetType,
      modulePath: realAssets[key].modulePath, prompt: prompt(key, mode, quality),
    }));
    expect(examples.map(({ assetId }) => assetId)).toEqual(
      evidence.map(({ key }) => ids[key]),
    );
    expect(examples.every(({ prompt: text }) => text.trim().length > 0)).toBe(true);
    if (process.env.TASK_DOCK_PROMPT_R2_EVIDENCE !== "1") return;
    const output = join(process.cwd(), "tmp", "acceptance", "component-prompt-r2", "generated");
    mkdirSync(output, { recursive: true });
    for (const { key, mode, quality, prompt: text } of examples) {
      writeFileSync(join(output, `${key}-${mode}-l${quality}.txt`), text, "utf8");
    }
    writeFileSync(join(output, "manifest.json"), JSON.stringify({
      method: "assetPrompt from live catalog metadata and lazily loaded details; no DOM measurements",
      examples: examples.map(({ prompt: text, ...source }) => ({
        ...source, utf8Bytes: Buffer.byteLength(text, "utf8"),
        output: `${source.key}-${source.mode}-l${source.quality}.txt`,
      })),
    }, null, 2) + "\n", "utf8");
  });
});
