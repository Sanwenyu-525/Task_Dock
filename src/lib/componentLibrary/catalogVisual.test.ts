import { describe, expect, it } from "vitest";

import { BUILTIN_CATALOG } from "./builtinCatalog.generated";
import { isCardVisible, nonVisualReason, splitCardAssets } from "./catalogVisual";

const id = (modulePath: string, name: string) => `taskdock:${modulePath}#${name}`;

describe("卡片可见性判定", () => {
  it("全大写常量别名按误收录处理", () => {
    expect(nonVisualReason({ name: "FALLBACK_ICON" })).toBe("constant");
    expect(nonVisualReason({ name: "PRESET_ICON" })).toBe("constant");
    // 驼峰组件名不会被当成常量，缩写也不会。
    expect(nonVisualReason({ name: "App" })).toBeNull();
    expect(nonVisualReason({ name: "UI" })).toBeNull();
  });

  it("上下文容器与错误边界不展示为组件卡片", () => {
    expect(nonVisualReason({ name: "ProjectContextProvider" })).toBe("context");
    expect(nonVisualReason({ name: "PanelSearchProvider" })).toBe("context");
    expect(nonVisualReason({ name: "ErrorBoundary" })).toBe("boundary");
    expect(nonVisualReason({ name: "RouteBoundary" })).toBe("boundary");
    // 只是名字里含 Provider / Boundary 的正常组件不受影响。
    expect(nonVisualReason({ name: "ProviderPicker" })).toBeNull();
    expect(nonVisualReason({ name: "BoundaryPreview" })).toBeNull();
  });

  it("函数体内的图标变量只在私有可见性下隐藏，独立图标组件保留", () => {
    expect(nonVisualReason({ name: "Icon", visibility: "private" })).toBe("icon-alias");
    expect(nonVisualReason({ name: "GroupIcon", visibility: "private" })).toBe("icon-alias");
    expect(nonVisualReason({ name: "AgentIcon", visibility: "public" })).toBeNull();
    expect(nonVisualReason({ name: "TargetIcon", visibility: "module" })).toBeNull();
    // 外部扫描来源没有可见性，不按图标名猜测。
    expect(nonVisualReason({ name: "Icon" })).toBeNull();
  });

  it("只转投 children / portal 的容器按稳定 ID 判定", () => {
    expect(nonVisualReason({
      name: "DeferredView",
      id: id("src/components/DeferredView.tsx", "DeferredView"),
    })).toBe("passthrough");
    expect(nonVisualReason({
      name: "ContinuityObjectNavigation",
      id: id("src/workbench/creative/novel/ContinuityObjectNavigation.tsx", "ContinuityObjectNavigation"),
    })).toBe("passthrough");
    expect(nonVisualReason({
      name: "PreviewToolbarPortal",
      id: id("src/components/files/preview/FileTextPreview.tsx", "PreviewToolbarPortal"),
    })).toBe("passthrough");
  });

  it("空名称不判定，避免脏数据误隐藏", () => {
    expect(nonVisualReason({ name: "   " })).toBeNull();
    expect(isCardVisible({ name: "Select" })).toBe(true);
  });
});

describe("内置目录的真实过滤结果", () => {
  const { visible, hidden, summary } = splitCardAssets(BUILTIN_CATALOG.assets);

  it("四类误收录与不可单独渲染的条目全部被隐藏", () => {
    for (const suffix of ["Provider", "Boundary"]) {
      for (const asset of BUILTIN_CATALOG.assets.filter((item) => item.name.endsWith(suffix))) {
        expect(hidden.map((item) => item.id), asset.id).toContain(asset.id);
      }
    }
    for (const name of ["FALLBACK_ICON", "PRESET_ICON", "DeferredView", "PreviewToolbarPortal", "ContinuityObjectNavigation"]) {
      expect(hidden.some((item) => item.name === name), name).toBe(true);
    }
    const localIcons = BUILTIN_CATALOG.assets.filter(
      (asset) => asset.visibility === "private" && /^(?:Icon|ChoiceIcon|GroupIcon|SectionIcon|UngroupedIcon)$/.test(asset.name),
    );
    expect(localIcons.length).toBeGreaterThan(0);
    for (const asset of localIcons) {
      expect(hidden.map((item) => item.id), asset.id).toContain(asset.id);
    }
    expect(summary.byReason.constant).toBeGreaterThanOrEqual(2);
    expect(summary.byReason.context).toBeGreaterThanOrEqual(4);
    expect(summary.byReason.boundary).toBeGreaterThanOrEqual(3);
    expect(summary.byReason["icon-alias"]).toBeGreaterThanOrEqual(5);
    expect(summary.byReason.passthrough).toBe(3);
  });

  it("真实组件不会被误隐藏，顺序与总数一致", () => {
    const names = new Set(visible.map((asset) => asset.name));
    for (const name of ["Select", "DatePicker", "Dialog", "ConfirmDialog", "EmptyState", "Toast", "Spinner",
      "AgentIcon", "TargetIcon", "SearchResultIcon", "LifecycleQualityPage", "WorkspaceState"]) {
      expect(names.has(name), name).toBe(true);
    }
    expect(visible.length + hidden.length).toBe(BUILTIN_CATALOG.assets.length);
    expect(visible.map((asset) => asset.id)).toEqual(
      BUILTIN_CATALOG.assets.filter((asset) => isCardVisible(asset)).map((asset) => asset.id),
    );
    // 误收录与不可渲染条目是少数；若数量暴涨说明判定口径跑偏。
    expect(summary.total).toBeGreaterThan(10);
    expect(summary.total).toBeLessThan(60);
  });
});