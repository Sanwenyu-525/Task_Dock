//! 预览身份专项：稳定 ID 唯一，同名组件不得借用彼此的预览。

import { describe, expect, it } from "vitest";

import {
  buildPreviewRegistry,
  LEGACY_PREVIEW_MIGRATIONS,
  previewEntryForAsset,
} from "./registry";
import type { PreviewScenario } from "./types";

const ID = (path: string, symbol: string) => `taskdock:${path}#${symbol}`;

const scenario = (scenarioId: string, title: string): PreviewScenario => ({
  scenarioId,
  title,
  description: `${title} 的独立场景`,
  initialProps: {},
  contextRequirements: [],
  expectedInteractions: [],
  mode: "display",
});

describe("previewEntryForAsset 身份匹配", () => {
  it("稳定 ID 精确命中，并校验声明路径", () => {
    const id = ID("src/components/ui/EmptyState.tsx", "EmptyState");
    const entry = previewEntryForAsset(id);
    expect(entry?.componentId).toBe(id);
    expect(entry?.modulePath).toBe("src/components/ui/EmptyState.tsx");
    expect(previewEntryForAsset(id, "src/components/ui/EmptyState.tsx")?.componentId).toBe(id);
    expect(previewEntryForAsset(id, "src/components/capsule/PanelKit.tsx")).toBeNull();
  });

  it("同名组件不互相借用：公共 EmptyState 与业务内部 EmptyState", () => {
    const publicId = ID("src/components/ui/EmptyState.tsx", "EmptyState");
    const internalId = ID("src/components/capsule/PanelKit.tsx", "EmptyState");
    expect(previewEntryForAsset(publicId)).not.toBeNull();
    expect(previewEntryForAsset(internalId)).toBeNull();
    expect(previewEntryForAsset(internalId, "src/components/capsule/PanelKit.tsx")).toBeNull();
  });

  it("同名 AppIcon 不按名称借用任何一方预览", () => {
    const publicId = ID("src/components/ui/AppIcon.tsx", "AppIcon");
    const pickerId = ID("src/components/mobile/virtual-display/app-picker.tsx", "AppIcon");
    expect(previewEntryForAsset(publicId)).toBeNull();
    expect(previewEntryForAsset(pickerId)).toBeNull();
    expect(previewEntryForAsset("AppIcon")).toBeNull();
  });

  it("别名与 default/named 导出按稳定符号区分", () => {
    const checkbox = ID("src/components/ui/Toggle.tsx", "Checkbox");
    const switchEntry = ID("src/components/ui/Toggle.tsx", "Switch");
    expect(previewEntryForAsset(checkbox)).not.toBeNull();
    expect(previewEntryForAsset(switchEntry)).not.toBeNull();
    expect(previewEntryForAsset(checkbox)?.componentId).not.toBe(previewEntryForAsset(switchEntry)?.componentId);

    const dialog = ID("src/components/ui/Dialog.tsx", "Dialog");
    const confirm = ID("src/components/ui/Dialog.tsx", "ConfirmDialog");
    expect(previewEntryForAsset(dialog)).not.toBeNull();
    expect(previewEntryForAsset(confirm)).not.toBeNull();
    expect(previewEntryForAsset(dialog)?.componentId).not.toBe(previewEntryForAsset(confirm)?.componentId);
  });

  it("名称不再作为回退：只有显式旧 Manifest 迁移可命中", () => {
    expect(previewEntryForAsset("AppIcon")).toBeNull();
    expect(previewEntryForAsset("EmptyState", "src/components/capsule/PanelKit.tsx")).toBeNull();
    expect(previewEntryForAsset("Select", "src/components/ui/Select.tsx")).not.toBeNull();
    expect(previewEntryForAsset("Select", "src/components/other/Select.tsx")).toBeNull();
    expect(Object.keys(LEGACY_PREVIEW_MIGRATIONS).length).toBeGreaterThan(0);
  });

  it("两个同名组件按稳定 ID 独立登记并使用各自场景，不互相覆盖", () => {
    const firstId = ID("src/components/a/Panel.tsx", "Panel");
    const secondId = ID("src/components/b/Panel.tsx", "Panel");
    const loader = async () => ({ default: () => null });
    const registry = buildPreviewRegistry(
      [
        {
          componentId: firstId,
          load: loader,
          name: "Panel",
          interaction: "display-only",
          scenarios: [scenario("first-only", "A 面板")],
        },
        {
          componentId: secondId,
          load: loader,
          name: "Panel",
          interaction: "display-only",
          scenarios: [scenario("second-only", "B 面板")],
        },
      ],
      {},
    );

    expect(registry[firstId].name).toBe("Panel");
    expect(registry[secondId].name).toBe("Panel");
    expect(registry[firstId].scenarios.map((item) => item.scenarioId)).toEqual(["first-only"]);
    expect(registry[secondId].scenarios.map((item) => item.scenarioId)).toEqual(["second-only"]);
    expect(registry[firstId]).not.toBe(registry[secondId]);
  });

  it("重复稳定 ID 在构建注册表时直接失败", () => {
    const id = ID("src/components/a/Panel.tsx", "Panel");
    const loader = async () => ({ default: () => null });
    expect(() =>
      buildPreviewRegistry(
        [
          {
            componentId: id,
            load: loader,
            name: "Panel",
            interaction: "display-only",
            scenarios: [scenario("first", "A 面板")],
          },
          {
            componentId: id,
            load: loader,
            name: "PanelCopy",
            interaction: "display-only",
            scenarios: [scenario("second", "B 面板")],
          },
        ],
        {},
      ),
    ).toThrow(/重复的稳定组件 ID/);
  });

  it("没有预览注册的组件返回 null，不静默借用其他预览", () => {
    expect(previewEntryForAsset(ID("src/components/capsule/PanelKit.tsx", "PanelKit"))).toBeNull();
    expect(previewEntryForAsset("definitely-not-registered")).toBeNull();
  });
});
