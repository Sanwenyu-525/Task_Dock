import { beforeAll, describe, expect, it } from "vitest";

import { assetPrompt } from "./assetPrompt";
import { builtinCatalogAssets, loadCatalogDetail } from "./builtinCatalog";
import { hookToCatalog, tokenToCatalog, type CatalogAsset } from "./catalogModel";

const ids = {
  select: "taskdock:src/components/ui/Select.tsx#Select",
  dialog: "taskdock:src/components/ui/Dialog.tsx#Dialog",
  confirm: "taskdock:src/components/ui/Dialog.tsx#ConfirmDialog",
  button: "taskdock:style:button",
} as const;
type Key = keyof typeof ids;
const details = {} as Record<Key, CatalogAsset>;
let selectIndex: CatalogAsset;

beforeAll(async () => {
  for (const key of Object.keys(ids) as Key[]) {
    const entry = builtinCatalogAssets.find(asset => asset.id === ids[key]);
    if (!entry) throw new Error("Missing real catalog entry: " + ids[key]);
    if (key === "select") selectIndex = entry;
    details[key] = await loadCatalogDetail(entry);
  }
});

const hook = hookToCatalog({
  id: "fixture:useExample", name: "useExample", modulePath: "src/hooks/useExample.ts",
  signature: "(value: number) => number",
});
const token = tokenToCatalog({
  name: "--surface", category: "color", selector: ":root", value: "#fff",
  source: "src/reference.css", scope: "global", line: 1,
  themeValues: [{ selector: ':root[data-theme="dark"]', value: "#111", source: "src/reference.css", line: 2 }],
}, "fixture:token:surface", "builtin");

describe("R2.1 portable stacks and visual contracts", () => {
  it("chooses a type-specific labeled default only when not explicitly configured", () => {
    const subjects: Array<[CatalogAsset, string]> = [
      [details.select, "React + TypeScript"],
      [hook, "React + TypeScript"],
      [details.button, "HTML + CSS"],
      [token, "CSS Custom Properties"],
    ];
    for (const [asset, stack] of subjects) {
      const portable = assetPrompt(asset, "portable");
      expect(portable).toContain("资产提示词 R2.1 · Level 2");
      expect(portable).toContain("目标技术栈未提供：默认假设 " + stack);
      const specified = assetPrompt(asset, "portable", undefined, undefined, {
        targetStack: "项目提供的技术栈", targetDesignSystem: "项目提供的设计系统", userContext: "目标调用场景",
      });
      expect(specified).toContain("目标技术栈（用户提供）：项目提供的技术栈");
      expect(specified).toContain("项目提供的设计系统");
      expect(specified).toContain("目标调用场景");
      expect(specified).not.toContain("默认假设");
      expect(specified).not.toContain("独立默认视觉契约");
    }
  });

  it("keeps only visual obligations meaningful for each asset kind", () => {
    expect(assetPrompt(details.select, "portable")).toContain("独立默认视觉契约");
    const css = assetPrompt(details.button, "portable");
    for (const fragment of ["选择器", ".btn", "状态", "变体", "可迁移 CSS 契约"]) expect(css).toContain(fragment);
    expect(css).not.toMatch(/独立默认视觉契约|正文 14px/);
    const themedToken = assetPrompt(token, "portable");
    for (const fragment of ["--surface", "#fff", "#111", "作用域", 'data-theme="dark"']) {
      expect(themedToken).toContain(fragment);
    }
    expect(themedToken).not.toMatch(/独立默认视觉契约|正文 14px|需要焦点陷阱/);
    const logic = assetPrompt(hook, "portable", undefined, undefined, { quality: 3 });
    expect(logic).toContain("纯逻辑不要求视觉示例");
    expect(logic).not.toMatch(/独立默认视觉契约|正文 14px|主题兼容/);
  });
});

describe("R2.1 behavioral rule provenance", () => {
  it("distinguishes an audited fingerprint from missing or different versions without guessing behavior changes", () => {
    const select = details.select;
    if (!select.builtin) throw new Error("Select detail is required");
    const audited = assetPrompt(select, "portable");
    expect(audited).toContain("已审核基线");
    expect(audited).toContain("已核对：方向键");
    const changed = { ...select, builtin: { ...select.builtin, declarationHash: "f".repeat(64) } };
    for (const [asset, wanted] of [[selectIndex, "未提供源文件指纹"], [changed, "与审核基线不一致"]] as const) {
      const prompt = assetPrompt(asset, "portable");
      expect(prompt).toContain("待核验");
      expect(prompt).toContain(wanted);
      expect(prompt).toContain("不证明行为发生变化");
      expect(prompt).not.toContain("已审核基线");
      expect(prompt).not.toContain("已核对：方向键");
    }
    const impostor = { ...select, sourceId: "another-source" };
    expect(assetPrompt(impostor, "portable")).not.toContain("行为规则 R2.1");
  });

  it("keeps known-stale indexed variants pending without dropping target guidance", () => {
    const patterns = { dialog: "焦点陷阱", confirm: "遮罩不会关闭", button: "连续触发防重复" } as const;
    for (const [key, guidance] of Object.entries(patterns) as Array<[Exclude<Key, "select">, string]>) {
      for (const mode of ["portable", "reuse"] as const) {
        const text = assetPrompt(details[key], mode);
        expect(text).toContain("待核验");
        expect(text).toContain(guidance);
        expect(text).not.toMatch(/已审核基线|已核对：/);
      }
    }
  });

  it("preserves both modes and the three explicit quality levels", () => {
    for (const mode of ["portable", "reuse"] as const) {
      const prompts = ([1, 2, 3] as const).map(quality =>
        assetPrompt(details.select, mode, undefined, undefined, { quality }),
      );
      expect(new Set(prompts).size).toBe(3);
      expect(prompts[0]).not.toContain("工程约束");
      expect(prompts[1]).toContain("工程约束");
      expect(prompts[2]).toContain("交付关键权衡");
      expect(prompts[1]).toBe(assetPrompt(details.select, mode));
    }
    expect(assetPrompt(details.select, "reuse")).toContain(details.select.modulePath);
    expect(assetPrompt(details.select, "portable")).not.toContain(details.select.modulePath);
  });
});
