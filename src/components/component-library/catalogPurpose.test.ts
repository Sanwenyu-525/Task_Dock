import { describe, expect, it } from "vitest";
import { messages } from "../../locales/zh-CN/component-library";
import type { CatalogAsset } from "./catalogModel";
import { featuresOf, PURPOSES, purposeFeatures, purposeOf, purposeSearchText } from "./catalogPurpose";

function asset(patch: Partial<CatalogAsset> = {}): CatalogAsset {
  return {
    key: "fixture", id: "fixture", name: "Unknown", description: "", assetType: "react-component",
    modulePath: "src/unknown.tsx", moduleGroup: "other", layer: "internal", visibility: "module",
    catalogScope: "engineering", reuseGroup: "none", catalogOrigin: "detected", previewCapability: "metadata-only",
    previewReason: null, parseStatus: "complete", category: "unknown", exportName: "Unknown", exportKind: "named",
    props: [], propsTypeName: null, aliases: [], usageLocations: [], usageCount: 0, dependencyModules: [],
    sourceId: "builtin", builtin: null, style: null, searchText: "", ...patch,
  };
}

function component(file: string, symbol = file): CatalogAsset {
  return asset({ name: symbol, exportName: symbol, modulePath: `src/components/ui/${file}.tsx` });
}

function style(selector: string, states: string[] = []): CatalogAsset {
  return asset({ assetType: "style", sourceId: "external", style: {
    id: "rule", name: selector, description: "", selector, selectors: [selector], source: "src/example.css",
    states, variants: [], sizes: [], demo: { element: "", text: "" }, usage: "",
  } });
}

describe("用途与能力事实", () => {
  it("用途顺序固定，能力属于对应用途，未知资产保留", () => {
    expect(PURPOSES).toEqual(["selection", "actions", "navigation", "display", "feedback", "layout", "editing", "workspace", "infrastructure", "styles", "tokens", "hooks", "other"]);
    expect(Object.keys(purposeFeatures)).toEqual([...PURPOSES]);
    expect(purposeOf(asset())).toBe("other");
    expect(featuresOf(asset(), "other")).toEqual([]);
  });

  it("不依赖详情 Props 即可识别 Select 与可搜索 Combobox", () => {
    const select = component("Select");
    const combobox = component("Combobox");
    expect(select.props).toEqual([]);
    expect(purposeOf(select)).toBe("selection");
    expect(featuresOf(select, "selection")).toEqual(["single"]);
    expect(featuresOf(combobox, "selection")).toEqual(["single", "searchable"]);
    expect(featuresOf(combobox, "actions")).toEqual([]);
  });

  it("菜单与选择分开，并区分子菜单和指针定位", () => {
    for (const name of ["DropdownMenu", "SplitButton"]) {
      expect(purposeOf(component(name))).toBe("actions");
      expect(featuresOf(component(name), "actions")).toEqual(["submenu"]);
    }
    expect(purposeOf(component("PointerMenu"))).toBe("actions");
    expect(featuresOf(component("PointerMenu"), "actions")).toEqual(["pointer"]);
  });

  it("同文件多个符号的能力不互相泄漏", () => {
    expect(featuresOf(component("Dialog", "Dialog"), "feedback")).toEqual(["customFooter"]);
    expect(featuresOf(component("Dialog", "ConfirmDialog"), "feedback")).toEqual(["confirm"]);
    expect(purposeOf(component("Dialog", "UnverifiedDialog"))).toBe("other");
    expect(purposeOf(component("Toggle", "Checkbox"))).toBe("selection");
    expect(purposeOf(component("Toggle", "Switch"))).toBe("selection");
  });

  it("导航、展示与布局能力依据已核实控件区分", () => {
    expect(featuresOf(component("SectionTabs"), "navigation")).toEqual(["tabs"]);
    expect(featuresOf(component("ExpandableSideNavigation"), "navigation")).toEqual(["grouped", "collapsible"]);
    expect(featuresOf(component("EmptyState"), "display")).toEqual(["empty"]);
    expect(featuresOf(component("StatusBadge"), "display")).toEqual(["status"]);
    expect(featuresOf(component("WorkspaceState"), "display")).toEqual(["empty", "status"]);
    expect(featuresOf(component("CollapsibleSection"), "layout")).toEqual(["collapsible"]);
  });

  it("内置登记要求来源、路径、符号一致，不猜同名外部组件的能力", () => {
    const select = component("Select");
    for (const patch of [
      { sourceId: "external" }, { modulePath: "src/business/Select.tsx" }, { exportName: "AnotherSelect" },
    ]) {
      const unknown = { ...select, ...patch };
      expect(purposeOf(unknown)).toBe("other");
      expect(featuresOf(unknown, "selection")).toEqual([]);
    }
    expect(purposeOf(asset({ name: "useSelect", exportName: "useSelect" }))).toBe("other");
    expect(purposeOf(asset({ name: "TokenCard", category: "basic" }))).toBe("other");
  });

  it("明确类别可用于外部用途，但不足以声称控件具备具体能力", () => {
    const external = asset({ sourceId: "external", category: "navigation", name: "Select" });
    expect(purposeOf(external)).toBe("navigation");
    expect(featuresOf(external, "navigation")).toEqual([]);
    expect(purposeOf({ ...external, category: "composite" })).toBe("other");
  });

  it("样式、Token 和 Hook 始终使用真实资产类型", () => {
    for (const [assetType, purpose] of [["style", "styles"], ["design-token", "tokens"], ["hook", "hooks"]] as const) {
      expect(purposeOf({ ...component("Select"), assetType, category: "navigation" })).toBe(purpose);
    }
    expect(featuresOf(asset({ assetType: "design-token", category: "color" }), "tokens")).toEqual([]);
  });
});

describe("样式正向状态与用途搜索", () => {
  it("轻目录中的登记状态直接可用，不需要 CSS 声明详情", () => {
    expect(featuresOf(style(".btn", ["default", "hover", "focus", "disabled"]), "styles"))
      .toEqual(["hover", "focus", "disabled"]);
    expect(featuresOf(style(".row", ["selected", "focus-visible"]), "styles")).toEqual(["focus", "selected"]);
  });

  it("从实际选择器识别 hover/focus/selected/disabled", () => {
    expect(featuresOf(style('.row:hover:focus-visible.is-selected[aria-disabled="true"]'), "styles"))
      .toEqual(["hover", "focus", "selected", "disabled"]);
    expect(featuresOf(style('.row[data-selected="true"]:focus-within'), "styles")).toEqual(["focus", "selected"]);
    expect(featuresOf(style("input[disabled]"), "styles")).toEqual(["disabled"]);
  });

  it("明确的复选选中状态属于选中能力，否定与 false 不算", () => {
    for (const selector of ['input:checked', '[aria-checked="true"]', '[aria-checked=true]', '[aria-pressed="true"]']) {
      expect(featuresOf(style(selector), "styles")).toEqual(["selected"]);
    }
    expect(featuresOf(style(".toggle", ["checked"]), "styles")).toEqual(["selected"]);
    for (const selector of [':not(:checked)', ':not([aria-checked="true"])', '[aria-checked="false"]', '[aria-pressed="false"]']) {
      expect(featuresOf(style(selector), "styles")).toEqual([]);
    }
  });

  it("否定、false 状态和仅含状态单词的类名不算正向证据", () => {
    for (const selector of [
      '.row:not(:disabled):hover', '.row:not(:is(.is-disabled, [aria-selected="true"])):hover',
      '.row:not(:not(:disabled)):hover',
    ]) expect(featuresOf(style(selector), "styles")).toEqual(["hover"]);
    expect(featuresOf(style('.selected-label.disabled-description[aria-disabled="false"][data-selected="false"]'), "styles"))
      .toEqual([]);
  });

  it("下拉同时找到 Select、Combobox、DropdownMenu，并提供能力的中英文别名", () => {
    for (const name of ["Select", "Combobox", "DropdownMenu"]) {
      const control = component(name);
      const text = purposeSearchText(control, purposeOf(control));
      expect(text).toContain("下拉");
      expect(text).toContain("dropdown");
    }
    expect(purposeSearchText(component("Combobox"), "selection")).toContain("可搜索");
    expect(purposeSearchText(component("DropdownMenu"), "actions")).toContain("级联菜单");
    expect(purposeSearchText(component("Dialog", "ConfirmDialog"), "feedback")).toContain("二次确认");
    expect(purposeSearchText(component("CollapsibleSection"), "layout")).toContain("collapse");
    expect(purposeSearchText(asset({ name: "DropdownMenu" }), "other")).not.toContain("下拉");
  });

  it("用途和能力的界面标签整串可搜索，选择控件支持下拉框别名", () => {
    const fixtures = [
      component("Select"), component("Combobox"), component("DropdownMenu"), component("PointerMenu"),
      component("SectionTabs"), component("ExpandableSideNavigation"), component("EmptyState"), component("StatusBadge"),
      component("Dialog"), component("Dialog", "ConfirmDialog"), component("CollapsibleSection"),
      style(".row", ["hover", "focus", "selected", "disabled"]),
      asset({ assetType: "design-token" }), asset({ assetType: "hook" }), asset(),
    ];
    for (const fixture of fixtures) {
      const purpose = purposeOf(fixture);
      const search = purposeSearchText(fixture, purpose);
      const purposeLabel = messages[`cl.purpose.${purpose}` as keyof typeof messages];
      expect(search).toContain(purposeLabel.toLowerCase());
      for (const feature of featuresOf(fixture, purpose)) {
        const featureLabel = messages[`cl.feature.${feature}` as keyof typeof messages];
        expect(search).toContain(featureLabel.toLowerCase());
      }
    }
    for (const name of ["Select", "Combobox"]) {
      expect(purposeSearchText(component(name), "selection")).toContain("下拉框");
    }
  });
});
